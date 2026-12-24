import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../src/server.mjs';
import { signWebhookPayload } from '../src/auth.mjs';

async function startTestServer() {
  const app = createApp({ dbPath: ':memory:', seed: false });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  const base = `http://127.0.0.1:${port}`;
  app.setBaseUrl(base);
  return { app, base };
}

async function req(base, path, { method = 'GET', body, cookie } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(base + path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  const setCookie = res.headers.get('set-cookie');
  const nextCookie = setCookie ? setCookie.split(';')[0] : cookie;
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json, cookie: nextCookie };
}

test('TDD: rejects booking in the past', async () => {
  const { app, base } = await startTestServer();
  try {
    const reg = await req(base, '/api/admin/auth/verify', {
      method: 'POST',
      body: { phone: '+79003330001', code: '0000', first_name: 'Админ', last_name: 'Тест' }
    });
    const slug = reg.json.admin.slug;
    await req(base, '/api/admin/schedule', {
      method: 'PUT',
      cookie: reg.cookie,
      body: { work_days: [1,2,3,4,5,6,7], start_hour: 9, end_hour: 21, booking_format: 'individual' }
    });

    const past = await req(base, '/api/public/bookings', {
      method: 'POST',
      body: {
        slug,
        slot_start: '2020-01-15T10:00',
        first_name: 'Клиент',
        last_name: 'Прошлое',
        phone: '+79003330099',
        code: '0000'
      }
    });
    assert.equal(past.status, 400);
  } finally {
    await app.close();
  }
});

test('Schedule validation & auth guards', async () => {
  const { app, base } = await startTestServer();
  try {
    assert.equal((await req(base, '/api/admin/me')).status, 401);
    assert.equal((await req(base, '/api/client/bookings')).status, 401);

    const reg = await req(base, '/api/admin/auth/verify', {
      method: 'POST',
      body: { phone: '+79004440001', code: '0000', first_name: 'Иван', last_name: 'Смирнов' }
    });
    const c = reg.cookie;

    // Empty work_days
    assert.equal((await req(base, '/api/admin/schedule', {
      method: 'PUT', cookie: c, body: { work_days: [], start_hour: 10, end_hour: 18, booking_format: 'individual' }
    })).status, 400);

    // Invalid hour range
    assert.equal((await req(base, '/api/admin/schedule', {
      method: 'PUT', cookie: c, body: { work_days: [1], start_hour: 18, end_hour: 10, booking_format: 'individual' }
    })).status, 400);

    // Invalid webhook URL
    assert.equal((await req(base, '/api/admin/schedule', {
      method: 'PUT', cookie: c, body: { work_days: [1], start_hour: 10, end_hour: 18, booking_format: 'individual', webhook_url: 'ftp://evil.local' }
    })).status, 400);
  } finally {
    await app.close();
  }
});

test('Parallel concurrency: 10 simultaneous bookings for capacity 3 -> exactly 3 succeed, 7 get 409', async () => {
  const { app, base } = await startTestServer();
  try {
    const reg = await req(base, '/api/admin/auth/verify', {
      method: 'POST',
      body: { phone: '+79005550001', code: '0000', first_name: 'Мария', last_name: 'Групповая' }
    });
    const slug = reg.json.admin.slug;
    await req(base, '/api/admin/schedule', {
      method: 'PUT',
      cookie: reg.cookie,
      body: { work_days: [1,2,3,4,5,6,7], start_hour: 10, end_hour: 18, booking_format: 'group', max_participants: 3 }
    });

    const cal = await req(base, `/api/public/calendar/${slug}`);
    const slot = cal.json.days[1].slots[0].slot_start;

    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) => req(base, '/api/public/bookings', {
        method: 'POST',
        body: {
          slug,
          slot_start: slot,
          first_name: `Клиент${i}`,
          last_name: 'Гонка',
          phone: `+790055510${String(i).padStart(2, '0')}`,
          code: '0000'
        }
      }))
    );

    const created = results.filter(r => r.status === 201);
    const conflicts = results.filter(r => r.status === 409);
    assert.equal(created.length, 3);
    assert.equal(conflicts.length, 7);
  } finally {
    await app.close();
  }
});

