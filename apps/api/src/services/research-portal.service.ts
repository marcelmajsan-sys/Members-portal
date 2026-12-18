import { env } from '../config/env.js';

// Research portal = EHMI Supabase projekt (research.ecommerce.hr). Punopravni članovi
// (STANDARD/PREMIUM) dobivaju "partner" login s dijeljenom lozinkom — ista koja se prikazuje
// u portal rubrici "Istraživanja udruge". Provisioning je idempotentan i NIKAD ne baca grešku
// prema pozivatelju (ne smije srušiti kreiranje člana).

const RESEARCH_PASSWORD = 'eCommerceHrvatskaResearchPortal!';

type AdminUser = { id: string; email?: string | null };

function ehmiConfig(): { base: string; key: string } | null {
  const url = env.EHMI_SUPABASE_URL;
  const key = env.EHMI_SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return { base: url.replace(/\/+$/, ''), key };
}

function headers(key: string): Record<string, string> {
  return { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
}

// Poveži partnera sa SVIM anketama (survey_partners PK = survey_id,partner_id).
// Idempotentno (merge-duplicates); svaki poziv re-osigurava pristup i novim anketama.
async function linkAllSurveys(base: string, key: string, userId: string): Promise<void> {
  const res = await fetch(`${base}/rest/v1/surveys?select=id`, { headers: headers(key) });
  if (!res.ok) return;
  const surveys = (await res.json()) as Array<{ id: string }>;
  if (surveys.length === 0) return;
  const rows = surveys.map((s) => ({ survey_id: s.id, partner_id: userId }));
  await fetch(`${base}/rest/v1/survey_partners?on_conflict=survey_id,partner_id`, {
    method: 'POST',
    headers: { ...headers(key), Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify(rows),
  });
}

// Pronađi postojećeg auth usera po emailu (GoTrue admin listanje — paginirano).
async function findAuthUserId(base: string, key: string, email: string): Promise<string | null> {
  for (let page = 1; page <= 10; page++) {
    const res = await fetch(`${base}/auth/v1/admin/users?page=${page}&per_page=1000`, { headers: headers(key) });
    if (!res.ok) return null;
    const data = (await res.json()) as { users?: AdminUser[] };
    const users = data.users ?? [];
    const match = users.find((u) => u.email?.toLowerCase() === email);
    if (match) return match.id;
    if (users.length < 1000) break;
  }
  return null;
}

/**
 * Kreira (ili osigurava) "partner" login na research portalu za zadani email.
 * - Već povezan partner/admin u `app_users` → no-op (ne diramo postojeće račune).
 * - Novi auth user → kreira se s dijeljenom lozinkom (email potvrđen) i linka kao partner.
 * - Postojeći auth user bez partner zapisa → linka se kao partner i postavlja dijeljena lozinka.
 * U svim slučajevima (osim skipped/error) partneru se dodjeljuje pristup SVIM anketama.
 * Fail-safe: bez EHMI env konfiguracije je no-op; sve greške se gutaju (vraća se status).
 */
export async function provisionResearchPartner(rawEmail: string): Promise<'skipped' | 'exists' | 'created' | 'linked' | 'error'> {
  const cfg = ehmiConfig();
  if (!cfg) return 'skipped';
  const email = (rawEmail || '').trim().toLowerCase();
  if (!email) return 'skipped';
  const { base, key } = cfg;

  try {
    // 1) Već proviziran? (admin ili partner) — ne diramo postojeće.
    const existingRes = await fetch(
      `${base}/rest/v1/app_users?email=eq.${encodeURIComponent(email)}&select=user_id,role`,
      { headers: headers(key) },
    );
    if (existingRes.ok) {
      const rows = (await existingRes.json()) as Array<{ user_id: string; role: string }>;
      if (rows.length > 0) {
        // Ne diramo postojeći račun (admin/partner), ali svejedno re-osiguramo pristup svim anketama.
        await linkAllSurveys(base, key, rows[0].user_id);
        return 'exists';
      }
    }

    // 2) Kreiraj auth usera s dijeljenom lozinkom (ili dohvati postojećeg).
    let userId: string | null = null;
    let created = false;
    const createRes = await fetch(`${base}/auth/v1/admin/users`, {
      method: 'POST',
      headers: headers(key),
      body: JSON.stringify({ email, password: RESEARCH_PASSWORD, email_confirm: true }),
    });
    if (createRes.ok) {
      const u = (await createRes.json()) as AdminUser;
      userId = u.id ?? null;
      created = true;
    } else if (createRes.status === 422 || createRes.status === 409) {
      // Email već postoji u auth.users (npr. raniji ispitanik ankete) — dohvati ID i postavi lozinku.
      userId = await findAuthUserId(base, key, email);
      if (userId) {
        await fetch(`${base}/auth/v1/admin/users/${userId}`, {
          method: 'PUT',
          headers: headers(key),
          body: JSON.stringify({ password: RESEARCH_PASSWORD, email_confirm: true }),
        });
      }
    } else {
      return 'error';
    }
    if (!userId) return 'error';

    // 3) Upsert "partner" zapisa u app_users (PK user_id).
    const upsertRes = await fetch(`${base}/rest/v1/app_users?on_conflict=user_id`, {
      method: 'POST',
      headers: { ...headers(key), Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({ user_id: userId, email, role: 'partner' }),
    });
    if (!upsertRes.ok) return 'error';

    // 4) Dodijeli pristup svim istraživanjima.
    await linkAllSurveys(base, key, userId);

    return created ? 'created' : 'linked';
  } catch {
    return 'error';
  }
}

/**
 * Uklanja "partner" pristup research portalu za zadani email (kad član više nije
 * punopravni trgovac/nuditelj — downgrade na FREE, PHYSICAL, SUSPENDED/EXPIRED/lead,
 * ili je član obrisan). Idempotentno i fail-safe.
 * - Nema `app_users` reda → no-op.
 * - Red je `admin` → NE dira se (ne brišemo admin račune).
 * - Red je `partner` → briše se `app_users` red (survey_partners cascade) i `auth.users`
 *   račun (identities cascade); ništa u EHMI-ju ne referencira auth.users pa je brisanje čisto.
 */
export async function deprovisionResearchPartner(rawEmail: string): Promise<'skipped' | 'absent' | 'kept_admin' | 'removed' | 'error'> {
  const cfg = ehmiConfig();
  if (!cfg) return 'skipped';
  const email = (rawEmail || '').trim().toLowerCase();
  if (!email) return 'skipped';
  const { base, key } = cfg;

  try {
    const res = await fetch(
      `${base}/rest/v1/app_users?email=eq.${encodeURIComponent(email)}&select=user_id,role`,
      { headers: headers(key) },
    );
    if (!res.ok) return 'error';
    const rows = (await res.json()) as Array<{ user_id: string; role: string }>;
    if (rows.length === 0) return 'absent';
    const partner = rows.find((r) => r.role === 'partner');
    if (!partner) return 'kept_admin';

    // 1) Obriši app_users partner red → survey_partners cascade.
    const delApp = await fetch(`${base}/rest/v1/app_users?user_id=eq.${partner.user_id}`, {
      method: 'DELETE',
      headers: { ...headers(key), Prefer: 'return=minimal' },
    });
    if (!delApp.ok) return 'error';

    // 2) Obriši auth.users račun (GoTrue admin) → identities cascade.
    await fetch(`${base}/auth/v1/admin/users/${partner.user_id}`, { method: 'DELETE', headers: headers(key) });

    return 'removed';
  } catch {
    return 'error';
  }
}
