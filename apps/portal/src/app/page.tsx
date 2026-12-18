'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { api } from '@/lib/api';

interface Profile {
  id: string;
  memberNumber: string | null;
  memberType: string;
  memberTier: string;
  status: string;
  website: string | null;
  extraWebshops?: string[];
  joinedAt: string | null;
  expiresAt: string | null;
  hasCertificate: boolean;
  hasAcademy: boolean;
  safeShopStatus: string | null;
  safeShopEmail: string | null;
  safeShopPassword: string | null;
  dateOfBirth: string | null;
  personalOib: string | null;
  personalAddress: string | null;
  personalZip: string | null;
  personalCity: string | null;
  personalCountry: string | null;
  personalPhone: string | null;
  personalNote: string | null;
  user: { firstName: string; lastName: string; email: string };
  company: {
    name: string; oib: string; address: string; city: string; zip?: string;
    country?: string; website?: string; phone?: string; email?: string; note?: string;
  };
  secondaryContact: SecondaryContact | null;
}
interface SecondaryContact {
  firstName: string | null; lastName: string | null; address: string | null;
  zip: string | null; city: string | null; country: string | null; oib: string | null;
  dateOfBirth: string | null; phone: string | null; email: string | null; note: string | null;
}
interface Perk { id: string; title: string; description: string | null; status: string; statusNote: string | null; quota: number | null; usedCount: number }
interface Perks { available: Perk[]; claimed: Perk[] }
interface EmailItem { id: string; subject: string; status: string | null; sentAt: string; to: string; body: string | null }
interface NotificationItem { id: string; type: string; title: string; message: string; isRead: boolean; createdAt: string }
interface OfferItem { id: string; offerNumber: string; amount: number; currency: string; status: string; validUntil: string; createdAt: string }
interface TicketConference {
  conference: { id: string; name: string; startDate: string; endDate: string; location: string | null; editDeadline: string | null; extraDiscount: number };
  editable: boolean;
  quota: { VIP: number; STANDARD: number };
  used: { VIP: number; STANDARD: number };
}
interface Ticket { id: string; fullName: string; jobTitle: string | null; email: string; phone: string; type: 'VIP' | 'STANDARD'; status: 'CONFIRMED' | 'PENDING' | 'CANCELLED'; token: string; checkedInAt: string | null }
interface AnalysisRecommendation { title: string; description: string; severity: 'high' | 'medium' | 'low' }
interface ChecklistItem { label: string; pass: boolean }
interface ChecklistGroup { group: string; items: ChecklistItem[] }
interface Criterion { label: string; score: number; max: number; note?: string }
interface Checkpoint { label: string; pass: boolean; note?: string }
interface AnalysisSection { heading: string; body: string }
interface AnalysisCategory {
  key: string; title: string; score: number; summary: string; recommendations: AnalysisRecommendation[];
  checklist?: ChecklistGroup[]; criteria?: Criterion[]; checkpoints?: Checkpoint[]; sections?: AnalysisSection[];
}
interface CoreWebVitals { lcp: number | null; inp: number | null; cls: number | null; passed: boolean; source: 'field' | 'lab' }
interface WebshopAnalysis { id: string; websiteUrl: string; status: string; overallScore: number | null; summary: string | null; result: AnalysisCategory[] | null; coreWebVitals?: CoreWebVitals | null; createdAt: string }
interface WebshopQuota { used: number; remaining: number; limit: number }
interface Membership {
  id: string; memberType: string; memberTier: string; status: string;
  website: string | null; company: { name: string; website: string | null };
}
interface Announcement { id: string; content: string; updatedAt: string }

// Aktivno članstvo (switcher webshopova) — dodaje ?memberId= na member API pozive.
// ID se čuva u localStorageu; na učitavanju se validira protiv /api/member/memberships.
function mq(path: string): string {
  if (typeof window === 'undefined') return path;
  const id = localStorage.getItem('selectedMemberId');
  return id ? `${path}${path.includes('?') ? '&' : '?'}memberId=${id}` : path;
}

// Normalizirani ključ webshopa (za usporedbu URL-ova bez protokola/www/kose crte)
function siteKey(u: string): string {
  return u.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '');
}
// Prikaz webshopa bez protokola/kose crte
function siteLabel(u: string): string {
  return u.replace(/^https?:\/\//, '').replace(/\/+$/, '');
}
// mq() + odabrani webshop za analizu (?website=)
function sq(path: string, site: string): string {
  const p = mq(path);
  return site ? `${p}${p.includes('?') ? '&' : '?'}website=${encodeURIComponent(site)}` : p;
}

const TYPE_LABELS: Record<string, string> = {
  WEB_TRADER: 'Web trgovac', SERVICE_PROVIDER: 'Nuditelj usluga', PHYSICAL: 'Fizički član',
};
const TIER_LABELS: Record<string, string> = { FREE: 'Besplatno', STANDARD: 'Standard', PREMIUM: 'Premium' };
// Analiza je "u tijeku" dok čeka u redu (PENDING) ili je worker obrađuje (RUNNING).
const isAnalysisActive = (status?: string) => status === 'PENDING' || status === 'RUNNING';
const STATUS_LABELS: Record<string, string> = { ACTIVE: 'Aktivno', PENDING: 'Na čekanju', EXPIRED: 'Isteklo', SUSPENDED: 'Pauzirano' };
const STATUS_STYLES: Record<string, string> = {
  ACTIVE: 'bg-success-light text-success', PENDING: 'bg-gray-100 text-gray-600',
  EXPIRED: 'bg-danger-light text-danger', SUSPENDED: 'bg-warning-light text-warning',
};
const OFFER_STATUS_LABELS: Record<string, string> = {
  SENT: 'Poslano', ACCEPTED: 'Prihvaćeno', DECLINED: 'Odbijeno',
  EXPIRED: 'Isteklo', NO_RESPONSE: 'Bez odgovora', DRAFT: 'Nacrt',
};
const SEVERITY_DOT: Record<string, string> = {
  high: 'bg-danger', medium: 'bg-warning', low: 'bg-gray-400',
};

function fmtDate(d: string | null) {
  if (!d) return '—';
  const date = new Date(d);
  return isNaN(date.getTime()) ? '—' : date.toLocaleDateString('hr-HR');
}
function fmtCurrency(amount: number, currency = 'EUR') {
  return new Intl.NumberFormat('hr-HR', { style: 'currency', currency }).format(amount);
}
// Hrvatska množina riječi "ulaznica": 1 ulaznica, 2-4 ulaznice, 0/5+ ulaznica
function pluralUlaznica(n: number) {
  if (n % 10 === 1 && n % 100 !== 11) return 'ulaznica';
  if (n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14)) return 'ulaznice';
  return 'ulaznica';
}
// Renderira tekst obavijesti s inline markdown linkovima [tekst](url) u sigurne React
// čvorove (bez dangerouslySetInnerHTML → nema XSS-a). Dozvoljeni su samo http(s)/mailto.
function renderAnnouncement(content: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const re = /\[([^\]]+)\]\(([^)\s]+)\)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(content)) !== null) {
    if (m.index > last) nodes.push(content.slice(last, m.index));
    const [, label, url] = m;
    if (/^(https?:\/\/|mailto:)/i.test(url)) {
      nodes.push(
        <a key={i++} href={url} target="_blank" rel="noopener noreferrer" className="font-bold underline underline-offset-2 hover:opacity-80">
          {label}
        </a>,
      );
    } else {
      nodes.push(label);
    }
    last = re.lastIndex;
  }
  if (last < content.length) nodes.push(content.slice(last));
  return nodes;
}

// Kompaktni datum bez razmaka: 13.10.2026.
function fmtDateCompact(d: string | null) {
  if (!d) return '—';
  const date = new Date(d);
  if (isNaN(date.getTime())) return '—';
  return `${String(date.getDate()).padStart(2, '0')}.${String(date.getMonth() + 1).padStart(2, '0')}.${date.getFullYear()}.`;
}

