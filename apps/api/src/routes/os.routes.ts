import { Router } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { paginationSchema, idParamSchema } from '@ecommerce-hr/shared';
import { authenticate } from '../middleware/auth.js';
import { requireRole } from '../middleware/rbac.js';
import { validate, validateQuery, validateParams } from '../middleware/validate.js';
import { successResponse, paginatedResponse, errorResponse } from '../utils/api-response.js';
import { getAllMembers, searchMembers, updateMember, updateMemberTier, deleteMember, renewMembership, adminUpdateMemberProfile, getMemberPerksById, setMemberBenefitUsage, buildMemberWhere, buildMemberOrderBy, syncResearchPartner, type MemberFilters } from '../services/member.service.js';
import { getDashboardStats, getDashboardAnalytics, getRecentActivity } from '../services/dashboard.service.js';
import { createNotification, notifyStaff } from '../services/notification.service.js';
import { emitEvent } from '../lib/event-bus.js';
import { sendEmail } from '@ecommerce-hr/email';
import { ask } from '@ecommerce-hr/ai';
import { prisma, Prisma } from '@ecommerce-hr/db';
import * as XLSX from 'xlsx';
import type { MemberTier, MemberType, MemberStatus } from '@ecommerce-hr/db';
import type { AuthRequest } from '../middleware/auth.js';
import { getMembershipPrice, getMembershipBenefits, isTierAvailable } from '../config/membership.js';
import { requestSafeShopAnalysis, getLatestSafeShopAnalysis, updateSafeShopAnalysis, getSafeShopAnalysisQuota } from '../services/safeshop-analysis.service.js';
import { buildRenewalConfirmationEmail, buildFreeUpgradeEmail } from '../utils/member-emails.js';
import { checkEmailCooldown } from '../services/automation-executor.js';
import { daysUntilExpiry } from '../services/renewal.service.js';
import { hashPassword } from '../services/auth.service.js';
import { getTicketQuota, getActiveConference, getTicketUsage } from '../services/ticket.service.js';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';


const router = Router();

// Parsiranje filtera članova iz query stringa — dijele ga lista (GET /members) i CSV
// izvoz (GET /members/export) da izvoz vrati točno iste članove koje admin vidi na listi.
function parseMemberFilters(query: Record<string, unknown>): MemberFilters {
  const validStatuses = ['PENDING', 'ACTIVE', 'SUSPENDED', 'EXPIRED'];
  const validCerts = ['HAS_CERT', 'NO_CERT', 'HAS_ACADEMY'];
  const validTypes = ['WEB_TRADER', 'SERVICE_PROVIDER', 'PHYSICAL'];

  const tierParam = query.tier as string | undefined;
  const statusParam = query.status as string | undefined;
  const certificateParam = query.certificate as string | undefined;
  const typeParam = query.type as string | undefined;
  const expiringParam = query.expiring as string | undefined;
  const expiryMonthParam = query.expiryMonth as string | undefined;
  const companyIdParam = query.companyId as string | undefined;

  const filters: MemberFilters = {};
  if (companyIdParam) filters.companyId = companyIdParam;
  // ?isLead=true → lista leadova (stranica /admin/leads); bez toga samo članovi
  if (query.isLead === 'true') filters.isLead = true;
  // Support comma-separated tier values: ?tier=STANDARD,PREMIUM
  if (tierParam) {
    const validTiers = ['FREE', 'STANDARD', 'PREMIUM'];
    const tiers = tierParam.split(',').filter(t => validTiers.includes(t)) as MemberTier[];
    if (tiers.length === 1) filters.tier = tiers[0];
    else if (tiers.length > 1) filters.tier = tiers;
  }

  // Expiring soon filter: ?expiring=30 (days)
  if (expiringParam) {
    const days = parseInt(expiringParam, 10);
    if (!isNaN(days) && days > 0) filters.expiringDays = days;
  }

  // Expiry month filter: ?expiryMonth=2026-06 (members whose membership expires that month)
  if (expiryMonthParam && /^\d{4}-\d{2}$/.test(expiryMonthParam)) {
    filters.expiryMonth = expiryMonthParam;
  }

  // Support comma-separated type values: ?type=WEB_TRADER,PHYSICAL
  if (typeParam) {
    const types = typeParam.split(',').filter(t => validTypes.includes(t)) as MemberType[];
    if (types.length === 1) filters.type = types[0];
    else if (types.length > 1) filters.type = types;
  }

  // Support comma-separated status values: ?status=ACTIVE,EXPIRED
  if (statusParam) {
    const statuses = statusParam.split(',').filter(s => validStatuses.includes(s)) as MemberStatus[];
    if (statuses.length === 1) filters.status = statuses[0];
    else if (statuses.length > 1) filters.status = statuses;
  }

  // Support comma-separated certificate values: ?certificate=HAS_CERT,HAS_ACADEMY
  if (certificateParam) {
    const certs = certificateParam.split(',').filter(c => validCerts.includes(c));
    if (certs.length === 1) filters.certificate = certs[0];
    else if (certs.length > 1) filters.certificate = certs;
  }

  // Boolean promo/cert filters
  if (query.promoKonferencija === 'true') filters.promoKonferencija = true;
  if (query.promoMeetup === 'true') filters.promoMeetup = true;
  if (query.promoMagazin === 'true') filters.promoMagazin = true;
  if (query.promoWeb === 'true') filters.promoWeb = true;
  if (query.promoOstalo === 'true') filters.promoOstalo = true;
  if (query.hasCertificate === 'true') filters.hasCertificate = true;
  if (query.hasCertificate === 'false') filters.hasCertificate = false;
  if (query.magazinDobrePrice === 'true') filters.magazinDobrePrice = true;
  if (query.magazinDobrePrice === 'false') filters.magazinDobrePrice = false;
  if (query.automationsPaused === 'true') filters.automationsPaused = true;
  if (query.automationsPaused === 'false') filters.automationsPaused = false;

  // Sortiranje liste (npr. najnovija članstva po datumu učlanjenja)
  if (query.sort === 'joined_desc' || query.sort === 'joined_asc') {
    filters.sort = query.sort;
  }

  return filters;
}

router.use(authenticate);
router.use(requireRole('OWNER', 'OPERATOR'));

// GET /dashboard
router.get('/dashboard', async (req: AuthRequest, res) => {
  const stats = await getDashboardStats(req.user!.userId, req.user!.role);
  successResponse(res, stats);
});

// GET /dashboard/analytics
router.get('/dashboard/analytics', requireRole('OWNER'), async (_req: AuthRequest, res) => {
  const analytics = await getDashboardAnalytics();
  successResponse(res, analytics);
});

// GET /dashboard/activity
router.get('/dashboard/activity', async (_req: AuthRequest, res) => {
  const activity = await getRecentActivity(10);
  successResponse(res, activity);
});

// ─── Globalna obavijest na portalu (traka za sve članove) ────────────────────
// Singleton: čuva se jedan red (PortalAnnouncement). Admin ga uređuje; član ga
// čita preko GET /api/member/announcement (vraća se samo kad je isActive).

// GET /announcement — trenutna obavijest (uključujući neaktivnu, za uređivanje)
router.get('/announcement', async (_req: AuthRequest, res) => {
  const announcement = await prisma.portalAnnouncement.findFirst({ orderBy: { createdAt: 'asc' } });
  successResponse(res, announcement);
});

// PUT /announcement — spremi sadržaj + uključi/isključi (OWNER)
const announcementSchema = z.object({
  content: z.string().trim().max(2000, 'Obavijest može imati najviše 2000 znakova'),
  isActive: z.boolean(),
});
router.put('/announcement', requireRole('OWNER'), validate(announcementSchema), async (req: AuthRequest, res) => {
  const { content, isActive } = req.body as { content: string; isActive: boolean };
  const existing = await prisma.portalAnnouncement.findFirst({ orderBy: { createdAt: 'asc' } });
  const announcement = existing
    ? await prisma.portalAnnouncement.update({ where: { id: existing.id }, data: { content, isActive } })
    : await prisma.portalAnnouncement.create({ data: { content, isActive } });
  successResponse(res, announcement);
});

// GET /dashboard/renewals?month=2026-03
router.get('/dashboard/renewals', async (req, res) => {
  const month = req.query.month as string;
  if (!month || !/^\d{4}-\d{2}$/.test(month)) {
    errorResponse(res, 'INVALID_INPUT', 'Invalid month format (YYYY-MM)', 400);
    return;
  }
  const [year, mon] = month.split('-').map(Number);
  const start = new Date(year, mon - 1, 1);
  const end = new Date(year, mon, 0, 23, 59, 59);

  const members = await prisma.member.findMany({
    where: {
      expiresAt: { gte: start, lte: end },
    },
    orderBy: { expiresAt: 'asc' },
    include: {
      company: true,
      user: { select: { id: true, email: true, firstName: true, lastName: true, role: true } },
    },
  });
  successResponse(res, members);
});

// GET /visits — povijest posjeta (prijava) članova + je li tijekom posjeta pokrenuta analiza weba
router.get('/visits', async (req: AuthRequest, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 200, 1), 500);

  const visits = await prisma.memberVisit.findMany({
    orderBy: { createdAt: 'desc' },
    take: limit,
    include: {
      member: {
        select: {
          id: true,
          company: { select: { name: true } },
          user: { select: { firstName: true, lastName: true, email: true } },
        },
      },
    },
  });

  // Za svaki posjet: je li član pokrenuo analizu weba u prozoru [ovaj posjet, sljedeći posjet).
  const memberIds = [...new Set(visits.map((v) => v.memberId))];
  const analyses = memberIds.length
    ? await prisma.webshopAnalysis.findMany({
        where: { memberId: { in: memberIds } },
        select: { memberId: true, createdAt: true, overallScore: true, status: true },
        orderBy: { createdAt: 'asc' },
      })
    : [];
  const analysesByMember = new Map<string, typeof analyses>();
  for (const a of analyses) {
    const arr = analysesByMember.get(a.memberId) ?? [];
    arr.push(a);
    analysesByMember.set(a.memberId, arr);
  }

  // Vremenski uzlazno poredani posjeti po članu → za svaki nađi sljedeći (kraj prozora sesije).
  const visitsAscByMember = new Map<string, number[]>();
  for (const v of visits) {
    const arr = visitsAscByMember.get(v.memberId) ?? [];
    arr.push(v.createdAt.getTime());
    visitsAscByMember.set(v.memberId, arr);
  }
  for (const arr of visitsAscByMember.values()) arr.sort((a, b) => a - b);

  const rows = visits.map((v) => {
    const t = v.createdAt.getTime();
    const memberVisits = visitsAscByMember.get(v.memberId)!;
    const idx = memberVisits.indexOf(t);
    const nextT = idx >= 0 && idx < memberVisits.length - 1 ? memberVisits[idx + 1] : Infinity;
    const memberAnalyses = analysesByMember.get(v.memberId) ?? [];
    const activated = memberAnalyses.find((a) => {
      const at = a.createdAt.getTime();
      return at >= t && at < nextT;
    });
    return {
      id: v.id,
      memberId: v.memberId,
      visitedAt: v.createdAt,
      firstName: v.member.user.firstName,
      lastName: v.member.user.lastName,
      email: v.member.user.email,
      companyName: v.member.company?.name ?? null,
      activatedAnalysis: !!activated,
      analysisScore: activated?.overallScore ?? null,
    };
  });

  successResponse(res, rows);
});

