import crypto from 'node:crypto';
import { prisma, Prisma, type Member, type MemberType, type MemberStatus, type MemberTier } from '@ecommerce-hr/db';
import { getMembershipPrice, getMembershipBenefits, isTierAvailable } from '../config/membership.js';
import { hashPassword } from './auth.service.js';
import { notifyStaff } from './notification.service.js';
import { provisionResearchPartner, deprovisionResearchPartner } from './research-portal.service.js';

// Research portal login dobivaju samo punopravni TRGOVCI i NUDITELJI (WEB_TRADER /
// SERVICE_PROVIDER): nije lead, status ACTIVE, tier STANDARD/PREMIUM. Fizičke osobe
// (PHYSICAL) NEMAJU pristup research portalu — i kad su STANDARD.
type ResearchMember = { isLead?: boolean; status: MemberStatus; memberType: MemberType; memberTier: MemberTier };
function isResearchEligible(m: ResearchMember): boolean {
  return !m.isLead && m.status === 'ACTIVE' && m.memberType !== 'PHYSICAL' && m.memberTier !== 'FREE';
}

// Uskladi research pristup prema stanju člana. Dvosmjerno: eligible → provizioniraj,
// inače → deprovizioniraj (downgrade na FREE, PHYSICAL, SUSPENDED/EXPIRED/lead). Deprovision
// se radi SAMO ako korisnik nema niti jedno DRUGO eligible članstvo (isti email može imati
// više članstava). Fire-and-forget: idempotentno i fail-safe (ne smije srušiti mutaciju).
export function syncResearchPartner(member: ResearchMember & {
  id?: string;
  userId?: string;
  user?: { email?: string | null } | null;
}): void {
  const email = member.user?.email;
  if (!email) return;
  if (isResearchEligible(member)) {
    void provisionResearchPartner(email);
    return;
  }
  void (async () => {
    if (member.userId) {
      const others = await prisma.member.findMany({
        where: { userId: member.userId, ...(member.id ? { id: { not: member.id } } : {}) },
        select: { isLead: true, status: true, memberType: true, memberTier: true },
      });
      if (others.some(isResearchEligible)) return; // drugo članstvo i dalje daje pristup
    }
    await deprovisionResearchPartner(email);
  })();
}

export async function getMemberByUserId(userId: string, memberId?: string): Promise<Member | null> {
  return prisma.member.findFirst({
    where: { userId, ...(memberId ? { id: memberId } : {}) },
    orderBy: { createdAt: 'asc' },
    include: {
      company: true,
      secondaryContact: true,
      user: {
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          role: true,
        },
      },
    },
  });
}

// Zabilježi posjet člana (admin analitika "Posjete članova"), prigušeno: najviše
// jedan zapis po članu unutar `windowMinutes` (da refreshevi portala ne dupliciraju).
export async function recordMemberVisit(memberId: string, windowMinutes = 30): Promise<void> {
  const last = await prisma.memberVisit.findFirst({
    where: { memberId },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  });
  if (last && Date.now() - last.createdAt.getTime() < windowMinutes * 60_000) return;
  await prisma.memberVisit.create({ data: { memberId } });
}

export type MemberFilters = {
  tier?: MemberTier | MemberTier[];
  type?: MemberType | MemberType[];
  status?: MemberStatus | MemberStatus[];
  certificate?: string | string[];
  expiringDays?: number;
  expiryMonth?: string;
  companyId?: string;
  promoKonferencija?: boolean;
  promoMeetup?: boolean;
  promoMagazin?: boolean;
  promoWeb?: boolean;
  promoOstalo?: boolean;
  hasCertificate?: boolean;
  magazinDobrePrice?: boolean;
  isLead?: boolean;
  automationsPaused?: boolean;
  sort?: string;
};

// Prisma WHERE iz filtera članova — dijele ga lista (getAllMembers) i CSV izvoz,
// pa izvoz vraća točno iste članove koje admin vidi na listi s aktivnim filterima.
export function buildMemberWhere(filters?: MemberFilters): Record<string, unknown> {
  // Leadovi su odvojeni od članova — bez eksplicitnog isLead=true lista vraća samo članove
  const where: Record<string, unknown> = { isLead: filters?.isLead ?? false };
  if (filters?.companyId) where.companyId = filters.companyId;
  if (filters?.tier) {
    where.memberTier = Array.isArray(filters.tier) ? { in: filters.tier } : filters.tier;
  }
  if (filters?.type) {
    if (Array.isArray(filters.type)) {
      where.memberType = { in: filters.type };
    } else {
      where.memberType = filters.type;
    }
  }

  // Support single or multiple statuses
  if (filters?.status) {
    if (Array.isArray(filters.status)) {
      where.status = { in: filters.status };
    } else {
      where.status = filters.status;
    }
  }

  // Expiring soon: ACTIVE members with expiresAt within N days
  if (filters?.expiringDays) {
    const now = new Date();
    const future = new Date();
    future.setDate(future.getDate() + filters.expiringDays);
    where.status = 'ACTIVE';
    where.expiresAt = { gte: now, lte: future };
  }

  // Expiry month: members whose membership expires within the given calendar month
  if (filters?.expiryMonth) {
    const [year, mon] = filters.expiryMonth.split('-').map(Number);
    const start = new Date(year, mon - 1, 1);
    const end = new Date(year, mon, 0, 23, 59, 59);
    where.expiresAt = { gte: start, lte: end };
  }

  // Boolean field filters (promo, certificate)
  if (filters?.promoKonferencija !== undefined) where.promoKonferencija = filters.promoKonferencija;
  if (filters?.promoMeetup !== undefined) where.promoMeetup = filters.promoMeetup;
  if (filters?.promoMagazin !== undefined) where.promoMagazin = filters.promoMagazin;
  if (filters?.promoWeb !== undefined) where.promoWeb = filters.promoWeb;
  if (filters?.promoOstalo !== undefined) where.promoOstalo = { not: null };
  if (filters?.hasCertificate !== undefined) where.hasCertificate = filters.hasCertificate;
  if (filters?.magazinDobrePrice !== undefined) where.magazinDobrePrice = filters.magazinDobrePrice;
  if (filters?.automationsPaused !== undefined) where.automationsPaused = filters.automationsPaused;

  // Support single or multiple certificate filters (combined with OR)
  if (filters?.certificate) {
    const certs = Array.isArray(filters.certificate) ? filters.certificate : [filters.certificate];
    const certConditions: Record<string, unknown>[] = [];
    for (const c of certs) {
      if (c === 'HAS_CERT') certConditions.push({ hasCertificate: true });
      if (c === 'NO_CERT') certConditions.push({ hasCertificate: false });
      if (c === 'HAS_ACADEMY') certConditions.push({ hasAcademy: true });
    }
    if (certConditions.length === 1) {
      Object.assign(where, certConditions[0]);
    } else if (certConditions.length > 1) {
      where.OR = certConditions;
    }
  }

  return where;
}

