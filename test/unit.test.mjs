import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizePhone, verifyOtpCode, signToken, verifyToken,
  parseCookies, signWebhookPayload
} from '../src/auth.mjs';
import { openDb, makeSlug, buildAvailableSlots } from '../src/db.mjs';

test('normalizePhone handles Russian and international phone formats', () => {
  assert.equal(normalizePhone('+7 (900) 123-45-67'), '+79001234567');
  assert.equal(normalizePhone('8 900 123 45 67'), '+79001234567');
  assert.equal(normalizePhone('9001234567'), '+79001234567');
  assert.equal(normalizePhone('+382 67 123 456'), '+38267123456');
  assert.equal(normalizePhone('123'), null);
  assert.equal(normalizePhone(''), null);
  assert.equal(normalizePhone('abc'), null);
});

test('verifyOtpCode accepts only 0000', () => {
  assert.equal(verifyOtpCode('0000'), true);
  assert.equal(verifyOtpCode(' 0000 '), true);
  assert.equal(verifyOtpCode('1234'), false);
  assert.equal(verifyOtpCode(''), false);
  assert.equal(verifyOtpCode(null), false);
});

test('signToken and verifyToken validate HMAC integrity', () => {
  const token = signToken({ adminId: 42 });
  assert.deepEqual(verifyToken(token), { adminId: 42 });

  // Tamper payload
  const [data, sig] = token.split('.');
  const fakeData = Buffer.from(JSON.stringify({ adminId: 1 })).toString('base64url');
  assert.equal(verifyToken(`${fakeData}.${sig}`), null);

  // Tamper signature
  assert.equal(verifyToken(`${data}.invalid-sig`), null);
  assert.equal(verifyToken('malformed'), null);
});

test('parseCookies parses Cookie header safely', () => {
  const cookies = parseCookies({ headers: { cookie: 'admin_session=abc.123; client_session=xyz%20456' } });
  assert.equal(cookies.admin_session, 'abc.123');
  assert.equal(cookies.client_session, 'xyz 456');
  assert.deepEqual(parseCookies({ headers: {} }), {});
});

test('signWebhookPayload produces deterministic sha256 HMAC', () => {
  const sig1 = signWebhookPayload('{"event":"booking.created"}');
  const sig2 = signWebhookPayload('{"event":"booking.created"}');
  const sig3 = signWebhookPayload('{"event":"booking.cancelled"}');
  assert.ok(sig1.startsWith('sha256='));
  assert.equal(sig1, sig2);
  assert.notEqual(sig1, sig3);
});

test('makeSlug transliterates Cyrillic and appends random hex suffix', () => {
  const s1 = makeSlug('Студия танцев Ипанема');
  const s2 = makeSlug('Студия танцев Ипанема');
  assert.match(s1, /^studiya-tantsev-ipanema-[0-9a-f]{4}$/);
  assert.notEqual(s1, s2);
  assert.match(makeSlug(''), /^calendar-[0-9a-f]{4}$/);
});

test('buildAvailableSlots filters working days and computes remaining seats', () => {
  const db = openDb(':memory:');
  try {
    db.prepare(`
      INSERT INTO admins (first_name, last_name, phone, business_name, slug, work_days, start_hour, end_hour, booking_format, max_participants)
      VALUES ('Test', 'Admin', '+79000000001', 'Studio', 'test-slug', '[1,2,3,4,5,6,7]', 10, 13, 'group', 3)
    `).run();
    const admin = db.prepare('SELECT * FROM admins WHERE slug = ?').get('test-slug');
    const days = buildAvailableSlots(db, admin, 5);
    assert.ok(days.length >= 4);
    const tomorrow = days[1];
    assert.equal(tomorrow.slots.length, 3); // 10:00, 11:00, 12:00
    assert.equal(tomorrow.slots[0].duration_min, 60);
    assert.equal(tomorrow.slots[0].capacity, 3);
    assert.equal(tomorrow.slots[0].remaining, 3);
  } finally {
    db.close();
  }
});
