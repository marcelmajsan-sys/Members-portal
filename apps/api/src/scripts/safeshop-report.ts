// Jednokratni standalone izvještaj: Safe Shop analiza proizvoljnog URL-a -> PDF na disk.
// NE dira bazu (ne treba član). Koristi ISTI produkcijski agent (runSafeShopCertification)
// i istu logiku dohvata (fetchHtmlRobust) kao portal.
//
// Pokretanje (iz apps/api):
//   npx tsx src/scripts/safeshop-report.ts https://jelen.com/
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PDFDocument, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { robotoRegularBase64, robotoBoldBase64 } from '../assets/embedded-assets.js';
import type { SafeShopPage } from '@ecommerce-hr/ai';
// NAPOMENA: runSafeShopCertification i html-fetch se učitavaju DINAMIČKI u main(),
// nakon loadEnv() — inače config/env.ts validira env pri importu (prije nego što
// postavimo vrijednosti iz .env.production.pull) i baci ZodError.

// ── env iz .env.production.pull (ANTHROPIC_API_KEY, po potrebi JINA_API_KEY) ──
function loadEnv() {
  const path = resolve(process.cwd(), '.env.production.pull');
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    console.warn(`Upozorenje: ${path} nije pronađen — oslanjam se na postojeći process.env.`);
    return;
  }
  for (const line of raw.split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (!m) continue;
    let val = m[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(m[1] in process.env) || !process.env[m[1]]) process.env[m[1]] = val;
  }
}

function normalizeUrl(raw: string): string {
  const t = raw.trim();
  return /^https?:\/\//i.test(t) ? t : `https://${t}`;
}

// ── pronalazak pravnih stranica (kopija logike iz safeshop-analysis.service) ──
const LEGAL_CATEGORIES: { label: string; re: RegExp }[] = [
  { label: 'Uvjeti poslovanja', re: /(uvjet|terms|conditions|opci-uvjeti|pravila-kupnje)/i },
  { label: 'Politika privatnosti', re: /(privatnost|privacy|gdpr|zastita-(osobnih-)?podataka)/i },
  { label: 'Politika kolačića', re: /(kolacic|cookie)/i },
  { label: 'Dostava i plaćanje', re: /(dostav|isporuk|shipping|placanje|nacin-placanja)/i },
  { label: 'Reklamacije i povrat', re: /(reklamacij|povrat|return|raskid|prigovor|jamstv|warranty|complaint)/i },
];

function discoverLegalPages(homepageUrl: string, html: string): SafeShopPage[] {
  let origin: string;
  try {
    origin = new URL(homepageUrl).origin;
  } catch {
    return [];
  }
  const links: { url: string; text: string }[] = [];
  const addLink = (rawHref: string, rawText: string) => {
    const href = rawHref.trim().split('#')[0];
    if (!href || href.startsWith('mailto:') || href.startsWith('tel:') || href.startsWith('javascript:')) return;
    let abs: URL;
    try {
      abs = new URL(href, homepageUrl);
    } catch {
      return;
    }
    if (abs.origin !== origin) return;
    const text = rawText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    links.push({ url: abs.origin + abs.pathname, text });
  };
  const htmlRe = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  const mdRe = /\[([^\]]+)\]\(([^)\s]+)\)/g;
  let m: RegExpExecArray | null;
  let guard = 0;
  while ((m = htmlRe.exec(html)) && guard < 2000) {
    guard++;
    addLink(m[1], m[2]);
  }
  guard = 0;
  while ((m = mdRe.exec(html)) && guard < 2000) {
    guard++;
    addLink(m[2], m[1]);
  }
  const chosen: SafeShopPage[] = [];
  const used = new Set<string>();
  for (const cat of LEGAL_CATEGORIES) {
    const hit = links.find((l) => !used.has(l.url) && (cat.re.test(l.url) || cat.re.test(l.text)));
    if (hit) {
      used.add(hit.url);
      chosen.push({ url: hit.url, label: cat.label, html: '' });
    }
  }
  return chosen;
}