test('Re-booking after cancellation and client isolation', async () => {
  const { app, base } = await startTestServer();
  try {
    const reg = await req(base, '/api/admin/auth/verify', {
      method: 'POST',
      body: { phone: '+79006660001', code: '0000', first_name: 'Олег', last_name: 'Тренер' }
    });
    const slug = reg.json.admin.slug;
    await req(base, '/api/admin/schedule', {
      method: 'PUT',
      cookie: reg.cookie,
      body: { work_days: [1,2,3,4,5,6,7], start_hour: 10, end_hour: 18, booking_format: 'individual' }
    });

    const cal = await req(base, `/api/public/calendar/${slug}`);
    const slot = cal.json.days[1].slots[0].slot_start;

    // Client A books
    const b1 = await req(base, '/api/public/bookings', {
      method: 'POST',
      body: { slug, slot_start: slot, first_name: 'Анна', last_name: 'А', phone: '+79006660010', code: '0000' }
    });
    assert.equal(b1.status, 201);

    // Client B signs in and tries to cancel Client A's booking -> 404
    const loginB = await req(base, '/api/client/auth/verify', {
      method: 'POST',
      body: { phone: '+79006660020', code: '0000', first_name: 'Борис', last_name: 'Б' }
    });
    const hijack = await req(base, `/api/client/bookings/${b1.json.booking.id}/cancel`, {
      method: 'POST',
      cookie: loginB.cookie
    });
    assert.equal(hijack.status, 404);

    // Client A cancels and re-books the exact same slot -> succeeds!
    assert.equal((await req(base, `/api/client/bookings/${b1.json.booking.id}/cancel`, {
      method: 'POST', cookie: b1.cookie
    })).status, 200);

    const b2 = await req(base, '/api/public/bookings', {
      method: 'POST',
      cookie: b1.cookie,
      body: { slug, slot_start: slot }
    });
    assert.equal(b2.status, 201);
  } finally {
    await app.close();
  }
});

test('External webhook retries on 500 and sends valid HMAC-SHA256 signature', async () => {
  let attempts = 0;
  let capturedSig = '';
  let capturedBody = '';

  const mockReceiver = http.createServer((req, res) => {
    attempts++;
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      capturedBody = Buffer.concat(chunks).toString('utf8');
      capturedSig = req.headers['x-webhook-signature'] || '';
      if (attempts === 1) {
        res.writeHead(500);
        res.end('temporary error');
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      }
    });
  });

  await new Promise(resolve => mockReceiver.listen(0, '127.0.0.1', resolve));
  const mockUrl = `http://127.0.0.1:${mockReceiver.address().port}/hook`;

  const { app, base } = await startTestServer();
  try {
    const reg = await req(base, '/api/admin/auth/verify', {
      method: 'POST',
      body: { phone: '+79007770001', code: '0000', first_name: 'Вера', last_name: 'Вебхук' }
    });
    const slug = reg.json.admin.slug;
    await req(base, '/api/admin/schedule', {
      method: 'PUT',
      cookie: reg.cookie,
      body: { work_days: [1,2,3,4,5,6,7], start_hour: 10, end_hour: 18, booking_format: 'individual', webhook_url: mockUrl }
    });

    const cal = await req(base, `/api/public/calendar/${slug}`);
    const slot = cal.json.days[1].slots[0].slot_start;

    const b = await req(base, '/api/public/bookings', {
      method: 'POST',
      body: { slug, slot_start: slot, first_name: 'Тест', last_name: 'Хук', phone: '+79007770099', code: '0000' }
    });
    assert.equal(b.status, 201);
    assert.equal(attempts, 2);
    assert.equal(capturedSig, signWebhookPayload(capturedBody));

    const log = await req(base, '/api/webhooks/log');
    assert.equal(log.json.deliveries[0].status_code, 200);
    assert.equal(log.json.deliveries[0].target_url, mockUrl);
  } finally {
    await app.close();
    await new Promise(resolve => mockReceiver.close(resolve));
  }
});

test('Canonical domain redirect: *.fly.dev redirects 301 to PUBLIC_URL (except /healthz)', async () => {
  const { app, base } = await startTestServer();
  const { port } = app.server.address();
  app.setBaseUrl('https://ipanema.zahar.st');

  const rawGet = (path, host) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: 'GET', headers: { Host: host } }, res => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode, location: res.headers.location || '' }));
    });
    req.on('error', reject);
    req.end();
  });

  try {
    const r1 = await rawGet('/admin?x=1', 'ipanema-booking.fly.dev');
    assert.equal(r1.status, 301);
    assert.equal(r1.location, 'https://ipanema.zahar.st/admin?x=1');

    const r2 = await rawGet('/healthz', 'ipanema-booking.fly.dev');
    assert.equal(r2.status, 200);

    const r3 = await rawGet('/admin', 'ipanema.zahar.st');
    assert.equal(r3.status, 200);
  } finally {
    await app.close();
  }
});