// Prisma orderBy iz sort filtera — dijele ga lista i izvoz.
export function buildMemberOrderBy(sort?: string) {
  if (sort === 'joined_desc')
    return [{ joinedAt: { sort: 'desc' as const, nulls: 'last' as const } }, { createdAt: 'desc' as const }];
  if (sort === 'joined_asc')
    return [{ joinedAt: { sort: 'asc' as const, nulls: 'last' as const } }, { createdAt: 'asc' as const }];
  return [{ expiresAt: 'asc' as const }, { createdAt: 'desc' as const }];
}

export async function getAllMembers(
  page: number,
  limit: number,
  filters?: MemberFilters,
): Promise<{ members: Member[]; total: number }> {
  const skip = (page - 1) * limit;

  const where = buildMemberWhere(filters);

  // Sortiranje: zadano po isteku; "joined_desc"/"joined_asc" za pregled novih članstava
  // po datumu učlanjenja (null joinedAt — iz uvoza — uvijek na kraju).
  const orderBy = buildMemberOrderBy(filters?.sort);

  const [members, total] = await Promise.all([
    prisma.member.findMany({
      where,
      skip,
      take: limit,
      include: {
        company: true,
        user: {
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
            role: true,
          },
        },
        emailLogs: {
          select: { subject: true, sentAt: true },
          orderBy: { sentAt: 'desc' },
          take: 1,
        },
      },
      orderBy,
    }),
    prisma.member.count({ where }),
  ]);

  return { members, total };
}

export async function searchMembers(query: string, limit = 8) {
  const q = query.trim();
  if (!q) return [];

  const words = q.split(/\s+/).filter(w => w.length > 0);

  // If multiple words, search for each word matching firstName/lastName (AND)
  // Tražilica nalazi i leadove — frontend ih označava i linka na /leads/[id]
  const where = words.length > 1
    ? {
        AND: words.map(word => ({
          OR: [
            { user: { firstName: { contains: word, mode: 'insensitive' as const } } },
            { user: { lastName: { contains: word, mode: 'insensitive' as const } } },
          ],
        })),
      }
    : {
        OR: [
          { user: { firstName: { contains: q, mode: 'insensitive' as const } } },
          { user: { lastName: { contains: q, mode: 'insensitive' as const } } },
          { user: { email: { contains: q, mode: 'insensitive' as const } } },
          { company: { name: { contains: q, mode: 'insensitive' as const } } },
          { company: { oib: { contains: q } } },
          { company: { website: { contains: q, mode: 'insensitive' as const } } },
        ],
      };

  return prisma.member.findMany({
    where,
    take: limit,
    include: {
      company: true,
      user: {
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          role: true,
        },
      },
    },
    orderBy: { createdAt: 'desc' },
  });
}

export async function updateMember(
  memberId: string,
  data: Partial<{
    memberType: MemberType;
    memberTier: MemberTier;
    status: MemberStatus;
    notes: string;
    expiresAt: Date;
    hasCertificate: boolean;
    hasAcademy: boolean;
    safeShopStatus: string | null;
    safeShopEmail: string | null;
    safeShopPassword: string | null;
    magazinDobrePrice: boolean;
    promoKonferencija: boolean;
    promoMeetup: boolean;
    promoMagazin: boolean;
    promoWeb: boolean;
    promoOstalo: string | null;
  }>,
): Promise<Member> {
  const updated = await prisma.member.update({
    where: { id: memberId },
    data,
    include: {
      company: true,
      user: {
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          role: true,
        },
      },
    },
  });
  syncResearchPartner(updated);
  return updated;
}

