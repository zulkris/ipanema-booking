import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  openDb, seedDemoData, makeSlug, formatAdmin,
  buildAvailableSlots, createBookingAtomic
} from './db.mjs';
import {
  normalizePhone, verifyOtpCode, signToken, verifyToken,
  parseCookies, cookieHeader, clearCookieHeader, TEST_OTP_CODE
} from './auth.mjs';
import { dispatchBookingWebhook } from './webhook.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function readBody(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('Payload too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try { resolve(JSON.parse(raw)); }
      catch { reject(Object.assign(new Error('Invalid JSON'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

export function createApp({ dbPath, seed = true } = {}) {
  const db = openDb(dbPath);
  if (seed) seedDemoData(db);

  let selfBaseUrl = process.env.PUBLIC_URL || '';

  function getBaseUrl(req) {
    if (selfBaseUrl) return selfBaseUrl;
    const proto = req.headers['x-forwarded-proto'] || 'http';
    const host = req.headers.host || '127.0.0.1:8080';
    return `${proto}://${host}`;
  }

  function isSecureReq(req) {
    return (req.headers['x-forwarded-proto'] || '').includes('https');
  }

  function getSessionAdmin(req) {
    const cookies = parseCookies(req);
    const payload = verifyToken(cookies.admin_session);
    if (!payload?.adminId) return null;
    return db.prepare('SELECT * FROM admins WHERE id = ?').get(payload.adminId) || null;
  }

  function getSessionClient(req) {
    const cookies = parseCookies(req);
    const payload = verifyToken(cookies.client_session);
    if (!payload?.clientId) return null;
    return db.prepare('SELECT * FROM clients WHERE id = ?').get(payload.clientId) || null;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const pathname = url.pathname;
      const method = req.method;

      if (method === 'GET' && pathname === '/healthz') {
        return sendJson(res, 200, { ok: true, time: new Date().toISOString() });
      }

      // Canonical host redirect: never let users stay on *.fly.dev when PUBLIC_URL is configured
      if ((method === 'GET' || method === 'HEAD') && selfBaseUrl) {
        const reqHost = String(req.headers.host || '').split(':')[0].toLowerCase();
        try {
          const canonical = new URL(selfBaseUrl);
          if (reqHost.endsWith('.fly.dev') && reqHost !== canonical.hostname.toLowerCase()) {
            const target = `${canonical.origin}${req.url}`;
            res.writeHead(301, { Location: target, 'Cache-Control': 'no-store' });
            return res.end();
          }
        } catch {}
      }

      // ---- ADMIN AUTH ----
      if (method === 'POST' && pathname === '/api/admin/auth/request-code') {
        const body = await readBody(req);
        const phone = normalizePhone(body.phone);
        if (!phone) return sendJson(res, 400, { error: 'Укажите корректный номер телефона' });
        const existing = db.prepare('SELECT id, first_name, last_name, business_name FROM admins WHERE phone = ?').get(phone);
        return sendJson(res, 200, {
          ok: true,
          phone,
          exists: !!existing,
          admin: existing || null,
          test_hint: `Тестовый код подтверждения: ${TEST_OTP_CODE}`
        });
      }

      if (method === 'POST' && pathname === '/api/admin/auth/verify') {
        const body = await readBody(req);
        const phone = normalizePhone(body.phone);
        if (!phone) return sendJson(res, 400, { error: 'Укажите корректный номер телефона' });
        if (!verifyOtpCode(body.code)) {
          return sendJson(res, 400, { error: `Неверный код. Для тестирования используйте ${TEST_OTP_CODE}` });
        }

        let admin = db.prepare('SELECT * FROM admins WHERE phone = ?').get(phone);
        if (!admin) {
          const firstName = String(body.first_name || '').trim();
          const lastName = String(body.last_name || '').trim();
          const businessName = String(body.business_name || '').trim();
          if (!firstName || !lastName) {
            return sendJson(res, 400, { error: 'Для регистрации укажите имя и фамилию' });
          }
          const slug = makeSlug(businessName || `${firstName}-${lastName}`);
          const info = db.prepare(`
            INSERT INTO admins (first_name, last_name, phone, business_name, slug)
            VALUES (?, ?, ?, ?, ?)
          `).run(firstName, lastName, phone, businessName, slug);
          admin = db.prepare('SELECT * FROM admins WHERE id = ?').get(info.lastInsertRowid);
        }

        const token = signToken({ adminId: admin.id });
        return sendJson(res, 200, { ok: true, admin: formatAdmin(admin) }, {
          'Set-Cookie': cookieHeader('admin_session', token, { secure: isSecureReq(req) })
        });
      }

      if (method === 'GET' && pathname === '/api/admin/me') {
        const admin = getSessionAdmin(req);
        if (!admin) return sendJson(res, 401, { error: 'Требуется авторизация' });
        return sendJson(res, 200, { admin: formatAdmin(admin), public_url: `${getBaseUrl(req)}/b/${admin.slug}` });
      }

      if (method === 'POST' && pathname === '/api/admin/logout') {
        return sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearCookieHeader('admin_session') });
      }

      if (method === 'PUT' && pathname === '/api/admin/schedule') {
        const admin = getSessionAdmin(req);
        if (!admin) return sendJson(res, 401, { error: 'Требуется авторизация' });
        const body = await readBody(req);

        const workDays = Array.isArray(body.work_days)
          ? [...new Set(body.work_days.map(Number).filter(n => n >= 1 && n <= 7))].sort((a, b) => a - b)
          : null;
        if (!workDays || workDays.length === 0) {
          return sendJson(res, 400, { error: 'Выберите хотя бы один рабочий день' });
        }

        const startHour = Number(body.start_hour);
        const endHour = Number(body.end_hour);
        if (!Number.isInteger(startHour) || !Number.isInteger(endHour) || startHour < 0 || endHour > 24 || endHour <= startHour) {
          return sendJson(res, 400, { error: 'Укажите корректный диапазон часов (минимум 1 час)' });
        }

        const format = body.booking_format === 'group' ? 'group' : 'individual';
        const maxParticipants = format === 'individual'
          ? 1
          : Math.min(100, Math.max(2, Number(body.max_participants) || 2));

        const businessName = body.business_name !== undefined
          ? String(body.business_name).trim()
          : (admin.business_name || '');

        const webhookUrl = body.webhook_url !== undefined
          ? String(body.webhook_url).trim()
          : (admin.webhook_url || '');

        if (webhookUrl && !/^https?:\/\/.+/i.test(webhookUrl)) {
          return sendJson(res, 400, { error: 'Webhook URL должен начинаться с http:// или https://' });
        }

        db.prepare(`
          UPDATE admins
          SET work_days = ?, start_hour = ?, end_hour = ?, booking_format = ?,
              max_participants = ?, business_name = ?, webhook_url = ?, updated_at = datetime('now')
          WHERE id = ?
        `).run(JSON.stringify(workDays), startHour, endHour, format, maxParticipants, businessName, webhookUrl, admin.id);

        const updated = db.prepare('SELECT * FROM admins WHERE id = ?').get(admin.id);
        return sendJson(res, 200, {
          ok: true,
          admin: formatAdmin(updated),
          public_url: `${getBaseUrl(req)}/b/${updated.slug}`
        });
      }

      if (method === 'GET' && pathname === '/api/admin/bookings') {
        const admin = getSessionAdmin(req);
        if (!admin) return sendJson(res, 401, { error: 'Требуется авторизация' });
        const bookings = db.prepare(`
          SELECT b.id, b.slot_start, b.duration_min, b.status, b.created_at, b.cancelled_at,
                 c.first_name AS client_first_name, c.last_name AS client_last_name, c.phone AS client_phone
          FROM bookings b
          JOIN clients c ON c.id = b.client_id
          WHERE b.admin_id = ?
          ORDER BY b.slot_start ASC, b.id DESC
        `).all(admin.id);
        return sendJson(res, 200, { bookings });
      }

      // ---- PUBLIC CALENDARS & BOOKING ----
      if (method === 'GET' && pathname === '/api/public/admins') {
        const rows = db.prepare('SELECT * FROM admins ORDER BY is_demo DESC, id DESC LIMIT 20').all();
        return sendJson(res, 200, {
          admins: rows.map(r => {
            const a = formatAdmin(r);
            return {
              slug: a.slug,
              first_name: a.first_name,
              last_name: a.last_name,
              business_name: a.business_name,
              booking_format: a.booking_format,
              max_participants: a.max_participants,
              work_days: a.work_days,
              start_hour: a.start_hour,
              end_hour: a.end_hour,
              is_demo: a.is_demo
            };
          })
        });
      }

      const calMatch = /^\/api\/public\/calendar\/([a-z0-9-]+)$/i.exec(pathname);
      if (method === 'GET' && calMatch) {
        const adminRow = db.prepare('SELECT * FROM admins WHERE slug = ?').get(calMatch[1]);
        if (!adminRow) return sendJson(res, 404, { error: 'Календарь не найден' });
        const days = Math.min(30, Math.max(1, Number(url.searchParams.get('days')) || 14));
        const a = formatAdmin(adminRow);
        const schedule = buildAvailableSlots(db, adminRow, days);
        return sendJson(res, 200, {
          admin: {
            slug: a.slug,
            first_name: a.first_name,
            last_name: a.last_name,
            business_name: a.business_name,
            booking_format: a.booking_format,
            max_participants: a.max_participants,
            work_days: a.work_days,
            start_hour: a.start_hour,
            end_hour: a.end_hour
          },
          days: schedule
        });
      }

      if (method === 'POST' && pathname === '/api/public/bookings') {
        const body = await readBody(req);
        const adminRow = db.prepare('SELECT * FROM admins WHERE slug = ?').get(String(body.slug || '').trim());
        if (!adminRow) return sendJson(res, 404, { error: 'Календарь не найден' });

        const sessionClient = getSessionClient(req);
        const phone = normalizePhone(body.phone || sessionClient?.phone);
        if (!phone) return sendJson(res, 400, { error: 'Укажите корректный номер телефона' });

        // Require OTP code 0000 unless same authenticated client
        const needsOtp = !sessionClient || sessionClient.phone !== phone;
        if (needsOtp && !verifyOtpCode(body.code)) {
          return sendJson(res, 400, { error: `Неверный код подтверждения. Используйте тестовый код ${TEST_OTP_CODE}` });
        }

        const firstName = String(body.first_name || sessionClient?.first_name || '').trim();
        const lastName = String(body.last_name || sessionClient?.last_name || '').trim();
        if (!firstName || !lastName) {
          return sendJson(res, 400, { error: 'Укажите имя и фамилию' });
        }

        let clientRow = db.prepare('SELECT * FROM clients WHERE phone = ?').get(phone);
        if (!clientRow) {
          const info = db.prepare('INSERT INTO clients (first_name, last_name, phone) VALUES (?, ?, ?)').run(firstName, lastName, phone);
          clientRow = db.prepare('SELECT * FROM clients WHERE id = ?').get(info.lastInsertRowid);
        } else if (firstName && lastName && (clientRow.first_name !== firstName || clientRow.last_name !== lastName)) {
          db.prepare("UPDATE clients SET first_name = ?, last_name = ?, updated_at = datetime('now') WHERE id = ?").run(firstName, lastName, clientRow.id);
          clientRow = db.prepare('SELECT * FROM clients WHERE id = ?').get(clientRow.id);
        }

        const booking = createBookingAtomic(db, { adminRow, clientRow, slotStart: body.slot_start });

        // Dispatch webhook asynchronously (fire and log)
        const sinkUrl = `${getBaseUrl(req)}/api/webhook-sink`;
        const webhookPromise = dispatchBookingWebhook(db, {
          event: 'booking.created',
          booking,
          admin: formatAdmin(adminRow),
          defaultSinkUrl: sinkUrl
        }).catch(() => null);

        // Wait briefly (up to 800ms) so immediate UI refresh / tests see the delivery log
        await Promise.race([webhookPromise, new Promise(r => setTimeout(r, 800))]);

        const token = signToken({ clientId: clientRow.id });
        return sendJson(res, 201, { ok: true, booking }, {
          'Set-Cookie': cookieHeader('client_session', token, { secure: isSecureReq(req) })
        });
      }

      // ---- CLIENT CABINET ----
      if (method === 'POST' && pathname === '/api/client/auth/request-code') {
        const body = await readBody(req);
        const phone = normalizePhone(body.phone);
        if (!phone) return sendJson(res, 400, { error: 'Укажите корректный номер телефона' });
        return sendJson(res, 200, {
          ok: true,
          phone,
          test_hint: `Тестовый код подтверждения: ${TEST_OTP_CODE}`
        });
      }

      if (method === 'POST' && pathname === '/api/client/auth/verify') {
        const body = await readBody(req);
        const phone = normalizePhone(body.phone);
        if (!phone) return sendJson(res, 400, { error: 'Укажите корректный номер телефона' });
        if (!verifyOtpCode(body.code)) {
          return sendJson(res, 400, { error: `Неверный код. Для тестирования используйте ${TEST_OTP_CODE}` });
        }
        let client = db.prepare('SELECT * FROM clients WHERE phone = ?').get(phone);
        if (!client) {
          const info = db.prepare('INSERT INTO clients (first_name, last_name, phone) VALUES (?, ?, ?)').run(
            String(body.first_name || 'Клиент').trim(),
            String(body.last_name || '').trim(),
            phone
          );
          client = db.prepare('SELECT * FROM clients WHERE id = ?').get(info.lastInsertRowid);
        }
        const token = signToken({ clientId: client.id });
        return sendJson(res, 200, { ok: true, client }, {
          'Set-Cookie': cookieHeader('client_session', token, { secure: isSecureReq(req) })
        });
      }

      if (method === 'GET' && pathname === '/api/client/me') {
        const client = getSessionClient(req);
        if (!client) return sendJson(res, 401, { error: 'Требуется авторизация' });
        return sendJson(res, 200, { client });
      }

      if (method === 'POST' && pathname === '/api/client/logout') {
        return sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearCookieHeader('client_session') });
      }

      if (method === 'GET' && pathname === '/api/client/bookings') {
        const client = getSessionClient(req);
        if (!client) return sendJson(res, 401, { error: 'Требуется авторизация' });
        const bookings = db.prepare(`
          SELECT b.id, b.slot_start, b.duration_min, b.status, b.created_at, b.cancelled_at,
                 a.first_name AS admin_first_name, a.last_name AS admin_last_name,
                 a.business_name, a.slug AS admin_slug, a.booking_format, a.max_participants
          FROM bookings b
          JOIN admins a ON a.id = b.admin_id
          WHERE b.client_id = ?
          ORDER BY CASE WHEN b.status = 'active' THEN 0 ELSE 1 END, b.slot_start ASC
        `).all(client.id);
        return sendJson(res, 200, { bookings });
      }

      const cancelMatch = /^\/api\/client\/bookings\/(\d+)\/cancel$/.exec(pathname);
      if (method === 'POST' && cancelMatch) {
        const client = getSessionClient(req);
        if (!client) return sendJson(res, 401, { error: 'Требуется авторизация' });
        const bookingId = Number(cancelMatch[1]);
        const row = db.prepare(`
          SELECT b.*, c.first_name AS client_first_name, c.last_name AS client_last_name, c.phone AS client_phone
          FROM bookings b
          JOIN clients c ON c.id = b.client_id
          WHERE b.id = ? AND b.client_id = ?
        `).get(bookingId, client.id);

        if (!row) return sendJson(res, 404, { error: 'Запись не найдена' });
        if (row.status === 'cancelled') return sendJson(res, 200, { ok: true, already_cancelled: true });

        db.prepare("UPDATE bookings SET status = 'cancelled', cancelled_at = datetime('now') WHERE id = ?").run(bookingId);
        const updated = db.prepare(`
          SELECT b.*, c.first_name AS client_first_name, c.last_name AS client_last_name, c.phone AS client_phone
          FROM bookings b JOIN clients c ON c.id = b.client_id
          WHERE b.id = ?
        `).get(bookingId);
        const adminRow = db.prepare('SELECT * FROM admins WHERE id = ?').get(row.admin_id);

        const sinkUrl = `${getBaseUrl(req)}/api/webhook-sink`;
        const whPromise = dispatchBookingWebhook(db, {
          event: 'booking.cancelled',
          booking: updated,
          admin: formatAdmin(adminRow),
          defaultSinkUrl: sinkUrl
        }).catch(() => null);
        await Promise.race([whPromise, new Promise(r => setTimeout(r, 800))]);

        return sendJson(res, 200, { ok: true, booking: updated });
      }

      // ---- WEBHOOK SINK & MONITOR ----
      if (method === 'POST' && pathname === '/api/webhook-sink') {
        const body = await readBody(req);
        const event = String(req.headers['x-webhook-event'] || body.event || 'unknown');
        const deliveryId = String(req.headers['x-webhook-delivery'] || body.delivery_id || '');
        const signature = String(req.headers['x-webhook-signature'] || '');
        db.prepare(`
          INSERT INTO webhook_sink_events (delivery_id, event, signature, payload)
          VALUES (?, ?, ?, ?)
        `).run(deliveryId, event, signature, JSON.stringify(body));
        return sendJson(res, 200, { received: true, delivery_id: deliveryId, event });
      }

      if (method === 'GET' && pathname === '/api/webhooks/log') {
        const deliveries = db.prepare('SELECT * FROM webhook_deliveries ORDER BY id DESC LIMIT 30').all();
        const received = db.prepare('SELECT * FROM webhook_sink_events ORDER BY id DESC LIMIT 30').all();
        return sendJson(res, 200, { deliveries, received });
      }

      // ---- STATIC & SPA FALLBACK ----
      if (method === 'GET') {
        const cleanPath = pathname === '/' ? '/index.html' : pathname;
        const candidate = path.resolve(PUBLIC_DIR, '.' + cleanPath);
        if (candidate.startsWith(PUBLIC_DIR) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          const ext = path.extname(candidate);
          res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
          return fs.createReadStream(candidate).pipe(res);
        }
        // SPA routes: /admin, /client, /webhooks, /b/:slug
        const indexHtml = path.join(PUBLIC_DIR, 'index.html');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return fs.createReadStream(indexHtml).pipe(res);
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      const status = err.status || 500;
      if (status >= 500) console.error('[server error]', err);
      sendJson(res, status, { error: err.message || 'Internal server error' });
    }
  });

  return {
    server,
    db,
    setBaseUrl(u) { selfBaseUrl = u; },
    close() {
      return new Promise(resolve => server.close(() => { db.close(); resolve(); }));
    }
  };
}

// Start when executed directly
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8080);
  const host = process.env.HOST || '0.0.0.0';
  const app = createApp();
  app.server.listen(port, host, () => {
    console.log(`Ipanema Booking listening on http://${host}:${port}`);
  });
}
