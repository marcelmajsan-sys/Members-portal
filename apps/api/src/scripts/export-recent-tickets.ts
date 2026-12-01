import { PrismaClient } from '@prisma/client';
import * as XLSX from 'xlsx';
import path from 'node:path';

// Izvezi u Excel sve ulaznice kreirane od 10.10.2026. (nakon četvrtka 9.10.).
const p = new PrismaClient({
  datasources: { db: { url: process.env.DATABASE_URL } },
});

async function main() {
  const from = new Date('2026-10-09T22:00:00.000Z'); // 2026-10-10 00:00 CEST

  const tickets = await p.conferenceTicket.findMany({
    where: { createdAt: { gte: from } },
    orderBy: { createdAt: 'asc' },
    select: {
      createdAt: true,
      fullName: true,
      email: true,
      phone: true,
      jobTitle: true,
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

  const fmt = (d: Date | null) =>
    d
      ? new Intl.DateTimeFormat('hr-HR', {
          timeZone: 'Europe/Zagreb',
          day: '2-digit', month: '2-digit', year: 'numeric',
          hour: '2-digit', minute: '2-digit',
        }).format(d)
      : '';

  const rows = tickets.map((t, i) => {
    const owner = t.member?.user
      ? `${t.member.user.firstName ?? ''} ${t.member.user.lastName ?? ''}`.trim() || t.member.user.email
      : '';
    return {
      '#': i + 1,
      'Datum unosa': fmt(t.createdAt),
      'Ime i prezime': t.fullName,
      'Funkcija': t.jobTitle ?? '',
      'Email': t.email,
      'Telefon': t.phone ?? '',
      'Tip ulaznice': t.type,
      'Status': t.status,
      'Način unosa': t.addedByStaff ? 'Ručno (admin)' : 'Član sam',
      'Check-in': fmt(t.checkedInAt),
      'Konferencija': t.conference?.name ?? '',
      'Vlasnik (član)': owner,
      'Tvrtka': t.member?.company?.name ?? '',
    };
  });

  const ws = XLSX.utils.json_to_sheet(rows);
  ws['!cols'] = [
    { wch: 4 }, { wch: 16 }, { wch: 22 }, { wch: 18 }, { wch: 28 },
    { wch: 14 }, { wch: 12 }, { wch: 11 }, { wch: 14 }, { wch: 16 },
    { wch: 20 }, { wch: 22 }, { wch: 26 },
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Ulaznice od 10.10.2026');

  const out = path.resolve('C:/Users/marce/members-portal/ulaznice-od-10-10-2026.xlsx');
  XLSX.writeFile(wb, out);
  console.log(`Izvezeno ${rows.length} ulaznica → ${out}`);

  await p.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
