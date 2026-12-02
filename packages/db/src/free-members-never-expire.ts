import { PrismaClient } from '@prisma/client';

// FREE članstva od sad ne ističu — svi besplatni članovi su uvijek ACTIVE, osim ako su
// sami zatražili PAUZU (SUSPENDED) ili brisanje. Ova skripta popravlja POSTOJEĆE FREE
// članove: briše datum isteka (expiresAt -> null), status -> ACTIVE, user.isActive -> true.
// Ne dira leadove (isLead) ni pauzirane (SUSPENDED).
//
// Pokretanje: postavi DATABASE_URL i:
//   pnpm --filter @ecommerce-hr/db exec tsx src/free-members-never-expire.ts        (dry-run, samo ispis)
//   APPLY=1 pnpm --filter @ecommerce-hr/db exec tsx src/free-members-never-expire.ts (primijeni)

const p = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
const APPLY = process.env.APPLY === '1';

async function main() {
  // FREE članovi koji nisu leadovi ni pauzirani, a imaju datum isteka, status != ACTIVE
  // ili zaključan login — svi oni se "oslobađaju" isteka.
  const affected = await p.member.findMany({
    where: {
      memberTier: 'FREE',
      isLead: false,
      status: { not: 'SUSPENDED' },
      OR: [{ expiresAt: { not: null } }, { status: { not: 'ACTIVE' } }, { user: { isActive: false } }],
    },
    include: {
      user: { select: { id: true, email: true, firstName: true, lastName: true, isActive: true } },
      company: { select: { name: true } },
    },
    orderBy: { createdAt: 'asc' },
  });

  console.log(`Pronađeno ${affected.length} FREE članova za oslobađanje od isteka:\n`);
  for (const m of affected) {
    console.log(`• ${m.user.firstName} ${m.user.lastName} <${m.user.email}> — ${m.company?.name ?? '?'}`);
    console.log(
      `  memberId=${m.id}  status=${m.status}  isActive=${m.user.isActive}  expiresAt=${m.expiresAt?.toISOString() ?? 'null'}`,
    );
  }

  if (affected.length === 0) { await p.$disconnect(); return; }

  if (!APPLY) {
    console.log('\n[DRY-RUN] Ništa nije promijenjeno. Pokreni s APPLY=1 za primjenu.');
    await p.$disconnect();
    return;
  }

  const memberIds = affected.map((m) => m.id);
  const userIds = [...new Set(affected.map((m) => m.user.id))];

  const [mUpd, uUpd] = await p.$transaction([
    p.member.updateMany({ where: { id: { in: memberIds } }, data: { status: 'ACTIVE', expiresAt: null } }),
    p.user.updateMany({ where: { id: { in: userIds } }, data: { isActive: true } }),
  ]);

  console.log(
    `\n[APPLY] Ažurirano: ${mUpd.count} FREE članova -> ACTIVE bez isteka, ${uUpd.count} korisnika -> isActive=true.`,
  );
  await p.$disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