export async function updateMemberTier(
  memberId: string,
  tier: MemberTier,
  options?: { charge?: boolean },
): Promise<{ member: Member; charged?: number }> {
  const member = await prisma.member.findUnique({
    where: { id: memberId },
    select: { memberType: true, memberTier: true },
  });

  if (!member) throw new Error('Member not found');

  if (!isTierAvailable(member.memberType, tier)) {
    throw new Error(`Razina ${tier} nije dostupna za tip ${member.memberType}`);
  }

  let charged: number | undefined;

  if (options?.charge) {
    const oldPrice = getMembershipPrice(member.memberType, member.memberTier) ?? 0;
    const newPrice = getMembershipPrice(member.memberType, tier) ?? 0;
    const diff = newPrice - oldPrice;

    if (diff > 0) {
      await prisma.payment.create({
        data: {
          memberId,
          amount: diff,
          description: `Nadoplata za nadogradnju razine (${member.memberTier} → ${tier})`,
          status: 'COMPLETED',
          paidAt: new Date(),
        },
      });
      charged = diff;
    }
  }

  const updated = await updateMember(memberId, { memberTier: tier });
  return { member: updated, charged };
}

export async function getMemberDashboard(userId: string, memberId?: string) {
  const member = await prisma.member.findFirst({
    where: { userId, ...(memberId ? { id: memberId } : {}) },
    orderBy: { createdAt: 'asc' },
    include: { company: true },
  });

  if (!member) return null;

  const sevenDaysAgo = new Date();
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

  const [competitorsTracked, unreadNotifications, priceAlerts] = await Promise.all([
    prisma.competitor.count({ where: { isActive: true } }),
    prisma.notification.count({ where: { userId, isRead: false } }),
    prisma.priceAlert.count({ where: { memberId: member.id, createdAt: { gte: sevenDaysAgo } } }),
  ]);

  return {
    member,
    stats: {
      competitorsTracked,
      unreadNotifications,
      priceAlerts,
    },
  };
}

export interface MemberProfileInput {
  // Fizička osoba (član)
  firstName?: string;
  lastName?: string;
  email?: string;
  personalAddress?: string | null;
  personalZip?: string | null;
  personalCity?: string | null;
  personalCountry?: string | null;
  personalOib?: string | null;
  dateOfBirth?: string | null;
  personalPhone?: string | null;
  personalNote?: string | null;
  // Poslovni subjekt (tvrtka)
  companyName?: string;
  oib?: string;
  address?: string;
  city?: string;
  postalCode?: string;
  country?: string;
  phone?: string | null;
  website?: string | null;
  companyEmail?: string | null;
  companyNote?: string | null;
  // Druga fizička osoba (opcionalno): objekt = upsert, null = ukloni, undefined = ne diraj
  secondaryContact?: SecondaryContactInput | null;
}

export interface SecondaryContactInput {
  firstName?: string | null;
  lastName?: string | null;
  address?: string | null;
  zip?: string | null;
  city?: string | null;
  country?: string | null;
  oib?: string | null;
  dateOfBirth?: string | null;
  phone?: string | null;
  email?: string | null;
  note?: string | null;
}

// Normalizira prazne stringove u null i parsira datume
const emptyToNull = (v: string | null | undefined) =>
  v === undefined ? undefined : v === '' ? null : v;
const toDate = (v: string | null | undefined) =>
  v === undefined ? undefined : v === '' || v === null ? null : new Date(v);

export async function updateMemberProfile(userId: string, data: MemberProfileInput, memberId?: string) {
  const member = await prisma.member.findFirst({
    where: { userId, ...(memberId ? { id: memberId } : {}) },
    orderBy: { createdAt: 'asc' },
    include: { user: { select: { id: true } }, company: { select: { id: true } } },
  });

  if (!member) throw new Error('Member not found');

  // Email je ujedno login — provjeri da nije zauzet kod drugog korisnika
  if (data.email !== undefined && data.email.trim()) {
    const existing = await prisma.user.findUnique({
      where: { email: data.email.trim() },
      select: { id: true },
    });
    if (existing && existing.id !== member.userId) {
      throw new Error('EMAIL_TAKEN');
    }
  }

  const ops: Prisma.PrismaPromise<unknown>[] = [];

  // User (fizička osoba — osnovni podaci za prijavu)
  const userData: Record<string, string> = {};
  if (data.firstName !== undefined) userData.firstName = data.firstName;
  if (data.lastName !== undefined) userData.lastName = data.lastName;
  if (data.email !== undefined && data.email.trim()) userData.email = data.email.trim();
  if (Object.keys(userData).length > 0) {
    ops.push(prisma.user.update({ where: { id: member.userId }, data: userData }));
  }

  // Company (poslovni subjekt)
  const companyData: Record<string, string | null> = {};
  if (data.companyName !== undefined) companyData.name = data.companyName;
  if (data.oib !== undefined) companyData.oib = data.oib;
  if (data.address !== undefined) companyData.address = data.address;
  if (data.city !== undefined) companyData.city = data.city;
  if (data.postalCode !== undefined) companyData.zip = data.postalCode;
  if (data.country !== undefined) companyData.country = data.country;
  if (data.phone !== undefined) companyData.phone = emptyToNull(data.phone) ?? null;
  // Webshop: članstvo s vlastitim webshopom (member.website) uređuje njega, ostali webshop tvrtke
  if (data.website !== undefined && member.website === null) companyData.website = emptyToNull(data.website) ?? null;
  if (data.companyEmail !== undefined) companyData.email = emptyToNull(data.companyEmail) ?? null;
  if (data.companyNote !== undefined) companyData.note = emptyToNull(data.companyNote) ?? null;
  if (Object.keys(companyData).length > 0) {
    ops.push(prisma.company.update({ where: { id: member.companyId }, data: companyData }));
  }

  // Member (osobni podaci člana kao fizičke osobe)
  const memberData: Record<string, unknown> = {};
  if (data.website !== undefined && member.website !== null) memberData.website = emptyToNull(data.website);
  if (data.personalAddress !== undefined) memberData.personalAddress = emptyToNull(data.personalAddress);
  if (data.personalZip !== undefined) memberData.personalZip = emptyToNull(data.personalZip);
  if (data.personalCity !== undefined) memberData.personalCity = emptyToNull(data.personalCity);
  if (data.personalCountry !== undefined) memberData.personalCountry = emptyToNull(data.personalCountry);
  if (data.personalOib !== undefined) memberData.personalOib = emptyToNull(data.personalOib);
  if (data.personalPhone !== undefined) memberData.personalPhone = emptyToNull(data.personalPhone);
  if (data.personalNote !== undefined) memberData.personalNote = emptyToNull(data.personalNote);
  if (data.dateOfBirth !== undefined) memberData.dateOfBirth = toDate(data.dateOfBirth);
  if (Object.keys(memberData).length > 0) {
    ops.push(prisma.member.update({ where: { id: member.id }, data: memberData }));
  }

  // Druga fizička osoba (opcionalno)
  if (data.secondaryContact !== undefined) {
    if (data.secondaryContact === null) {
      ops.push(prisma.secondaryContact.deleteMany({ where: { memberId: member.id } }));
    } else {
      const s = data.secondaryContact;
      const scData = {
        firstName: emptyToNull(s.firstName),
        lastName: emptyToNull(s.lastName),
        address: emptyToNull(s.address),
        zip: emptyToNull(s.zip),
        city: emptyToNull(s.city),
        country: emptyToNull(s.country),
        oib: emptyToNull(s.oib),
        dateOfBirth: toDate(s.dateOfBirth),
        phone: emptyToNull(s.phone),
        email: emptyToNull(s.email),
        note: emptyToNull(s.note),
      };
      ops.push(prisma.secondaryContact.upsert({
        where: { memberId: member.id },
        create: { memberId: member.id, ...scData },
        update: scData,
      }));
    }
  }

  if (ops.length > 0) {
    await prisma.$transaction(ops);
  }

  return getMemberByUserId(userId, member.id);
}

