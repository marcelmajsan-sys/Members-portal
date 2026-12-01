import { PrismaClient } from '@prisma/client';

// Izlistaj sve ulaznice kreirane od zadanog datuma (default: 2026-10-10 00:00 lokalno).
const p = new PrismaClient({
  datasources: { db: { url: process.env.DATABASE_URL } },
});

async function main() {
  // Od 10.10.2026. (nakon četvrtka 9.10.). Hrvatska je UTC+2 ljetno vrijeme.
  const from = new Date('2026-10-09T22:00:00.000Z'); // 2026-10-10 00:00 CEST

  const tickets = await p.conferenceTicket.findMany({
    where: { createdAt: { gte: from } },
    orderBy: { createdAt: 'asc' },
    select: {
      createdAt: true,
      fullName: true,
      email: true,
      phone: true,
      type: true,
      status: true,
      addedByStaff: true,
      checkedInAt: true,
      conference: { select: { name: true } },
      member: {
        select: {
          company: { select: { name: true } },
          user: { select: { firstName: true, lastName: true, email: true } },
        },
      },
    },
  });

  console.log(`Ulaznice kreirane od ${from.toISOString()} (= 10.10.2026. 00:00 CEST): ${tickets.length}\n`);

  const fmt = (d: Date) =>
    new Intl.DateTimeFormat('hr-HR', {
      timeZone: 'Europe/Zagreb',
      day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit',
    }).format(d);

  for (const t of tickets) {
    const owner = t.member?.user
      ? `${t.member.user.firstName ?? ''} ${t.member.user.lastName ?? ''}`.trim() || t.member.user.email
      : '?';
    const comp = t.member?.company?.name ?? '?';
    console.log(`• ${fmt(t.createdAt)} | ${t.fullName} <${t.email}>${t.phone ? ' ' + t.phone : ''}`);
    console.log(`    ${t.type} / ${t.status}${t.addedByStaff ? ' / ručno dodao admin' : ''}${t.checkedInAt ? ' / check-in: ' + fmt(t.checkedInAt) : ''}`);
    console.log(`    konferencija: ${t.conference?.name ?? '?'} | vlasnik: ${owner} (${comp})`);
  }

  await p.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
