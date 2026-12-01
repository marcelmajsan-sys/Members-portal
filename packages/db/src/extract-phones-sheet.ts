import fs from 'fs';
import XLSX from 'xlsx';
import { PrismaClient } from '@prisma/client';

const p = new PrismaClient({
  datasources: { db: { url: process.env.DATABASE_URL } },
});

// Minimalni CSV parser (podržava navodnike i zareze unutar polja).
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else {
      if (c === '"') inQuotes = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\r') { /* skip */ }
      else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
      else field += c;
    }
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows;
}

function norm(s: string | null | undefined): string {
  return (s ?? '').trim().toLowerCase();
}

async function main() {
  const srcPath = process.argv[2] || 'contacts_src.csv';
  const raw = fs.readFileSync(srcPath, 'utf8');
  const rows = parseCsv(raw);
  const header = rows[0];
  const dataRows = rows.slice(1).filter((r) => r.some((c) => c.trim() !== ''));

  // Indeksi kolona iz zaglavlja
  const col = (name: string) => header.findIndex((h) => norm(h) === norm(name));
  const iTvrtka = col('Tvrtka');
  const iPaket = col('Paket');
  const iVrsta = col('Vrsta');
  const iIme = col('Ime');
  const iEmail = col('Email');

  const emails = dataRows
    .map((r) => norm(r[iEmail]))
    .filter((e) => e.includes('@'));

  // Dohvati sve članove čiji se email (User.email) poklapa — jedan upit
  const members = await p.member.findMany({
    where: { user: { email: { in: emails, mode: 'insensitive' } } },
    select: {
      personalPhone: true,
      user: { select: { email: true, firstName: true, lastName: true } },
      company: { select: { name: true, phone: true } },
      secondaryContact: { select: { phone: true, firstName: true, lastName: true } },
    },
  });

  // Mapiraj po emailu (može biti više članstava po emailu — spoji telefone)
  const byEmail = new Map<string, typeof members>();
  for (const m of members) {
    const key = norm(m.user.email);
    if (!byEmail.has(key)) byEmail.set(key, []);
    byEmail.get(key)!.push(m);
  }

  const out: Record<string, string>[] = [];
  let matched = 0;
  let withPhone = 0;

  for (const r of dataRows) {
    const email = norm(r[iEmail]);
    const ms = byEmail.get(email) ?? [];
    if (ms.length) matched++;

    const personal = new Set<string>();
    const companyPhones = new Set<string>();
    const secondary = new Set<string>();
    for (const m of ms) {
      if (m.personalPhone?.trim()) personal.add(m.personalPhone.trim());
      if (m.company?.phone?.trim()) companyPhones.add(m.company.phone.trim());
      if (m.secondaryContact?.phone?.trim()) secondary.add(m.secondaryContact.phone.trim());
    }

    // Najbolji telefon: osobni > drugi kontakt > tvrtka
    const best =
      [...personal][0] || [...secondary][0] || [...companyPhones][0] || '';
    if (best) withPhone++;

    out.push({
      'Tvrtka': r[iTvrtka] ?? '',
      'Paket': r[iPaket] ?? '',
      'Vrsta': r[iVrsta] ?? '',
      'Ime': r[iIme] ?? '',
      'Email': r[iEmail] ?? '',
      'Telefon': best,
      'Osobni telefon': [...personal].join(' / '),
      'Telefon tvrtke': [...companyPhones].join(' / '),
      'Telefon 2. kontakta': [...secondary].join(' / '),
      'U bazi?': ms.length ? 'DA' : 'NE',
    });
  }

  const ws = XLSX.utils.json_to_sheet(out);
  ws['!cols'] = [
    { wch: 36 }, { wch: 10 }, { wch: 14 }, { wch: 24 }, { wch: 34 },
    { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 8 },
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Telefoni');
  const outPath = process.argv[3] || 'kontakti-telefoni.xlsx';
  XLSX.writeFile(wb, outPath);

  // CSV za lak import / paste u Google Sheets
  const csvPath = outPath.replace(/\.xlsx$/, '.csv');
  fs.writeFileSync(csvPath, XLSX.utils.sheet_to_csv(ws), 'utf8');

  console.log(`Ukupno kontakata: ${out.length}`);
  console.log(`Pronađeno u bazi:  ${matched}`);
  console.log(`S telefonom:       ${withPhone}`);
  console.log(`Zapisano: ${outPath} i ${csvPath}`);

  await p.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
