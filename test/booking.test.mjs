import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.mjs';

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

test('Full booking flow: admin setup, individual/group limits, cancellation, multi-admin cabinet, webhooks', async () => {
  const { app, base } = await startTestServer();
  try {
    // 1. Register Admin 1 (Individual)
    const r1 = await req(base, '/api/admin/auth/verify', {
      method: 'POST',
      body: { phone: '+79001110001', code: '0000', first_name: 'Анна', last_name: 'Соколова', business_name: 'Студия 1' }
    });
    assert.equal(r1.status, 200);
    const admin1Cookie = r1.cookie;
    const slug1 = r1.json.admin.slug;

    // Configure Admin 1 schedule: all days, 10-18, individual
    const s1 = await req(base, '/api/admin/schedule', {
      method: 'PUT',
      cookie: admin1Cookie,
      body: { work_days: [1,2,3,4,5,6,7], start_hour: 10, end_hour: 18, booking_format: 'individual' }
    });
    assert.equal(s1.status, 200);
    assert.equal(s1.json.admin.max_participants, 1);

    // 2. Register Admin 2 (Group, max 2 participants)
    const r2 = await req(base, '/api/admin/auth/verify', {
      method: 'POST',
      body: { phone: '+79001110002', code: '0000', first_name: 'Мария', last_name: 'Ипанема', business_name: 'Ипанема Группы' }
    });
    assert.equal(r2.status, 200);
    const slug2 = r2.json.admin.slug;
    const s2 = await req(base, '/api/admin/schedule', {
      method: 'PUT',
      cookie: r2.cookie,
      body: { work_days: [1,2,3,4,5,6,7], start_hour: 10, end_hour: 18, booking_format: 'group', max_participants: 2 }
    });
    assert.equal(s2.status, 200);
    assert.equal(s2.json.admin.max_participants, 2);

    // Fetch calendar for Admin 1 and pick a future slot
    const cal1 = await req(base, `/api/public/calendar/${slug1}`);
    assert.equal(cal1.status, 200);
    const slot1 = cal1.json.days[1].slots[0].slot_start;

    // Wrong OTP rejected
    const badOtp = await req(base, '/api/public/bookings', {
      method: 'POST',
      body: { slug: slug1, slot_start: slot1, first_name: 'Иван', last_name: 'Тест', phone: '+79002220001', code: '1234' }
    });
    assert.equal(badOtp.status, 400);

    // Client A books Admin 1 (Individual)
    const bA1 = await req(base, '/api/public/bookings', {
      method: 'POST',
      body: { slug: slug1, slot_start: slot1, first_name: 'Иван', last_name: 'А', phone: '+79002220001', code: '0000' }
    });
    assert.equal(bA1.status, 201);
    const clientACookie = bA1.cookie;

    // Client B tries to book SAME individual slot -> MUST fail with 409
    const bB1 = await req(base, '/api/public/bookings', {
      method: 'POST',
      body: { slug: slug1, slot_start: slot1, first_name: 'Петр', last_name: 'Б', phone: '+79002220002', code: '0000' }
    });
    assert.equal(bB1.status, 409);

    // Client A books Admin 2 (Group, cap 2)
    const cal2 = await req(base, `/api/public/calendar/${slug2}`);
    const slot2 = cal2.json.days[1].slots[0].slot_start;
    const bA2 = await req(base, '/api/public/bookings', {
      method: 'POST',
      cookie: clientACookie,
      body: { slug: slug2, slot_start: slot2 }
    });
    assert.equal(bA2.status, 201);

    // Client A duplicate booking in same group slot -> MUST fail with 409
    const bA2dup = await req(base, '/api/public/bookings', {
      method: 'POST',
      cookie: clientACookie,
      body: { slug: slug2, slot_start: slot2 }
    });
    assert.equal(bA2dup.status, 409);

    // Client B books same group slot (2/2) -> OK
    const bB2 = await req(base, '/api/public/bookings', {
      method: 'POST',
      body: { slug: slug2, slot_start: slot2, first_name: 'Петр', last_name: 'Б', phone: '+79002220002', code: '0000' }
    });
    assert.equal(bB2.status, 201);

    // Client C tries same group slot (3/2) -> MUST fail with 409
    const bC2 = await req(base, '/api/public/bookings', {
      method: 'POST',
      body: { slug: slug2, slot_start: slot2, first_name: 'Ольга', last_name: 'В', phone: '+79002220003', code: '0000' }
    });
    assert.equal(bC2.status, 409);

    // Multi-admin Client A cabinet sees BOTH bookings (Admin 1 + Admin 2)
    const cabA = await req(base, '/api/client/bookings', { cookie: clientACookie });
    assert.equal(cabA.status, 200);
    assert.equal(cabA.json.bookings.length, 2);

    // Client A cancels booking at Admin 1 -> slot becomes free -> Client B can book it!
    const cancelA1 = await req(base, `/api/client/bookings/${bA1.json.booking.id}/cancel`, {
      method: 'POST',
      cookie: clientACookie
    });
    assert.equal(cancelA1.status, 200);

    const bB1Retry = await req(base, '/api/public/bookings', {
      method: 'POST',
      body: { slug: slug1, slot_start: slot1, first_name: 'Петр', last_name: 'Б', phone: '+79002220002', code: '0000' }
    });
    assert.equal(bB1Retry.status, 201);

    // Verify webhooks were delivered and received by /api/webhook-sink
    const wh = await req(base, '/api/webhooks/log');
    assert.equal(wh.status, 200);
    assert.ok(wh.json.deliveries.length >= 4);
    assert.ok(wh.json.received.length >= 4);
    assert.ok(wh.json.received.some(e => e.event === 'booking.created' && e.signature.startsWith('sha256=')));
    assert.ok(wh.json.received.some(e => e.event === 'booking.cancelled'));
  } finally {
    await app.close();
  }
});
