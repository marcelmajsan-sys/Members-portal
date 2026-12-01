import { PrismaClient } from '@prisma/client';

const p = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });

async function main() {
  const conf = await p.conference.findFirst({ where: { isActive: true }, orderBy: { startDate: 'desc' } });
  if (!conf) { console.log('nema konferencije'); return; }

  const staff = await p.conferenceTicket.findMany({
    where: { conferenceId: conf.id, addedByStaff: true },
    orderBy: { createdAt: 'desc' },
    take: 30,
    include: { member: { include: { user: true, company: true } } },
  });
  console.log(`Zadnje ručno dodane (addedByStaff) na "${conf.name}": ${staff.length}\n`);
  for (const t of staff) {
    const m = t.member;
    console.log(`• ${t.fullName} <${t.email}> ${t.type}/${t.status}`);
    console.log(`    vlasnik: ${m.user.firstName} ${m.user.lastName} <${m.user.email}> | isLead=${m.isLead} | tvrtka=${m.company?.name}`);
  }

  await p.$disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