export async function getMemberInvoices(userId: string, page: number, limit: number, memberId?: string) {
  const member = await prisma.member.findFirst({
    where: { userId, ...(memberId ? { id: memberId } : {}) },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  });

  if (!member) return null;

  const skip = (page - 1) * limit;

  const [items, total] = await Promise.all([
    prisma.invoice.findMany({
      where: { memberId: member.id },
      skip,
      take: limit,
      orderBy: { createdAt: 'desc' },
    }),
    prisma.invoice.count({ where: { memberId: member.id } }),
  ]);

  return { invoices: items, total };
}

export async function getMemberEmails(userId: string, memberId?: string) {
  const member = await prisma.member.findFirst({
    where: { userId, ...(memberId ? { id: memberId } : {}) },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  });
  if (!member) return null;

  return prisma.emailLog.findMany({
    where: { memberId: member.id },
    orderBy: { sentAt: 'desc' },
    select: { id: true, subject: true, status: true, sentAt: true, to: true, body: true },
  });
}

export async function getMemberOffers(userId: string, memberId?: string) {
  const member = await prisma.member.findFirst({
    where: { userId, ...(memberId ? { id: memberId } : {}) },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  });
  if (!member) return null;

  return prisma.offer.findMany({
    where: { memberId: member.id },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true, offerNumber: true, amount: true, currency: true,
      items: true, status: true, validUntil: true, respondedAt: true, createdAt: true,
    },
  });
}

// Pogodnosti (benefiti) dodijeljene članu — po tipu članstva i/ili pojedinačno.
// Vraća { available, claimed }.
export async function getMemberPerks(userId: string, memberId?: string) {
  const member = await prisma.member.findFirst({
    where: { userId, ...(memberId ? { id: memberId } : {}) },
    orderBy: { createdAt: 'asc' },
    select: { id: true, memberType: true, memberTier: true, hasCertificate: true },
  });
  if (!member) return null;
  return computeMemberPerks(member);
}

// Ista logika po memberId — za admin prikaz benefita na profilu člana
export async function getMemberPerksById(memberId: string) {
  const member = await prisma.member.findUnique({
    where: { id: memberId },
    select: { id: true, memberType: true, memberTier: true, hasCertificate: true },
  });
  if (!member) return null;
  return computeMemberPerks(member);
}