// ── PDF ─────────────────────────────────────────────────────────────────────
function wrap(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const out: string[] = [];
  for (const paragraph of text.split(/\n/)) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    let line = '';
    for (const w of words) {
      const test = line ? `${line} ${w}` : w;
      if (font.widthOfTextAtSize(test, size) > maxWidth && line) {
        out.push(line);
        line = w;
      } else {
        line = test;
      }
    }
    out.push(line);
  }
  return out;
}

interface Checkpoint {
  n: number;
  title: string;
  pass: boolean;
  note: string;
}

async function buildPdf(
  url: string,
  dateStr: string,
  result: { score: number; passed: boolean; summary: string; checkpoints: Checkpoint[] },
): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const reg = await doc.embedFont(Buffer.from(robotoRegularBase64, 'base64'), { subset: true });
  const bold = await doc.embedFont(Buffer.from(robotoBoldBase64, 'base64'), { subset: true });

  const W = 595.28; // A4
  const H = 841.89;
  const M = 48;
  const contentW = W - M * 2;
  const navy = rgb(0.106, 0.212, 0.365); // #1B365D
  const dark = rgb(0.12, 0.16, 0.22);
  const gray = rgb(0.42, 0.45, 0.5);
  const green = rgb(0.13, 0.55, 0.29);
  const red = rgb(0.78, 0.16, 0.16);
  const lightBg = rgb(0.96, 0.97, 0.98);

  let page: PDFPage = doc.addPage([W, H]);
  let y = H - M;

  const ensure = (needed: number) => {
    if (y - needed < M) {
      page = doc.addPage([W, H]);
      y = H - M;
    }
  };

  // Zaglavlje
  page.drawRectangle({ x: 0, y: H - 96, width: W, height: 96, color: navy });
  page.drawText('SAFE SHOP ANALIZA', { x: M, y: H - 46, size: 20, font: bold, color: rgb(1, 1, 1) });
  page.drawText('Udruga eCommerce Hrvatska · eCommerce Kodeks ponašanja', {
    x: M,
    y: H - 66,
    size: 9.5,
    font: reg,
    color: rgb(0.82, 0.86, 0.92),
  });
  page.drawText(`${url}   ·   ${dateStr}`, { x: M, y: H - 82, size: 9.5, font: reg, color: rgb(0.82, 0.86, 0.92) });
  y = H - 96 - 30;

  // Rezultat (badge)
  const passLabel = result.passed ? 'ZADOVOLJAVA' : 'POTREBNE DORADE';
  const badgeColor = result.passed ? green : red;
  page.drawRectangle({ x: M, y: y - 34, width: contentW, height: 46, color: lightBg });
  page.drawText('Rezultat', { x: M + 14, y: y - 4, size: 9, font: reg, color: gray });
  page.drawText(`${result.score} / 10`, { x: M + 14, y: y - 24, size: 20, font: bold, color: navy });
  const bw = bold.widthOfTextAtSize(passLabel, 12) + 24;
  page.drawRectangle({ x: W - M - bw - 14, y: y - 26, width: bw, height: 26, color: badgeColor });
  page.drawText(passLabel, { x: W - M - bw - 14 + 12, y: y - 18, size: 12, font: bold, color: rgb(1, 1, 1) });
  y -= 34 + 24;

  // Komentar
  page.drawText('Komentar analitičara', { x: M, y, size: 11, font: bold, color: dark });
  y -= 18;
  for (const line of wrap(result.summary || '—', reg, 10.5, contentW)) {
    ensure(16);
    page.drawText(line, { x: M, y, size: 10.5, font: reg, color: dark });
    y -= 15;
  }
  y -= 14;

  page.drawText('Kriteriji (10)', { x: M, y, size: 11, font: bold, color: dark });
  y -= 20;

  for (const c of result.checkpoints) {
    const titleLines = wrap(`${c.n}. ${c.title}`, bold, 10.5, contentW - 74);
    const noteLines = wrap(c.note || '—', reg, 9.5, contentW - 24);
    const blockH = 18 + titleLines.length * 14 + noteLines.length * 13 + 14;
    ensure(blockH);

    // status oznaka
    const label = c.pass ? 'ZADOVOLJENO' : 'NIJE ZADOV.';
    const col = c.pass ? green : red;
    const lw = bold.widthOfTextAtSize(label, 7.5) + 12;
    page.drawRectangle({ x: W - M - lw, y: y - 2, width: lw, height: 14, color: col });
    page.drawText(label, { x: W - M - lw + 6, y: y + 1.5, size: 7.5, font: bold, color: rgb(1, 1, 1) });

    for (const line of titleLines) {
      page.drawText(line, { x: M, y, size: 10.5, font: bold, color: navy });
      y -= 14;
    }
    y -= 2;
    for (const line of noteLines) {
      page.drawText(line, { x: M + 12, y, size: 9.5, font: reg, color: gray });
      y -= 13;
    }
    y -= 12;
    page.drawLine({ start: { x: M, y: y + 4 }, end: { x: W - M, y: y + 4 }, thickness: 0.5, color: rgb(0.88, 0.9, 0.92) });
    y -= 4;
  }

  // Footer note na zadnjoj stranici
  ensure(30);
  y -= 4;
  for (const line of wrap(
    'Napomena: automatizirana analiza temeljena na javno dostupnom sadržaju webshopa (naslovnica + pravne stranice). Za službenu Safe Shop oznaku potrebna je ručna provjera.',
    reg,
    8,
    contentW,
  )) {
    ensure(12);
    page.drawText(line, { x: M, y, size: 8, font: reg, color: gray });
    y -= 11;
  }

  const bytes = await doc.save();
  return Buffer.from(bytes);
}

