import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const DEFAULT_DB_PATH = process.env.DB_PATH || path.resolve('data', 'booking.sqlite');

export function openDb(dbPath = DEFAULT_DB_PATH) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS admins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      first_name TEXT NOT NULL,
      last_name TEXT NOT NULL,
      phone TEXT NOT NULL UNIQUE,
      business_name TEXT DEFAULT '',
      slug TEXT NOT NULL UNIQUE,
      work_days TEXT NOT NULL DEFAULT '[1,2,3,4,5]',
      start_hour INTEGER NOT NULL DEFAULT 10,
      end_hour INTEGER NOT NULL DEFAULT 20,
      booking_format TEXT NOT NULL DEFAULT 'individual' CHECK (booking_format IN ('individual', 'group')),
      max_participants INTEGER NOT NULL DEFAULT 1,
      webhook_url TEXT DEFAULT '',
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS clients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      first_name TEXT NOT NULL,
      last_name TEXT NOT NULL,
      phone TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS bookings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      admin_id INTEGER NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
      client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      slot_start TEXT NOT NULL,
      duration_min INTEGER NOT NULL DEFAULT 60,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      cancelled_at TEXT DEFAULT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_bookings_admin_slot_status
      ON bookings(admin_id, slot_start, status);

    CREATE INDEX IF NOT EXISTS idx_bookings_client
      ON bookings(client_id, slot_start);

    CREATE UNIQUE INDEX IF NOT EXISTS idx_bookings_active_unique_client_slot
      ON bookings(admin_id, slot_start, client_id)
      WHERE status = 'active';

    CREATE TABLE IF NOT EXISTS webhook_deliveries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      delivery_id TEXT NOT NULL,
      event TEXT NOT NULL,
      booking_id INTEGER,
      target_url TEXT NOT NULL,
      payload TEXT NOT NULL,
      status_code INTEGER,
      response_body TEXT,
      error TEXT,
      duration_ms INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS webhook_sink_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      delivery_id TEXT,
      event TEXT,
      signature TEXT,
      payload TEXT NOT NULL,
      received_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  return db;
}

const TRANSLIT = {
  а:'a',б:'b',в:'v',г:'g',д:'d',е:'e',ё:'e',ж:'zh',з:'z',и:'i',й:'y',к:'k',л:'l',м:'m',
  н:'n',о:'o',п:'p',р:'r',с:'s',т:'t',у:'u',ф:'f',х:'h',ц:'ts',ч:'ch',ш:'sh',щ:'sch',
  ъ:'',ы:'y',ь:'',э:'e',ю:'yu',я:'ya'
};

export function makeSlug(baseText) {
  const cleaned = String(baseText || 'calendar')
    .toLowerCase()
    .split('')
    .map(ch => TRANSLIT[ch] ?? ch)
    .join('')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'calendar';
  const suffix = crypto.randomBytes(2).toString('hex');
  return `${cleaned}-${suffix}`;
}

export function seedDemoData(db) {
  const count = db.prepare('SELECT COUNT(*) AS c FROM admins').get().c;
  if (count > 0) return;

  const insertAdmin = db.prepare(`
    INSERT INTO admins (first_name, last_name, phone, business_name, slug, work_days, start_hour, end_hour, booking_format, max_participants, webhook_url, is_demo)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `);

  insertAdmin.run(
    'Мария', 'Ипанема', '+79990001111',
    'Студия танцев Ипанема - Групповые занятия',
    'ipanema-group',
    JSON.stringify([1, 2, 3, 4, 5, 6]),
    10, 21, 'group', 6, ''
  );

  insertAdmin.run(
    'Анна', 'Соколова', '+79990002222',
    'Индивидуальная постановка танца',
    'anna-solo',
    JSON.stringify([1, 2, 3, 4, 5]),
    11, 20, 'individual', 1, ''
  );
}

export function formatAdmin(row) {
  if (!row) return null;
  let workDays = [1, 2, 3, 4, 5];
  try { workDays = JSON.parse(row.work_days); } catch {}
  return {
    id: row.id,
    first_name: row.first_name,
    last_name: row.last_name,
    phone: row.phone,
    business_name: row.business_name || '',
    slug: row.slug,
    work_days: workDays,
    start_hour: row.start_hour,
    end_hour: row.end_hour,
    booking_format: row.booking_format,
    max_participants: row.booking_format === 'individual' ? 1 : row.max_participants,
    webhook_url: row.webhook_url || '',
    is_demo: !!row.is_demo
  };
}

