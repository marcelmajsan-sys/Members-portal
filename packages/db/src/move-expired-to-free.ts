import { PrismaClient } from '@prisma/client';

// Istekli (status EXPIRED) članovi prebacuju se na besplatnu (LITE) razinu članstva:
// memberTier -> FREE, status -> ACTIVE, expiresAt -> null (FREE članstva ne ističu,
// vidi free-members-never-expire.ts). Ne dira leadove (isLead) — oni nikad nisu EXPIRED.
//
// Pokretanje: postavi DATABASE_URL i:
//   pnpm --filter @ecommerce-hr/db exec tsx src/move-expired-to-free.ts        (dry-run, samo ispis)
//   APPLY=1 pnpm --filter @ecommerce-hr/db exec tsx src/move-expired-to-free.ts (primijeni)

const p = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
const APPLY = process.env.APPLY === '1';

async function main() {
  const affected = await p.member.findMany({
    where: { status: 'EXPIRED', isLead: false },
    include: {
      user: { select: { id: true, email: true, firstName: true, lastName: true, isActive: true } },
      company: { select: { name: true } },
    },
    orderBy: { createdAt: 'asc' },
  });

  console.log(`Pronađeno ${affected.length} isteklih članova za prebacivanje na FREE (LITE):\n`);
  for (const m of affected) {
    console.log(`• ${m.user.firstName} ${m.user.lastName} <${m.user.email}> — ${m.company?.name ?? '?'}`);
    console.log(
      `  memberId=${m.id}  tier=${m.memberTier}  isActive=${m.user.isActive}  expiresAt=${m.expiresAt?.toISOString() ?? 'null'}`,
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
    p.member.updateMany({
      where: { id: { in: memberIds } },
      data: { status: 'ACTIVE', memberTier: 'FREE', expiresAt: null },
    }),
    p.user.updateMany({ where: { id: { in: userIds } }, data: { isActive: true } }),
  ]);

  console.log(
    `\n[APPLY] Ažurirano: ${mUpd.count} članova -> FREE/ACTIVE bez isteka, ${uUpd.count} korisnika -> isActive=true.`,
  );
  await p.$disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
