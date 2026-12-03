import { PrismaClient } from '@prisma/client';
import { fetchHtmlRobust } from '../services/html-fetch.js';

// Jednokratni backfill: popuni Member.logoUrl/description za javni katalog članova na
// ecommerce.hr (prosinac 2026.) scrapeom og:image/favicon + meta description s website-a
// člana. Samo WEB_TRADER i SERVICE_PROVIDER (PHYSICAL nema javni profil), aktivni ne-leadovi.
// Best-effort — webshopovi blokirani Cloudflareom ili bez odgovarajućeg website-a jednostavno
// ostaju bez logoUrl/description (ne postavlja se lažna vrijednost).
const p = new PrismaClient({
  datasources: { db: { url: process.env.DATABASE_URL } },
});

const CONCURRENCY = 5;
const DESCRIPTION_MAX_LEN = 300;

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)));
}

function normalizeUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    return new URL(withProtocol).toString();
  } catch {
    return null;
  }
}

function extractDescription(html: string): string | null {
  const metaTagRe = /<meta\s+[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = metaTagRe.exec(html))) {
    const tag = m[0];
    const isDescription = /name\s*=\s*["']description["']/i.test(tag) || /property\s*=\s*["']og:description["']/i.test(tag);
    if (!isDescription) continue;
    const contentMatch = /content\s*=\s*["']([^"']*)["']/i.exec(tag);
    if (contentMatch && contentMatch[1].trim()) {
      const text = decodeEntities(contentMatch[1]).replace(/\s+/g, ' ').trim();
      return text.length > DESCRIPTION_MAX_LEN ? `${text.slice(0, DESCRIPTION_MAX_LEN - 1)}…` : text;
    }
  }
  return null;
}

async function resolveLogoUrl(html: string, pageUrl: string): Promise<string | null> {
  const ogTagMatch = /<meta\s+[^>]*property\s*=\s*["']og:image["'][^>]*>/i.exec(html);
  const ogContent = ogTagMatch ? /content\s*=\s*["']([^"']*)["']/i.exec(ogTagMatch[0])?.[1] : null;

  const candidates: Array<string | null> = [
    ogContent ? decodeEntities(ogContent) : null,
    (() => {
      const m = /<link\s+[^>]*rel\s*=\s*["'](?:apple-touch-icon|icon)["'][^>]*>/i.exec(html);
      if (!m) return null;
      const href = /href\s*=\s*["']([^"']*)["']/i.exec(m[0])?.[1];
      return href ? decodeEntities(href) : null;
    })(),
  ];

  for (const c of candidates) {
    if (!c) continue;
    try {
      return new URL(c, pageUrl).toString();
    } catch {
      continue;
    }
  }

  // Posljednji pokušaj: konvencionalan /favicon.ico — prihvati samo ako stvarno postoji i vraća sliku.
  try {
    const origin = new URL(pageUrl).origin;
    const faviconUrl = `${origin}/favicon.ico`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch(faviconUrl, { method: 'HEAD', signal: controller.signal });
      if (res.ok && (res.headers.get('content-type') || '').startsWith('image')) return faviconUrl;
    } finally {
      clearTimeout(timeout);
    }
  } catch {
    /* ignore */
  }
  return null;
}

async function runPool<T>(items: T[], concurrency: number, worker: (item: T, index: number) => Promise<void>): Promise<void> {
  let next = 0;
  async function runner() {
    while (next < items.length) {
      const i = next++;
      await worker(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, runner));
}

async function main() {
  const members = await p.member.findMany({
    where: { isLead: false, status: 'ACTIVE', memberType: { in: ['WEB_TRADER', 'SERVICE_PROVIDER'] } },
    select: { id: true, website: true, company: { select: { name: true, website: true } } },
  });

  console.log(`Pronađeno ${members.length} aktivnih članova (WEB_TRADER/SERVICE_PROVIDER).`);

  let ok = 0;
  let noWebsite = 0;
  let fetchFailed = 0;
  let noData = 0;

  await runPool(members, CONCURRENCY, async (member) => {
    const rawUrl = member.website?.trim() || member.company?.website?.trim() || '';
    const pageUrl = normalizeUrl(rawUrl);
    if (!pageUrl) {
      noWebsite++;
      return;
    }

    const html = await fetchHtmlRobust(pageUrl);
    if (!html || !/<html[\s>]/i.test(html)) {
      fetchFailed++;
      console.log(`  [fail] ${member.company?.name ?? member.id} — ${pageUrl} (nema HTML-a / blokirano)`);
      return;
    }

    const description = extractDescription(html);
    const logoUrl = await resolveLogoUrl(html, pageUrl);

    if (!description && !logoUrl) {
      noData++;
      console.log(`  [empty] ${member.company?.name ?? member.id} — ${pageUrl} (nema meta description ni loga)`);
      return;
    }

    await p.member.update({
      where: { id: member.id },
      data: {
        ...(description && { description }),
        ...(logoUrl && { logoUrl }),
      },
    });
    ok++;
    console.log(`  [ok]   ${member.company?.name ?? member.id} — logo:${logoUrl ? 'da' : 'ne'} opis:${description ? 'da' : 'ne'}`);
  });

  console.log(`\nGotovo. Ažurirano: ${ok}, bez website-a: ${noWebsite}, dohvat nije uspio: ${fetchFailed}, nema podataka: ${noData}.`);
  await p.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