async function computeMemberPerks(member: { id: string; memberType: MemberType; memberTier: MemberTier; hasCertificate: boolean }) {
  const [typeBenefits, grants] = await Promise.all([
    prisma.benefit.findMany({
      where: { isActive: true, memberTypes: { has: member.memberType } },
    }),
    prisma.memberBenefit.findMany({
      where: { memberId: member.id },
      include: { benefit: true },
    }),
  ]);

  const grantByBenefit = new Map(grants.map((g) => [g.benefitId, g]));

  type BenefitLike = { id: string; title: string; description: string | null; category: string | null; actionUrl: string | null; actionLabel: string | null; condition: string | null; quota: number | null };
  const shape = (b: BenefitLike, status: string, claimedAt: Date | null, usedCount: number, statusNote?: string) =>
    ({ id: b.id, title: b.title, description: b.description, category: b.category, actionUrl: b.actionUrl, actionLabel: b.actionLabel, condition: b.condition, quota: b.quota, usedCount, status, claimedAt, statusNote: statusNote ?? null });

  const available: ReturnType<typeof shape>[] = [];
  const claimed: ReturnType<typeof shape>[] = [];

  // Posebni uvjet: "NO_CERTIFICATE" → ako član već ima Safe Shop certifikat, benefit je
  // ispunjen (prikaži kao aktivan, bez akcije); inače je dostupan sa "ZATRAŽI".
  const place = (b: BenefitLike, g?: { status: string; claimedAt: Date | null; usedCount: number }) => {
    const used = g?.usedCount ?? 0;
    if (b.condition === 'NO_CERTIFICATE' && member.hasCertificate) {
      claimed.push(shape(b, 'FULFILLED', null, used, 'Certifikat aktivan'));
      return;
    }
    if (g?.status === 'CLAIMED') claimed.push(shape(b, 'CLAIMED', g.claimedAt, used));
    else available.push(shape(b, 'AVAILABLE', null, used));
  };

  // Type-targeted benefits; uvjet "PREMIUM_ONLY" → samo za Premium članove ciljanog tipa
  for (const b of typeBenefits) {
    if (b.condition === 'PREMIUM_ONLY' && member.memberTier !== 'PREMIUM') continue;
    place(b, grantByBenefit.get(b.id) ?? undefined);
  }

  // Individually-assigned benefits not already covered by type targeting
  const typeIds = new Set(typeBenefits.map((b) => b.id));
  for (const g of grants) {
    if (typeIds.has(g.benefitId)) continue;
    if (!g.benefit.isActive) continue;
    place(g.benefit, g);
  }

  return { available, claimed };
}

// Admin označava koliko je puta član iskoristio benefit s kvotom (npr. 2/3 PR objave)
export async function setMemberBenefitUsage(memberId: string, benefitId: string, usedCount: number) {
  const [member, benefit] = await Promise.all([
    prisma.member.findUnique({ where: { id: memberId }, select: { id: true } }),
    prisma.benefit.findUnique({ where: { id: benefitId }, select: { id: true, quota: true } }),
  ]);
  if (!member || !benefit) return null;

  const max = benefit.quota ?? Number.MAX_SAFE_INTEGER;
  const clamped = Math.max(0, Math.min(Math.floor(usedCount), max));
  await prisma.memberBenefit.upsert({
    where: { benefitId_memberId: { benefitId, memberId } },
    update: { usedCount: clamped },
    create: { benefitId, memberId, usedCount: clamped },
  });
  return { usedCount: clamped, quota: benefit.quota };
}

// Član iskorištava benefit (gumb "Prijava")
export async function claimMemberPerk(userId: string, benefitId: string, memberId?: string) {
  const member = await prisma.member.findFirst({
    where: { userId, ...(memberId ? { id: memberId } : {}) },
    orderBy: { createdAt: 'asc' },
    select: { id: true, memberType: true, memberTier: true, status: true, hasCertificate: true, user: { select: { firstName: true, lastName: true, email: true } }, company: { select: { name: true } } },
  });
  if (!member) return { error: 'NO_MEMBER' as const };

  // Samo aktivni članovi mogu iskoristiti benefit
  if (member.status !== 'ACTIVE') return { error: 'INACTIVE' as const };

  const benefit = await prisma.benefit.findUnique({ where: { id: benefitId } });
  if (!benefit || !benefit.isActive) return { error: 'NOT_FOUND' as const };

  // Uvjet "NO_CERTIFICATE": član koji već ima certifikat ne može (ni ne treba) zatražiti
  if (benefit.condition === 'NO_CERTIFICATE' && member.hasCertificate) {
    return { error: 'ALREADY_FULFILLED' as const };
  }

  const existing = await prisma.memberBenefit.findUnique({
    where: { benefitId_memberId: { benefitId, memberId: member.id } },
  });
  const eligible = benefit.memberTypes.includes(member.memberType) || !!existing;
  if (!eligible) return { error: 'NOT_ELIGIBLE' as const };

  // Uvjet "PREMIUM_ONLY": bez pojedinačne dodjele benefit mogu zatražiti samo Premium članovi
  if (benefit.condition === 'PREMIUM_ONLY' && member.memberTier !== 'PREMIUM' && !existing) {
    return { error: 'NOT_ELIGIBLE' as const };
  }

  if (existing?.status === 'CLAIMED') {
    return { ok: true as const, alreadyClaimed: true, member, benefit };
  }

  await prisma.memberBenefit.upsert({
    where: { benefitId_memberId: { benefitId, memberId: member.id } },
    update: { status: 'CLAIMED', claimedAt: new Date() },
    create: { benefitId, memberId: member.id, status: 'CLAIMED', claimedAt: new Date() },
  });

  return { ok: true as const, alreadyClaimed: false, member, benefit };
}

export async function getMemberBenefits(userId: string, memberId?: string) {
  const member = await prisma.member.findFirst({
    where: { userId, ...(memberId ? { id: memberId } : {}) },
    orderBy: { createdAt: 'asc' },
    select: { id: true, memberType: true, memberTier: true },
  });

  if (!member) return null;

  return {
    memberType: member.memberType,
    memberTier: member.memberTier,
    benefits: getMembershipBenefits(member.memberType, member.memberTier),
  };
}