// GET /members
router.get('/members', validateQuery(paginationSchema), async (req, res) => {
  const { page, limit } = res.locals.query as { page: number; limit: number };

  const filters = parseMemberFilters(req.query);
  const { members, total } = await getAllMembers(page, limit, filters);

  paginatedResponse(res, members, { page, limit, total });
});

// GET /members/counts — Quick counts for filter pills (per-type breakdown)
router.get('/members/counts', async (_req, res) => {
  // Aggregirano preko groupBy (8 round-tripova umjesto 35) — baza je u eu-central-1,
  // pa svaki upit nosi mrežnu latenciju; smanjenje broja upita = brže učitavanje.
  const [
    statusGroups, certGroups, academyGroups,
    promoKonfG, promoMeetG, promoMagG, promoWebG, promoOstG, magazinG,
  ] = await Promise.all([
    prisma.member.groupBy({ by: ['memberType', 'status'], where: { isLead: false }, _count: { _all: true } }),
    prisma.member.groupBy({ by: ['memberType'], where: { isLead: false, hasCertificate: true }, _count: { _all: true } }),
    prisma.member.groupBy({ by: ['memberType'], where: { isLead: false, hasAcademy: true }, _count: { _all: true } }),
    prisma.member.groupBy({ by: ['memberType'], where: { isLead: false, promoKonferencija: true }, _count: { _all: true } }),
    prisma.member.groupBy({ by: ['memberType'], where: { isLead: false, promoMeetup: true }, _count: { _all: true } }),
    prisma.member.groupBy({ by: ['memberType'], where: { isLead: false, promoMagazin: true }, _count: { _all: true } }),
    prisma.member.groupBy({ by: ['memberType'], where: { isLead: false, promoWeb: true }, _count: { _all: true } }),
    prisma.member.groupBy({ by: ['memberType'], where: { isLead: false, promoOstalo: { not: null } }, _count: { _all: true } }),
    prisma.member.groupBy({ by: ['memberType'], where: { isLead: false, magazinDobrePrice: true }, _count: { _all: true } }),
  ]);

  type TypeGroup = { memberType: MemberType; _count: { _all: number } };
  const byType = (groups: TypeGroup[], t: MemberType) =>
    groups.find((g) => g.memberType === t)?._count._all ?? 0;
  const sumAll = (groups: TypeGroup[]) =>
    groups.reduce((acc, g) => acc + g._count._all, 0);
  const statusOf = (t: MemberType, s: MemberStatus) =>
    statusGroups.find((g) => g.memberType === t && g.status === s)?._count._all ?? 0;
  const statusAll = (s: MemberStatus) =>
    statusGroups.filter((g) => g.status === s).reduce((acc, g) => acc + g._count._all, 0);
  const typeTotal = (t: MemberType) =>
    statusGroups.filter((g) => g.memberType === t).reduce((acc, g) => acc + g._count._all, 0);

  const total = statusGroups.reduce((acc, g) => acc + g._count._all, 0);
  const webTrader = typeTotal('WEB_TRADER');
  const serviceProvider = typeTotal('SERVICE_PROVIDER');
  const physical = typeTotal('PHYSICAL');
  const wtCertified = byType(certGroups, 'WEB_TRADER');
  const wtMagazinPublished = byType(magazinG, 'WEB_TRADER');

  successResponse(res, {
    total,
    allActive: statusAll('ACTIVE'),
    allExpired: statusAll('EXPIRED'),
    allSuspended: statusAll('SUSPENDED'),
    allPending: statusAll('PENDING'),
    allCertified: sumAll(certGroups),
    allAcademy: sumAll(academyGroups),
    webTrader,
    wtActive: statusOf('WEB_TRADER', 'ACTIVE'),
    wtExpired: statusOf('WEB_TRADER', 'EXPIRED'),
    wtSuspended: statusOf('WEB_TRADER', 'SUSPENDED'),
    wtPending: statusOf('WEB_TRADER', 'PENDING'),
    wtCertified,
    wtNoCert: webTrader - wtCertified,
    wtMagazinPublished,
    wtMagazinUnpublished: webTrader - wtMagazinPublished,
    wtAcademy: byType(academyGroups, 'WEB_TRADER'),
    wtPromoKonferencija: byType(promoKonfG, 'WEB_TRADER'),
    wtPromoMeetup: byType(promoMeetG, 'WEB_TRADER'),
    wtPromoMagazin: byType(promoMagG, 'WEB_TRADER'),
    wtPromoWeb: byType(promoWebG, 'WEB_TRADER'),
    wtPromoOstalo: byType(promoOstG, 'WEB_TRADER'),
    serviceProvider,
    spActive: statusOf('SERVICE_PROVIDER', 'ACTIVE'),
    spExpired: statusOf('SERVICE_PROVIDER', 'EXPIRED'),
    spSuspended: statusOf('SERVICE_PROVIDER', 'SUSPENDED'),
    spPending: statusOf('SERVICE_PROVIDER', 'PENDING'),
    spCertified: byType(certGroups, 'SERVICE_PROVIDER'),
    spAcademy: byType(academyGroups, 'SERVICE_PROVIDER'),
    spPromoKonferencija: byType(promoKonfG, 'SERVICE_PROVIDER'),
    spPromoMeetup: byType(promoMeetG, 'SERVICE_PROVIDER'),
    spPromoMagazin: byType(promoMagG, 'SERVICE_PROVIDER'),
    spPromoWeb: byType(promoWebG, 'SERVICE_PROVIDER'),
    spPromoOstalo: byType(promoOstG, 'SERVICE_PROVIDER'),
    physical,
    phActive: statusOf('PHYSICAL', 'ACTIVE'),
    phExpired: statusOf('PHYSICAL', 'EXPIRED'),
    phSuspended: statusOf('PHYSICAL', 'SUSPENDED'),
    phPending: statusOf('PHYSICAL', 'PENDING'),
    phCertified: byType(certGroups, 'PHYSICAL'),
    phAcademy: byType(academyGroups, 'PHYSICAL'),
  });
});

// GET /members/search — Quick search for members
router.get('/members/search', async (req, res) => {
  const q = req.query.q as string;
  if (!q || q.trim().length < 2) {
    successResponse(res, []);
    return;
  }
  const results = await searchMembers(q);
  successResponse(res, results);
});

// GET /companies — Sve tvrtke (za dropdown pri dodavanju člana)
router.get('/companies', async (_req: AuthRequest, res) => {
  const companies = await prisma.company.findMany({
    select: { id: true, name: true, oib: true, website: true },
    orderBy: { name: 'asc' },
  });
  successResponse(res, companies);
});

// POST /members — Create a new member (admin)
// Isti email smije imati više članstava (više webshopova), i za ISTU tvrtku — webshop se
// sprema na Member.website. Blokira se samo puni duplikat: email + tvrtka + isti webshop.
// Tvrtka: postojeća preko companyId, reuse po OIB-u, ili nova.
router.post('/members', requireRole('OWNER'), async (req: AuthRequest, res) => {
  try {
    const { email, firstName, lastName, companyId, companyName, oib, website, address, phone, memberType, memberTier, hasCertificate, hasAcademy, safeShopStatus, promoKonferencija, isLead, leadNote } = req.body;

    if (!email || !firstName || !memberType) {
      errorResponse(res, 'VALIDATION', 'Email, ime i tip su obavezni', 400);
      return;
    }

    const existing = await prisma.user.findUnique({
      where: { email },
      include: { members: { select: { companyId: true, website: true } } },
    });
    // Admin (OWNER/OPERATOR) smije biti dodan samo kao LEAD (npr. da dobije ulaznicu za konferenciju).
    // Lead se veže na postojeći staff User bez diranja imena/role/lozinke; invite/set-password/
    // impersonacija i brisanje User-a su za staff račune blokirani.
    const isStaffUser = !!existing && existing.role !== 'MEMBER';
    if (isStaffUser && !isLead) {
      errorResponse(res, 'CONFLICT', 'Taj email pripada administratorskom računu — možete ga dodati samo kao kontakt (lead)', 409);
      return;
    }

    // Postojeća tvrtka: eksplicitno odabrana (dropdown) ili prepoznata po OIB-u
    const trimmedOib = oib?.trim() || '';
    let existingCompany: { id: string } | null = null;
    if (companyId) {
      existingCompany = await prisma.company.findUnique({ where: { id: companyId }, select: { id: true } });
      if (!existingCompany) {
        errorResponse(res, 'NOT_FOUND', 'Odabrana tvrtka ne postoji', 404);
        return;
      }
    } else if (trimmedOib) {
      existingCompany = await prisma.company.findUnique({ where: { oib: trimmedOib }, select: { id: true } });
    }

    const normWebsite = (w: string | null | undefined) =>
      (w || '').trim().toLowerCase().replace(/\/+$/, '');
    if (
      existing && existingCompany &&
      existing.members.some((m) => m.companyId === existingCompany!.id && normWebsite(m.website) === normWebsite(website))
    ) {
      errorResponse(res, 'CONFLICT', 'Član s tim emailom i webshopom već postoji za tu tvrtku', 409);
      return;
    }

    // Random neupotrebljiva lozinka — pristup se dobiva isključivo preko "Pošalji pristup članu"
    // (invite/reset flow). Fiksni default bi značio da svatko tko zna email člana može ući.
    const passwordHash = await hashPassword(crypto.randomBytes(32).toString('base64url'));
    const finalOib = trimmedOib || String(Date.now()).slice(-11).padStart(11, '0');
    const tier = memberTier || 'FREE';
    const now = new Date();
    const expiresAt = new Date(now.getFullYear() + 1, now.getMonth(), now.getDate());

    const member = await prisma.$transaction(async (tx) => {
      // Reuse existing user (isti email = isti korisnik, i kad već ima članstvo) or create new
      const user = existing
        ? isStaffUser
          ? existing
          : await tx.user.update({ where: { id: existing.id }, data: { firstName, lastName: lastName || '' } })
        : await tx.user.create({ data: { email, passwordHash, firstName, lastName: lastName || '', role: 'MEMBER' } });

      let company;
      if (existingCompany) {
        company = await tx.company.findUniqueOrThrow({ where: { id: existingCompany.id } });
        // Webshop upisan uz postojeću tvrtku dopunjava prazan podatak (ne pregazuje postojeći)
        if (website?.trim() && !company.website) {
          company = await tx.company.update({ where: { id: company.id }, data: { website: website.trim() } });
        }
      } else {
        company = await tx.company.create({
          data: { name: companyName?.trim() || '', oib: finalOib, address: address || '', city: '', zip: '', website: website?.trim() || null, phone: phone || null },
        });
      }

      return tx.member.create({
        data: {
          userId: user.id,
          companyId: company.id,
          website: website?.trim() || null,
          memberType,
          memberTier: tier,
          // Lead NIJE član: PENDING bez datuma isteka → renewal cron i automatizacije
          // za ACTIVE članove ga preskaču.
          status: isLead ? 'PENDING' : 'ACTIVE',
          joinedAt: isLead ? null : now,
          // FREE članstva ne ističu → bez datuma isteka (uvijek aktivna osim na vlastiti
          // zahtjev za pauzom/brisanjem). Istek dobivaju samo plaćena (STANDARD/PREMIUM).
          expiresAt: isLead || tier === 'FREE' ? null : expiresAt,
          ...(isLead && { isLead: true, leadNote: (leadNote as string | undefined)?.trim() || null }),
          ...(hasCertificate !== undefined && { hasCertificate: !!hasCertificate }),
          ...(hasAcademy !== undefined && { hasAcademy: !!hasAcademy }),
          ...(safeShopStatus !== undefined && { safeShopStatus: safeShopStatus || null }),
          ...(promoKonferencija !== undefined && { promoKonferencija: !!promoKonferencija }),
        },
        include: { user: true, company: true },
      });
    });

    // Emit activation event (triggers welcome email automation) — ne za leadove
    if (!isLead) {
      await emitEvent('member.activated', { memberId: member.id, userId: member.userId });
      // Novi punopravni trgovac/nuditelj (ne-FREE) odmah dobiva research partner login.
      // Fire-and-forget, idempotentno; guard (tip/tier/status) je u syncResearchPartner.
      syncResearchPartner(member);
    }

    // Inbox: notify staff about the new member/lead (await — serverless freeze nakon odgovora)
    try {
      await notifyStaff({
        type: 'INFO',
        title: isLead ? 'Novi lead' : 'Novi član',
        message: `${member.user.firstName} ${member.user.lastName}${member.company?.name ? ` (${member.company.name})` : ''} ${isLead ? 'dodan/a kao lead.' : 'dodan/a kao član.'}`,
        actionUrl: isLead ? `/leads/${member.id}` : `/members/${member.id}`,
      });
    } catch { /* ne ruši kreiranje člana */ }

    successResponse(res, member, 201);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Greška pri kreiranju člana';
    errorResponse(res, 'ERROR', message, 500);
  }
});

