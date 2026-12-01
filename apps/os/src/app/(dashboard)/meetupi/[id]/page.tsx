'use client';

import { useCallback, useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { api } from '@/lib/api';

interface Meetup {
  id: string;
  name: string;
  date: string;
  location: string | null;
  sponsorQuestion: string | null;
}

interface Attendee {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  companyInfo: string | null;
  isAssociationMember: boolean | null;
  isSponsorPartner: boolean | null;
  statusNote: string | null;
  note: string | null;
  attended: boolean;
}

type AttendeeForm = Omit<Attendee, 'id'>;

const EMPTY_FORM: AttendeeForm = {
  firstName: '', lastName: '', email: '', phone: '', companyInfo: '',
  isAssociationMember: null, isSponsorPartner: null, statusNote: '', note: '', attended: false,
};

const BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

function triLabel(v: boolean | null) {
  return v === true ? 'Da' : v === false ? 'Ne' : '—';
}

// Parsira CSV tekst (podržava navodnike s escapanim "" i zarezima unutar polja).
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
    } else if (c === '"') inQuotes = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((f) => f.trim() !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== '' || row.length > 0) { row.push(field); if (row.some((f) => f.trim() !== '')) rows.push(row); }
  return rows;
}

function parseTriState(v: string | undefined): boolean | null {
  const s = (v || '').trim().toLowerCase();
  if (s === 'da') return true;
  if (s === 'ne') return false;
  return null;
}