export async function deleteMember(memberId: string) {
  const member = await prisma.member.findUnique({
    where: { id: memberId },
    select: { id: true, userId: true, user: { select: { role: true, email: true } } },
  });
  if (!member) throw new Error('Member not found');

  // Isti korisnik (email) može imati više članstava — User se briše samo s posljednjim.
  // Staff račun (admin dodan kao lead) se NIKAD ne briše.
  const otherMemberships = member.user.role !== 'MEMBER'
    ? 1
    : await prisma.member.count({
        where: { userId: member.userId, id: { not: memberId } },
      });

  await prisma.$transaction([
    prisma.memberProduct.deleteMany({ where: { memberId } }),
    prisma.priceAlert.deleteMany({ where: { memberId } }),
    prisma.offer.deleteMany({ where: { memberId } }),
    prisma.memberNote.deleteMany({ where: { memberId } }),
    prisma.emailLog.deleteMany({ where: { memberId } }),
    prisma.starterShop.deleteMany({ where: { memberId } }),
    prisma.payment.deleteMany({ where: { memberId } }),
    prisma.invoice.deleteMany({ where: { memberId } }),
    prisma.academyEnrollment.deleteMany({ where: { memberId } }),
    prisma.academyCertificate.deleteMany({ where: { memberId } }),
    prisma.safeShopCertification.deleteMany({ where: { memberId } }),
    prisma.legalQuery.deleteMany({ where: { memberId } }),
    prisma.member.delete({ where: { id: memberId } }),
    ...(otherMemberships === 0
      ? [
          prisma.notification.deleteMany({ where: { userId: member.userId } }),
          prisma.refreshToken.deleteMany({ where: { userId: member.userId } }),
          prisma.pushToken.deleteMany({ where: { userId: member.userId } }),
          prisma.user.delete({ where: { id: member.userId } }),
        ]
      : []),
  ]);

  // Research portal: nakon brisanja članstva uskladi pristup prema PREOSTALIM članstvima
  // (isti email može imati više). Nema eligible preostalog → obriši partner račun na EHMI-ju.
  const email = member.user.email;
  if (email) {
    void (async () => {
      const remaining = await prisma.member.findMany({
        where: { userId: member.userId },
        select: { isLead: true, status: true, memberType: true, memberTier: true },
      });
      if (remaining.some(isResearchEligible)) await provisionResearchPartner(email);
      else await deprovisionResearchPartner(email);
    })();
  }
}

export async function renewMembership(
  memberId: string,
  options?: { amount?: number; note?: string },
): Promise<{ member: Member; newExpiresAt: Date; amount: number }> {
  const member = await prisma.member.findUnique({
    where: { id: memberId },
    include: { user: { select: { id: true, email: true, firstName: true, lastName: true } } },
  });

  if (!member) throw new Error('Member not found');

  if (member.memberTier === 'FREE') {
    throw new Error('Besplatni članovi ne mogu produžiti članstvo. Nadogradite razinu na Standard ili Premium.');
  }

  const tierPrice = getMembershipPrice(member.memberType, member.memberTier);
  if (tierPrice === null) {
    throw new Error(`Razina ${member.memberTier} nije dostupna za tip ${member.memberType}`);
  }

  const now = new Date();
  const currentExpiry = member.expiresAt ? new Date(member.expiresAt) : null;
  const baseDate = currentExpiry && currentExpiry > now ? currentExpiry : now;
  const newExpiresAt = new Date(baseDate);
  newExpiresAt.setDate(newExpiresAt.getDate() + 365);

  const amount = options?.amount ?? tierPrice;
  const description = options?.note
    ? `Članarina - produženje (${options.note})`
    : 'Članarina - produženje';

  await prisma.payment.create({
    data: {
      memberId,
      amount,
      description,
      status: 'COMPLETED',
      paidAt: now,
    },
  });

  const updatedMember = await prisma.member.update({
    where: { id: memberId },
    data: { expiresAt: newExpiresAt, status: 'ACTIVE' },
    include: {
      company: true,
      user: {
        select: { id: true, email: true, firstName: true, lastName: true, role: true },
      },
      payments: { orderBy: { createdAt: 'desc' }, take: 10 },
    },
  });

  // Produženje mora otključati i login: status→ACTIVE ne dira User.isActive sam po sebi,
  // pa bi obnovljeni član inače ostao zaključan (login-gate) unatoč aktivnom članstvu.
  await prisma.user.update({ where: { id: member.userId }, data: { isActive: true } });

  syncResearchPartner(updatedMember);

  return { member: updatedMember, newExpiresAt, amount };
}

