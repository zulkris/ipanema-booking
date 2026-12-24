import crypto from 'node:crypto';
import { signWebhookPayload } from './auth.mjs';

export async function dispatchBookingWebhook(db, { event, booking, admin, defaultSinkUrl }) {
  const targetUrl = (admin.webhook_url && admin.webhook_url.trim()) || defaultSinkUrl;
  if (!targetUrl) return null;

  const deliveryId = crypto.randomUUID();
  const payloadObj = {
    event,
    delivery_id: deliveryId,
    occurred_at: new Date().toISOString(),
    booking: {
      id: booking.id,
      slot_start: booking.slot_start,
      duration_min: booking.duration_min || 60,
      status: booking.status,
      format: admin.booking_format,
      max_participants: admin.booking_format === 'individual' ? 1 : admin.max_participants
    },
    admin: {
      id: admin.id,
      name: `${admin.first_name} ${admin.last_name}`.trim(),
      business_name: admin.business_name || '',
      slug: admin.slug
    },
    client: {
      id: booking.client_id,
      name: `${booking.client_first_name} ${booking.client_last_name}`.trim(),
      phone: booking.client_phone
    }
  };

  const payloadStr = JSON.stringify(payloadObj);
  const signature = signWebhookPayload(payloadStr);

  const started = Date.now();
  let statusCode = null;
  let responseBody = '';
  let errorMsg = null;

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(targetUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Webhook-Event': event,
          'X-Webhook-Delivery': deliveryId,
          'X-Webhook-Signature': signature,
          'User-Agent': 'IpanemaBooking-Webhook/1.0'
        },
        body: payloadStr,
        signal: controller.signal
      });
      clearTimeout(timer);
      statusCode = res.status;
      responseBody = (await res.text()).slice(0, 500);
      errorMsg = null;
      if (res.ok || res.status < 500) break;
    } catch (e) {
      errorMsg = e.message || String(e);
    }
  }

  const durationMs = Date.now() - started;
  db.prepare(`
    INSERT INTO webhook_deliveries (delivery_id, event, booking_id, target_url, payload, status_code, response_body, error, duration_ms)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(deliveryId, event, booking.id, targetUrl, payloadStr, statusCode, responseBody, errorMsg, durationMs);

  return { deliveryId, statusCode, error: errorMsg, durationMs };
}
