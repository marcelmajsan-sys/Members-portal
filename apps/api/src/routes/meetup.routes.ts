import { Router } from 'express';
import { z } from 'zod';
import * as XLSX from 'xlsx';
import { prisma } from '@ecommerce-hr/db';
import { authenticate, type AuthRequest } from '../middleware/auth.js';
import { requireRole } from '../middleware/rbac.js';
import { validate } from '../middleware/validate.js';
import { successResponse, errorResponse } from '../utils/api-response.js';

const router = Router();

router.use(authenticate);
router.use(requireRole('OWNER', 'OPERATOR'));

// ─── Meetupi (eventi) ─────────────────────────────────────────────────────

const meetupSchema = z.object({
  name: z.string().trim().min(1, 'Naziv je obavezan'),
  date: z.coerce.date(),
  location: z.string().trim().optional().nullable(),
  sponsorQuestion: z.string().trim().optional().nullable(),
});

// GET / — svi meetupi s brojem sudionika
router.get('/', async (_req: AuthRequest, res) => {
  const meetups = await prisma.meetup.findMany({
    orderBy: { date: 'desc' },
    include: { _count: { select: { attendees: true } } },
  });
  const withCounts = await Promise.all(
    meetups.map(async (m) => {
      const attended = await prisma.meetupAttendee.count({ where: { meetupId: m.id, attended: true } });
      return { ...m, attendeeCount: m._count.attendees, attendedCount: attended };
    }),
  );
  successResponse(res, withCounts);
});

// POST / — novi meetup
router.post('/', validate(meetupSchema), async (req: AuthRequest, res) => {
  const meetup = await prisma.meetup.create({ data: req.body });
  successResponse(res, meetup, 201);
});

// PUT /:id — uređivanje meetupa
router.put('/:id', validate(meetupSchema.partial()), async (req: AuthRequest, res) => {
  const existing = await prisma.meetup.findUnique({ where: { id: req.params.id as string } });
  if (!existing) {
    errorResponse(res, 'NOT_FOUND', 'Meetup nije pronađen', 404);
    return;
  }
  const meetup = await prisma.meetup.update({ where: { id: existing.id }, data: req.body });
  successResponse(res, meetup);
});

// DELETE /:id — brisanje meetupa (kaskadno briše sudionike)
router.delete('/:id', async (req: AuthRequest, res) => {
  const existing = await prisma.meetup.findUnique({ where: { id: req.params.id as string } });
  if (!existing) {
    errorResponse(res, 'NOT_FOUND', 'Meetup nije pronađen', 404);
    return;
  }
  await prisma.meetup.delete({ where: { id: existing.id } });
  successResponse(res, { id: existing.id });
});

// ─── Sudionici ──────────────────────────────────────────────────────────────

const triState = z.boolean().nullable().optional();

const attendeeSchema = z.object({
  firstName: z.string().trim().min(1, 'Ime je obavezno'),
  lastName: z.string().trim().min(1, 'Prezime je obavezno'),
  email: z.string().trim().email('Neispravna email adresa').optional().nullable().or(z.literal('')),
  phone: z.string().trim().optional().nullable(),
  companyInfo: z.string().trim().optional().nullable(),
  isAssociationMember: triState,
  isSponsorPartner: triState,
  statusNote: z.string().trim().optional().nullable(),
  note: z.string().trim().optional().nullable(),
  attended: z.boolean().optional(),
});

function normalizeEmail(email: string | null | undefined): string | null {
  const trimmed = email?.trim();
  return trimmed ? trimmed.toLowerCase() : null;
}

function attendeeWhere(meetupId: string, query: Record<string, unknown>) {
  const where: Record<string, unknown> = { meetupId };
  const q = (query.q as string | undefined)?.trim();
  if (q) {
    where.OR = [
      { firstName: { contains: q, mode: 'insensitive' } },
      { lastName: { contains: q, mode: 'insensitive' } },
      { email: { contains: q, mode: 'insensitive' } },
      { companyInfo: { contains: q, mode: 'insensitive' } },
    ];
  }
  const attended = query.attended as string | undefined;
  if (attended === 'true') where.attended = true;
  if (attended === 'false') where.attended = false;
  const member = query.member as string | undefined;
  if (member === 'true') where.isAssociationMember = true;
  if (member === 'false') where.isAssociationMember = false;
  const sponsor = query.sponsor as string | undefined;
  if (sponsor === 'true') where.isSponsorPartner = true;
  if (sponsor === 'false') where.isSponsorPartner = false;
  return where;
}

// GET /:id/attendees — svi sudionici (s filterima)
router.get('/:id/attendees', async (req: AuthRequest, res) => {
  const meetup = await prisma.meetup.findUnique({ where: { id: req.params.id as string } });
  if (!meetup) {
    errorResponse(res, 'NOT_FOUND', 'Meetup nije pronađen', 404);
    return;
  }
  const attendees = await prisma.meetupAttendee.findMany({
    where: attendeeWhere(meetup.id, req.query),
    orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
  });
  successResponse(res, { meetup, attendees });
});