export async function adminUpdateMemberProfile(
  memberId: string,
  data: {
    firstName?: string;
    lastName?: string;
    email?: string;
    companyName?: string;
    oib?: string;
    address?: string;
    city?: string;
    postalCode?: string;
    phone?: string;
    website?: string;
    // Eksplicitni ciljevi (imaju prednost pred legacy `website` koji bira sam):
    // memberWebsite = webshop OVOG članstva, companyWebsite = web tvrtke.
    memberWebsite?: string | null;
    companyWebsite?: string | null;
    memberType?: MemberType;
    joinedAt?: Date;
    expiresAt?: Date;
    // Osobni podaci kontakt osobe (član kao fizička osoba)
    dateOfBirth?: string | null;
    personalOib?: string | null;
    personalAddress?: string | null;
    personalZip?: string | null;
    personalCity?: string | null;
    personalCountry?: string | null;
    personalPhone?: string | null;
    personalNote?: string | null;
    // Druga kontakt osoba: objekt = upsert, null = ukloni, undefined = ne diraj
    secondaryContact?: SecondaryContactInput | null;
  },
) {
  const member = await prisma.member.findUnique({
    where: { id: memberId },
    include: { user: { select: { id: true, email: true, role: true } }, company: { select: { id: true } } },
  });

  if (!member) throw new Error('Member not found');

  const { firstName, lastName, email, companyName, oib, address, city, postalCode, phone, website, memberType, joinedAt, expiresAt } = data;

  // Email je ujedno login — provjeri da nije zauzet kod drugog korisnika
  if (email !== undefined && email.trim()) {
    const existing = await prisma.user.findUnique({ where: { email: email.trim() }, select: { id: true } });
    if (existing && existing.id !== member.userId) throw new Error('EMAIL_TAKEN');
    // Lead vezan uz admin račun: email je login admina — ne mijenja se kroz profil leada
    if (member.user.role !== 'MEMBER' && email.trim().toLowerCase() !== member.user.email.toLowerCase()) {
      throw new Error('STAFF_EMAIL_LOCKED');
    }
  }

  // Produženje članstva (expiresAt gurnut u budućnost) automatski vraća EXPIRED člana u ACTIVE
  // i otključava mu login (isActive) — inače status ostane u proturječju s datumom isteka
  // (član se prikazuje "istekao"/crveno i ne može se prijaviti unatoč valjanom članstvu).
  // Ne dira leadove, PENDING (obrisane) ni SUSPENDED (namjerna admin akcija).
  const reactivate =
    expiresAt !== undefined && !member.isLead &&
    member.status === 'EXPIRED' && expiresAt > new Date();

  const ops: Prisma.PrismaPromise<unknown>[] = [];

  // Update user fields
  const userData: Record<string, string | boolean> = {};
  if (firstName !== undefined) userData.firstName = firstName;
  if (lastName !== undefined) userData.lastName = lastName;
  if (email !== undefined && email.trim()) userData.email = email.trim();
  if (reactivate) userData.isActive = true;
  if (Object.keys(userData).length > 0) {
    ops.push(prisma.user.update({ where: { id: member.userId }, data: userData }));
  }

  // Update company fields
  const companyData: Record<string, string | null> = {};
  if (companyName !== undefined) companyData.name = companyName;
  if (oib !== undefined) companyData.oib = oib;
  if (address !== undefined) companyData.address = address;
  if (city !== undefined) companyData.city = city;
  if (postalCode !== undefined) companyData.zip = postalCode;
  if (phone !== undefined) companyData.phone = phone;
  // Legacy `website`: članstvo s vlastitim webshopom (member.website) uređuje njega, ostali webshop tvrtke
  if (website !== undefined && member.website === null) companyData.website = website;
  // Eksplicitno uređivanje weba tvrtke (radi i kad članstvo ima vlastiti webshop)
  if (data.companyWebsite !== undefined) companyData.website = emptyToNull(data.companyWebsite) ?? null;
  if (Object.keys(companyData).length > 0) {
    ops.push(prisma.company.update({ where: { id: member.companyId }, data: companyData }));
  }

  // Update member fields (membership + osobni podaci kontakt osobe)
  const memberData: Record<string, unknown> = {};
  if (website !== undefined && member.website !== null) memberData.website = emptyToNull(website);
  // Eksplicitno uređivanje webshopa OVOG članstva (može se i postaviti gdje ga još nema)
  if (data.memberWebsite !== undefined) memberData.website = emptyToNull(data.memberWebsite);
  if (memberType !== undefined) memberData.memberType = memberType;
  if (joinedAt !== undefined) memberData.joinedAt = joinedAt;
  if (expiresAt !== undefined) memberData.expiresAt = expiresAt;
  if (reactivate) memberData.status = 'ACTIVE';
  if (data.personalAddress !== undefined) memberData.personalAddress = emptyToNull(data.personalAddress);
  if (data.personalZip !== undefined) memberData.personalZip = emptyToNull(data.personalZip);
  if (data.personalCity !== undefined) memberData.personalCity = emptyToNull(data.personalCity);
  if (data.personalCountry !== undefined) memberData.personalCountry = emptyToNull(data.personalCountry);
  if (data.personalOib !== undefined) memberData.personalOib = emptyToNull(data.personalOib);
  if (data.personalPhone !== undefined) memberData.personalPhone = emptyToNull(data.personalPhone);
  if (data.personalNote !== undefined) memberData.personalNote = emptyToNull(data.personalNote);
  if (data.dateOfBirth !== undefined) memberData.dateOfBirth = toDate(data.dateOfBirth);
  if (Object.keys(memberData).length > 0) {
    ops.push(prisma.member.update({ where: { id: memberId }, data: memberData }));
  }

  // Druga kontakt osoba (opcionalno)
  if (data.secondaryContact !== undefined) {
    if (data.secondaryContact === null) {
      ops.push(prisma.secondaryContact.deleteMany({ where: { memberId } }));
    } else {
      const s = data.secondaryContact;
      const scData = {
        firstName: emptyToNull(s.firstName),
        lastName: emptyToNull(s.lastName),
        address: emptyToNull(s.address),
        zip: emptyToNull(s.zip),
        city: emptyToNull(s.city),
        country: emptyToNull(s.country),
        oib: emptyToNull(s.oib),
        dateOfBirth: toDate(s.dateOfBirth),
        phone: emptyToNull(s.phone),
        email: emptyToNull(s.email),
        note: emptyToNull(s.note),
      };
      ops.push(prisma.secondaryContact.upsert({
        where: { memberId },
        create: { memberId, ...scData },
        update: scData,
      }));
    }
  }

  if (ops.length > 0) {
    await prisma.$transaction(ops);
  }

  return prisma.member.findUnique({
    where: { id: memberId },
    include: {
      company: true,
      secondaryContact: true,
      user: {
        select: { id: true, email: true, firstName: true, lastName: true, role: true },
      },
      payments: { orderBy: { createdAt: 'desc' }, take: 10 },
    },
  });
}

