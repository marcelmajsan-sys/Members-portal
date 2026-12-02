'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';

interface Meetup {
  id: string;
  name: string;
  date: string;
  location: string | null;
  sponsorQuestion: string | null;
  attendeeCount: number;
  attendedCount: number;
}

function fmtDate(d: string) {
  const date = new Date(d);
  return isNaN(date.getTime()) ? '—' : date.toLocaleDateString('hr-HR');
}
function dateInput(s: string | null | undefined) {
  return s ? s.slice(0, 10) : '';
}

export default function MeetupiPage() {
  const [meetups, setMeetups] = useState<Meetup[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<Meetup | null>(null);
  const [toast, setToast] = useState('');
  const [busyId, setBusyId] = useState('');

  function showToast(m: string) { setToast(m); setTimeout(() => setToast(''), 3500); }

  const fetchMeetups = useCallback(async () => {
    const res = await api.get<Meetup[]>('/api/os/meetups');
    if (res.success && res.data) {
      setMeetups(res.data);
      setLoadError('');
    } else {
      setLoadError(res.error?.message || 'Greška pri učitavanju meetupa');
    }
    setLoading(false);
  }, []);

  useEffect(() => { fetchMeetups(); }, [fetchMeetups]);

  async function deleteMeetup(m: Meetup) {
    if (!confirm(`Obrisati meetup „${m.name}" i svih ${m.attendeeCount} sudionika? Ova radnja se ne može poništiti.`)) return;
    setBusyId(m.id);
    const res = await api.del(`/api/os/meetups/${m.id}`);
    if (res.success) { showToast('Meetup obrisan'); fetchMeetups(); }
    else showToast(res.error?.message || 'Greška pri brisanju');
    setBusyId('');
  }

  if (loading) {
    return <div className="rounded-xl border border-gray-200 bg-white p-12 text-center text-gray-400">Učitavanje...</div>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Meetupi</h1>
          <p className="mt-1 text-sm text-gray-500">Networking eventi tijekom godine — popis sudionika po eventu</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a
            href="https://docs.google.com/document/d/1BaUGeGrXjzKyDpKufGoRie_Pc9ZU0QXNs6OMdDweDjA/edit?tab=t.0#heading=h.uoapw7knacas"
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-lg border border-gray-200 px-4 py-2 text-sm font-semibold text-gray-600 transition hover:bg-gray-50"
          >
            📄 Google Docs
          </a>
          <button
            onClick={() => { setEditing(null); setShowModal(true); }}
            className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white transition hover:bg-accent-dark"
          >
            + Novi meetup
          </button>
        </div>
      </div>

      {toast && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-700">{toast}</div>}

      {loadError ? (
        <div className="rounded-xl border border-red-200 bg-red-50 p-12 text-center text-red-600">{loadError}</div>
      ) : meetups.length === 0 ? (
        <div className="rounded-xl border border-gray-200 bg-white p-12 text-center text-gray-400">
          Nema još nijednog meetupa. Kliknite „+ Novi meetup" za prvi unos.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-gray-100 text-xs uppercase tracking-wide text-gray-400">
                <th className="px-4 py-3">Naziv</th>
                <th className="px-4 py-3">Datum</th>
                <th className="px-4 py-3">Lokacija</th>
                <th className="px-4 py-3">Sudionici</th>
                <th className="px-4 py-3">Došli</th>
                <th className="px-4 py-3 text-right">Akcije</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {meetups.map((m) => (
                <tr key={m.id} className="hover:bg-gray-50/50">
                  <td className="px-4 py-3">
                    <Link href={`/meetupi/${m.id}`} className="font-semibold text-primary hover:underline">{m.name}</Link>
                  </td>
                  <td className="px-4 py-3 text-gray-700">{fmtDate(m.date)}</td>
                  <td className="px-4 py-3 text-gray-700">{m.location || '—'}</td>
                  <td className="px-4 py-3 text-gray-700">{m.attendeeCount}</td>
                  <td className="px-4 py-3 text-gray-700">{m.attendedCount}</td>
                  <td className="px-4 py-3">
                    <div className="flex items-center justify-end gap-3 whitespace-nowrap">
                      <Link href={`/meetupi/${m.id}`} className="text-xs text-primary hover:underline">Sudionici</Link>
                      <button
                        onClick={() => { setEditing(m); setShowModal(true); }}
                        className="text-xs text-gray-400 hover:text-gray-700"
                      >
                        Uredi
                      </button>
                      <button
                        onClick={() => deleteMeetup(m)}
                        disabled={busyId === m.id}
                        className="text-xs text-gray-400 hover:text-red-500 disabled:opacity-50"
                      >
                        Obriši
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {showModal && (
        <MeetupModal
          meetup={editing}
          onClose={() => setShowModal(false)}
          onSaved={() => { setShowModal(false); fetchMeetups(); showToast(editing ? 'Meetup ažuriran' : 'Meetup kreiran'); }}
        />
      )}
    </div>
  );
}

function MeetupModal({
  meetup,
  onClose,
  onSaved,
}: {
  meetup: Meetup | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState({
    name: meetup?.name || '',
    date: dateInput(meetup?.date) || new Date().toISOString().slice(0, 10),
    location: meetup?.location || '',
    sponsorQuestion: meetup?.sponsorQuestion || '',
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError('');
    const body = {
      name: form.name,
      date: form.date,
      location: form.location || null,
      sponsorQuestion: form.sponsorQuestion || null,
    };
    const res = meetup
      ? await api.put(`/api/os/meetups/${meetup.id}`, body)
      : await api.post('/api/os/meetups', body);
    if (res.success) onSaved();
    else { setError(res.error?.message || 'Spremanje nije uspjelo'); setSaving(false); }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <form onSubmit={save} className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl bg-white shadow-xl">
        <div className="border-b border-gray-200 p-4">
          <h2 className="text-lg font-bold text-gray-900">{meetup ? 'Uredi meetup' : 'Novi meetup'}</h2>
        </div>

        <div className="flex-1 space-y-4 overflow-auto p-5">
          <Field label="Naziv *">
            <input required value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-primary" placeholder="npr. Meetup #3 2026." />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Datum *">
              <input required type="date" value={form.date} onChange={(e) => setForm((f) => ({ ...f, date: e.target.value }))} className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-primary" />
            </Field>
            <Field label="Lokacija">
              <input value={form.location} onChange={(e) => setForm((f) => ({ ...f, location: e.target.value }))} className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-primary" placeholder="npr. Zagreb" />
            </Field>
          </div>
          <Field label="Sponzorsko pitanje">
            <input
              value={form.sponsorQuestion}
              onChange={(e) => setForm((f) => ({ ...f, sponsorQuestion: e.target.value }))}
              className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-primary"
              placeholder="npr. Jeste li klijent ili partner Sales Snapa, Binda ili Modus Infinituma?"
            />
            <p className="mt-1 text-xs text-gray-400">Pita se za svakog sudionika — tekst se mijenja po sponzoru eventa.</p>
          </Field>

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

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="mb-1 block text-xs text-gray-500">{label}</label>
      {children}
    </div>
  );
}