async function main() {
  loadEnv();
  if (!process.env.ANTHROPIC_API_KEY) {
    throw new Error('ANTHROPIC_API_KEY nije postavljen (provjeri apps/api/.env.production.pull).');
  }
  const target = normalizeUrl(process.argv[2] || 'https://jelen.com/');
  console.log(`▶ Safe Shop analiza: ${target}`);

  const { fetchHtmlRobust: fetchHtml } = await import('../services/html-fetch.js');
  const { runSafeShopCertification } = await import('@ecommerce-hr/ai');

  const homepageHtml = await fetchHtml(target);
  if (!homepageHtml.trim()) {
    throw new Error('Sadržaj naslovnice nije bilo moguće dohvatiti (moguće blokiranje pristupa).');
  }
  console.log(`  naslovnica dohvaćena (${homepageHtml.length} znakova)`);

  const pages: SafeShopPage[] = [{ url: target, label: 'Naslovnica', html: homepageHtml }];
  const legal = discoverLegalPages(target, homepageHtml);
  console.log(`  pronađeno pravnih stranica: ${legal.length} (${legal.map((l) => l.label).join(', ') || '—'})`);
  const fetched = await Promise.all(legal.map(async (p) => ({ ...p, html: await fetchHtml(p.url, 7000) })));
  pages.push(...fetched.filter((p) => p.html));

  console.log('  pokrećem AI certifikaciju (Opus)…');
  const result = await runSafeShopCertification(target, '', pages);
  console.log(`  rezultat: ${result.score}/10 — ${result.passed ? 'ZADOVOLJAVA' : 'DORADE'}`);

  const now = new Date();
  const dateStr = now.toLocaleDateString('hr-HR', { day: '2-digit', month: '2-digit', year: 'numeric' });
  const pdf = await buildPdf(target, dateStr, result);

  const host = new URL(target).hostname.replace(/^www\./, '').replace(/[^a-z0-9]+/gi, '-');
  const stamp = now.toISOString().slice(0, 10);
  const outPath = join(process.cwd(), `safeshop-${host}-${stamp}.pdf`);
  writeFileSync(outPath, pdf);
  console.log(`\n✓ PDF spremljen: ${outPath}`);
}

main().catch((e) => {
  console.error('✗ Greška:', e);
  process.exit(1);
});