// ─── Javni web intake (ecommerce.hr) ─────────────────────────────────────────
// Prijava za članstvo s javnog weba postaje LEAD (isLead=true, status=PENDING,
// bez joinedAt/expiresAt) — renewal cron i automatizacije za ACTIVE članove ga
// preskaču, isto kao ručno dodan lead preko /admin/leads. Aditivno; dijeli logiku
// kreiranja leada s os.routes POST /members, ali bez admin-specifičnih polja.
const PUBLIC_MEMBER_TYPES: readonly MemberType[] = ['WEB_TRADER', 'SERVICE_PROVIDER', 'PHYSICAL'];

const normWebsite = (w: string | null | undefined) =>
  (w || '').trim().toLowerCase().replace(/\/+$/, '');

export interface PublicLeadInput {
  firstName: string;
  lastName?: string;
  email: string;
  companyName?: string;
  website?: string;
  memberType?: string;
  leadNote?: string;
  source?: string;
}

export async function createPublicLead(input: PublicLeadInput): Promise<{ member: Member; created: boolean }> {
  const email = input.email.trim().toLowerCase();
  const firstName = input.firstName.trim();
  const lastName = (input.lastName ?? '').trim();
  const companyName = (input.companyName ?? '').trim();
  const website = (input.website ?? '').trim();
  const memberType: MemberType = PUBLIC_MEMBER_TYPES.includes(input.memberType as MemberType)
    ? (input.memberType as MemberType)
    : 'PHYSICAL';
  const leadNote = (input.leadNote ?? '').trim() || null;

  // Isti email = isti korisnik (reuse). Idempotencija: ako taj korisnik već ima
  // članstvo ILI lead s istim webshopom, ne dupliciramo — vrati postojeći zapis.
  const existingUser = await prisma.user.findUnique({
    where: { email },
    include: { members: { select: { id: true, website: true } } },
  });
  if (existingUser) {
    const dup = existingUser.members.find((m) => normWebsite(m.website) === normWebsite(website));
    if (dup) {
      const member = await prisma.member.findUniqueOrThrow({
        where: { id: dup.id },
        include: { user: true, company: true },
      });
      return { member, created: false };
    }
  }

  // Random neupotrebljiva lozinka — pristup se dobiva tek kroz invite/reset flow.
  const passwordHash = await hashPassword(crypto.randomBytes(32).toString('base64url'));
  // Web intake nema OIB — generiramo placeholder (11 znamenki, Company.oib je @unique Char(11)).
  const placeholderOib = Array.from({ length: 11 }, () => crypto.randomInt(0, 10)).join('');

  const member = await prisma.$transaction(async (tx) => {
    // Postojećem korisniku NE diramo ime/role/lozinku (može biti postojeći član/staff).
    const user = existingUser
      ? existingUser
      : await tx.user.create({ data: { email, passwordHash, firstName, lastName, role: 'MEMBER' } });

    const company = await tx.company.create({
      data: { name: companyName, oib: placeholderOib, address: '', city: '', zip: '', website: website || null },
    });

    return tx.member.create({
      data: {
        userId: user.id,
        companyId: company.id,
        website: website || null,
        memberType,
        memberTier: 'FREE',
        status: 'PENDING',
        isLead: true,
        leadNote,
      },
      include: { user: true, company: true },
    });
  });

  // Inbox obavijest (await — serverless freeze nakon odgovora); ne ruši kreiranje.
  try {
    await notifyStaff({
      type: 'INFO',
      title: 'Novi lead',
      message: `${member.user.firstName} ${member.user.lastName}${member.company?.name ? ` (${member.company.name})` : ''} — prijava za članstvo s weba.`,
      actionUrl: `/leads/${member.id}`,
    });
  } catch { /* ne ruši kreiranje leada */ }

  return { member, created: true };
}

// Aktivni članski profili za javni web (ecommerce.hr /članovi). Samo javni podaci;
// leadovi i neaktivna članstva su isključena. logoUrl/description dolaze u koraku 2.
export async function getPublicMemberProfiles(): Promise<Array<{
  id: string;
  companyName: string;
  website: string | null;
  city: string | null;
  memberType: MemberType;
  memberTier: MemberTier;
  logoUrl: string | null;
  description: string | null;
}>> {
  // PHYSICAL (fizički članovi) su pojedinci, ne tvrtke — izostavljeni iz javnog kataloga tvrtki.
  const members = await prisma.member.findMany({
    where: { isLead: false, status: 'ACTIVE', memberType: { in: ['WEB_TRADER', 'SERVICE_PROVIDER'] } },
    orderBy: { createdAt: 'asc' },
    include: { company: { select: { name: true, website: true, city: true } } },
  });
  return members
    .map((m) => ({
      id: m.id,
      companyName: m.company?.name?.trim() ?? '',
      website: (m.website?.trim() || m.company?.website?.trim()) || null,
      city: m.company?.city?.trim() || null,
      memberType: m.memberType,
      memberTier: m.memberTier,
      logoUrl: m.logoUrl?.trim() || null,
      description: m.description?.trim() || null,
    }))
    .filter((m) => m.companyName.length > 0);
}

export async function checkMemberExpiry(memberId: string): Promise<boolean> {
  const member = await prisma.member.findUnique({
    where: { id: memberId },
    select: { expiresAt: true },
  });

  if (!member || !member.expiresAt) {
    return false;
  }

  return member.expiresAt < new Date();
}