// GET /members/export — XLSX izvoz članova; poštuje iste filtere i sort kao lista
// (type/status/tier/certifikat/promo/istek/tvrtka/automatizacije + ?sort=joined_*).
router.get('/members/export', async (req: AuthRequest, res) => {
  const filters = parseMemberFilters(req.query);
  const where = buildMemberWhere(filters); // isLead:false po defaultu (izvoz članova, ne leadova)
  // Bez eksplicitnog sorta izvoz ostaje kronološki (najnoviji prvi), kao i dosad.
  const orderBy = filters.sort ? buildMemberOrderBy(filters.sort) : [{ createdAt: 'desc' as const }];

  const members = await prisma.member.findMany({
    where,
    include: {
      user: { select: { firstName: true, lastName: true, email: true } },
      company: true,
      payments: { select: { amount: true, status: true, paidAt: true }, orderBy: { paidAt: 'desc' } },
      memberNotes: { select: { id: true } },
      emailLogs: { select: { id: true } },
      // Najnovija Safe Shop certifikacija (izvor statusa + roka valjanosti)
      certifications: { select: { status: true, certifiedAt: true, expiresAt: true }, orderBy: { createdAt: 'desc' }, take: 1 },
    },
    orderBy,
  });

  const typeLabels: Record<string, string> = { WEB_TRADER: 'Web trgovac', SERVICE_PROVIDER: 'Nuditelj usluga', PHYSICAL: 'Fizički član' };
  const tierLabels: Record<string, string> = { FREE: 'Besplatno', STANDARD: 'Standard', PREMIUM: 'Premium' };
  const statusLabels: Record<string, string> = { ACTIVE: 'Aktivan', PENDING: 'Izbrisani', EXPIRED: 'Istekao', SUSPENDED: 'Pauziran' };
  const safeShopBrandingLabels: Record<string, string> = {
    'NEMAJU NISTA': 'Nemaju ništa',
    'IMAJU LOGO': 'Logo',
    'IMAJU WIDGET': 'Widget',
    'IMAJU LOGO I WIDGET': 'Logo i widget',
    'TRUSTED SHOP LOGO': 'Trusted Shop logo',
  };
  const certStatusLabels: Record<string, string> = {
    PENDING: 'Na čekanju', APPROVED: 'Odobreno', REJECTED: 'Odbijeno', EXPIRED: 'Isteklo',
  };
  const now = new Date();

  function fmtDate(d: Date | string | null) {
    if (!d) return '';
    return new Date(d).toLocaleDateString('hr-HR');
  }

  const rows = members.map((m) => {
    const completedPayments = m.payments.filter((p) => p.status === 'COMPLETED');
    const totalPaid = completedPayments.reduce((sum, p) => sum + Number(p.amount), 0);
    const lastPayment = completedPayments[0]?.paidAt;

    // Aktivna certifikacija: iz najnovije SafeShopCertification (APPROVED i nije istekla).
    // Ako član nema nijednu certifikaciju, padni na ručnu zastavicu hasCertificate.
    const latestCert = m.certifications[0];
    const certActive = latestCert
      ? latestCert.status === 'APPROVED' && (!latestCert.expiresAt || latestCert.expiresAt > now)
      : m.hasCertificate;
    const certStatusText = latestCert
      ? certStatusLabels[latestCert.status] ?? latestCert.status
      : (m.hasCertificate ? 'Odobreno (ručno)' : '—');

    return {
      'Članski broj': m.memberNumber ?? '',
      'Ime': m.user.firstName ?? '',
      'Prezime': m.user.lastName ?? '',
      'Email': m.user.email ?? '',
      'Firma': m.company.name ?? '',
      'OIB': m.company.oib ?? '',
      'Adresa': m.company.address ?? '',
      'Grad': m.company.city ?? '',
      'Poštanski broj': m.company.zip ?? '',
      'Država': m.company.country ?? '',
      'Web': m.company.website ?? '',
      'Telefon': m.company.phone ?? '',
      'Tip članstva': typeLabels[m.memberType] || m.memberType,
      'Razina': tierLabels[m.memberTier] || m.memberTier,
      'Status': statusLabels[m.status] || m.status,
      'Safe Shop certifikat': certActive ? 'DA' : 'NE',
      'Safe Shop status': certStatusText,
      'Certifikat vrijedi do': fmtDate(latestCert?.expiresAt ?? null),
      'Safe Shop branding': m.safeShopStatus ? (safeShopBrandingLabels[m.safeShopStatus] ?? m.safeShopStatus) : '',
      'Datum učlanjenja': fmtDate(m.joinedAt),
      'Datum isteka': fmtDate(m.expiresAt),
      'Ukupno plaćeno (EUR)': Number(totalPaid.toFixed(2)),
      'Broj plaćanja': completedPayments.length,
      'Zadnje plaćanje': fmtDate(lastPayment),
      'Broj emailova': m.emailLogs.length,
      'Broj bilješki': m.memberNotes.length,
    };
  });

  const ws = XLSX.utils.json_to_sheet(rows);
  ws['!cols'] = [
    { wch: 12 }, { wch: 16 }, { wch: 16 }, { wch: 30 },
    { wch: 26 }, { wch: 14 }, { wch: 26 }, { wch: 18 }, { wch: 14 }, { wch: 12 }, { wch: 28 }, { wch: 16 },
    { wch: 16 }, { wch: 12 }, { wch: 12 },
    { wch: 18 }, { wch: 16 }, { wch: 16 }, { wch: 18 },
    { wch: 16 }, { wch: 14 },
    { wch: 18 }, { wch: 12 }, { wch: 16 },
    { wch: 14 }, { wch: 14 },
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, '\u010Clanovi');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="clanovi-${new Date().toISOString().slice(0, 10)}.xlsx"`);
  res.send(buf);
});

// GET /members/:id
router.get('/members/:id', validateParams(idParamSchema), async (req, res) => {
  const member = await prisma.member.findUnique({
    where: { id: req.params.id as string },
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
      payments: { orderBy: { createdAt: 'desc' }, take: 10 },
    },
  });

  if (!member) {
    errorResponse(res, 'NOT_FOUND', 'Član nije pronađen', 404);
    return;
  }

  // Ostala članstva istog korisnika (više webshopova) — za navigaciju na profilu
  const otherMemberships = await prisma.member.findMany({
    where: { userId: member.userId, id: { not: member.id } },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      memberType: true,
      memberTier: true,
      status: true,
      website: true,
      company: { select: { name: true, website: true } },
    },
  });

  successResponse(res, { ...member, otherMemberships });
});

// POST /members/:id/impersonate — OWNER se prijavljuje na portal kao član (testni način).
// Vraća kratkotrajni access token (2h) s oznakom imp:true — NE stvara refresh token,
// ne dira lastLoginAt niti bilježi posjete (imp zahtjevi preskaču recordMemberVisit).
router.post('/members/:id/impersonate', requireRole('OWNER'), validateParams(idParamSchema), async (req: AuthRequest, res) => {
  const member = await prisma.member.findUnique({
    where: { id: req.params.id as string },
    include: { user: { select: { id: true, email: true, firstName: true, lastName: true, role: true, isActive: true } } },
  });
  if (!member) {
    errorResponse(res, 'NOT_FOUND', 'Član nije pronađen', 404);
    return;
  }
  if (member.user.role !== 'MEMBER') {
    errorResponse(res, 'FORBIDDEN', 'Prijava je moguća samo kao član', 403);
    return;
  }
  if (!member.user.isActive) {
    errorResponse(res, 'FORBIDDEN', 'Korisnički račun člana je deaktiviran', 403);
    return;
  }
  const accessToken = jwt.sign(
    { userId: member.user.id, email: member.user.email, role: member.user.role, imp: true },
    env.JWT_SECRET,
    { expiresIn: '2h' },
  );
  successResponse(res, {
    accessToken,
    user: {
      id: member.user.id,
      email: member.user.email,
      firstName: member.user.firstName,
      lastName: member.user.lastName,
      role: member.user.role,
    },
    memberId: member.id,
  });
});

// PATCH /members/:id/lead-note — uredi napomenu leada (samo za lead zapise)
router.patch('/members/:id/lead-note', requireRole('OWNER'), validateParams(idParamSchema), async (req: AuthRequest, res) => {
  const member = await prisma.member.findUnique({
    where: { id: req.params.id as string },
    select: { id: true, isLead: true },
  });
  if (!member || !member.isLead) {
    errorResponse(res, 'NOT_FOUND', 'Lead nije pronađen', 404);
    return;
  }
  const leadNote = typeof req.body.leadNote === 'string' ? req.body.leadNote.trim() || null : null;
  const updated = await prisma.member.update({ where: { id: member.id }, data: { leadNote } });
  successResponse(res, { leadNote: updated.leadNote });
});

// POST /members/automations — skupno uključi/isključi automatizacije za više članova odjednom
// Body: { ids: string[], paused: boolean }. Koristi multi-select na listi članova.
// (Literalna putanja — ne kolidira s /members/:id/* rutama.)
router.post('/members/automations', async (req: AuthRequest, res) => {
  const ids = Array.isArray(req.body?.ids)
    ? (req.body.ids as unknown[]).filter((x): x is string => typeof x === 'string')
    : [];
  const paused = req.body?.paused === true;
  if (ids.length === 0) {
    errorResponse(res, 'VALIDATION_ERROR', 'Odaberite barem jednog člana', 400);
    return;
  }
  const result = await prisma.member.updateMany({
    where: { id: { in: ids } },
    data: { automationsPaused: paused },
  });
  successResponse(res, { count: result.count, paused });
});

// PATCH /members/:id/automations — uključi/isključi automatizacije za jednog člana
// Body: { paused: boolean }
router.patch('/members/:id/automations', validateParams(idParamSchema), async (req: AuthRequest, res) => {
  const paused = req.body?.paused === true;
  const existing = await prisma.member.findUnique({
    where: { id: req.params.id as string },
    select: { id: true },
  });
  if (!existing) {
    errorResponse(res, 'NOT_FOUND', 'Član nije pronađen', 404);
    return;
  }
  const updated = await prisma.member.update({
    where: { id: existing.id },
    data: { automationsPaused: paused },
    select: { automationsPaused: true },
  });
  successResponse(res, { automationsPaused: updated.automationsPaused });
});

// PATCH /members/:id/webshops — dodatni webshopovi ISTOG člana (bez zasebnog članstva).
// Body { extraWebshops: string[] } zamjenjuje cijelu listu; normalizira/deduplicira i izbacuje glavni.
router.patch('/members/:id/webshops', requireRole('OWNER'), validateParams(idParamSchema), async (req: AuthRequest, res) => {
  const member = await prisma.member.findUnique({
    where: { id: req.params.id as string },
    select: { id: true, website: true, company: { select: { website: true } } },
  });
  if (!member) {
    errorResponse(res, 'NOT_FOUND', 'Član nije pronađen', 404);
    return;
  }
  const raw = req.body?.extraWebshops;
  if (!Array.isArray(raw) || raw.some((v) => typeof v !== 'string')) {
    errorResponse(res, 'VALIDATION', 'Lista webshopova nije ispravna', 400);
    return;
  }
  const norm = (u: string) => u.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '');
  const main = member.website || member.company?.website || '';
  const list: string[] = [];
  for (const v of raw as string[]) {
    const t = v.trim();
    if (!t) continue;
    if (main && norm(t) === norm(main)) continue; // glavni webshop se ne duplira u listi
    if (list.some((x) => norm(x) === norm(t))) continue;
    list.push(t);
  }
  const updated = await prisma.member.update({ where: { id: member.id }, data: { extraWebshops: list } });
  successResponse(res, { extraWebshops: updated.extraWebshops });
});

// GET /members/:id/benefits — benefiti člana ({ available, claimed }) za admin prikaz na profilu
router.get('/members/:id/benefits', validateParams(idParamSchema), async (req, res) => {
  const perks = await getMemberPerksById(req.params.id as string);
  if (!perks) {
    errorResponse(res, 'NOT_FOUND', 'Član nije pronađen', 404);
    return;
  }
  successResponse(res, perks);
});

// PATCH /members/:id/benefits/:benefitId — admin postavlja broj iskorištenja benefita s kvotom
// (npr. PR objave 2/3); clamp na [0, quota]
router.patch('/members/:id/benefits/:benefitId', validateParams(idParamSchema), async (req, res) => {
  const usedCount = Number((req.body as { usedCount?: unknown })?.usedCount);
  if (!Number.isFinite(usedCount) || usedCount < 0) {
    errorResponse(res, 'VALIDATION_ERROR', 'usedCount mora biti broj veći ili jednak 0', 400);
    return;
  }
  const result = await setMemberBenefitUsage(req.params.id as string, req.params.benefitId as string, usedCount);
  if (!result) {
    errorResponse(res, 'NOT_FOUND', 'Član ili benefit nije pronađen', 404);
    return;
  }
  successResponse(res, result);
});

// GET /members/:id/ticket-quota — kvota ulaznica člana za aktivnu konferenciju
// (efektivna kvota + iskorištenost + eventualni per-member override)
router.get('/members/:id/ticket-quota', validateParams(idParamSchema), async (req, res) => {
  const member = await prisma.member.findUnique({ where: { id: req.params.id as string } });
  if (!member) {
    errorResponse(res, 'NOT_FOUND', 'Član nije pronađen', 404);
    return;
  }
  const conference = await getActiveConference();
  const quota = conference ? getTicketQuota(conference, member) : null;
  const usage = conference ? await getTicketUsage(conference.id, member.id) : null;
  successResponse(res, { override: member.ticketQuotaOverride, quota, usage });
});

// PATCH /members/:id/ticket-quota — admin postavlja per-member override kvote
// Body: { override: { STANDARD?: number, VIP?: number } | null } — null/prazan objekt briše override
const ticketQuotaOverrideSchema = z.object({
  override: z
    .object({
      STANDARD: z.number().int().min(0).max(999).optional(),
      VIP: z.number().int().min(0).max(999).optional(),
    })
    .strict()
    .nullable(),
});

router.patch('/members/:id/ticket-quota', validateParams(idParamSchema), async (req, res) => {
  const parsed = ticketQuotaOverrideSchema.safeParse(req.body);
  if (!parsed.success) {
    errorResponse(res, 'VALIDATION_ERROR', 'Neispravna kvota — dozvoljeni su cijeli brojevi od 0 do 999 za STANDARD i VIP', 400);
    return;
  }
  const existing = await prisma.member.findUnique({ where: { id: req.params.id as string } });
  if (!existing) {
    errorResponse(res, 'NOT_FOUND', 'Član nije pronađen', 404);
    return;
  }
  const override = parsed.data.override && Object.keys(parsed.data.override).length > 0 ? parsed.data.override : null;
  const member = await prisma.member.update({
    where: { id: existing.id },
    data: { ticketQuotaOverride: override ?? Prisma.DbNull },
  });
  const conference = await getActiveConference();
  const quota = conference ? getTicketQuota(conference, member) : null;
  successResponse(res, { override, quota });
});

// GET /members/:id/safeshop-analysis — latest Safe Shop certification analysis (or null)
router.get('/members/:id/safeshop-analysis', validateParams(idParamSchema), async (req, res) => {
  const analysis = await getLatestSafeShopAnalysis(req.params.id as string);
  successResponse(res, analysis);
});

// GET /members/:id/safeshop-analysis/quota — godišnji limit (used/remaining/limit)
router.get('/members/:id/safeshop-analysis/quota', validateParams(idParamSchema), async (req, res) => {
  successResponse(res, await getSafeShopAnalysisQuota(req.params.id as string));
});

// POST /members/:id/safeshop-analysis — run a fresh Safe Shop certification analysis (synchronous)
router.post('/members/:id/safeshop-analysis', validateParams(idParamSchema), async (req, res) => {
  const result = await requestSafeShopAnalysis(req.params.id as string);

  // Uspjeh je SafeShopAnalysis zapis (ima `id`); sentineli greške nemaju `id`.
  if (!('id' in result)) {
    switch (result.error) {
      case 'NO_WEBSITE':
        errorResponse(res, 'BAD_REQUEST', 'Član nema upisanu web adresu', 400);
        return;
      case 'IN_PROGRESS':
        errorResponse(res, 'CONFLICT', 'Analiza je već u tijeku', 409);
        return;
      case 'LIMIT_REACHED':
        errorResponse(res, 'LIMIT_REACHED', 'Iskorišten godišnji limit od 2 Safe Shop analize', 429);
        return;
      case 'ANALYSIS_FAILED':
        errorResponse(res, 'ANALYSIS_FAILED', 'Analiza nije uspjela, pokušajte ponovno kasnije', 502);
        return;
      case 'CONTENT_UNAVAILABLE':
        errorResponse(
          res,
          'CONTENT_UNAVAILABLE',
          'Sadržaj webshopa trenutno nije moguće dohvatiti (moguće blokiranje automatiziranog pristupa). Analiza nije spremljena i ne troši godišnji limit — pokušajte kasnije.',
          503,
        );
        return;
      default:
        errorResponse(res, 'NOT_FOUND', 'Član nije pronađen', 404);
        return;
    }
  }

  successResponse(res, result);
});

// PATCH /safeshop-analysis/:id — admin uređivanje analize (komentar, kriteriji, note, ✓/✗)
router.patch('/safeshop-analysis/:id', validateParams(idParamSchema), async (req, res) => {
  const updated = await updateSafeShopAnalysis(req.params.id as string, {
    summary: req.body?.summary,
    analyst: req.body?.analyst,
    checkpoints: req.body?.checkpoints,
  });
  if (!updated) {
    errorResponse(res, 'NOT_FOUND', 'Analiza nije pronađena', 404);
    return;
  }
  successResponse(res, updated);
});

// POST /members/:id/send-invite — Create/refresh member portal access and email a set-password link (OWNER)
router.post('/members/:id/send-invite', requireRole('OWNER'), validateParams(idParamSchema), async (req: AuthRequest, res) => {
  const member = await prisma.member.findUnique({
    where: { id: req.params.id as string },
    include: { user: true, secondaryContact: true },
  });

  if (!member) {
    errorResponse(res, 'NOT_FOUND', 'Član nije pronađen', 404);
    return;
  }

  const user = member.user;

  if (user.role !== 'MEMBER') {
    errorResponse(res, 'FORBIDDEN', 'Kontakt je vezan uz administratorski račun — pristup portalu se ne šalje', 403);
    return;
  }

  // Optional target: 'all' (default — glavni + druga kontakt osoba), 'primary' (samo glavni), 'secondary' (samo druga)
  const target = ['all', 'primary', 'secondary'].includes(req.body?.target) ? req.body.target : 'all';
  const sendToPrimary = target === 'all' || target === 'primary';
  const sendToSecondary = target === 'all' || target === 'secondary';

  const secondaryEmailRaw = member.secondaryContact?.email?.trim();
  if (target === 'secondary' && !secondaryEmailRaw) {
    errorResponse(res, 'VALIDATION_ERROR', 'Druga kontakt osoba nema email adresu', 400);
    return;
  }

  // Ensure the login is enabled
  if (!user.isActive) {
    await prisma.user.update({ where: { id: user.id }, data: { isActive: true } });
  }

  const baseUrl = process.env.MEMBER_APP_URL ?? 'https://members.ecommerce.hr';

  // Create a set-password token (reuses the reset_ mechanism used by /api/auth/reset-password), 7-day TTL.
  // Reset tokens are single-use, so each recipient gets their own link.
  const createInviteLink = async () => {
    const token = crypto.randomUUID();
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 7);
    await prisma.refreshToken.create({
      data: { token: `reset_${token}`, userId: user.id, expiresAt },
    });
    return `${baseUrl}/reset-password?token=${token}`;
  };

  const buildHtml = (firstName: string | null, link: string, loginNote: string) => `<!DOCTYPE html><html lang="hr"><body style="font-family:Helvetica,Arial,sans-serif;color:#1f2937;line-height:1.6;">
    <p>Poštovani${firstName ? ` ${firstName}` : ''},</p>
    <p>Otvorili smo vam pristup članskom portalu Udruge eCommerce Hrvatska, na kojem možete pokrenuti automatsku analizu svog webshopa ili web stranice, a možete i vidjeti podatke o svom članstvu, povijest komunikacije s udrugom, važne obavijesti i ponude.</p>
    <p>Kliknite na gumb ispod da postavite svoju lozinku i prijavite se:</p>
    <p style="margin:24px 0;">
      <a href="${link}" style="background:#1B365D;color:#fff;text-decoration:none;padding:12px 24px;border-radius:8px;font-weight:600;display:inline-block;">Postavi lozinku</a>
    </p>
    <p style="font-size:13px;color:#6b7280;">Ako gumb ne radi, kopirajte ovaj link u preglednik:<br>${link}</p>
    <p style="font-size:13px;color:#6b7280;">Link vrijedi 7 dana. Prijava: <a href="${baseUrl}/">${baseUrl.replace(/^https?:\/\//, '')}</a>${loginNote}</p>
    <p>Srdačan pozdrav,<br>Udruga eCommerce Hrvatska</p>
  </body></html>`;

  let primarySent: string | null = null;
  if (sendToPrimary) {
    try {
      const link = await createInviteLink();
      await sendEmail(user.email, 'Pristup članskom portalu — eCommerce Hrvatska', buildHtml(user.firstName, link, ''), {
        templateName: 'member-invite',
        memberId: member.id,
      });
      primarySent = user.email;
    } catch {
      errorResponse(res, 'EMAIL_FAILED', 'Slanje emaila nije uspjelo', 500);
      return;
    }
  }

  // Invite the secondary contact (if one exists with a distinct email) — they share the member's account
  const secondaryEmail = secondaryEmailRaw;
  let secondarySent: string | null = null;
  if (sendToSecondary && secondaryEmail && secondaryEmail.toLowerCase() !== user.email.toLowerCase()) {
    try {
      const link = await createInviteLink();
      const loginNote = `<br>Za prijavu koristite email adresu: <strong>${user.email}</strong>`;
      await sendEmail(
        secondaryEmail,
        'Pristup članskom portalu — eCommerce Hrvatska',
        buildHtml(member.secondaryContact?.firstName ?? null, link, loginNote),
        { templateName: 'member-invite', memberId: member.id }
      );
      secondarySent = secondaryEmail;
    } catch {
      // Ako je i primarni otišao, ne rušimo zahtjev; ako je target bio samo secondary, javi grešku
      if (target === 'secondary') {
        errorResponse(res, 'EMAIL_FAILED', 'Slanje emaila nije uspjelo', 500);
        return;
      }
    }
  }

  // Audit trag — vidi se je li/kada je invite (postavi-lozinku link) poslan i kome.
  const recipients = [primarySent, secondarySent].filter(Boolean).join(' i ');
  if (recipients) {
    try {
      await prisma.memberNote.create({
        data: {
          memberId: member.id,
          authorId: req.user!.userId,
          content: `✉️ Poslan pristupni link (postavi lozinku) na ${recipients}.`,
        },
      });
    } catch {
      // audit ne smije srušiti glavnu operaciju
    }
  }

  successResponse(res, { message: 'Pristupni podaci poslani', email: primarySent, secondaryEmail: secondarySent });
});

// POST /members/:id/set-password — Admin ručno postavlja lozinku članskog portala (OWNER)
router.post('/members/:id/set-password', requireRole('OWNER'), validateParams(idParamSchema), async (req: AuthRequest, res) => {
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (password.length < 6) {
    errorResponse(res, 'VALIDATION_ERROR', 'Lozinka mora imati najmanje 6 znakova', 400);
    return;
  }

  const member = await prisma.member.findUnique({
    where: { id: req.params.id as string },
    include: { user: true },
  });
  if (!member) {
    errorResponse(res, 'NOT_FOUND', 'Član nije pronađen', 404);
    return;
  }
  if (member.user.role !== 'MEMBER') {
    errorResponse(res, 'FORBIDDEN', 'Kontakt je vezan uz administratorski račun — lozinka se ovdje ne mijenja', 403);
    return;
  }

  const passwordHash = await hashPassword(password);
  await prisma.user.update({
    where: { id: member.userId },
    data: { passwordHash, isActive: true },
  });
  // Poništi postojeće sesije i stare reset linkove (isti tretman kao /api/auth/reset-password)
  await prisma.refreshToken.deleteMany({ where: { userId: member.userId } });

  // Audit trag — bez ovoga se ne vidi je li/kada je lozinka uopće postavljena
  // (User.updatedAt se prepisuje svakim idućim upisom pa nema pouzdanog traga za debug).
  // Obični MemberNote → vidljiv u "Bilješke" na profilu, BEZ staff-notifikacije (ta ide samo kroz notes rutu).
  try {
    await prisma.memberNote.create({
      data: {
        memberId: member.id,
        authorId: req.user!.userId,
        content: `🔑 Lozinka za članski portal ručno postavljena (za ${member.user.email}).`,
      },
    });
  } catch {
    // audit ne smije srušiti glavnu operaciju
  }

  successResponse(res, { message: 'Lozinka postavljena', email: member.user.email });
});

// PATCH /members/:id/status — Change member status (activate, suspend, expire)
router.patch('/members/:id/status', validateParams(idParamSchema), async (req: AuthRequest, res) => {
  const { status } = req.body as { status: string };
  const validStatuses = ['ACTIVE', 'PENDING', 'SUSPENDED', 'EXPIRED'];
  if (!validStatuses.includes(status)) {
    errorResponse(res, 'VALIDATION_ERROR', `Status mora biti jedan od: ${validStatuses.join(', ')}`, 400);
    return;
  }

  try {
    // Zapamti prethodni status PRIJE promjene — reaktivacija isteklog člana (EXPIRED→ACTIVE)
    // je produženje, pa welcome email treba ići kao zahvala na produženju (ne dobrodošlica).
    const prev = await prisma.member.findUnique({ where: { id: req.params.id as string }, select: { status: true } });
    const member = await updateMember(req.params.id as string, { status: status as 'ACTIVE' | 'PENDING' | 'SUSPENDED' | 'EXPIRED' });

    // Aktivacija članstva mora otključati i login: status→ACTIVE ne dira User.isActive,
    // pa bi obnovljen član inače ostao zaključan s "račun nije aktivan" (isti izvor buga kao reset lozinke).
    if (status === 'ACTIVE') {
      await prisma.user.update({ where: { id: member.userId }, data: { isActive: true } });
    }

    // Notify the member
    await createNotification({
      userId: member.userId,
      type: status === 'ACTIVE' ? 'INFO' : 'WARNING',
      title: status === 'ACTIVE' ? 'Članstvo aktivirano' : status === 'SUSPENDED' ? 'Članstvo suspendirano' : 'Promjena statusa članstva',
      message: status === 'ACTIVE'
        ? 'Vaše članstvo u eCommerce Hrvatska je aktivirano.'
        : status === 'SUSPENDED'
          ? 'Vaše članstvo je privremeno suspendirano. Kontaktirajte nas za više informacija.'
          : `Status vašeg članstva je promijenjen u: ${status}`,
    });

    // Emit event
    const eventMap: Record<string, string> = {
      ACTIVE: 'member.activated',
      SUSPENDED: 'member.suspended',
      EXPIRED: 'member.expired',
    };
    if (eventMap[status]) {
      // isRenewal → welcome automatizacija šalje zahvalu na produženju umjesto dobrodošlice
      const isRenewal = status === 'ACTIVE' && prev?.status === 'EXPIRED';
      await emitEvent(eventMap[status], { memberId: member.id, userId: member.userId, isRenewal });
    }

    successResponse(res, member);
  } catch {
    errorResponse(res, 'NOT_FOUND', 'Član nije pronađen', 404);
  }
});

// PATCH /members/:id/tier — Change member tier (optionally charge difference)
router.patch('/members/:id/tier', validateParams(idParamSchema), async (req: AuthRequest, res) => {
  const { tier, charge } = req.body as { tier: string; charge?: boolean };
  const validTiers = ['FREE', 'STANDARD', 'PREMIUM'];
  if (!validTiers.includes(tier)) {
    errorResponse(res, 'VALIDATION_ERROR', `Tier must be one of: ${validTiers.join(', ')}`, 400);
    return;
  }

  try {
    const { member, charged } = await updateMemberTier(req.params.id as string, tier as MemberTier, { charge });
    successResponse(res, { ...member, charged });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Član nije pronađen';
    const status = message.includes('nije dostupna') ? 400 : 404;
    errorResponse(res, status === 400 ? 'VALIDATION_ERROR' : 'NOT_FOUND', message, status);
  }
});

// PATCH /members/:id/certificates — Update certificate/academy/safeshop fields
router.patch('/members/:id/certificates', validateParams(idParamSchema), async (req: AuthRequest, res) => {
  const { hasCertificate, hasAcademy, safeShopStatus, safeShopEmail, safeShopPassword, magazinDobrePrice, promoKonferencija, promoMeetup, promoMagazin, promoWeb, promoOstalo } = req.body as {
    hasCertificate?: boolean;
    hasAcademy?: boolean;
    safeShopStatus?: string | null;
    safeShopEmail?: string | null;
    safeShopPassword?: string | null;
    magazinDobrePrice?: boolean;
    promoKonferencija?: boolean;
    promoMeetup?: boolean;
    promoMagazin?: boolean;
    promoWeb?: boolean;
    promoOstalo?: string | null;
  };

  try {
    const member = await updateMember(req.params.id as string, {
      ...(hasCertificate !== undefined && { hasCertificate }),
      ...(hasAcademy !== undefined && { hasAcademy }),
      ...(safeShopStatus !== undefined && { safeShopStatus }),
      ...(safeShopEmail !== undefined && { safeShopEmail: safeShopEmail || null }),
      ...(safeShopPassword !== undefined && { safeShopPassword: safeShopPassword || null }),
      ...(magazinDobrePrice !== undefined && { magazinDobrePrice }),
      ...(promoKonferencija !== undefined && { promoKonferencija }),
      ...(promoMeetup !== undefined && { promoMeetup }),
      ...(promoMagazin !== undefined && { promoMagazin }),
      ...(promoWeb !== undefined && { promoWeb }),
      ...(promoOstalo !== undefined && { promoOstalo }),
    });
    successResponse(res, member);
  } catch {
    errorResponse(res, 'NOT_FOUND', 'Član nije pronađen', 404);
  }
});

// PATCH /members/:id/profile — Admin edit of member profile (user, company, memberType)
router.patch('/members/:id/profile', validateParams(idParamSchema), async (req: AuthRequest, res) => {
  try {
    const {
      firstName, lastName, email, companyName, oib, address, city, postalCode, phone, website, memberWebsite, companyWebsite, memberType, joinedAt, expiresAt,
      // Osobni podaci kontakt osobe (član kao fizička osoba)
      dateOfBirth, personalOib, personalAddress, personalZip, personalCity, personalCountry, personalPhone, personalNote,
      // Druga kontakt osoba (objekt = upsert, null = ukloni, undefined = ne diraj)
      secondaryContact,
    } = req.body;
    const member = await adminUpdateMemberProfile(req.params.id as string, {
      firstName, lastName, email, companyName, oib, address, city, postalCode, phone, website, memberWebsite, companyWebsite, memberType,
      dateOfBirth, personalOib, personalAddress, personalZip, personalCity, personalCountry, personalPhone, personalNote,
      secondaryContact,
      ...(joinedAt && { joinedAt: new Date(joinedAt) }),
      ...(expiresAt && { expiresAt: new Date(expiresAt) }),
    });
    if (!member) {
      errorResponse(res, 'NOT_FOUND', 'Član nije pronađen', 404);
      return;
    }
    successResponse(res, member);
  } catch (err) {
    const raw = err instanceof Error ? err.message : 'Greška pri ažuriranju profila';
    const message =
      raw === 'STAFF_EMAIL_LOCKED' ? 'Kontakt je vezan uz administratorski račun — email se ne može mijenjati'
      : raw === 'EMAIL_TAKEN' ? 'Taj email već koristi drugi korisnik'
      : raw;
    errorResponse(res, 'ERROR', message, 400);
  }
});

// POST /members/:id/renew — Renew membership for 1 year (OWNER only)
router.post('/members/:id/renew', requireRole('OWNER'), validateParams(idParamSchema), async (req: AuthRequest, res) => {
  const { amount, note } = req.body as { amount?: number; note?: string };

  try {
    const { member, newExpiresAt, amount: paidAmount } = await renewMembership(req.params.id as string, { amount, note });

    const formattedDate = newExpiresAt.toLocaleDateString('hr-HR');

    // Notify member
    await createNotification({
      userId: member.userId,
      type: 'INFO',
      title: 'Članstvo produženo',
      message: `Vaše članstvo je produženo do ${formattedDate}.`,
    });

    // Send renewal confirmation email
    const memberWithUser = member as typeof member & { user: { email: string; firstName: string } };
    const benefits = getMembershipBenefits(
      member.memberType as MemberType,
      member.memberTier as MemberTier,
    );
    const email = buildRenewalConfirmationEmail(
      { user: { firstName: memberWithUser.user.firstName } },
      paidAmount,
      newExpiresAt,
      benefits,
    );
    await sendEmail(memberWithUser.user.email, email.subject, email.html, { memberId: member.id, templateName: 'renewal_confirmation' });

    // Emit event
    await emitEvent('member.renewed', {
      memberId: member.id,
      userId: member.userId,
      newExpiresAt: newExpiresAt.toISOString(),
    });

    successResponse(res, member);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Član nije pronađen';
    const status = message.includes('Besplatni') ? 400 : 404;
    errorResponse(res, status === 400 ? 'VALIDATION_ERROR' : 'NOT_FOUND', message, status);
  }
});

// DELETE /members/:id — Permanently delete member (OWNER only)
router.delete('/members/:id', requireRole('OWNER'), validateParams(idParamSchema), async (req: AuthRequest, res) => {
  try {
    await deleteMember(req.params.id as string);
    successResponse(res, { message: 'Član obrisan' });
  } catch {
    errorResponse(res, 'NOT_FOUND', 'Član nije pronađen', 404);
  }
});

// POST /members/:id/reminder — Send tier-aware renewal reminder
router.post('/members/:id/reminder', validateParams(idParamSchema), async (req: AuthRequest, res) => {
  const member = await prisma.member.findUnique({
    where: { id: req.params.id as string },
    include: { user: { select: { id: true, email: true, firstName: true } }, company: true },
  });

  if (!member) {
    errorResponse(res, 'NOT_FOUND', 'Član nije pronađen', 404);
    return;
  }

  // Cooldown check
  const templateName = member.memberTier === 'FREE' ? 'free_upgrade' : 'renewal_reminder';
  const lastSent = await checkEmailCooldown(member.id, templateName);
  if (lastSent) {
    const daysAgo = Math.floor((Date.now() - lastSent.getTime()) / (1000 * 60 * 60 * 24));
    errorResponse(res, 'COOLDOWN', `Podsjetnik je već poslan prije ${daysAgo} ${daysAgo === 1 ? 'dan' : 'dana'}. Pričekajte 7 dana između slanja.`, 429);
    return;
  }

  const memberType = member.memberType as MemberType;
  const memberTier = member.memberTier as MemberTier;

  // Create in-app notification
  await createNotification({
    userId: member.user.id,
    type: 'REMINDER',
    title: memberTier === 'FREE' ? 'Nadogradite članstvo' : 'Podsjetnik za obnovu članstva',
    message: memberTier === 'FREE'
      ? `Poštovani ${member.user.firstName}, nadogradite svoje besplatno članstvo kako biste dobili pristup svim pogodnostima.`
      : `Poštovani ${member.user.firstName}, vaše članstvo ističe${member.expiresAt ? ' ' + new Date(member.expiresAt).toLocaleDateString('hr-HR') : ''}. Molimo obnovite članstvo kako biste zadržali sve pogodnosti.`,
    actionUrl: '/membership/renew',
  });

  // Build tier-aware email
  if (memberTier === 'FREE') {
    // FREE → no renewal, offer upgrade to Standard/Premium
    const standardPrice = getMembershipPrice(memberType, 'STANDARD') ?? 0;
    const standardBenefits = getMembershipBenefits(memberType, 'STANDARD');
    const premiumPrice = getMembershipPrice(memberType, 'PREMIUM');
    const premiumBenefits = isTierAvailable(memberType, 'PREMIUM')
      ? getMembershipBenefits(memberType, 'PREMIUM')
      : undefined;
    const email = buildFreeUpgradeEmail(
      { user: { firstName: member.user.firstName } },
      standardPrice,
      standardBenefits,
      premiumPrice,
      premiumBenefits,
      member.id,
    );
    await sendEmail(member.user.email, email.subject, email.html, { memberId: member.id, templateName: 'free_upgrade' });
  } else {
    // STANDARD or PREMIUM → renewal reminder with price
    const tierPrice = getMembershipPrice(memberType, memberTier) ?? 0;
    const expiresFormatted = member.expiresAt
      ? new Date(member.expiresAt).toLocaleDateString('hr-HR')
      : 'uskoro';
    const fmtPrice = new Intl.NumberFormat('hr-HR', { style: 'currency', currency: 'EUR' }).format(tierPrice);

    const reminderHtml = `<!DOCTYPE html>
<html><body style="font-family:Arial,sans-serif;color:#333;max-width:600px;margin:0 auto;">
  <div style="background:#1B365D;padding:20px 24px;text-align:center;">
    <img src="https://members.ecommerce.hr/admin/logo.png" alt="eCommerce Hrvatska" style="height:44px;" />
  </div>
  <div style="padding:24px;">
    <p>Poštovani <strong>${member.user.firstName}</strong>,</p>
    <p>Obavještavamo Vas da Vaše članstvo u udruzi eCommerce Hrvatska ističe <strong style="color:#D97706;">${expiresFormatted}</strong>.</p>
    <div style="background:#F0F9FF;border-left:4px solid #1B365D;padding:16px;border-radius:4px;margin:20px 0;">
      <p style="margin:0 0 8px;font-weight:bold;color:#1B365D;">Detalji članarine</p>
      <p style="margin:4px 0;">Članarina: <strong>${fmtPrice}/god</strong></p>
      <p style="margin:4px 0;">Datum isteka: <strong>${expiresFormatted}</strong></p>
    </div>
    <p>Za sva pitanja kontaktirajte nas na <a href="mailto:udruga@ecommerce.hr" style="color:#E8A838;">udruga@ecommerce.hr</a> ili +385 99 2025707.</p>
    <p>Srdačan pozdrav,<br/><strong>Tim eCommerce Hrvatska</strong></p>
  </div>
  <div style="background:#1B365D;padding:20px 24px;text-align:center;">
    <p style="margin:0 0 6px;color:#E8A838;font-size:12px;font-weight:bold;">eCommerce Hrvatska</p>
    <p style="margin:0;color:rgba(255,255,255,0.6);font-size:11px;">Republike Austrije 9, Zagreb · udruga@ecommerce.hr · +385 99 2025707</p>
  </div>
</body></html>`;
    await sendEmail(member.user.email, 'Podsjetnik za obnovu članstva — eCommerce Hrvatska', reminderHtml, { memberId: member.id, templateName: 'renewal_reminder' });
  }

  // Emit event for sequence automation
  await emitEvent('member.renewal_reminder', {
    memberId: member.id,
    userId: member.user.id,
    email: member.user.email,
    firstName: member.user.firstName,
    expiresAt: member.expiresAt,
    memberTier: memberTier,
  });

  successResponse(res, { message: 'Podsjetnik poslan' });
});

// POST /members/:id/notify — Send custom notification
router.post('/members/:id/notify', validateParams(idParamSchema), async (req: AuthRequest, res) => {
  const { title, message, type } = req.body as { title: string; message: string; type?: string };

  if (!title || !message) {
    errorResponse(res, 'VALIDATION_ERROR', 'Title and message are required', 400);
    return;
  }

  const member = await prisma.member.findUnique({
    where: { id: req.params.id as string },
    include: { user: { select: { id: true, email: true, firstName: true } } },
  });

  if (!member) {
    errorResponse(res, 'NOT_FOUND', 'Član nije pronađen', 404);
    return;
  }

  const notification = await createNotification({
    userId: member.user.id,
    type: (type as 'INFO' | 'WARNING' | 'ACTION' | 'REMINDER') || 'INFO',
    title,
    message,
  });

  // Send email
  const bgColor = type === 'WARNING' ? '#FEF3C7' : '#F0F9FF';
  const accentColor = type === 'WARNING' ? '#D97706' : '#1B365D';
  await sendEmail(
    member.user.email,
    `${title} — eCommerce Hrvatska`,
    `<!DOCTYPE html>
    <html><body style="font-family:Arial,sans-serif;color:#333;max-width:600px;margin:0 auto;">
      <div style="background:#1B365D;padding:20px 24px;text-align:center;">
        <img src="https://members.ecommerce.hr/admin/logo.png" alt="eCommerce Hrvatska" style="height:44px;" />
      </div>
      <div style="padding:24px;">
        <div style="background:${bgColor};border-left:4px solid ${accentColor};padding:16px;border-radius:4px;margin-bottom:20px;">
          <strong style="color:${accentColor};">${title}</strong>
        </div>
        <p>Poštovani <strong>${member.user.firstName}</strong>,</p>
        <p>${message}</p>
        <div style="text-align:center;margin:32px 0;">
          <a href="https://members.ecommerce.hr/" style="background:#E8A838;color:#1B365D;padding:14px 32px;text-decoration:none;border-radius:8px;font-weight:bold;display:inline-block;">Otvori članski portal</a>
        </div>
        <p>Srdačan pozdrav,<br/><strong>Tim eCommerce Hrvatska</strong></p>
      </div>
      <div style="background:#1B365D;padding:20px 24px;text-align:center;">
        <p style="margin:0 0 6px;color:#E8A838;font-size:12px;font-weight:bold;">eCommerce Hrvatska</p>
        <p style="margin:0;color:rgba(255,255,255,0.6);font-size:11px;">Republike Austrije 9, Zagreb · udruga@ecommerce.hr · +385 99 2025707</p>
      </div>
    </body></html>`,
    { memberId: member.id, templateName: 'custom_notification' },
  );

  successResponse(res, notification);
});

// GET /members/:id/last-reminder — Get last reminder/offer email info for cooldown UI
router.get('/members/:id/last-reminder', validateParams(idParamSchema), async (req: AuthRequest, res) => {
  const memberId = req.params.id as string;
  const cooldownTemplates = [
    'renewal_reminder', 'renewal_urgent', 'renewal_final',
    'offer_step_1', 'offer_step_2',
  ];

  const lastEmail = await prisma.emailLog.findFirst({
    where: {
      memberId,
      templateName: { in: cooldownTemplates },
    },
    orderBy: { sentAt: 'desc' },
    select: { sentAt: true, templateName: true, subject: true },
  });

  if (!lastEmail) {
    successResponse(res, { lastSent: null, daysAgo: null, cooldownActive: false });
    return;
  }

  const daysAgo = Math.floor((Date.now() - lastEmail.sentAt.getTime()) / (1000 * 60 * 60 * 24));
  successResponse(res, {
    lastSent: lastEmail.sentAt.toISOString(),
    templateName: lastEmail.templateName,
    subject: lastEmail.subject,
    daysAgo,
    cooldownActive: daysAgo < 7,
  });
});

// ─── Member Notes ─────────────────────────────────────────────────────────────

// GET /members/:id/notes — Get all notes for a member
router.get('/members/:id/notes', validateParams(idParamSchema), async (req: AuthRequest, res) => {
  const notes = await prisma.memberNote.findMany({
    where: { memberId: req.params.id as string },
    include: {
      author: {
        select: { id: true, firstName: true, lastName: true },
      },
    },
    orderBy: { createdAt: 'desc' },
  });

  successResponse(res, notes);
});

// POST /members/:id/notes — Add a note to a member
router.post('/members/:id/notes', validateParams(idParamSchema), async (req: AuthRequest, res) => {
  const { content } = req.body as { content: string };
  if (!content?.trim()) {
    errorResponse(res, 'VALIDATION_ERROR', 'Sadržaj bilješke je obavezan', 400);
    return;
  }

  const member = await prisma.member.findUnique({
    where: { id: req.params.id as string },
    select: { id: true, user: { select: { email: true, firstName: true, lastName: true } } },
  });
  if (!member) {
    errorResponse(res, 'NOT_FOUND', 'Član nije pronađen', 404);
    return;
  }

  const note = await prisma.memberNote.create({
    data: {
      memberId: req.params.id as string,
      authorId: req.user!.userId,
      content: content.trim(),
    },
    include: {
      author: {
        select: { id: true, firstName: true, lastName: true },
      },
    },
  });

  // Email na udruga@ecommerce.hr — await (serverless bi fire-and-forget presjekao), greška ne ruši bilješku
  const memberEmail = member.user.email;
  const authorName = `${note.author.firstName} ${note.author.lastName}`.trim();
  await sendEmail(
    'udruga@ecommerce.hr',
    `Dodana bilješka na ${memberEmail}`,
    `<!DOCTYPE html>
<html><body style="font-family:Arial,sans-serif;color:#333;max-width:600px;margin:0 auto;">
  <div style="background:#1B365D;padding:20px 24px;text-align:center;">
    <img src="https://members.ecommerce.hr/admin/logo.png" alt="eCommerce Hrvatska" style="height:44px;" />
  </div>
  <div style="padding:24px;">
    <p><strong>${authorName}</strong> je dodao/la bilješku na profil člana <strong>${member.user.firstName} ${member.user.lastName}</strong> (${memberEmail}):</p>
    <div style="background:#F9FAFB;border-left:4px solid #1B365D;padding:16px;border-radius:4px;margin:20px 0;">
      <p style="margin:0;white-space:pre-wrap;">${content.trim()}</p>
    </div>
    <p style="font-size:13px;color:#6B7280;">
      <a href="https://members.ecommerce.hr/admin/members/${req.params.id}" style="color:#E8A838;">Otvori profil člana</a>
    </p>
  </div>
</body></html>`,
    {},
  ).catch(() => {}); // greška slanja ne smije blokirati kreiranje bilješke

  // Inbox: notify staff about the new note (uključujući autora — u praksi je često jedini admin).
  // MORA biti await: na serverlessu se fire-and-forget posao prekida kad funkcija pošalje odgovor.
  try {
    await notifyStaff({
      type: 'INFO',
      title: 'Nova bilješka za člana',
      message: `${authorName}: bilješka na ${member.user.firstName} ${member.user.lastName} — ${content.trim().slice(0, 120)}`,
      actionUrl: `/members/${req.params.id}`,
    });
  } catch { /* ne ruši kreiranje bilješke */ }

  successResponse(res, note);
});

// NB: dedicated schema — idParamSchema bi stripao :noteId (zod briše nepoznate ključeve) pa bi noteId ostao undefined.
const noteParamsSchema = z.object({ id: z.string().cuid(), noteId: z.string().cuid() });

// PATCH /members/:id/notes/:noteId — Edit a note
router.patch('/members/:id/notes/:noteId', validateParams(noteParamsSchema), async (req: AuthRequest, res) => {
  const { content } = req.body as { content: string };
  if (!content?.trim()) {
    errorResponse(res, 'VALIDATION_ERROR', 'Sadržaj bilješke je obavezan', 400);
    return;
  }

  const noteId = req.params.noteId as string;
  const existing = await prisma.memberNote.findUnique({ where: { id: noteId }, select: { id: true, memberId: true } });
  if (!existing || existing.memberId !== (req.params.id as string)) {
    errorResponse(res, 'NOT_FOUND', 'Bilješka nije pronađena', 404);
    return;
  }

  const note = await prisma.memberNote.update({
    where: { id: noteId },
    data: { content: content.trim() },
    include: {
      author: {
        select: { id: true, firstName: true, lastName: true },
      },
    },
  });

  successResponse(res, note);
});

// DELETE /members/:id/notes/:noteId — Delete a note
router.delete('/members/:id/notes/:noteId', validateParams(noteParamsSchema), async (req: AuthRequest, res) => {
  const noteId = req.params.noteId as string;
  const note = await prisma.memberNote.findUnique({ where: { id: noteId }, select: { id: true } });
  if (!note) {
    errorResponse(res, 'NOT_FOUND', 'Bilješka nije pronađena', 404);
    return;
  }

  await prisma.memberNote.delete({ where: { id: noteId } });
  successResponse(res, { message: 'Bilješka obrisana' });
});

// GET /members/:id/visits — povijest posjeta (prijava/otvaranja portala) člana
// + je li tijekom posjeta pokrenuta analiza weba (isti prozor kao /visits liste)
router.get('/members/:id/visits', validateParams(idParamSchema), async (req: AuthRequest, res) => {
  const memberId = req.params.id as string;
  const visits = await prisma.memberVisit.findMany({
    where: { memberId },
    orderBy: { createdAt: 'desc' },
    select: { id: true, createdAt: true },
  });
  const analyses = await prisma.webshopAnalysis.findMany({
    where: { memberId },
    select: { createdAt: true, overallScore: true },
    orderBy: { createdAt: 'asc' },
  });

  const ascTimes = visits.map((v) => v.createdAt.getTime()).sort((a, b) => a - b);
  const rows = visits.map((v) => {
    const t = v.createdAt.getTime();
    const idx = ascTimes.indexOf(t);
    const nextT = idx >= 0 && idx < ascTimes.length - 1 ? ascTimes[idx + 1] : Infinity;
    const activated = analyses.find((a) => {
      const at = a.createdAt.getTime();
      return at >= t && at < nextT;
    });
    return {
      id: v.id,
      createdAt: v.createdAt,
      activatedAnalysis: !!activated,
      analysisScore: activated?.overallScore ?? null,
    };
  });

  successResponse(res, rows);
});

// ─── Email History ────────────────────────────────────────────────────────────

// GET /members/:id/emails — Get email history for a member
router.get('/members/:id/emails', validateParams(idParamSchema), async (req: AuthRequest, res) => {
  const member = await prisma.member.findUnique({
    where: { id: req.params.id as string },
    select: { user: { select: { email: true } } },
  });

  if (!member) {
    errorResponse(res, 'NOT_FOUND', 'Član nije pronađen', 404);
    return;
  }

  // Get emails by memberId OR by email address (for older logs without memberId)
  const emails = await prisma.emailLog.findMany({
    where: {
      OR: [
        { memberId: req.params.id as string },
        { to: member.user.email },
      ],
    },
    orderBy: { sentAt: 'desc' },
    take: 20,
  });

  successResponse(res, emails);
});

// GET /emails/:id — Single email log (za pregled poslanog emaila iz obavijesti)
router.get('/emails/:id', validateParams(idParamSchema), async (req: AuthRequest, res) => {
  const email = await prisma.emailLog.findUnique({
    where: { id: req.params.id as string },
    include: {
      member: {
        select: {
          id: true,
          user: { select: { firstName: true, lastName: true, email: true } },
          company: { select: { name: true } },
        },
      },
    },
  });
  if (!email) {
    errorResponse(res, 'NOT_FOUND', 'Email nije pronađen', 404);
    return;
  }
  successResponse(res, email);
});

// ─── Offers / Predračuni ──────────────────────────────────────────────────────

import {
  createOffer,
  getOffers,
  getOfferPDF,
  getMemberOffers,
  getMemberLastStep,
} from '../services/offer.service.js';

// POST /members/:id/send-offer — Send structured offer (1st or 2nd notice) with PDF predračun
router.post('/members/:id/send-offer', validateParams(idParamSchema), async (req: AuthRequest, res) => {
  try {
    const memberId = req.params.id as string;
    const lastStep = await getMemberLastStep(memberId);
    const nextStep = lastStep < 2 ? lastStep + 1 : 2;

    const { offer, pdfBuffer } = await createOffer(memberId, nextStep);

    const member = offer.member;
    const memberTier = member.memberTier as MemberTier;
    const memberType = member.memberType as MemberType;
    const expiresFormatted = member.expiresAt
      ? new Date(member.expiresAt).toLocaleDateString('hr-HR')
      : 'uskoro';

    // Create notification
    await createNotification({
      userId: member.user.id,
      type: nextStep === 1 ? 'REMINDER' : 'WARNING',
      title: nextStep === 1 ? 'Podsjetnik za obnovu članstva' : 'Hitno: Obnovite članstvo',
      message: nextStep === 1
        ? `Vaše članstvo ističe ${expiresFormatted}. Predračun br. ${offer.offerNumber} je poslan na Vaš email.`
        : `Još uvijek niste obnovili članstvo koje ističe ${expiresFormatted}. Predračun br. ${offer.offerNumber} poslan.`,
      actionUrl: '/membership/renew',
    });

    // Build email content
    const tierPrice = getMembershipPrice(memberType, memberTier) ?? 0;

    const isFirstNotice = nextStep === 1;
    const subject = isFirstNotice
      ? `Predračun za članarinu — eCommerce Hrvatska (${offer.offerNumber})`
      : `Podsjetnik: Predračun za članarinu — eCommerce Hrvatska (${offer.offerNumber})`;

    const formatCurrency = (n: number) =>
      new Intl.NumberFormat('hr-HR', { style: 'currency', currency: 'EUR' }).format(n);


    const urgencyBlock = !isFirstNotice
      ? `<div style="background:#FEF2F2;border-left:4px solid #DC2626;padding:16px;border-radius:4px;margin:20px 0;">
          <p style="margin:0;font-weight:bold;color:#DC2626;">Još uvijek niste obnovili članstvo!</p>
          <p style="margin:4px 0 0;font-size:13px;color:#991B1B;">Ovo je druga obavijest. Predračun je priložen u ovom emailu.</p>
        </div>`
      : '';

    const html = `<!DOCTYPE html>
<html><body style="font-family:Arial,sans-serif;color:#333;max-width:600px;margin:0 auto;">
  <div style="background:#1B365D;padding:20px 24px;text-align:center;">
    <img src="https://members.ecommerce.hr/admin/logo.png" alt="eCommerce Hrvatska" style="height:44px;" />
  </div>
  <div style="padding:24px;">
    <p>Poštovani <strong>${member.user.firstName}</strong>,</p>
    ${isFirstNotice
      ? `<p>Obavještavamo Vas da Vaše članstvo u udruzi eCommerce Hrvatska ističe <strong style="color:#D97706;">${expiresFormatted}</strong>.</p>`
      : `<p>Ovo je drugi podsjetnik za obnovu Vašeg članstva u udruzi eCommerce Hrvatska.</p>`
    }
    ${urgencyBlock}
    <div style="background:#F0F9FF;border-left:4px solid #1B365D;padding:16px;border-radius:4px;margin:20px 0;">
      <p style="margin:0 0 8px;font-weight:bold;color:#1B365D;">Predračun br. ${offer.offerNumber}</p>
      <p style="margin:4px 0;">Članarina: <strong>${formatCurrency(tierPrice)}/god</strong></p>
      <p style="margin:4px 0;">Datum isteka: <strong>${expiresFormatted}</strong></p>
    </div>
    <p style="font-size:14px;color:#6B7280;">Predračun u PDF formatu je priložen ovom emailu. Možete ga koristiti za plaćanje putem internet bankarstva ili skeniranjem HUB-3 barkoda u predračunu.</p>
    <p>Za sva pitanja kontaktirajte nas na <a href="mailto:udruga@ecommerce.hr" style="color:#E8A838;">udruga@ecommerce.hr</a> ili +385 99 2025707.</p>
    <p>Srdačan pozdrav,<br/><strong>Tim eCommerce Hrvatska</strong></p>
  </div>
  <div style="background:#1B365D;padding:20px 24px;text-align:center;">
    <p style="margin:0 0 6px;color:#E8A838;font-size:12px;font-weight:bold;">eCommerce Hrvatska</p>
    <p style="margin:0;color:rgba(255,255,255,0.6);font-size:11px;">Republike Austrije 9, Zagreb · udruga@ecommerce.hr · +385 99 2025707</p>
  </div>
</body></html>`;

    // Send email with PDF attachment
    const offerTrackingId = crypto.randomUUID();
    await sendEmail(member.user.email, subject, html, {
      memberId: member.id,
      templateName: `offer_step_${nextStep}`,
      trackingId: offerTrackingId,
      metadata: {
        offerId: offer.id,
        offerNumber: offer.offerNumber,
        attachments: [`Predracun-${offer.offerNumber}.pdf`],
      },
      attachments: [
        {
          filename: `Predracun-${offer.offerNumber}.pdf`,
          content: pdfBuffer.toString('base64'),
          contentType: 'application/pdf',
          encoding: 'base64',
        },
      ],
    });

    // Staff obavijest "Poslana ponuda za članstvo" (tab Članarine) s linkom na poslani email.
    // Awaitano prije odgovora (serverless freeze); u try/catch da ne sruši slanje.
    try {
      const sentLog = await prisma.emailLog.findUnique({ where: { trackingId: offerTrackingId } });
      await notifyStaff({
        type: 'INFO',
        title: 'Poslana ponuda za članstvo',
        message: `${member.user.firstName} ${member.user.lastName ?? ''}`.trim()
          + `${member.company ? ` (${member.company.name})` : ''} — ${member.user.email}`
          + ` · Predračun br. ${offer.offerNumber}`,
        actionUrl: sentLog ? `/emails/${sentLog.id}` : undefined,
      });
    } catch (notifyErr) {
      console.error('[send-offer] notifyStaff failed:', notifyErr);
    }

    // Emit event
    await emitEvent('member.offer_sent', {
      memberId: member.id,
      userId: member.user.id,
      offerNumber: offer.offerNumber,
      step: nextStep,
    });

    successResponse(res, {
      message: `${nextStep}. obavijest s predračunom poslana`,
      offer: { id: offer.id, offerNumber: offer.offerNumber, step: nextStep, amount: offer.amount },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Greška pri slanju ponude';
    errorResponse(res, 'ERROR', message, 400);
  }
});

// GET /members/:id/offers — Get offers for a specific member
router.get('/members/:id/offers', validateParams(idParamSchema), async (req: AuthRequest, res) => {
  const offers = await getMemberOffers(req.params.id as string);
  successResponse(res, offers);
});

// GET /members/:id/offer-step — Get current step for member
router.get('/members/:id/offer-step', validateParams(idParamSchema), async (req: AuthRequest, res) => {
  const step = await getMemberLastStep(req.params.id as string);
  successResponse(res, { step });
});

// GET /offers — List all offers (for Ponude page)
router.get('/offers', async (req: AuthRequest, res) => {
  const page = parseInt(req.query.page as string) || 1;
  const limit = parseInt(req.query.limit as string) || 20;
  const status = req.query.status as string | undefined;
  const search = req.query.search as string | undefined;

  const result = await getOffers(page, limit, status, search);
  paginatedResponse(res, result.offers, {
    page: result.page,
    limit,
    total: result.total,
    totalPages: result.totalPages,
  });
});

// GET /offers/:id/pdf — Download offer PDF
router.get('/offers/:id/pdf', async (req: AuthRequest, res) => {
  const pdf = await getOfferPDF(req.params.id as string);
  if (!pdf) {
    errorResponse(res, 'NOT_FOUND', 'PDF nije pronađen', 404);
    return;
  }
  // Return base64 JSON to avoid API Gateway binary corruption
  successResponse(res, { base64: Buffer.from(pdf).toString('base64') });
});

// POST /renewal-check — Check expiring memberships and emit events
router.post('/renewal-check', requireRole('OWNER'), async (_req: AuthRequest, res) => {
  try {
    const now = new Date();
    const startOfToday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const thirtyDaysFromNow = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

    // Find ACTIVE members expiring within 30 days (uključivo s današnjim danom isteka)
    const expiringMembers = await prisma.member.findMany({
      where: {
        status: 'ACTIVE',
        // FREE članstva ne ističu → bez podsjetnika za obnovu
        memberTier: { not: 'FREE' },
        expiresAt: {
          gte: startOfToday,
          lte: thirtyDaysFromNow,
        },
      },
      include: {
        user: { select: { id: true, email: true, firstName: true } },
      },
    });

    // Emit expiry_reminder for each (kalendarski dani — na dan isteka = 0, isto kao cron)
    let processed = 0;
    for (const member of expiringMembers) {
      await emitEvent('member.expiry_reminder', {
        memberId: member.id,
        userId: member.user.id,
        email: member.user.email,
        firstName: member.user.firstName,
        daysUntilExpiry: daysUntilExpiry(member.expiresAt!, now),
        expiresAt: member.expiresAt!.toISOString(),
        memberTier: member.memberTier,
      });
      processed++;
    }

    // Pronađi istekle (tek nakon što prođe cijeli dan isteka) i prebaci ih na
    // besplatnu (LITE) razinu — status ostaje ACTIVE, samo bez benefita plaćene razine.
    const overdueMembers = await prisma.member.findMany({
      where: {
        status: 'ACTIVE',
        // FREE članstva ne ističu → nikad se ne prebacuju ovdje
        memberTier: { not: 'FREE' },
        expiresAt: { lt: startOfToday },
      },
      select: { id: true, userId: true },
    });

    for (const m of overdueMembers) {
      await prisma.member.update({
        where: { id: m.id },
        data: { status: 'ACTIVE', memberTier: 'FREE', expiresAt: null },
      });
      await emitEvent('member.expired', { memberId: m.id, userId: m.userId });
    }

    successResponse(res, { processed, expired: overdueMembers.length });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Greška pri provjeri obnova';
    errorResponse(res, 'ERROR', message, 500);
  }
});

// GET /members/:id/ai-summary — AI member summary
router.get('/members/:id/ai-summary', validateParams(idParamSchema), async (req, res) => {
  try {
    const id = req.params.id as string;

    const member = await prisma.member.findUnique({
      where: { id },
      include: {
        user: { select: { firstName: true, lastName: true, email: true } },
        company: { select: { name: true } },
        payments: { orderBy: { createdAt: 'desc' }, take: 20 },
      },
    });

    if (!member) {
      errorResponse(res, 'NOT_FOUND', 'Član nije pronađen', 404);
      return;
    }

    const [emails, notes, offers] = await Promise.all([
      prisma.emailLog.findMany({ where: { memberId: id }, orderBy: { sentAt: 'desc' }, take: 20, select: { subject: true, sentAt: true, openedAt: true, clickedAt: true } }),
      prisma.memberNote.findMany({ where: { memberId: id }, orderBy: { createdAt: 'desc' }, take: 10, select: { content: true, createdAt: true } }),
      prisma.offer.findMany({ where: { memberId: id }, orderBy: { createdAt: 'desc' }, take: 10, select: { status: true, step: true, createdAt: true } }),
    ]);

    const tierLabels: Record<string, string> = { FREE: 'Besplatno', STANDARD: 'Standard', PREMIUM: 'Premium' };
    const typeLabels: Record<string, string> = { WEB_TRADER: 'Web trgovac', SERVICE_PROVIDER: 'Nuditelj usluga', PHYSICAL: 'Fizički član' };
    const statusLabels: Record<string, string> = { ACTIVE: 'Aktivan', EXPIRED: 'Istekao', PENDING: 'Na čekanju', SUSPENDED: 'Pauziran' };

    const now = new Date();
    const expiresIn = member.expiresAt
      ? Math.ceil((new Date(member.expiresAt).getTime() - now.getTime()) / (1000 * 60 * 60 * 24))
      : null;
    const emailStats = { total: emails.length, opened: emails.filter(e => e.openedAt).length, clicked: emails.filter(e => e.clickedAt).length };
    const offerStats = { total: offers.length, accepted: offers.filter(o => o.status === 'ACCEPTED').length, declined: offers.filter(o => o.status === 'DECLINED').length };

    const systemPrompt = `Ti si AI asistent za eCommerce Hrvatska udrugu. Napiši kratak sažetak o članu udruge na temelju podataka. Piši na hrvatskom jeziku, 3-5 rečenica maksimalno. Naglasi najvažnije: koliko dugo je član, plaća li redovito, otvara li mailove, ističe li uskoro. Na kraju daj kratku preporuku. Ne koristi emoji.`;

    const userMessage = `Podaci o članu:
- Ime: ${member.user.firstName} ${member.user.lastName}
- Firma: ${member.company.name}
- Tip: ${typeLabels[member.memberType] || member.memberType}
- Razina: ${tierLabels[member.memberTier] || member.memberTier}
- Status: ${statusLabels[member.status] || member.status}
- Učlanjen: ${member.joinedAt || 'nepoznato'}
- Ističe: ${member.expiresAt || 'nema'} (${expiresIn !== null ? (expiresIn > 0 ? `za ${expiresIn} dana` : `isteklo prije ${Math.abs(expiresIn)} dana`) : 'nema datuma'})
- Safe Shop certifikat: ${member.hasCertificate ? 'Da' : 'Ne'}
- Safe Shop branding: ${member.safeShopStatus || 'nema'}
- Akademija: ${member.hasAcademy ? 'Završena' : 'Ne'}
- Plaćanja: ${member.payments.length} ukupno
- Emailovi: ${emailStats.total} poslano, ${emailStats.opened} otvoreno, ${emailStats.clicked} kliknuto
- Ponude: ${offerStats.total} ukupno, ${offerStats.accepted} prihvaćeno, ${offerStats.declined} odbijeno
- Bilješke: ${notes.length > 0 ? notes.map(n => `"${n.content}"`).join('; ') : 'nema'}

Napiši sažetak:`;

    if (!process.env.ANTHROPIC_API_KEY) { errorResponse(res, 'CONFIG_ERROR', 'ANTHROPIC_API_KEY nije postavljen', 500); return; }

    // Poziv ide preko službenog Anthropic SDK-a (packages/ai → ask()), model claude-opus-4-8.
    const summary = await ask(systemPrompt, userMessage, { maxTokens: 500 });

    successResponse(res, { summary });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'AI sažetak nije dostupan';
    errorResponse(res, 'AI_ERROR', message, 500);
  }
});

export default router;
