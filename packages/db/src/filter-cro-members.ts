import XLSX from 'xlsx';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const INPUT = 'C:/Users/marce/Downloads/CRO_Commerce_kupci_2025_bez_2026.xlsx';
const OUTPUT = 'C:/Users/marce/Downloads/CRO_Commerce_kupci_2025_bez_2026_bez_clanova.xlsx';

function normEmail(s: unknown): string {
  return String(s ?? '').trim().toLowerCase();
}
function normOib(s: unknown): string {
  return String(s ?? '').replace(/[^0-9a-zA-Z]/g, '').toUpperCase();
}
function normName(s: unknown): string {
  let v = String(s ?? '').trim().toLowerCase();
  v = v.replace(/č|ć/g, 'c').replace(/š/g, 's').replace(/ž/g, 'z').replace(/đ/g, 'd');
  v = v.replace(/\([^)]*\)/g, ' ');
  v = v.replace(/\b(d\.?\s?o\.?\s?o\.?|j\.?d\.?o\.?o\.?|obrt|s\.?r\.?o\.?|gmbh|ltd|b\.?v\.?|inc|llc|k\.?d\.?)\b/g, ' ');
  v = v.replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  return v;
}

async function main() {
  const members = await prisma.member.findMany({
    where: { isLead: false },
    include: { user: true, company: true },
  });

  const byEmail = new Set<string>();
  const byOib = new Set<string>();
  const byName = new Set<string>();
  const nameToMember = new Map<string, (typeof members)[number]>();
  const emailToMember = new Map<string, (typeof members)[number]>();
  const oibToMember = new Map<string, (typeof members)[number]>();

  for (const m of members) {
    const e1 = normEmail(m.user.email);
    byEmail.add(e1); emailToMember.set(e1, m);
    if (m.company.email) { const e2 = normEmail(m.company.email); byEmail.add(e2); if (!emailToMember.has(e2)) emailToMember.set(e2, m); }
    const o1 = normOib(m.company.oib); byOib.add(o1); oibToMember.set(o1, m);
    if (m.personalOib) { const o2 = normOib(m.personalOib); byOib.add(o2); if (!oibToMember.has(o2)) oibToMember.set(o2, m); }
    const n1 = normName(m.company.name); byName.add(n1); if (!nameToMember.has(n1)) nameToMember.set(n1, m);
  }

  const wb = XLSX.readFile(INPUT);
  const outWb = XLSX.utils.book_new();
  const removedRows: unknown[][] = [['Sheet', 'Tvrtka / Ime', 'E-mail', 'OIB / VAT', 'Razlog (match)', 'Član (tvrtka / email / status)']];

  let totalKept = 0;
  let totalRemoved = 0;

  for (const sheetName of wb.SheetNames) {
    const ws = wb.Sheets[sheetName];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' }) as unknown[][];
    const header = rows[0];
    const kept: unknown[][] = [header];
    let counter = 0;

    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (!r || r.every((c) => String(c ?? '').trim() === '')) continue;
      const company = r[2], email = r[3], oib = r[4];
      const em = normEmail(email), ob = normOib(oib), nm = normName(company);

      let reason = '';
      let matched: (typeof members)[number] | undefined;
      if (em && byEmail.has(em)) { reason = 'EMAIL'; matched = emailToMember.get(em); }
      else if (ob && byOib.has(ob)) { reason = 'OIB'; matched = oibToMember.get(ob); }
      // NAME matching namjerno isključen (lažni pogoci na druge osobe iste tvrtke, npr. Inspigroup/Filip)
      void nm; void byName; void nameToMember;

      if (reason) {
        totalRemoved++;
        removedRows.push([
          sheetName, company, email, oib, reason,
          matched ? `${matched.company.name} / ${matched.user.email} / ${matched.status}` : '',
        ]);
      } else {
        counter++;
        const copy = [...r];
        copy[0] = counter; // renumber # sequentially
        kept.push(copy);
        totalKept++;
      }
    }

    const outWs = XLSX.utils.aoa_to_sheet(kept);
    XLSX.utils.book_append_sheet(outWb, outWs, sheetName);
  }

  const removedWs = XLSX.utils.aoa_to_sheet(removedRows);
  XLSX.utils.book_append_sheet(outWb, removedWs, 'Uklonjeni (clanovi)');

  XLSX.writeFile(outWb, OUTPUT);
  console.log(`Kept (ne-članovi): ${totalKept}`);
  console.log(`Removed (članovi): ${totalRemoved}`);
  console.log(`Output: ${OUTPUT}`);

  await prisma.$disconnect();
}

main().catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(1);
});