export default function MeetupDetailPage() {
  const params = useParams();
  const router = useRouter();
  const id = params.id as string;

  const [meetup, setMeetup] = useState<Meetup | null>(null);
  const [attendees, setAttendees] = useState<Attendee[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [search, setSearch] = useState('');
  const [memberFilter, setMemberFilter] = useState<'' | 'true' | 'false'>('');
  const [sponsorFilter, setSponsorFilter] = useState<'' | 'true' | 'false'>('');
  const [busyId, setBusyId] = useState('');
  const [toast, setToast] = useState('');

  const [showAttendeeModal, setShowAttendeeModal] = useState(false);
  const [editing, setEditing] = useState<Attendee | null>(null);
  const [showImport, setShowImport] = useState(false);

  function showToast(m: string) { setToast(m); setTimeout(() => setToast(''), 3500); }

  const fetchData = useCallback(async () => {
    const params = new URLSearchParams();
    if (search.trim()) params.set('q', search.trim());
    if (memberFilter) params.set('member', memberFilter);
    if (sponsorFilter) params.set('sponsor', sponsorFilter);
    const qs = params.toString();
    const res = await api.get<{ meetup: Meetup; attendees: Attendee[] }>(`/api/os/meetups/${id}/attendees${qs ? `?${qs}` : ''}`);
    if (res.success && res.data) {
      setMeetup(res.data.meetup);
      setAttendees(res.data.attendees);
      setLoadError('');
    } else {
      setLoadError(res.error?.message || 'Greška pri učitavanju meetupa');
    }
    setLoading(false);
  }, [id, search, memberFilter, sponsorFilter]);

  useEffect(() => {
    const t = setTimeout(fetchData, search ? 300 : 0);
    return () => clearTimeout(t);
  }, [fetchData, search]);

  async function saveAttendee(form: AttendeeForm, attendeeId?: string) {
    const body = { ...form, email: form.email || null };
    const res = attendeeId
      ? await api.put(`/api/os/meetups/${id}/attendees/${attendeeId}`, body)
      : await api.post(`/api/os/meetups/${id}/attendees`, body);
    if (res.success) {
      setShowAttendeeModal(false);
      setEditing(null);
      showToast(attendeeId ? 'Sudionik ažuriran' : 'Sudionik dodan');
      fetchData();
      return true;
    }
    return res.error?.message || 'Spremanje nije uspjelo';
  }

  async function toggleAttended(a: Attendee) {
    if (busyId) return;
    setBusyId(a.id);
    const res = await api.put(`/api/os/meetups/${id}/attendees/${a.id}`, { attended: !a.attended });
    if (res.success) setAttendees((prev) => prev.map((x) => (x.id === a.id ? { ...x, attended: !x.attended } : x)));
    else showToast(res.error?.message || 'Greška');
    setBusyId('');
  }

  async function deleteAttendee(a: Attendee) {
    if (!confirm(`Obrisati sudionika ${a.firstName} ${a.lastName}?`)) return;
    setBusyId(a.id);
    const res = await api.del(`/api/os/meetups/${id}/attendees/${a.id}`);
    if (res.success) { showToast('Sudionik obrisan'); fetchData(); }
    else showToast(res.error?.message || 'Greška');
    setBusyId('');
  }

  async function exportXlsx() {
    const token = localStorage.getItem('accessToken');
    const res = await fetch(`${BASE_URL}/api/os/meetups/${id}/attendees/export`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) { showToast('Export nije uspio'); return; }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(meetup?.name || 'meetup').toLowerCase().replace(/\s+/g, '-')}-sudionici.xlsx`;
    a.click();
    URL.revokeObjectURL(url);
  }

  if (loading) {
    return <div className="rounded-xl border border-gray-200 bg-white p-12 text-center text-gray-400">Učitavanje...</div>;
  }
  if (loadError || !meetup) {
    return <div className="rounded-xl border border-red-200 bg-red-50 p-12 text-center text-red-600">{loadError || 'Meetup nije pronađen'}</div>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <button onClick={() => router.push('/meetupi')} className="mb-1 text-xs text-gray-400 hover:text-gray-600">&larr; Svi meetupi</button>
          <h1 className="text-2xl font-bold text-gray-900">{meetup.name}</h1>
          <p className="mt-1 text-sm text-gray-500">
            {new Date(meetup.date).toLocaleDateString('hr-HR')}{meetup.location ? ` · ${meetup.location}` : ''} · {attendees.length} sudionika
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button onClick={() => { setEditing(null); setShowAttendeeModal(true); }} className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white transition hover:bg-accent-dark">
            + Dodaj sudionika
          </button>
          <button onClick={() => setShowImport(true)} className="rounded-lg border border-gray-200 bg-white px-4 py-2 text-sm font-medium text-gray-700 transition hover:bg-gray-50">
            ⬆ Uvezi iz CSV
          </button>
          <button onClick={exportXlsx} className="rounded-lg border border-gray-200 bg-white px-4 py-2 text-sm font-medium text-gray-700 transition hover:bg-gray-50">
            ⬇ Excel export
          </button>
        </div>
      </div>

      {toast && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-700">{toast}</div>}

      <div className="flex flex-wrap items-center gap-2">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Pretraži po imenu / emailu / tvrtki..."
          className="w-full max-w-xs rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm outline-none focus:border-primary"
        />
        <select
          value={memberFilter}
          onChange={(e) => setMemberFilter(e.target.value as '' | 'true' | 'false')}
          className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm outline-none focus:border-primary"
        >
          <option value="">Član: svi</option>
          <option value="true">Član: Da</option>
          <option value="false">Član: Ne</option>
        </select>
        <select
          value={sponsorFilter}
          onChange={(e) => setSponsorFilter(e.target.value as '' | 'true' | 'false')}
          className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm outline-none focus:border-primary"
        >
          <option value="">Sponzor: svi</option>
          <option value="true">Sponzor: Da</option>
          <option value="false">Sponzor: Ne</option>
        </select>
      </div>

      {attendees.length === 0 ? (
        <div className="rounded-xl border border-gray-200 bg-white p-12 text-center text-gray-400">
          Nema sudionika. Dodajte prvog ili uvezite postojeći popis iz CSV-a.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-gray-100 text-xs uppercase tracking-wide text-gray-400">
                <th className="px-4 py-3">Osoba</th>
                <th className="px-4 py-3">Kontakt</th>
                <th className="px-4 py-3">Tvrtka</th>
                <th className="px-4 py-3">Član?</th>
                <th className="px-4 py-3">{meetup.sponsorQuestion ? 'Sponzor/partner?' : 'Sponzor?'}</th>
                <th className="px-4 py-3">Komentar / napomena</th>
                <th className="px-4 py-3 text-center">Došli</th>
                <th className="px-4 py-3 text-right">Akcije</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {attendees.map((a) => (
                <tr key={a.id} className="hover:bg-gray-50/50">
                  <td className="px-4 py-3 font-semibold text-gray-900">{a.firstName} {a.lastName}</td>
                  <td className="px-4 py-3 text-gray-700">
                    <p>{a.email || '—'}</p>
                    {a.phone && <p className="text-xs text-gray-400">{a.phone}</p>}
                  </td>
                  <td className="px-4 py-3 text-gray-700">{a.companyInfo || '—'}</td>
                  <td className="px-4 py-3 text-gray-700">{triLabel(a.isAssociationMember)}</td>
                  <td className="px-4 py-3 text-gray-700">{triLabel(a.isSponsorPartner)}</td>
                  <td className="px-4 py-3 text-gray-700">
                    {a.statusNote && <p>{a.statusNote}</p>}
                    {a.note && <p className="text-xs text-gray-400">{a.note}</p>}
                    {!a.statusNote && !a.note && '—'}
                  </td>
                  <td className="px-4 py-3 text-center">
                    <input type="checkbox" checked={a.attended} disabled={busyId === a.id} onChange={() => toggleAttended(a)} className="h-4 w-4" />
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center justify-end gap-3 whitespace-nowrap">
                      <button onClick={() => { setEditing(a); setShowAttendeeModal(true); }} className="text-xs text-primary hover:underline">Uredi</button>
                      <button onClick={() => deleteAttendee(a)} disabled={busyId === a.id} className="text-xs text-gray-400 hover:text-red-500 disabled:opacity-50">Obriši</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {showAttendeeModal && (
        <AttendeeModal
          attendee={editing}
          sponsorQuestion={meetup.sponsorQuestion}
          onClose={() => { setShowAttendeeModal(false); setEditing(null); }}
          onSave={saveAttendee}
        />
      )}

      {showImport && (
        <ImportModal
          meetupId={id}
          onClose={() => setShowImport(false)}
          onImported={(msg) => { setShowImport(false); showToast(msg); fetchData(); }}
        />
      )}
    </div>
  );
}

function AttendeeModal({
  attendee,
  sponsorQuestion,
  onClose,
  onSave,
}: {
  attendee: Attendee | null;
  sponsorQuestion: string | null;
  onClose: () => void;
  onSave: (form: AttendeeForm, id?: string) => Promise<true | string>;
}) {
  const [form, setForm] = useState<AttendeeForm>(attendee ? { ...attendee } : EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError('');
    const result = await onSave(form, attendee?.id);
    if (result !== true) { setError(result); setSaving(false); }
  }

  function TriField({ label, value, onChange }: { label: string; value: boolean | null; onChange: (v: boolean | null) => void }) {
    return (
      <Field label={label}>
        <select
          value={value === true ? 'da' : value === false ? 'ne' : ''}
          onChange={(e) => onChange(e.target.value === 'da' ? true : e.target.value === 'ne' ? false : null)}
          className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-primary"
        >
          <option value="">—</option>
          <option value="da">Da</option>
          <option value="ne">Ne</option>
        </select>
      </Field>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <form onSubmit={save} className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl bg-white shadow-xl">
        <div className="border-b border-gray-200 p-4">
          <h2 className="text-lg font-bold text-gray-900">{attendee ? 'Uredi sudionika' : 'Dodaj sudionika'}</h2>
        </div>

        <div className="flex-1 space-y-4 overflow-auto p-5">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Ime *">
              <input required value={form.firstName} onChange={(e) => setForm((f) => ({ ...f, firstName: e.target.value }))} className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-primary" />
            </Field>
            <Field label="Prezime *">
              <input required value={form.lastName} onChange={(e) => setForm((f) => ({ ...f, lastName: e.target.value }))} className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-primary" />
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Email">
              <input type="email" value={form.email || ''} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-primary" />
            </Field>
            <Field label="Mobitel">
              <input value={form.phone || ''} onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))} className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-primary" />
            </Field>
          </div>
          <Field label="Info za ponudu ili tvrtka">
            <input value={form.companyInfo || ''} onChange={(e) => setForm((f) => ({ ...f, companyInfo: e.target.value }))} className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-primary" />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <TriField label="Jeste li član Udruge?" value={form.isAssociationMember} onChange={(v) => setForm((f) => ({ ...f, isAssociationMember: v }))} />
            <TriField label={sponsorQuestion || 'Sponzor/partner?'} value={form.isSponsorPartner} onChange={(v) => setForm((f) => ({ ...f, isSponsorPartner: v }))} />
          </div>
          <Field label="Provjera i komentar">
            <input value={form.statusNote || ''} onChange={(e) => setForm((f) => ({ ...f, statusNote: e.target.value }))} className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-primary" placeholder="npr. OK, Poslana ponuda..." />
          </Field>
          <Field label="Napomena">
            <textarea value={form.note || ''} onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} rows={2} className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-primary" />
          </Field>
          <label className="flex items-center gap-2 text-sm text-gray-700">
            <input type="checkbox" checked={form.attended} onChange={(e) => setForm((f) => ({ ...f, attended: e.target.checked }))} />
            Došao/la na event
          </label>

          {error && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        </div>

        <div className="flex justify-end gap-2 border-t border-gray-200 p-4">
          <button type="button" onClick={onClose} className="rounded-lg border border-gray-200 px-4 py-2 text-sm text-gray-600 hover:bg-gray-50">Odustani</button>
          <button type="submit" disabled={saving} className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-white hover:bg-primary-light disabled:opacity-50">
            {saving ? 'Spremanje...' : 'Spremi'}
          </button>
        </div>
      </form>
    </div>
  );
}

function ImportModal({
  meetupId,
  onClose,
  onImported,
}: {
  meetupId: string;
  onClose: () => void;
  onImported: (message: string) => void;
}) {
  const [csv, setCsv] = useState('');
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState('');

  async function doImport(e: React.FormEvent) {
    e.preventDefault();
    setImporting(true);
    setError('');

    const allRows = parseCsv(csv.trim());
    if (allRows.length < 1) { setError('Nema podataka za uvoz'); setImporting(false); return; }
    // Prvi red je header (Ime,Prezime,Email,Jeste li član Udruge?,<sponzorsko pitanje>,Info za ponudu ili tvrtka,Mobitel,Provjera i komentar,NAPOMENA,DOŠLI)
    const dataRows = allRows.slice(1);
    const rows = dataRows.map((cols) => ({
      firstName: (cols[0] || '').trim(),
      lastName: (cols[1] || '').trim(),
      email: (cols[2] || '').trim() || null,
      isAssociationMember: parseTriState(cols[3]),
      isSponsorPartner: parseTriState(cols[4]),
      companyInfo: (cols[5] || '').trim() || null,
      phone: (cols[6] || '').trim() || null,
      statusNote: (cols[7] || '').trim() || null,
      note: (cols[8] || '').trim() || null,
      attended: !!(cols[9] || '').trim(),
    }));

    if (rows.length === 0) { setError('Nema podataka za uvoz (provjerite da je zalijepljen i header red)'); setImporting(false); return; }

    const res = await api.post<{ created: number; updated: number; skipped: number }>(`/api/os/meetups/${meetupId}/attendees/import`, { rows });
    if (res.success && res.data) {
      onImported(`Uvoz gotov: ${res.data.created} novih, ${res.data.updated} ažuriranih, ${res.data.skipped} preskočenih`);
    } else {
      setError(res.error?.message || 'Uvoz nije uspio');
      setImporting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <form onSubmit={doImport} className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-white shadow-xl">
        <div className="border-b border-gray-200 p-4">
          <h2 className="text-lg font-bold text-gray-900">Uvezi sudionike iz CSV-a</h2>
          <p className="mt-1 text-xs text-gray-500">
            Zalijepite CSV (s header redom) u istom redoslijedu stupaca kao postojeći popis:
            Ime, Prezime, Email, Jeste li član Udruge?, Sponzorsko pitanje, Info za ponudu ili tvrtka, Mobitel, Provjera i komentar, NAPOMENA, DOŠLI.
            Export iz Google Sheetsa: Datoteka → Preuzmi → CSV.
          </p>
        </div>

        <div className="flex-1 space-y-3 overflow-auto p-5">
          <textarea
            value={csv}
            onChange={(e) => setCsv(e.target.value)}
            rows={12}
            placeholder="Ime,Prezime,Email,Jeste li član Udruge?,..."
            className="w-full rounded-lg border border-gray-200 px-3 py-2 font-mono text-xs outline-none focus:border-primary"
          />
          {error && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        </div>

        <div className="flex justify-end gap-2 border-t border-gray-200 p-4">
          <button type="button" onClick={onClose} className="rounded-lg border border-gray-200 px-4 py-2 text-sm text-gray-600 hover:bg-gray-50">Odustani</button>
          <button type="submit" disabled={importing || !csv.trim()} className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-white hover:bg-primary-light disabled:opacity-50">
            {importing ? 'Uvozim...' : 'Uvezi'}
          </button>
        </div>
      </form>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="mb-1 block text-xs text-gray-500">{label}</label>
      {children}
    </div>
  );
}
