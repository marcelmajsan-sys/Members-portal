import XLSX from 'xlsx';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const INPUT = 'C:/Users/marce/Downloads/CRO_Commerce_kupci_2025_bez_2026.xlsx';

function normEmail(s: unknown): string {
  return String(s ?? '').trim().toLowerCase();
}
function normOib(s: unknown): string {
  // keep alphanumerics (handles foreign VAT like CZ04038002), uppercase
  return String(s ?? '').replace(/[^0-9a-zA-Z]/g, '').toUpperCase();
}
function normName(s: unknown): string {
  let v = String(s ?? '').trim().toLowerCase();
  // Croatian diacritics
  v = v.replace(/č|ć/g, 'c').replace(/š/g, 's').replace(/ž/g, 'z').replace(/đ/g, 'd');
  // strip parenthetical notes e.g. "(Zeljka Simic)"
  v = v.replace(/\([^)]*\)/g, ' ');
  // strip legal suffixes
  v = v.replace(/\b(d\.?\s?o\.?\s?o\.?|j\.?d\.?o\.?o\.?|obrt|s\.?r\.?o\.?|gmbh|ltd|b\.?v\.?|inc|llc|k\.?d\.?)\b/g, ' ');
  v = v.replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  return v;
}

async function main() {
  const members = await prisma.member.findMany({
    where: { isLead: false },
    include: { user: true, company: true },
  });

  // Build lookup maps
  const byEmail = new Map<string, typeof members>();
  const byOib = new Map<string, typeof members>();
  const byName = new Map<string, typeof members>();
  const push = (map: Map<string, typeof members>, key: string, m: (typeof members)[number]) => {
    if (!key) return;
    const arr = map.get(key) ?? [];
    arr.push(m);
    map.set(key, arr as typeof members);
  };

  for (const m of members) {
    push(byEmail, normEmail(m.user.email), m);
    if (m.company.email) push(byEmail, normEmail(m.company.email), m);
    push(byOib, normOib(m.company.oib), m);
    if (m.personalOib) push(byOib, normOib(m.personalOib), m);
    push(byName, normName(m.company.name), m);
    push(byName, normName(`${m.user.firstName} ${m.user.lastName}`), m);
  }

  const wb = XLSX.readFile(INPUT);
  type Match = { by: string; member: (typeof members)[number] };

  for (const sheetName of wb.SheetNames) {
    const ws = wb.Sheets[sheetName];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' }) as unknown[][];
    const header = rows[0];
    console.log(`\n\n########## SHEET: "${sheetName}" (${rows.length - 1} data rows) ##########`);
    console.log('cols:', JSON.stringify(header));

    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (!r || r.every((c) => String(c ?? '').trim() === '')) continue;
      const [num, , company, email, oib] = r as [unknown, unknown, unknown, unknown, unknown];
      const matches: Match[] = [];
      const seen = new Set<string>();
      const add = (by: string, list?: typeof members) => {
        for (const m of list ?? []) {
          if (seen.has(m.id)) continue;
          seen.add(m.id);
          matches.push({ by, member: m });
        }
      };
      const em = normEmail(email);
      const ob = normOib(oib);
      const nm = normName(company);
      if (em) add('EMAIL', byEmail.get(em));
      if (ob) add('OIB', byOib.get(ob));
      if (nm) add('NAME', byName.get(nm));

      if (matches.length) {
        const tags = matches
          .map((x) => {
            const m = x.member;
            return `${x.by}→ ${m.company.name} / ${m.user.email} / ${m.status}/${m.memberType}/${m.memberTier} oib=${m.company.oib}`;
          })
          .join(' | ');
        console.log(`[MATCH] #${num} "${company}" <${email}> oib=${oib}\n        ${tags}`);
      } else {
        console.log(`[ --- ] #${num} "${company}" <${email}> oib=${oib}`);
      }
    }
  }

  await prisma.$disconnect();
}

main().catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(1);
});