// GET /:id/attendees/export — XLSX export (isti stupci kao postojeći popis)
router.get('/:id/attendees/export', async (req: AuthRequest, res) => {
  const meetup = await prisma.meetup.findUnique({ where: { id: req.params.id as string } });
  if (!meetup) {
    errorResponse(res, 'NOT_FOUND', 'Meetup nije pronađen', 404);
    return;
  }
  const attendees = await prisma.meetupAttendee.findMany({
    where: attendeeWhere(meetup.id, req.query),
    orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
  });

  const triLabel = (v: boolean | null) => (v === true ? 'Da' : v === false ? 'Ne' : '');
  const toRow = (a: (typeof attendees)[number]) => ({
    Ime: a.firstName,
    Prezime: a.lastName,
    Email: a.email ?? '',
    'Jeste li član Udruge?': triLabel(a.isAssociationMember),
    [meetup.sponsorQuestion || 'Sponzor/partner?']: triLabel(a.isSponsorPartner),
    'Info za ponudu ili tvrtka': a.companyInfo ?? '',
    Mobitel: a.phone ?? '',
    'Provjera i komentar': a.statusNote ?? '',
    NAPOMENA: a.note ?? '',
    DOŠLI: a.attended ? 'Da' : '',
  });
  const cols = [
    { wch: 16 }, { wch: 18 }, { wch: 28 }, { wch: 16 }, { wch: 24 },
    { wch: 26 }, { wch: 16 }, { wch: 26 }, { wch: 26 }, { wch: 8 },
  ];

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(attendees.map(toRow));
  ws['!cols'] = cols;
  XLSX.utils.book_append_sheet(wb, ws, 'Sudionici');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;

  res.set({
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': `attachment; filename="${meetup.name.replace(/[^a-zA-Z0-9]+/g, '-')}-sudionici.xlsx"`,
  });
  res.send(buf);
});

// POST /:id/attendees — dodaj jednog sudionika
router.post('/:id/attendees', validate(attendeeSchema), async (req: AuthRequest, res) => {
  const meetup = await prisma.meetup.findUnique({ where: { id: req.params.id as string } });
  if (!meetup) {
    errorResponse(res, 'NOT_FOUND', 'Meetup nije pronađen', 404);
    return;
  }
  const email = normalizeEmail(req.body.email);
  if (email) {
    const clash = await prisma.meetupAttendee.findUnique({
      where: { meetupId_email: { meetupId: meetup.id, email } },
    });
    if (clash) {
      errorResponse(res, 'CONFLICT', 'Sudionik s tom email adresom već je dodan na ovaj meetup', 409);
      return;
    }
  }
  const attendee = await prisma.meetupAttendee.create({
    data: { ...req.body, meetupId: meetup.id, email },
  });
  successResponse(res, attendee, 201);
});

// PUT /:id/attendees/:aid — uređivanje sudionika (uklj. inline "Došli" toggle)
router.put('/:id/attendees/:aid', validate(attendeeSchema.partial()), async (req: AuthRequest, res) => {
  const attendee = await prisma.meetupAttendee.findFirst({
    where: { id: req.params.aid as string, meetupId: req.params.id as string },
  });
  if (!attendee) {
    errorResponse(res, 'NOT_FOUND', 'Sudionik nije pronađen', 404);
    return;
  }
  const data: Record<string, unknown> = { ...req.body };
  if ('email' in data) {
    const email = normalizeEmail(data.email as string | null | undefined);
    if (email && email !== attendee.email) {
      const clash = await prisma.meetupAttendee.findUnique({
        where: { meetupId_email: { meetupId: attendee.meetupId, email } },
      });
      if (clash && clash.id !== attendee.id) {
        errorResponse(res, 'CONFLICT', 'Sudionik s tom email adresom već je dodan na ovaj meetup', 409);
        return;
      }
    }
    data.email = email;
  }
  const updated = await prisma.meetupAttendee.update({ where: { id: attendee.id }, data });
  successResponse(res, updated);
});

// DELETE /:id/attendees/:aid
router.delete('/:id/attendees/:aid', async (req: AuthRequest, res) => {
  const attendee = await prisma.meetupAttendee.findFirst({
    where: { id: req.params.aid as string, meetupId: req.params.id as string },
  });
  if (!attendee) {
    errorResponse(res, 'NOT_FOUND', 'Sudionik nije pronađen', 404);
    return;
  }
  await prisma.meetupAttendee.delete({ where: { id: attendee.id } });
  successResponse(res, { id: attendee.id });
});

// POST /:id/attendees/import — bulk uvoz (npr. iz postojećeg Google Sheeta, redci već parsirani na frontendu)
const importRowSchema = attendeeSchema.extend({
  firstName: z.string().trim().default(''),
  lastName: z.string().trim().default(''),
});
const importSchema = z.object({ rows: z.array(importRowSchema).min(1).max(1000) });

router.post('/:id/attendees/import', validate(importSchema), async (req: AuthRequest, res) => {
  const meetup = await prisma.meetup.findUnique({ where: { id: req.params.id as string } });
  if (!meetup) {
    errorResponse(res, 'NOT_FOUND', 'Meetup nije pronađen', 404);
    return;
  }

  let created = 0;
  let updated = 0;
  let skipped = 0;
  for (const row of req.body.rows as z.infer<typeof importRowSchema>[]) {
    if (!row.firstName && !row.lastName) {
      skipped++;
      continue;
    }
    const email = normalizeEmail(row.email);
    const data = { ...row, meetupId: meetup.id, email };
    // Email je pouzdan ključ za deduplikaciju; bez njega (čest slučaj u uvezenom popisu)
    // padamo na ime+prezime da ponovni uvoz iste tablice ne duplicira retke.
    const existing = email
      ? await prisma.meetupAttendee.findUnique({ where: { meetupId_email: { meetupId: meetup.id, email } } })
      : await prisma.meetupAttendee.findFirst({
          where: {
            meetupId: meetup.id,
            email: null,
            firstName: { equals: row.firstName, mode: 'insensitive' },
            lastName: { equals: row.lastName, mode: 'insensitive' },
          },
        });
    if (existing) {
      await prisma.meetupAttendee.update({ where: { id: existing.id }, data });
      updated++;
      continue;
    }
    await prisma.meetupAttendee.create({ data });
    created++;
  }

  successResponse(res, { created, updated, skipped });
});

export default router;