export default function PortalHome() {
  const router = useRouter();
  const { user, isAuthenticated, isLoading, isImpersonating, logout } = useAuth();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [emails, setEmails] = useState<EmailItem[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [offers, setOffers] = useState<OfferItem[]>([]);
  const [ticketConf, setTicketConf] = useState<TicketConference | null>(null);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [loading, setLoading] = useState(true);
  const [profileErrorCode, setProfileErrorCode] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [preview, setPreview] = useState<EmailItem | null>(null);
  const [editing, setEditing] = useState(false);
  const [analysis, setAnalysis] = useState<WebshopAnalysis | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [analysisError, setAnalysisError] = useState('');
  const [quota, setQuota] = useState<WebshopQuota | null>(null);
  // Odabrani webshop za analizu (član s više webshopova na istom članstvu bira koji analizira).
  // Prazno = prvi/zadani (webshop članstva, inače web tvrtke) — isto što API vraća bez parametra.
  const [analysisSite, setAnalysisSite] = useState('');
  const [perks, setPerks] = useState<Perks | null>(null);
  const [memberships, setMemberships] = useState<Membership[]>([]);
  const [memberId, setMemberId] = useState<string>('');
  // Globalna obavijest (traka) koju admin postavlja za sve članove; zatvara se klikom na X.
  const [announcement, setAnnouncement] = useState<Announcement | null>(null);
  const [announcementDismissed, setAnnouncementDismissed] = useState(false);

  // Guard
  useEffect(() => {
    if (isLoading) return;
    if (!isAuthenticated) { router.replace('/login'); return; }
    if (user && user.role !== 'MEMBER') { window.location.href = '/admin'; }
  }, [isLoading, isAuthenticated, user, router]);

  // Globalna obavijest — dohvaća se jednom (nije vezana uz odabrano članstvo).
  // Zatvaranje se pamti po `updatedAt`: admin izmjena teksta ponovno prikaže traku.
  useEffect(() => {
    if (isLoading || !isAuthenticated || (user && user.role !== 'MEMBER')) return;
    api.get<Announcement | null>('/api/member/announcement').then((res) => {
      if (res.success && res.data) {
        setAnnouncement(res.data);
        const dismissed = localStorage.getItem('dismissedAnnouncement');
        setAnnouncementDismissed(dismissed === res.data.updatedAt);
      } else {
        setAnnouncement(null);
      }
    });
  }, [isLoading, isAuthenticated, user]);

  function dismissAnnouncement() {
    if (announcement) localStorage.setItem('dismissedAnnouncement', announcement.updatedAt);
    setAnnouncementDismissed(true);
  }

  useEffect(() => {
    if (isLoading || !isAuthenticated || (user && user.role !== 'MEMBER')) return;
    (async () => {
      setLoading(true);
      setProfileErrorCode(null);
      // Reset podataka prethodnog članstva (switcher) da ne ostanu stari prikazi
      setEmails([]); setOffers([]); setTicketConf(null); setTickets([]);
      setAnalysis(null); setQuota(null); setPerks(null); setAnalysisError(''); setAnalysisSite('');

      // Sva članstva korisnika (više webshopova) → odaberi spremljeno ili prvo
      const ms = await api.get<Membership[]>('/api/member/memberships');
      if (ms.success && ms.data && ms.data.length > 0) {
        setMemberships(ms.data);
        const saved = localStorage.getItem('selectedMemberId');
        const mid = saved && ms.data.some((m) => m.id === saved) ? saved : ms.data[0].id;
        localStorage.setItem('selectedMemberId', mid);
        setMemberId(mid);
      } else if (ms.success) {
        localStorage.removeItem('selectedMemberId');
      }

      const [p, e, n, o, tc, wa, wq, pk] = await Promise.all([
        api.get<Profile>(mq('/api/member/profile')),
        api.get<EmailItem[]>(mq('/api/member/emails')),
        api.get<NotificationItem[]>('/api/notifications?limit=20'),
        api.get<OfferItem[]>(mq('/api/member/offers')),
        api.get<TicketConference | null>(mq('/api/member/conferences/active')),
        api.get<WebshopAnalysis | null>(mq('/api/member/webshop-analysis')),
        api.get<WebshopQuota | null>(mq('/api/member/webshop-analysis/quota')),
        api.get<Perks>(mq('/api/member/perks')),
      ]);
      if (p.success && p.data) setProfile(p.data);
      else setProfileErrorCode(p.error?.code || 'UNKNOWN');
      if (e.success && e.data) setEmails(e.data);
      if (n.success && n.data) setNotifications(n.data);
      if (o.success && o.data) setOffers(o.data);
      if (tc.success && tc.data) {
        setTicketConf(tc.data);
        const t = await api.get<Ticket[]>(mq(`/api/member/conferences/${tc.data.conference.id}/tickets`));
        if (t.success && t.data) setTickets(t.data);
      }
      if (wa.success && wa.data) setAnalysis(wa.data);
      if (wq.success && wq.data) setQuota(wq.data);
      if (pk.success && pk.data) setPerks(pk.data);
      // Član s više webshopova: početni prikaz mora biti analiza PRVOG webshopa (aktivni tab),
      // a generički dohvat gore vraća zadnju analizu bilo kojeg — dohvati je zato ciljano.
      if (p.success && p.data) {
        const sites = [p.data.website, p.data.company.website, ...(p.data.extraWebshops ?? [])]
          .filter((v): v is string => !!v && !!v.trim())
          .filter((v, i, arr) => arr.findIndex((x) => siteKey(x) === siteKey(v)) === i);
        if (sites.length > 1) {
          const first = await api.get<WebshopAnalysis | null>(sq('/api/member/webshop-analysis', sites[0]));
          if (first.success) setAnalysis(first.data ?? null);
        }
      }
      setLoading(false);
      // Ako je analiza pokrenuta u prethodnom posjetu i još traje, nastavi pollati.
      // PENDING = čeka u redu, RUNNING = worker je već obrađuje.
      if (wa.success && isAnalysisActive(wa.data?.status)) pollAnalysis();
    })();
  }, [isLoading, isAuthenticated, user, reloadKey]);

  function switchMembership(id: string) {
    localStorage.setItem('selectedMemberId', id);
    setMemberId(id);
    setReloadKey((k) => k + 1);
  }

  async function refreshTickets() {
    if (!ticketConf) return;
    const [t, tc] = await Promise.all([
      api.get<Ticket[]>(mq(`/api/member/conferences/${ticketConf.conference.id}/tickets`)),
      api.get<TicketConference | null>(mq('/api/member/conferences/active')),
    ]);
    if (t.success && t.data) setTickets(t.data);
    if (tc.success && tc.data) setTicketConf(tc.data);
  }

  async function markAllNotificationsRead() {
    const res = await api.post('/api/notifications/mark-all-read');
    if (res.success) setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
  }

  // Webshopovi dostupni za analizu (glavni + web tvrtke + dodatni webshopovi člana, bez duplikata)
  const analysisSites: string[] = profile
    ? [profile.website, profile.company.website, ...(profile.extraWebshops ?? [])]
        .filter((v): v is string => !!v && !!v.trim())
        .filter((v, i, arr) => arr.findIndex((x) => siteKey(x) === siteKey(v)) === i)
    : [];
  const activeAnalysisSite = analysisSite || analysisSites[0] || '';

  // Promjena odabranog webshopa → dohvati njegovu zadnju analizu i kvotu
  async function switchAnalysisSite(site: string) {
    if (siteKey(site) === siteKey(activeAnalysisSite)) return;
    setAnalysisSite(site);
    setAnalysisError('');
    const [a, q] = await Promise.all([
      api.get<WebshopAnalysis | null>(sq('/api/member/webshop-analysis', site)),
      api.get<WebshopQuota | null>(sq('/api/member/webshop-analysis/quota', site)),
    ]);
    setAnalysis(a.success ? (a.data ?? null) : null);
    setQuota(q.success ? (q.data ?? null) : null);
  }

  async function refreshQuota() {
    const res = await api.get<WebshopQuota | null>(sq('/api/member/webshop-analysis/quota', activeAnalysisSite));
    if (res.success && res.data) setQuota(res.data);
  }

  // Periodički provjerava spremljenu analizu dok ne postane COMPLETED/FAILED.
  // Analizu izvršava worker na serveru (POST je samo stavlja u red), pa je prozor širi:
  // do ~1 min čekanja na worker + do ~5 min same analize.
  async function pollAnalysis(maxMs = 600000) {
    setAnalyzing(true);
    const start = Date.now();
    while (Date.now() - start < maxMs) {
      await new Promise((r) => setTimeout(r, 5000));
      const res = await api.get<WebshopAnalysis | null>(sq('/api/member/webshop-analysis', activeAnalysisSite));
      if (res.success && res.data) {
        if (res.data.status === 'COMPLETED') { setAnalysis(res.data); setAnalyzing(false); refreshQuota(); return; }
        if (res.data.status === 'FAILED') {
          setAnalysis(res.data);
          setAnalysisError('Analiza nije uspjela. Pokušajte ponovno.');
          setAnalyzing(false);
          return;
        }
      }
    }
    setAnalyzing(false);
    setAnalysisError('Analiza traje duže nego inače — osvježite stranicu za koju minutu.');
  }

  async function runAnalysis() {
    setAnalysisError('');
    setAnalyzing(true);
    // Pokreni analizu (na serveru se izvršava sinkrono, ~1 min). Šalje se i odabrani
    // webshop — član s više webshopova ima kvotu za svaki zasebno.
    const res = await api.post<WebshopAnalysis>(mq('/api/member/webshop-analysis'), activeAnalysisSite ? { website: activeAnalysisSite } : undefined);
    if (res.success && res.data?.status === 'COMPLETED') {
      setAnalysis(res.data);
      setAnalyzing(false);
      refreshQuota();
      return;
    }
    // Brze, tvrde greške (neaktivan član / bez web adrese) — odmah prikaži, bez pollanja.
    if (!res.success && res.error && res.error.code !== 'CONFLICT' && res.error.code !== 'NETWORK_ERROR') {
      setAnalysisError(res.error.message || 'Analiza nije uspjela. Pokušajte ponovno kasnije.');
      setAnalyzing(false);
      return;
    }
    // U tijeku / prekinuta duga veza → dohvati spremljeni rezultat pollanjem.
    await pollAnalysis();
  }

  // Preuzimanje analize kao PDF preko ispisa preglednika (korisnik odabere "Spremi kao PDF").
  function downloadAnalysisPdf() {
    document
      .querySelectorAll<HTMLDetailsElement>('#analiza-print details')
      .forEach((d) => { d.open = true; });
    const prevTitle = document.title;
    const analysisTitle = profile?.memberType === 'SERVICE_PROVIDER' ? 'Analiza online prisutnosti' : 'Analiza webshopa';
    document.title = `${analysisTitle} - ${analysis?.websiteUrl ?? ''}`.replace(/https?:\/\//, '');
    window.print();
    document.title = prevTitle;
  }

  if (isLoading || !isAuthenticated || (user && user.role !== 'MEMBER')) {
    return <div className="flex min-h-screen items-center justify-center text-gray-500">Učitavanje...</div>;
  }

  return (
    <div className="min-h-screen bg-gray-50">
      {/* Admin testni način ("Logiraj se kao član") — vidljiva traka + izlaz natrag u admin */}
      {isImpersonating && (
        <div className="flex items-center justify-between gap-3 bg-amber-500 px-4 py-2 text-sm font-semibold text-white">
          <span>
            Admin testni način — portal pregledavate kao {user?.firstName} {user?.lastName} ({user?.email})
          </span>
          <button onClick={logout} className="shrink-0 rounded-md bg-white/20 px-3 py-1 text-xs font-bold uppercase tracking-wide transition hover:bg-white/30">
            Izađi
          </button>
        </div>
      )}

      {/* Header */}
      <header className="flex h-16 items-center justify-between border-b border-gray-200 bg-white px-4 sm:px-6">
        <img src="/logo.png" alt="eCommerce Hrvatska" className="h-8 w-auto" />
        <div className="flex items-center gap-3">
          <span className="hidden text-sm text-gray-600 sm:inline">
            {profile?.user.firstName} {profile?.user.lastName}
          </span>
          <button
            onClick={logout}
            className="rounded-lg border border-gray-200 px-3 py-1.5 text-sm text-gray-600 transition hover:bg-gray-50"
          >
            Odjava
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-4xl space-y-6 p-4 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">Dobrodošli{profile ? `, ${profile.user.firstName}` : ''}!</h1>
            <p className="mt-1 text-sm text-gray-500">Pregled vašeg članstva u Udruzi eCommerce Hrvatska</p>
          </div>
          {memberships.length > 1 && (
            <div className="w-full sm:w-auto">
              <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-gray-500">Webshop / članstvo</label>
              <select
                value={memberId}
                onChange={(e) => switchMembership(e.target.value)}
                className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-900 sm:w-72"
              >
                {memberships.map((m) => {
                  const site = (m.website || m.company.website || '').replace(/^https?:\/\//, '').replace(/\/+$/, '');
                  return (
                    <option key={m.id} value={m.id}>
                      {site || m.company.name} — {TYPE_LABELS[m.memberType] || m.memberType} ({TIER_LABELS[m.memberTier] || m.memberTier})
                    </option>
                  );
                })}
              </select>
            </div>
          )}
        </div>

        {loading ? (
          <div className="rounded-xl border border-gray-200 bg-white p-8 text-center text-gray-400">Učitavanje podataka...</div>
        ) : !profile ? (
          profileErrorCode === 'NETWORK_ERROR' ? (
            <div className="space-y-4 rounded-xl border border-gray-200 bg-white p-8 text-center text-gray-500">
              <p>Ne mogu se spojiti na server. Provjerite vezu i pokušajte ponovno.</p>
              <button
                onClick={() => setReloadKey((k) => k + 1)}
                className="rounded-lg bg-primary px-5 py-2 text-sm font-semibold text-white transition hover:opacity-90"
              >
                Pokušaj ponovno
              </button>
            </div>
          ) : (
            <div className="rounded-xl border border-gray-200 bg-white p-8 text-center text-gray-500">
              Profil člana nije pronađen.
            </div>
          )
        ) : (
          <>
            {/* Pregled članstva — stalno vidljiva traka (ključni podaci na prvu) + member bedž */}
            <div className="flex flex-col gap-4 sm:flex-row sm:items-stretch">
              <section className="flex-1 rounded-xl bg-primary px-5 py-4 text-white">
                <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
                  <StripItem label="Tip članstva" value={TYPE_LABELS[profile.memberType] || profile.memberType} />
                  <StripItem label="Razina" value={TIER_LABELS[profile.memberTier] || profile.memberTier} />
                  <div>
                    <p className="text-[11px] uppercase tracking-wide text-white/70">Status</p>
                    <span className={`mt-0.5 inline-block rounded-full px-2.5 py-0.5 text-xs font-bold ${STATUS_STYLES[profile.status] || 'bg-gray-100 text-gray-600'}`}>
                      {STATUS_LABELS[profile.status] || profile.status}
                    </span>
                  </div>
                  <div className="hidden flex-1 sm:block" />
                  <StripItem label="Član od" value={fmtDate(profile.joinedAt)} />
                  <StripItem label="Vrijedi do" value={fmtDate(profile.expiresAt)} />
                  {profile.memberNumber && <StripItem label="Članski broj" value={profile.memberNumber} />}
                  <StripItem label="Certifikat" value={profile.hasCertificate ? 'Da' : '—'} />
                </div>
              </section>

              {/* Member bedž za prikaz na webu člana — svi punopravni članovi (Premium dobiva zlatni) */}
              {profile.memberTier !== 'FREE' && (() => {
                const isPremium = profile.memberTier === 'PREMIUM';
                const badgeSrc = isPremium ? '/premium-member-badge.png' : '/member-badge.png';
                const badgeAlt = isPremium ? 'eCommerce Hrvatska Premium Member' : 'eCommerce Hrvatska Member';
                const fileName = isPremium
                  ? 'eCommerce-Hrvatska-Premium-Member-badge.png'
                  : 'eCommerce-Hrvatska-Member-badge.png';
                return (
                  <section className="flex shrink-0 flex-col items-center justify-center gap-2 rounded-xl border border-gray-200 bg-white px-5 py-4 sm:w-48">
                    <img src={badgeSrc} alt={badgeAlt} className="h-28 w-28 object-contain" />
                    <a
                      href={badgeSrc}
                      download={fileName}
                      className="text-xs font-bold uppercase tracking-wide text-primary hover:underline"
                    >
                      Preuzmi ovdje
                    </a>
                  </section>
                );
              })()}
            </div>

            {/* Globalna obavijest administratora — narančasta traka, centrirano, zatvara se na X */}
            {announcement && announcement.content.trim() && !announcementDismissed && (
              <section className="relative rounded-xl bg-amber-500 px-10 py-3 text-center text-sm font-semibold text-white">
                <p className="leading-relaxed">{renderAnnouncement(announcement.content.trim())}</p>
                <button
                  onClick={dismissAnnouncement}
                  aria-label="Zatvori obavijest"
                  className="absolute right-2 top-2 rounded-md p-1 text-white/80 transition hover:bg-white/20 hover:text-white"
                >
                  <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
                  </svg>
                </button>
              </section>
            )}

            {/* Rubrika: Podaci o članu */}
            <Rubrika title="Podaci o članu" subtitle={profile.company.name} icon="👤">
              <div className="mb-4 flex items-center justify-end">
                <button
                  onClick={() => setEditing(true)}
                  className="shrink-0 rounded-md border border-gray-300 bg-gray-50 px-4 py-1.5 text-sm font-medium text-primary transition hover:bg-gray-100"
                >
                  Uredi podatke
                </button>
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Info label="Ime i prezime" value={`${profile.user.firstName} ${profile.user.lastName}`} />
                <Info label="Email" value={profile.user.email} />
                <Info label="Tvrtka" value={profile.company.name} />
                <Info label="OIB tvrtke" value={profile.company.oib} />
                <Info label="Adresa tvrtke" value={[profile.company.address, profile.company.zip, profile.company.city].filter(Boolean).join(', ') || '—'} />
                <Info label="Web trgovina" value={profile.website || profile.company.website || '—'} />
                {profile.company.phone && <Info label="Telefon tvrtke" value={profile.company.phone} />}
                {profile.company.email && <Info label="E-mail web trgovine" value={profile.company.email} />}
              </div>
              {profile.secondaryContact && <SecondaryContactView contact={profile.secondaryContact} />}
            </Rubrika>

            {/* Rubrika: Tjedni pregled eCommerce novosti — sadržaj uskoro */}
            <Rubrika
              title="Tjedni pregled eCommerce novosti"
              subtitle="Powered by Determ"
              icon="📰"
              accent="gold"
              meta={<span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-amber-800">Uskoro</span>}
            >
              <div className="py-6 text-center">
                <p className="text-sm font-semibold text-gray-900">Uskoro</p>
                <p className="mx-auto mt-1.5 max-w-md text-sm leading-relaxed text-gray-500">
                  Ovdje ćete svaki tjedan dobivati sažetak najvažnijih eCommerce novosti u Hrvatskoj — regulativa i
                  porezi, domaći webshopovi, strane platforme, dostava i logistika, plaćanja te kupci i trendovi.
                </p>
              </div>
            </Rubrika>

            {/* Rubrika: Istraživanja udruge — pristupni podaci za research portal.
                Fizičke osobe (PHYSICAL) nemaju pristup research portalu, pa im se rubrika ne prikazuje. */}
            {(profile.memberType === 'WEB_TRADER' || profile.memberType === 'SERVICE_PROVIDER') && (
            <Rubrika
              title="Istraživanja udruge"
              subtitle="research.ecommerce.hr"
              icon="🔬"
            >
              {profile.memberTier !== 'FREE' && profile.status === 'ACTIVE' ? (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <p className="text-xs text-gray-500">Prijava</p>
                    <a
                      href="https://research.ecommerce.hr/"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-0.5 block font-medium text-primary underline hover:no-underline"
                    >
                      https://research.ecommerce.hr/
                    </a>
                  </div>
                  <Info label="Email" value={profile.user.email} />
                  <div>
                    <p className="text-xs text-gray-500">Lozinka</p>
                    <p className="mt-0.5 font-medium text-gray-900">eCommerceHrvatskaResearchPortal!</p>
                  </div>
                </div>
              ) : (
                <div className="rounded-lg border border-gray-100 bg-gray-50 p-4">
                  <p className="text-sm leading-relaxed text-gray-600">
                    Pristup istraživanjima Udruge dostupan je punopravnim (Standard) i Premium članovima.
                    Nadogradite članstvo kako biste dobili pristupne podatke za research portal —{' '}
                    <a href="mailto:udruga@ecommerce.hr" className="font-medium text-primary underline hover:no-underline">
                      udruga@ecommerce.hr
                    </a>
                    .
                  </p>
                </div>
              )}
            </Rubrika>
            )}

            {/* Rubrika: Benefiti člana (npr. Premium: eCommerce Akademija / PR objave) */}
            {perks && perks.available.length + perks.claimed.length > 0 && (
              <Rubrika
                title="Vaši benefiti"
                icon="🎁"
                meta={<span className="rounded-full bg-gray-100 px-2.5 py-0.5 text-[11px] font-medium text-gray-600">{perks.available.length + perks.claimed.length}</span>}
              >
                <div className="space-y-3">
                  {[...perks.available, ...perks.claimed].map((perk) => (
                    <div key={perk.id} className="rounded-lg border border-gray-100 bg-gray-50 p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-sm font-semibold text-gray-900">{perk.title}</p>
                        {perk.quota !== null ? (
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                              perk.quota - perk.usedCount > 0 ? 'bg-success-light text-success' : 'bg-gray-100 text-gray-500'
                            }`}
                          >
                            Slobodno {Math.max(0, perk.quota - perk.usedCount)}/{perk.quota}
                          </span>
                        ) : perk.status !== 'AVAILABLE' ? (
                          <span className="rounded-full bg-success-light px-2.5 py-0.5 text-xs font-medium text-success">
                            {perk.statusNote || 'Iskorišteno'}
                          </span>
                        ) : null}
                      </div>
                      {perk.description && <p className="mt-1 text-xs text-gray-500">{perk.description}</p>}
                    </div>
                  ))}
                </div>
                <p className="mt-3 text-xs text-gray-500">
                  Zatražite svoj benefit na email{' '}
                  <a href="mailto:udruga@ecommerce.hr" className="font-medium text-primary hover:underline">
                    udruga@ecommerce.hr
                  </a>
                </p>
              </Rubrika>
            )}

            {/* Osobe za ulaznice (konferencija) — skriveno za FREE članove */}
            {profile.memberTier !== 'FREE' && ticketConf && (
              <TicketsSection
                data={ticketConf}
                tickets={tickets}
                isActiveMember={profile.status === 'ACTIVE'}
                onChanged={refreshTickets}
              />
            )}

            {/* Rubrika: Safe Shop — info za web trgovce + pristupni podaci (email/lozinka) kad postoje */}
            {(profile.memberType === 'WEB_TRADER' || profile.safeShopEmail || profile.safeShopPassword) && (
              <Rubrika
                title="Safe Shop"
                icon="🛡️"
                accent="emerald"
                meta={(profile.safeShopEmail || profile.safeShopPassword)
                  ? <span className="rounded-full bg-success-light px-2.5 py-0.5 text-[11px] font-medium text-success">Dostupno</span>
                  : undefined}
              >
                <p className="text-sm leading-relaxed text-gray-600">
                  Pokažite kupcima da vam mogu vjerovati i prikažite Safe Shop oznaku povjerenja na svom
                  webshopu! Svi certificirani webshopovi imaju mogućnost automatskog prikupljanja recenzija
                  svojih kupaca. Safe shop certifikacija je besplatna za sve punopravne članove.{' '}
                  <a
                    href="https://docs.google.com/document/d/1CsNfNtlTKOCqF5cpBUqvdxxlNC4_QZysEPh8PwxSJj0/edit?tab=t.0"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-medium text-primary underline hover:no-underline"
                  >
                    Preuzmi Safe Shop upute za korištenje ovdje.
                  </a>
                </p>

                {/* Pristupni podaci — email + lozinka za prijavu na Safe Shop (unosi ih administrator) */}
                {(profile.safeShopEmail || profile.safeShopPassword) && (
                  <div className="mt-5 border-t border-gray-100 pt-5">
                    <p className="mb-3 text-xs font-semibold uppercase tracking-wide text-gray-500">Pristupni podaci za prijavu</p>
                    <div className="mb-4">
                      <p className="text-xs text-gray-500">Prijava</p>
                      <a
                        href="https://safeshop.hr/user/login/"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-0.5 block font-medium text-primary underline hover:no-underline"
                      >
                        https://safeshop.hr/user/login/
                      </a>
                    </div>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <Info label="Email za prijavu" value={profile.safeShopEmail || '—'} />
                      <div>
                        <p className="text-xs text-gray-500">Lozinka za prijavu</p>
                        <p className="mt-0.5 font-medium text-gray-900">{profile.safeShopPassword || '—'}</p>
                      </div>
                    </div>
                  </div>
                )}
              </Rubrika>
            )}

            {/* Rubrika: Stručna analiza (AI) — Web trgovci: webshop; Nuditelji: online prisutnost. Skriveno za FREE članove */}
            {profile.memberTier !== 'FREE' && (profile.memberType === 'WEB_TRADER' || profile.memberType === 'SERVICE_PROVIDER') && (
            <Rubrika
              title={profile.memberType === 'SERVICE_PROVIDER' ? 'Stručna analiza online prisutnosti' : 'Stručna analiza webshopa'}
              icon="📊"
              meta={analysis && analysis.status === 'COMPLETED' && analysis.overallScore != null
                ? <span className="rounded-full bg-success-light px-2.5 py-0.5 text-[11px] font-semibold text-success">Ocjena {Math.round(analysis.overallScore)}</span>
                : undefined}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-xs text-gray-500">
                    {profile.memberType === 'SERVICE_PROVIDER' ? (
                      <>Besplatna AI analiza vaše online prisutnosti u 3 područja žirija: Best Web, Best Copy i Best Marketing.</>
                    ) : (
                      <>Besplatna AI analiza vašeg webshopa po 6 područja: UX, CRO &amp; Content, SEO, Buyer&apos;s Journey, Analytics i Legal.</>
                    )}
                  </p>
                  <p className="mt-2 max-w-2xl text-xs leading-relaxed text-gray-500">
                    {profile.memberType === 'SERVICE_PROVIDER' ? (
                      <>
                        AI model radi po kriterijima žirija Udruge iz Stručne analize webova za nuditelje
                        (lipanj 2025.): ocjena prezentacije ponude, dizajna, osnovnog SEO-a i brzine (Best
                        Web), analiza copyja (Best Copy) te marketinških signala (Best Marketing). Zbog
                        napretka AI alata ručne analize više ne radimo, no svaki član ima pravo na AI analize
                        godišnje prema paketu članstva (Standard 2, Premium 12).
                      </>
                    ) : (
                      <>
                        AI model je treniran na bazi 73 webshopa koji su sudjelovali u zadnjem eCommAwards
                        natjecanju (travanj 2025.) —{' '}
                        <a
                          href="https://ecommerce.hr/proglasenjem-najboljih-web-trgovaca-udruga-ecommerce-hrvatska-proslavila-10-godina-rada/"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-primary underline hover:no-underline"
                        >
                          pogledajte izvještaj
                        </a>
                        . Zbog napretka AI alata ručne analize više ne radimo, no svaki član ima pravo na AI
                        analize godišnje prema paketu članstva (Standard 2, Premium 12).
                      </>
                    )}
                  </p>
                </div>
                {profile.status === 'ACTIVE' && (profile.website || profile.company.website) && (
                  <div className="flex shrink-0 flex-col items-end gap-1.5">
                    <button
                      onClick={runAnalysis}
                      disabled={analyzing || quota?.remaining === 0}
                      className="rounded-md border border-gray-300 bg-gray-50 px-5 py-2 text-sm font-semibold uppercase tracking-wide text-primary transition hover:bg-gray-100 disabled:opacity-50"
                    >
                      {analyzing ? 'Analiziram…' : analysis ? 'Pokreni ponovno' : 'Aktiviraj besplatnu analizu'}
                    </button>
                    {quota && (
                      <>
                        <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                          Preostalo analiza {quota.remaining}/{quota.limit}
                        </p>
                        <p className="max-w-[220px] text-right text-[11px] leading-snug text-gray-400">
                          Dostupno: {quota.limit} {quota.limit === 1 ? 'analiza' : quota.limit < 5 ? 'analize' : 'analiza'} godišnje po webshopu.
                        </p>
                      </>
                    )}
                  </div>
                )}
              </div>

              {/* Član s više webshopova (webshop članstva + web tvrtke) bira koji analizira — svaki ima vlastitu kvotu */}
              {analysisSites.length > 1 && (
                <div className="mt-4 flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wide text-gray-500">Webshop za analizu:</span>
                  {analysisSites.map((site) => {
                    const active = siteKey(site) === siteKey(activeAnalysisSite);
                    return (
                      <button
                        key={site}
                        onClick={() => switchAnalysisSite(site)}
                        disabled={analyzing}
                        className={`rounded-full border px-3 py-1 text-xs font-medium transition disabled:opacity-50 ${
                          active ? 'border-primary bg-primary text-white' : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50'
                        }`}
                      >
                        {siteLabel(site)}
                      </button>
                    );
                  })}
                </div>
              )}

              {profile.status !== 'ACTIVE' ? (
                <p className="mt-4 rounded-md bg-amber-50 px-4 py-3 text-sm font-medium text-amber-700">
                  Produžite članstvo da biste pokrenuli besplatnu analizu.{' '}
                  <a href="mailto:udruga@ecommerce.hr" className="underline font-semibold">Kontaktirajte nas za obnovu</a>
                </p>
              ) : !(profile.website || profile.company.website) ? (
                <p className="mt-4 text-sm text-gray-500">
                  Dodajte web adresu tvrtke (u podacima o članu) da biste mogli pokrenuti analizu.
                </p>
              ) : analyzing ? (
                <div className="mt-4 flex items-center gap-3 rounded-lg border border-gray-100 bg-gray-50 px-4 py-6 text-sm text-gray-500">
                  <span className="h-4 w-4 animate-spin rounded-full border-2 border-gray-300 border-t-primary" />
                  {profile.memberType === 'SERVICE_PROVIDER'
                    ? 'Analiziram online prisutnost (Best Web, Best Copy, Best Marketing), ovo može potrajati nekoliko minuta…'
                    : 'Analiziram webshop po 6 područja, ovo može potrajati nekoliko minuta…'}
                </div>
              ) : analysisError ? (
                <p className="mt-4 rounded-md bg-danger-light px-4 py-3 text-sm font-medium text-danger">{analysisError}</p>
              ) : analysis && analysis.result ? (
                <div id="analiza-print" className="mt-5 space-y-5">
                  {/* Zaglavlje vidljivo samo u PDF ispisu */}
                  <div className="print-only mb-4 border-b border-gray-200 pb-3">
                    <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.5px', color: '#1B365D', textTransform: 'uppercase', margin: 0 }}>
                      Made by members.ecommerce.hr AI Model
                    </p>
                    <p style={{ fontSize: 10, color: '#888', margin: '4px 0 0' }}>
                      Napomena: ovo je automatska AI procjena izrađena {fmtDate(analysis.createdAt)} i služi kao
                      smjernica te ne zamjenjuje detaljnu stručnu analizu žirija Udruge. Pojedine informacije mogu
                      biti netočne ili nepotpune — preporučujemo da nalaze i preporuke provjerite sa svojim
                      konzultantima prije donošenja poslovnih odluka.
                    </p>
                    <img src="/logo-full.png" alt="eCommerce Hrvatska" style={{ height: 48, marginTop: 10 }} />
                    <h1 style={{ fontSize: 18, fontWeight: 700, marginTop: 8 }}>
                      {profile.memberType === 'SERVICE_PROVIDER' ? 'Stručna analiza online prisutnosti' : 'Stručna analiza webshopa'}
                    </h1>
                    <p style={{ fontSize: 12, color: '#555', margin: 0 }}>{analysis.websiteUrl}</p>
                    <p style={{ fontSize: 12, color: '#555', margin: 0 }}>
                      Analiza izrađena: {fmtDate(analysis.createdAt)}
                    </p>
                  </div>
                  {/* Napomena vidljiva i na ekranu, odmah na vrhu */}
                  <p className="no-print rounded-md bg-amber-50 px-3 py-2 text-[11px] leading-relaxed text-amber-800">
                    <strong>Made by members.ecommerce.hr AI Model.</strong> Ovo je automatska AI procjena izrađena{' '}
                    {fmtDate(analysis.createdAt)} i služi kao smjernica — ne zamjenjuje detaljnu stručnu analizu
                    žirija Udruge. Pojedine informacije mogu biti netočne ili nepotpune; preporučujemo da nalaze
                    provjerite sa svojim konzultantima prije donošenja poslovnih odluka.
                  </p>
                  <div className="flex items-center gap-4 border-b border-gray-100 pb-5">
                    <ScoreBadge score={analysis.overallScore ?? 0} />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-gray-900">Ukupna ocjena</p>
                      {analysis.summary && <p className="mt-0.5 text-sm text-gray-600">{analysis.summary}</p>}
                      <p className="mt-1 text-xs text-gray-400">Analizirano {fmtDate(analysis.createdAt)}</p>
                    </div>
                    <button
                      onClick={downloadAnalysisPdf}
                      className="no-print shrink-0 self-start rounded-md border border-gray-300 bg-gray-50 px-3 py-1.5 text-xs font-semibold text-primary transition hover:bg-gray-100"
                    >
                      Preuzmi PDF
                    </button>
                  </div>
                  {/* Presjek ocjena po kategorijama */}
                  <div className="border-b border-gray-100 pb-5">
                    <p className="mb-3 text-sm font-semibold text-gray-900">Presjek ocjena po kategorijama</p>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                      {analysis.result.map((cat) => (
                        <div key={cat.key} className="flex items-center justify-between rounded-md border border-gray-100 px-3 py-2">
                          <span className="truncate pr-2 text-xs font-medium text-gray-700">{cat.title}</span>
                          <span className={`shrink-0 text-sm font-bold ${cat.score >= 70 ? 'text-success' : cat.score >= 40 ? 'text-warning' : 'text-danger'}`}>
                            {Math.round(cat.score)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                  {analysis.coreWebVitals && <CoreWebVitalsPanel cwv={analysis.coreWebVitals} />}
                  <div className="space-y-4">
                    {analysis.result.map((cat) => (
                      <div key={cat.key} className="rounded-lg border border-gray-100 p-4">
                        <div className="flex items-center justify-between gap-3">
                          <h3 className="text-sm font-bold text-gray-900">{cat.title}</h3>
                          <ScoreBadge score={cat.score} small />
                        </div>
                        {cat.summary && <p className="mt-2 text-sm text-gray-600">{cat.summary}</p>}
                        {cat.sections && cat.sections.length > 0 && (
                          <div className="mt-3 space-y-2">
                            {cat.sections.map((s, i) => (
                              <div key={i}>
                                <p className="text-xs font-semibold text-gray-700">{s.heading}</p>
                                <p className="text-xs text-gray-500">{s.body}</p>
                              </div>
                            ))}
                          </div>
                        )}
                        {cat.criteria && cat.criteria.length > 0 && (
                          <ul className="mt-3 space-y-1.5">
                            {cat.criteria.map((c, i) => (
                              <li key={i} className="flex items-start justify-between gap-3">
                                <div className="min-w-0">
                                  <p className="text-xs font-medium text-gray-700">{c.label}</p>
                                  {c.note && <p className="text-[11px] text-gray-400">{c.note}</p>}
                                </div>
                                <span className={`shrink-0 text-xs font-bold ${c.score / (c.max || 5) >= 0.8 ? 'text-success' : c.score / (c.max || 5) >= 0.4 ? 'text-warning' : 'text-danger'}`}>{c.score}/{c.max}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                        {cat.checkpoints && cat.checkpoints.length > 0 && (
                          <ul className="mt-3 space-y-1.5">
                            {cat.checkpoints.map((c, i) => (
                              <li key={i} className="flex items-start gap-2">
                                <span className={`mt-0.5 shrink-0 text-xs font-bold ${c.pass ? 'text-success' : 'text-danger'}`}>{c.pass ? '✓' : '✗'}</span>
                                <div>
                                  <p className="text-xs font-medium text-gray-700">{c.label}</p>
                                  {c.note && <p className="text-[11px] text-gray-400">{c.note}</p>}
                                </div>
                              </li>
                            ))}
                          </ul>
                        )}
                        {cat.checklist && cat.checklist.length > 0 && <UxChecklist groups={cat.checklist} />}
                        {cat.recommendations.length > 0 && (
                          <ul className="mt-3 space-y-2">
                            {cat.recommendations.map((rec, i) => (
                              <li key={i} className="flex gap-2">
                                <span className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${SEVERITY_DOT[rec.severity] || 'bg-gray-300'}`} />
                                <div>
                                  <p className="text-sm font-medium text-gray-800">{rec.title}</p>
                                  <p className="text-xs text-gray-500">{rec.description}</p>
                                </div>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <p className="mt-4 text-sm text-gray-500">
                  {profile.memberType === 'SERVICE_PROVIDER'
                    ? 'Kliknite "Aktiviraj besplatnu analizu" i AI će pregledati vaš web te predložiti konkretna poboljšanja po područjima Best Web, Best Copy i Best Marketing.'
                    : 'Kliknite "Aktiviraj besplatnu analizu" i AI će pregledati vaš webshop te predložiti konkretna poboljšanja po 6 područja.'}
                </p>
              )}
            </Rubrika>
            )}

            {/* Rubrika: Obavijesti */}
            <Rubrika
              title="Obavijesti"
              icon="🔔"
              meta={
                <span className="flex items-center gap-2">
                  {notifications.some((n) => !n.isRead) && <span className="h-2 w-2 rounded-full bg-primary" aria-label="Nepročitano" />}
                  <span className="rounded-full bg-gray-100 px-2.5 py-0.5 text-[11px] font-medium text-gray-600">{notifications.length}</span>
                </span>
              }
            >
              {notifications.length === 0 ? (
                <Empty>Nemate obavijesti.</Empty>
              ) : (
                <>
                  {notifications.some((n) => !n.isRead) && (
                    <div className="mb-2 flex justify-end">
                      <button
                        onClick={markAllNotificationsRead}
                        className="text-xs font-medium text-primary hover:underline"
                      >
                        Označi sve pročitanim
                      </button>
                    </div>
                  )}
                  <ul className="divide-y divide-gray-100">
                    {notifications.map((n) => (
                      <li key={n.id} className="py-3">
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <p className={`flex items-center gap-1.5 text-sm text-gray-900 ${n.isRead ? 'font-medium' : 'font-bold'}`}>
                              {!n.isRead && <span className="h-2 w-2 shrink-0 rounded-full bg-primary" aria-label="Nepročitano" />}
                              {n.title}
                            </p>
                            <p className="mt-0.5 text-sm text-gray-600">{n.message}</p>
                          </div>
                          <span className="whitespace-nowrap text-xs text-gray-400">{fmtDate(n.createdAt)}</span>
                        </div>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </Rubrika>

            {/* Rubrika: Ponude */}
            <Rubrika
              title="Ponude"
              icon="📄"
              meta={offers.length ? <span className="rounded-full bg-gray-100 px-2.5 py-0.5 text-[11px] font-medium text-gray-600">{offers.length}</span> : undefined}
            >
              {offers.length === 0 ? (
                <Empty>Nemate aktivnih ponuda.</Empty>
              ) : (
                <ul className="divide-y divide-gray-100">
                  {offers.map((o) => (
                    <li key={o.id} className="flex items-center justify-between py-3">
                      <div>
                        <p className="text-sm font-medium text-gray-900">Predračun {o.offerNumber}</p>
                        <p className="text-xs text-gray-500">Vrijedi do {fmtDate(o.validUntil)} · {OFFER_STATUS_LABELS[o.status] || o.status}</p>
                      </div>
                      <span className="text-sm font-semibold text-gray-900">{fmtCurrency(Number(o.amount), o.currency)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Rubrika>

            {/* Rubrika: Email komunikacija */}
            <Rubrika
              title="Email komunikacija"
              icon="✉️"
              meta={emails.length ? <span className="rounded-full bg-gray-100 px-2.5 py-0.5 text-[11px] font-medium text-gray-600">{emails.length}</span> : undefined}
            >
              {emails.length === 0 ? (
                <Empty>Nema zabilježene email komunikacije.</Empty>
              ) : (
                <ul className="divide-y divide-gray-100">
                  {emails.map((m) => (
                    <li key={m.id}>
                      <button
                        onClick={() => setPreview(m)}
                        className="-mx-2 flex w-[calc(100%+1rem)] items-center justify-between gap-3 rounded-lg px-2 py-3 text-left transition hover:bg-gray-50"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-gray-900">{m.subject}</p>
                          <p className="text-xs text-gray-500">
                            {m.status === 'received' ? 'Vaš odgovor' : 'Poslano vama'}
                          </p>
                        </div>
                        <span className="whitespace-nowrap text-xs text-gray-400">{fmtDate(m.sentAt)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </Rubrika>

            {/* Reklama za eCommerce Akademiju — članovi ostvaruju 30% popusta */}
            <section className="overflow-hidden rounded-xl border border-primary/20 bg-primary/5 p-6">
              <span className="inline-block rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-amber-800">
                Članska pogodnost · 30% popusta
              </span>
              <h2 className="mt-3 text-base font-bold text-primary">eCommerce Akademija</h2>
              <p className="mt-2 max-w-2xl text-sm leading-relaxed text-gray-700">
                Mentorski program u 9 praktičnih modula koji vode stručnjaci iz prakse — krećemo s uvodom u
                AI za eCommerce, od strategije i razvoja webshopa, SEO-a i CRO-a, psihologije prodaje i
                digitalnog marketinga, do analitike, korisničkog iskustva i pravne usklađenosti. Nastava je
                dva puta tjedno navečer, uživo u
                Zagrebu ili online. Polaznici koji polože sve ispite dobivaju certifikat{' '}
                <strong>eCommerce Specialist</strong> — od 2017. certificirano je više od 300 stručnjaka.
              </p>
              <p className="mt-3 text-sm font-semibold text-gray-900">
                Kao član Udruge ostvarujete <span className="text-primary">30% popusta na cijelu Akademiju</span>.
              </p>
              <a
                href="https://ecommerce.hr/ecommerce-akademija/"
                target="_blank"
                rel="noopener noreferrer"
                className="mt-4 inline-block rounded-md bg-primary px-5 py-2 text-sm font-semibold text-white transition hover:opacity-90"
              >
                Saznaj više o Akademiji
              </a>
            </section>
          </>
        )}
      </main>

      {/* Email preview modal */}
      {preview && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => setPreview(null)}
        >
          <div
            className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-white shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 border-b border-gray-200 p-4">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-gray-900 break-words">{preview.subject}</p>
                <p className="mt-0.5 text-xs text-gray-500">
                  {preview.status === 'received' ? 'Vaš odgovor' : 'Poslano vama'} · {fmtDate(preview.sentAt)}
                </p>
              </div>
              <button
                onClick={() => setPreview(null)}
                aria-label="Zatvori"
                className="shrink-0 rounded-lg p-1 text-gray-400 transition hover:bg-gray-100 hover:text-gray-700"
              >
                <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <div className="flex-1 overflow-auto bg-gray-50 p-2">
              {preview.body ? (
                <>
                  <iframe
                    title="Sadržaj e-maila"
                    sandbox=""
                    className="h-[60vh] w-full rounded-lg border border-gray-200 bg-white"
                    srcDoc={
                      /<[a-z][\s\S]*>/i.test(preview.body)
                        ? preview.body
                        : `<pre style="white-space:pre-wrap;word-break:break-word;font-family:system-ui,sans-serif;font-size:14px;color:#111827;padding:12px;margin:0;">${preview.body.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c] as string))}</pre>`
                    }
                  />
                  <p className="mt-1.5 px-1 text-center text-[11px] text-gray-400">
                    Poveznice u pregledu su onemogućene radi sigurnosti.
                  </p>
                </>
              ) : (
                <p className="p-6 text-center text-sm text-gray-400">Sadržaj e-maila nije dostupan.</p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Edit profile modal */}
      {editing && profile && (
        <EditProfileModal
          profile={profile}
          onClose={() => setEditing(false)}
          onSaved={(updated) => {
            setProfile(updated);
            setEditing(false);
            // Osvježi i keširanog korisnika u localStorageu da auth kontekst ne ostane zastario
            try {
              const stored = localStorage.getItem('user');
              if (stored) {
                const u = JSON.parse(stored);
                localStorage.setItem('user', JSON.stringify({
                  ...u,
                  firstName: updated.user.firstName,
                  lastName: updated.user.lastName,
                  email: updated.user.email,
                }));
              }
            } catch { /* ignore */ }
          }}
        />
      )}
    </div>
  );
}

function dateInput(s: string | null) {
  return s ? s.slice(0, 10) : '';
}

// ─── Osobe za ulaznice ────────────────────────────────────────────────────────

const TICKET_BADGE: Record<string, string> = {
  VIP: 'bg-amber-100 text-amber-800',
  STANDARD: 'bg-gray-100 text-gray-600',
  PENDING: 'bg-orange-100 text-orange-700',
};

function TicketsSection({
  data,
  tickets,
  isActiveMember,
  onChanged,
}: {
  data: TicketConference;
  tickets: Ticket[];
  isActiveMember: boolean;
  onChanged: () => Promise<void>;
}) {
  const [modal, setModal] = useState<{ ticket: Ticket | null } | null>(null);
  const [removing, setRemoving] = useState('');
  const [error, setError] = useState('');

  const { conference, editable, quota, used } = data;
  const remaining = {
    VIP: Math.max(0, quota.VIP - used.VIP),
    STANDARD: Math.max(0, quota.STANDARD - used.STANDARD),
  };
  const canEdit = isActiveMember && editable;
  // Kvota puna → član više ne dodaje sam; dodatne ulaznice dodaje isključivo udruga (admin)
  const quotaFull = remaining.VIP + remaining.STANDARD === 0;

  async function removeTicket(t: Ticket) {
    if (!confirm(`Ukloniti osobu ${t.fullName}?`)) return;
    setRemoving(t.id);
    setError('');
    const res = await api.del(mq(`/api/member/conferences/${conference.id}/tickets/${t.id}`));
    if (res.success) await onChanged();
    else setError(res.error?.message || 'Uklanjanje nije uspjelo.');
    setRemoving('');
  }

  return (
    <Rubrika
      title="CRO Commerce konferencija"
      subtitle="Najveće okupljanje web trgovaca u regiji"
      icon="🎟️"
      meta={tickets.length ? <span className="rounded-full bg-gray-100 px-2.5 py-0.5 text-[11px] font-medium text-gray-600">{tickets.length}</span> : undefined}
    >
      <div className="mb-4 border-b border-gray-100 pb-4">
        <p className="text-xs text-gray-500">
          Pogledaj snimke s CRO Commerce 2026:{' '}
          <a
            href="https://www.youtube.com/playlist?list=PLZz1YdUjwkx4"
            target="_blank"
            rel="noopener noreferrer"
            className="font-semibold text-primary underline hover:no-underline"
          >
            YouTube playlista
          </a>
        </p>
      </div>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-gray-900">
            Osobe za ulaznice — {conference.name} konferencija ({fmtDateCompact(conference.startDate)})
          </h2>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-gray-500">
            {data.quota.VIP > 0 || data.quota.STANDARD > 0 ? (
              <>
                U vašem paketu:{' '}
                {quota.VIP > 0 && <strong>{quota.VIP} VIP</strong>}
                {quota.VIP > 0 && quota.STANDARD > 0 && ' + '}
                {quota.STANDARD > 0 && <strong>{quota.STANDARD} STANDARD</strong>}
                {' '}{pluralUlaznica(quota.VIP + quota.STANDARD)}.{' '}
              </>
            ) : null}
            {conference.editDeadline && (
              <>Možete dodavati i mijenjati osobe za ulaznice najkasnije do <strong>{fmtDate(conference.editDeadline)}</strong>. </>
            )}
            Za dodatne ulaznice (uz <strong>{conference.extraDiscount}% popusta</strong>) javite se na{' '}
            <a href="mailto:udruga@ecommerce.hr" className="font-semibold text-primary underline hover:no-underline">udruga@ecommerce.hr</a>.
          </p>
        </div>
        {canEdit && !quotaFull && (
          <button
            onClick={() => setModal({ ticket: null })}
            className="shrink-0 rounded-md border border-gray-300 bg-gray-50 px-4 py-2 text-sm font-semibold text-primary transition hover:bg-gray-100"
          >
            + Dodaj osobu za ulaznice
          </button>
        )}
      </div>

      {!isActiveMember && (
        <p className="mb-4 rounded-md bg-amber-50 px-4 py-3 text-sm font-medium text-amber-700">
          Produžite članstvo da biste dodavali osobe za ulaznice.{' '}
          <a href="mailto:udruga@ecommerce.hr" className="underline font-semibold">Kontaktirajte nas za obnovu</a>
        </p>
      )}
      {isActiveMember && !editable && (
        <p className="mb-4 rounded-md bg-amber-50 px-4 py-3 text-sm font-medium text-amber-700">
          Rok za izmjene ({fmtDate(conference.editDeadline)}) je prošao — izmjene više nisu moguće, a ulaznice ostaju dostupne.
        </p>
      )}
      {canEdit && quotaFull && (data.quota.VIP > 0 || data.quota.STANDARD > 0) && (
        <p className="mb-4 rounded-md bg-gray-50 px-4 py-3 text-sm text-gray-600">
          Iskoristili ste sve ulaznice iz paketa. Za dodatne ulaznice javite se na{' '}
          <a href="mailto:udruga@ecommerce.hr" className="font-semibold text-primary underline hover:no-underline">udruga@ecommerce.hr</a>.
        </p>
      )}
      {error && <p className="mb-4 rounded-md bg-danger-light px-4 py-3 text-sm font-medium text-danger">{error}</p>}

      {tickets.length === 0 ? (
        <p className="py-4 text-center text-sm text-gray-400">Još niste dodali nijednu osobu.</p>
      ) : (
        <ul className="divide-y divide-gray-100">
          {tickets.map((t) => {
            const pending = t.status === 'PENDING';
            return (
              <li key={t.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="text-sm font-bold text-gray-900">
                    {t.fullName}
                    {t.jobTitle && <span className="ml-2 font-normal text-gray-400">{t.jobTitle}</span>}
                    <span className={`ml-2 inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold ${pending ? TICKET_BADGE.PENDING : TICKET_BADGE[t.type]}`}>
                      {pending ? `${t.type} · NA ČEKANJU` : t.type}
                    </span>
                  </p>
                  <p className="mt-0.5 text-xs text-gray-500">{t.email}{t.phone ? ` · ${t.phone}` : ''}</p>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  {pending ? (
                    <span className="text-xs font-medium text-orange-600">Čeka potvrdu</span>
                  ) : (
                    <a
                      href={`/ulaznica/${t.token}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-1 text-sm font-medium text-primary hover:underline"
                      title="Otvori ulaznicu s QR kodom"
                    >
                      <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={1.8} stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 4.875c0-.621.504-1.125 1.125-1.125h4.5c.621 0 1.125.504 1.125 1.125v4.5c0 .621-.504 1.125-1.125 1.125h-4.5A1.125 1.125 0 0 1 3.75 9.375v-4.5ZM3.75 14.625c0-.621.504-1.125 1.125-1.125h4.5c.621 0 1.125.504 1.125 1.125v4.5c0 .621-.504 1.125-1.125 1.125h-4.5a1.125 1.125 0 0 1-1.125-1.125v-4.5ZM13.5 4.875c0-.621.504-1.125 1.125-1.125h4.5c.621 0 1.125.504 1.125 1.125v4.5c0 .621-.504 1.125-1.125 1.125h-4.5A1.125 1.125 0 0 1 13.5 9.375v-4.5Z" />
                        <path strokeLinecap="round" strokeLinejoin="round" d="M6.75 6.75h.008v.008H6.75V6.75Zm0 9.75h.008v.008H6.75v-.008Zm9.75-9.75h.008v.008h-.008V6.75Zm-3 6h.008v.008h-.008v-.008Zm0 6h.008v.008h-.008v-.008Zm6-6h.008v.008h-.008v-.008Zm0 6h.008v.008h-.008v-.008Zm-3-3h.008v.008h-.008v-.008Z" />
                      </svg>
                      Ulaznica
                    </a>
                  )}
                  {canEdit && (
                    <>
                      <button onClick={() => setModal({ ticket: t })} className="text-sm text-gray-500 hover:text-gray-900 hover:underline">Uredi</button>
                      <button
                        onClick={() => removeTicket(t)}
                        disabled={removing === t.id}
                        className="text-sm text-gray-400 hover:text-danger hover:underline disabled:opacity-50"
                      >
                        {removing === t.id ? '...' : 'Ukloni'}
                      </button>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {modal && (
        <TicketModal
          conferenceId={conference.id}
          ticket={modal.ticket}
          remaining={remaining}
          onClose={() => setModal(null)}
          onSaved={async () => { setModal(null); await onChanged(); }}
        />
      )}
    </Rubrika>
  );
}

function TicketModal({
  conferenceId,
  ticket,
  remaining,
  onClose,
  onSaved,
}: {
  conferenceId: string;
  ticket: Ticket | null;
  remaining: { VIP: number; STANDARD: number };
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [form, setForm] = useState({
    fullName: ticket?.fullName || '',
    jobTitle: ticket?.jobTitle || '',
    email: ticket?.email || '',
    phone: ticket?.phone || '',
    type: ticket?.type || (remaining.STANDARD > 0 || remaining.VIP === 0 ? 'STANDARD' : 'VIP'),
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  function set<K extends keyof typeof form>(key: K, value: string) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  // Preostala kvota za odabrani tip (kod uređivanja se vlastita ulaznica ne broji)
  const remainingForType = (type: 'VIP' | 'STANDARD') =>
    remaining[type] + (ticket && ticket.type === type && ticket.status !== 'PENDING' ? 1 : 0);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError('');
    const res = ticket
      ? await api.put<Ticket>(mq(`/api/member/conferences/${conferenceId}/tickets/${ticket.id}`), form)
      : await api.post<{ ticket: Ticket; overQuota: boolean }>(mq(`/api/member/conferences/${conferenceId}/tickets`), form);
    if (res.success) {
      await onSaved();
    } else {
      setError(res.error?.message || 'Spremanje nije uspjelo. Pokušajte ponovno.');
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <form
        onSubmit={save}
        className="flex max-h-[90vh] w-full max-w-md flex-col overflow-hidden rounded-2xl bg-white shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-4 border-b border-gray-200 p-4">
          <h2 className="text-base font-semibold text-gray-900">
            {ticket ? 'Uredi osobu za ulaznicu' : 'Dodaj osobu za ulaznice'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Zatvori"
            className="shrink-0 rounded-lg p-1 text-gray-400 transition hover:bg-gray-100 hover:text-gray-700"
          >
            <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-auto p-5">
          <Field label="Ime i prezime" required value={form.fullName} onChange={(v) => set('fullName', v)} />
          <Field label="Funkcija" hint="npr. Direktor, Marketing manager" value={form.jobTitle} onChange={(v) => set('jobTitle', v)} />
          <Field label="Email" required type="email" hint="na ovu adresu šaljemo ulaznicu s QR kodom" value={form.email} onChange={(v) => set('email', v)} />
          <Field label="Broj telefona" value={form.phone} onChange={(v) => set('phone', v)} />
          <label className="block">
            <span className="text-sm font-medium text-gray-700">Tip ulaznice</span>
            <select
              value={form.type}
              onChange={(e) => set('type', e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 outline-none transition focus:border-primary focus:ring-1 focus:ring-primary"
            >
              {(['STANDARD', 'VIP'] as const).map((type) => (
                // Tip bez slobodnih mjesta se ne može odabrati (osim trenutnog tipa ulaznice koja se uređuje)
                <option key={type} value={type} disabled={remainingForType(type) <= 0 && ticket?.type !== type}>
                  {type} (preostalo u paketu: {remainingForType(type)})
                </option>
              ))}
            </select>
          </label>
          {!ticket && remainingForType(form.type as 'VIP' | 'STANDARD') <= 0 && (
            <p className="rounded-md bg-orange-50 px-3 py-2 text-xs leading-relaxed text-orange-700">
              Nemate više slobodnih ulaznica ovog tipa. Za dodatne ulaznice javite se na{' '}
              <a href="mailto:udruga@ecommerce.hr" className="font-semibold underline">udruga@ecommerce.hr</a>.
            </p>
          )}
          {error && <p className="rounded-md bg-danger-light px-3 py-2 text-sm font-medium text-danger">{error}</p>}
        </div>

        <div className="flex items-center justify-end gap-3 border-t border-gray-200 p-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-600 transition hover:bg-gray-50"
          >
            Odustani
          </button>
          <button
            type="submit"
            disabled={saving}
            className="rounded-lg bg-primary px-6 py-2 text-sm font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
          >
            {saving ? 'Spremam…' : 'Spremi'}
          </button>
        </div>
      </form>
    </div>
  );
}

function EditProfileModal({
  profile,
  onClose,
  onSaved,
}: {
  profile: Profile;
  onClose: () => void;
  onSaved: (p: Profile) => void;
}) {
  const [form, setForm] = useState({
    // Fizička osoba
    firstName: profile.user.firstName || '',
    lastName: profile.user.lastName || '',
    email: profile.user.email || '',
    personalAddress: profile.personalAddress || '',
    personalZip: profile.personalZip || '',
    personalCity: profile.personalCity || '',
    personalCountry: profile.personalCountry || '',
    personalOib: profile.personalOib || '',
    dateOfBirth: dateInput(profile.dateOfBirth),
    personalPhone: profile.personalPhone || '',
    personalNote: profile.personalNote || '',
    // Poslovni subjekt
    companyName: profile.company.name || '',
    address: profile.company.address || '',
    postalCode: profile.company.zip || '',
    city: profile.company.city || '',
    country: profile.company.country || '',
    oib: profile.company.oib || '',
    phone: profile.company.phone || '',
    website: profile.website ?? (profile.company.website || ''),
    companyEmail: profile.company.email || '',
    companyNote: profile.company.note || '',
    // Druga fizička osoba (opcionalno)
    secFirstName: profile.secondaryContact?.firstName || '',
    secLastName: profile.secondaryContact?.lastName || '',
    secAddress: profile.secondaryContact?.address || '',
    secZip: profile.secondaryContact?.zip || '',
    secCity: profile.secondaryContact?.city || '',
    secCountry: profile.secondaryContact?.country || '',
    secOib: profile.secondaryContact?.oib || '',
    secDateOfBirth: dateInput(profile.secondaryContact?.dateOfBirth ?? null),
    secPhone: profile.secondaryContact?.phone || '',
    secEmail: profile.secondaryContact?.email || '',
    secNote: profile.secondaryContact?.note || '',
  });
  const [hasSecond, setHasSecond] = useState(!!profile.secondaryContact);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  function set<K extends keyof typeof form>(key: K, value: string) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError('');
    const payload = {
      firstName: form.firstName,
      lastName: form.lastName,
      email: form.email,
      personalAddress: form.personalAddress,
      personalZip: form.personalZip,
      personalCity: form.personalCity,
      personalCountry: form.personalCountry,
      personalOib: form.personalOib,
      dateOfBirth: form.dateOfBirth,
      personalPhone: form.personalPhone,
      personalNote: form.personalNote,
      companyName: form.companyName,
      address: form.address,
      postalCode: form.postalCode,
      city: form.city,
      country: form.country,
      oib: form.oib,
      phone: form.phone,
      website: form.website,
      companyEmail: form.companyEmail,
      companyNote: form.companyNote,
      secondaryContact: hasSecond ? {
        firstName: form.secFirstName,
        lastName: form.secLastName,
        address: form.secAddress,
        zip: form.secZip,
        city: form.secCity,
        country: form.secCountry,
        oib: form.secOib,
        dateOfBirth: form.secDateOfBirth,
        phone: form.secPhone,
        email: form.secEmail,
        note: form.secNote,
      } : null,
    };
    const res = await api.put<Profile>(mq('/api/member/profile'), payload);
    if (res.success && res.data) {
      onSaved(res.data);
    } else {
      setError(res.error?.message || 'Spremanje nije uspjelo. Pokušajte ponovno.');
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <form
        onSubmit={save}
        className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-white shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-4 border-b border-gray-200 p-4">
          <h2 className="text-base font-semibold text-gray-900">Uredi podatke</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Zatvori"
            className="shrink-0 rounded-lg p-1 text-gray-400 transition hover:bg-gray-100 hover:text-gray-700"
          >
            <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="flex-1 space-y-8 overflow-auto p-5">
          {/* Poslovni subjekt */}
          <fieldset className="space-y-4">
            <legend className="text-lg font-bold text-gray-900">Poslovni subjekt</legend>
            <Field label="Naziv tvrtke" required value={form.companyName} onChange={(v) => set('companyName', v)} />
            <Field label="Adresa tvrtke" required hint="ulica i grad" value={form.address} onChange={(v) => set('address', v)} />
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Poštanski broj tvrtke" required value={form.postalCode} onChange={(v) => set('postalCode', v)} />
              <Field label="Mjesto tvrtke" required value={form.city} onChange={(v) => set('city', v)} />
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Država tvrtke" required value={form.country} onChange={(v) => set('country', v)} />
              <Field label="OIB tvrtke" required value={form.oib} onChange={(v) => set('oib', v)} />
            </div>
            <Field label="Broj telefona tvrtke" required value={form.phone} onChange={(v) => set('phone', v)} />
            <Field label="Web trgovina (URL adresa)" required hint="ako još uvijek nemaš svoj webshop ovdje napiši zašto" value={form.website} onChange={(v) => set('website', v)} />
            <Field label="E-mail (web trgovine)" required type="email" hint="upiši e-mail tvrtke ako još nemaš web trgovinu" value={form.companyEmail} onChange={(v) => set('companyEmail', v)} />
            <Field label="Napomena" value={form.companyNote} onChange={(v) => set('companyNote', v)} textarea />
          </fieldset>

          {/* Fizička osoba */}
          <fieldset className="space-y-4">
            <legend className="text-lg font-bold text-gray-900">Fizička osoba</legend>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Ime" required value={form.firstName} onChange={(v) => set('firstName', v)} />
              <Field label="Prezime" required value={form.lastName} onChange={(v) => set('lastName', v)} />
            </div>
            <Field label="Adresa" required value={form.personalAddress} onChange={(v) => set('personalAddress', v)} />
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Poštanski broj" required value={form.personalZip} onChange={(v) => set('personalZip', v)} />
              <Field label="Grad" required value={form.personalCity} onChange={(v) => set('personalCity', v)} />
            </div>
            <Field label="Država" required value={form.personalCountry} onChange={(v) => set('personalCountry', v)} />
            <Field label="OIB" required hint="ovo polje je obavezno zbog Zakona o Udrugama" value={form.personalOib} onChange={(v) => set('personalOib', v)} />
            <Field label="Datum rođenja" required type="date" hint="ovo polje je obavezno zbog Zakona o Udrugama" value={form.dateOfBirth} onChange={(v) => set('dateOfBirth', v)} />
            <Field label="Broj telefona" hint="opcionalno" value={form.personalPhone} onChange={(v) => set('personalPhone', v)} />
            <Field label="Email" required type="email" hint="na ovu adresu vam šaljemo sve informacije o vašim pogodnostima" value={form.email} onChange={(v) => set('email', v)} />
            <Field label="Napomena" value={form.personalNote} onChange={(v) => set('personalNote', v)} textarea />
          </fieldset>

          {/* Druga fizička osoba (opcionalno) */}
          {hasSecond ? (
            <fieldset className="space-y-4">
              <div className="flex items-center justify-between gap-3">
                <legend className="text-lg font-bold text-gray-900">
                  Druga fizička osoba <span className="text-sm font-normal text-gray-400">(opcionalno)</span>
                </legend>
                <button
                  type="button"
                  onClick={() => setHasSecond(false)}
                  className="shrink-0 rounded-lg border border-gray-300 px-3 py-1.5 text-sm font-medium text-gray-600 transition hover:bg-gray-50"
                >
                  Ukloni
                </button>
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field label="Ime" value={form.secFirstName} onChange={(v) => set('secFirstName', v)} />
                <Field label="Prezime" value={form.secLastName} onChange={(v) => set('secLastName', v)} />
              </div>
              <Field label="Adresa" value={form.secAddress} onChange={(v) => set('secAddress', v)} />
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field label="Poštanski broj" value={form.secZip} onChange={(v) => set('secZip', v)} />
                <Field label="Grad" value={form.secCity} onChange={(v) => set('secCity', v)} />
              </div>
              <Field label="Država" value={form.secCountry} onChange={(v) => set('secCountry', v)} />
              <Field label="OIB" value={form.secOib} onChange={(v) => set('secOib', v)} />
              <Field label="Datum rođenja" type="date" value={form.secDateOfBirth} onChange={(v) => set('secDateOfBirth', v)} />
              <Field label="Broj telefona" hint="opcionalno" value={form.secPhone} onChange={(v) => set('secPhone', v)} />
              <Field label="Email" type="email" value={form.secEmail} onChange={(v) => set('secEmail', v)} />
              <Field label="Napomena" value={form.secNote} onChange={(v) => set('secNote', v)} textarea />
            </fieldset>
          ) : (
            <button
              type="button"
              onClick={() => setHasSecond(true)}
              className="rounded-lg border border-dashed border-gray-300 px-4 py-3 text-sm font-medium text-primary transition hover:bg-gray-50"
            >
              + Dodaj drugu fizičku osobu
            </button>
          )}
        </div>

        <div className="flex items-center justify-end gap-3 border-t border-gray-200 p-4">
          {error && <span className="mr-auto text-sm text-danger">{error}</span>}
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-600 transition hover:bg-gray-50"
          >
            Odustani
          </button>
          <button
            type="submit"
            disabled={saving}
            className="rounded-lg bg-primary px-6 py-2 text-sm font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
          >
            {saving ? 'Spremam…' : 'Spremi'}
          </button>
        </div>
      </form>
    </div>
  );
}

function Field({
  label,
  value,
  onChange,
  required,
  hint,
  type = 'text',
  textarea,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  required?: boolean;
  hint?: string;
  type?: string;
  textarea?: boolean;
}) {
  return (
    <label className="block">
      <span className="text-sm font-medium text-gray-700">
        {label}
        {required && <span className="text-danger"> *</span>}
      </span>
      {hint && <span className="mt-0.5 block text-xs italic text-gray-400">{hint}</span>}
      {textarea ? (
        <textarea
          value={value}
          onChange={(e) => onChange(e.target.value)}
          rows={2}
          className="mt-1.5 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 outline-none transition focus:border-primary focus:ring-1 focus:ring-primary"
        />
      ) : (
        <input
          type={type}
          value={value}
          required={required}
          onChange={(e) => onChange(e.target.value)}
          className="mt-1.5 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 outline-none transition focus:border-primary focus:ring-1 focus:ring-primary"
        />
      )}
    </label>
  );
}

function SecondaryContactView({ contact }: { contact: SecondaryContact }) {
  const fullName = [contact.firstName, contact.lastName].filter(Boolean).join(' ');
  const addr = [contact.address, contact.zip, contact.city, contact.country].filter(Boolean).join(', ');
  const hasAny = fullName || addr || contact.oib || contact.dateOfBirth || contact.phone || contact.email || contact.note;
  if (!hasAny) return null;
  return (
    <div className="mt-5 border-t border-gray-100 pt-5">
      <h3 className="mb-3 text-sm font-semibold text-gray-900">Druga fizička osoba</h3>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {fullName && <Info label="Ime i prezime" value={fullName} />}
        {contact.oib && <Info label="OIB" value={contact.oib} />}
        {addr && <Info label="Adresa" value={addr} />}
        {contact.dateOfBirth && <Info label="Datum rođenja" value={fmtDate(contact.dateOfBirth)} />}
        {contact.phone && <Info label="Telefon" value={contact.phone} />}
        {contact.email && <Info label="Email" value={contact.email} />}
        {contact.note && <Info label="Napomena" value={contact.note} />}
      </div>
    </div>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs text-gray-500">{label}</p>
      <p className="mt-0.5 text-sm font-medium text-gray-900 break-words">{value}</p>
    </div>
  );
}

// Stavka u traci statusa članstva (tamna pozadina)
function StripItem({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-[11px] uppercase tracking-wide text-white/70">{label}</p>
      <p className="mt-0.5 text-sm font-semibold">{value}</p>
    </div>
  );
}

// Rubrika — sklopiva sekcija (accordion). Zadano zatvorena; sadržaj se renderira tek kad je otvorena.
function Rubrika({
  title,
  subtitle,
  icon,
  meta,
  accent,
  children,
}: {
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  meta?: React.ReactNode;
  accent?: 'gold' | 'emerald';
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const accentStyle =
    accent === 'gold' ? { borderLeft: '4px solid #E8A838' } : accent === 'emerald' ? { borderLeft: '4px solid #059669' } : undefined;
  const iconBg = accent === 'gold' ? 'bg-amber-100' : accent === 'emerald' ? 'bg-emerald-100' : 'bg-gray-100';
  return (
    <section className="overflow-hidden rounded-xl border border-gray-200 bg-white" style={accentStyle}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center gap-3 px-4 py-3.5 text-left transition hover:bg-gray-50"
      >
        <svg
          className={`h-4 w-4 shrink-0 text-gray-400 transition-transform ${open ? 'rotate-90 text-primary' : ''}`}
          fill="none"
          viewBox="0 0 24 24"
          strokeWidth={2.5}
          stroke="currentColor"
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="m8.25 4.5 7.5 7.5-7.5 7.5" />
        </svg>
        {icon && (
          <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-base ${iconBg}`}>{icon}</span>
        )}
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold text-gray-900">{title}</span>
          {subtitle && <span className="mt-0.5 block truncate text-xs text-gray-500">{subtitle}</span>}
        </span>
        {meta && <span className="flex shrink-0 items-center gap-2">{meta}</span>}
      </button>
      {open && <div className="border-t border-gray-100 px-6 pb-6 pt-5">{children}</div>}
    </section>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="py-4 text-center text-sm text-gray-400">{children}</p>;
}

function ScoreBadge({ score, small }: { score: number; small?: boolean }) {
  const color = score >= 70 ? 'bg-success-light text-success' : score >= 40 ? 'bg-warning-light text-warning' : 'bg-danger-light text-danger';
  const size = small ? 'h-9 w-9 text-xs' : 'h-14 w-14 text-lg';
  return (
    <span className={`flex shrink-0 items-center justify-center rounded-full font-bold ${color} ${size}`}>
      {Math.round(score)}
    </span>
  );
}

function CoreWebVitalsPanel({ cwv }: { cwv: CoreWebVitals }) {
  const metric = (label: string, value: number | null, unit: string, good: number) => {
    const ok = value != null && value <= good;
    const color = value == null ? 'text-gray-400' : ok ? 'text-success' : 'text-danger';
    return (
      <div className="rounded-md border border-gray-100 px-3 py-2 text-center">
        <p className="text-[11px] font-medium text-gray-500">{label}</p>
        <p className={`text-sm font-bold ${color}`}>{value == null ? 'n/p' : `${value}${unit}`}</p>
      </div>
    );
  };
  return (
    <div className="rounded-lg border border-gray-100 p-4">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-bold text-gray-900">Core Web Vitals (mobilni)</h3>
        <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${cwv.passed ? 'bg-success-light text-success' : 'bg-danger-light text-danger'}`}>
          {cwv.passed ? 'Prolazi' : 'Ne prolazi'}
        </span>
      </div>
      <div className="mt-3 grid grid-cols-3 gap-2">
        {metric('LCP', cwv.lcp, ' ms', 2500)}
        {metric('INP', cwv.inp, ' ms', 200)}
        {metric('CLS', cwv.cls, '', 0.1)}
      </div>
      <p className="mt-2 text-[11px] text-gray-400">
        Izvor: {cwv.source === 'field' ? 'stvarni korisnici (Google CrUX)' : 'Lighthouse procjena'} · mjereno preko PageSpeed Insights
      </p>
    </div>
  );
}

function UxChecklist({ groups }: { groups: ChecklistGroup[] }) {
  const all = groups.flatMap((g) => g.items);
  const passed = all.filter((i) => i.pass).length;
  return (
    <details className="mt-3 rounded-md border border-gray-100">
      <summary className="cursor-pointer px-3 py-2 text-xs font-semibold text-gray-700">
        Detaljna checklista ({passed}/{all.length} zadovoljeno)
      </summary>
      <div className="space-y-3 px-3 pb-3">
        {groups.map((g, gi) => (
          <div key={gi}>
            <p className="mt-2 text-[11px] font-bold uppercase tracking-wide text-gray-500">{g.group}</p>
            <ul className="mt-1 space-y-1">
              {g.items.map((it, i) => (
                <li key={i} className="flex items-start gap-2">
                  <span className={`mt-0.5 shrink-0 text-xs font-bold ${it.pass ? 'text-success' : 'text-gray-300'}`}>{it.pass ? '✓' : '✗'}</span>
                  <span className={`text-xs ${it.pass ? 'text-gray-600' : 'text-gray-400'}`}>{it.label}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </details>
  );
}