export function buildAvailableSlots(db, adminRow, days = 14) {
  const admin = formatAdmin(adminRow);
  const workSet = new Set(admin.work_days);
  const cap = admin.booking_format === 'individual' ? 1 : Math.max(1, admin.max_participants);

  // Load active booking counts grouped by slot_start
  const rows = db.prepare(`
    SELECT slot_start, COUNT(*) AS cnt
    FROM bookings
    WHERE admin_id = ? AND status = 'active'
    GROUP BY slot_start
  `).all(admin.id);
  const bookedMap = new Map(rows.map(r => [r.slot_start, Number(r.cnt)]));

  const result = [];
  const now = new Date();
  // Use Moscow UTC+3 offset for friendly Russian schedule display
  const mskNow = new Date(now.getTime() + 3 * 60 * 60 * 1000);
  const todayStr = mskNow.toISOString().slice(0, 10);
  const currentHour = mskNow.getUTCHours();

  for (let d = 0; d < days; d++) {
    const dt = new Date(Date.UTC(mskNow.getUTCFullYear(), mskNow.getUTCMonth(), mskNow.getUTCDate() + d));
    const isoDay = dt.getUTCDay() === 0 ? 7 : dt.getUTCDay(); // 1=Mon .. 7=Sun
    if (!workSet.has(isoDay)) continue;

    const dateStr = dt.toISOString().slice(0, 10);
    const slots = [];
    for (let h = admin.start_hour; h < admin.end_hour; h++) {
      if (dateStr === todayStr && h <= currentHour) continue;
      const hh = String(h).padStart(2, '0');
      const hhEnd = String(h + 1).padStart(2, '0');
      const slotStart = `${dateStr}T${hh}:00`;
      const booked = bookedMap.get(slotStart) || 0;
      const remaining = Math.max(0, cap - booked);
      slots.push({
        slot_start: slotStart,
        label: `${hh}:00 - ${hhEnd}:00`,
        duration_min: 60,
        capacity: cap,
        booked,
        remaining,
        available: remaining > 0
      });
    }
    if (slots.length > 0) {
      result.push({ date: dateStr, weekday: isoDay, slots });
    }
  }
  return result;
}

export function createBookingAtomic(db, { adminRow, clientRow, slotStart }) {
  const admin = formatAdmin(adminRow);
  // Validate slotStart format YYYY-MM-DDTHH:00
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):00$/.exec(String(slotStart || ''));
  if (!m) {
    const err = new Error('Некорректный формат слота (ожидается YYYY-MM-DDTHH:00)');
    err.status = 400;
    throw err;
  }
  const [_, dateStr, hhStr] = m;
  const hour = Number(hhStr);
  const dt = new Date(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) {
    const err = new Error('Некорректная дата');
    err.status = 400;
    throw err;
  }
  const isoDay = dt.getUTCDay() === 0 ? 7 : dt.getUTCDay();
  if (!admin.work_days.includes(isoDay)) {
    const err = new Error('Выбранный день не является рабочим у администратора');
    err.status = 400;
    throw err;
  }
  if (hour < admin.start_hour || hour >= admin.end_hour) {
    const err = new Error('Выбранное время вне расписания администратора');
    err.status = 400;
    throw err;
  }

  // Reject slots in the past (MSK UTC+3, matching buildAvailableSlots)
  const mskNow = new Date(Date.now() + 3 * 60 * 60 * 1000);
  const slotUtcMs = Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate(), hour, 0, 0);
  if (slotUtcMs <= mskNow.getTime()) {
    const err = new Error('Нельзя записаться на прошедшее время');
    err.status = 400;
    throw err;
  }

  const cap = admin.booking_format === 'individual' ? 1 : Math.max(1, admin.max_participants);

  db.exec('BEGIN IMMEDIATE');
  try {
    const dup = db.prepare(`
      SELECT id FROM bookings
      WHERE admin_id = ? AND slot_start = ? AND client_id = ? AND status = 'active'
    `).get(admin.id, slotStart, clientRow.id);
    if (dup) {
      db.exec('ROLLBACK');
      const err = new Error('Вы уже записаны на это время');
      err.status = 409;
      throw err;
    }

    const cnt = db.prepare(`
      SELECT COUNT(*) AS c FROM bookings
      WHERE admin_id = ? AND slot_start = ? AND status = 'active'
    `).get(admin.id, slotStart).c;

    if (Number(cnt) >= cap) {
      db.exec('ROLLBACK');
      const err = new Error('На это время уже нет свободных мест');
      err.status = 409;
      throw err;
    }

    const info = db.prepare(`
      INSERT INTO bookings (admin_id, client_id, slot_start, duration_min, status)
      VALUES (?, ?, ?, 60, 'active')
    `).run(admin.id, clientRow.id, slotStart);

    const booking = db.prepare(`
      SELECT b.*, a.first_name AS admin_first_name, a.last_name AS admin_last_name,
             a.business_name, a.slug AS admin_slug, a.booking_format, a.max_participants,
             c.first_name AS client_first_name, c.last_name AS client_last_name, c.phone AS client_phone
      FROM bookings b
      JOIN admins a ON a.id = b.admin_id
      JOIN clients c ON c.id = b.client_id
      WHERE b.id = ?
    `).get(info.lastInsertRowid);

    db.exec('COMMIT');
    return booking;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
    throw err;
  }
}
