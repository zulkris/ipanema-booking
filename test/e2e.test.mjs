import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createApp } from '../src/server.mjs';

function findChrome() {
  const candidates = [
    process.env.CHROME_BIN,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  ].filter(Boolean);
  return candidates.find(p => fs.existsSync(p)) || null;
}

async function launchHeadlessChrome(chromePath, debugPort) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipanema-e2e-'));
  const proc = spawn(chromePath, [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${userDataDir}`,
    'about:blank'
  ], { stdio: 'ignore' });

  let tab = null;
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
      const list = await r.json();
      tab = list.find(t => t.type === 'page');
      if (tab) break;
    } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  if (!tab) {
    proc.kill();
    throw new Error('Failed to start headless Chrome CDP');
  }

  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });

  let msgId = 1;
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = msgId++;
    const handler = (ev) => {
      const data = JSON.parse(ev.data);
      if (data.id === id) {
        ws.removeEventListener('message', handler);
        if (data.error) reject(new Error(JSON.stringify(data.error)));
        else resolve(data.result);
      }
    };
    ws.addEventListener('message', handler);
    ws.send(JSON.stringify({ id, method, params }));
  });

  const evalJS = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
    return r.result?.value;
  };

  const goto = async (url) => {
    await send('Page.navigate', { url });
    await new Promise(r => setTimeout(r, 700));
  };

  const waitFor = async (predicateJS, timeoutMs = 6000) => {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (await evalJS(predicateJS)) return true;
      await new Promise(r => setTimeout(r, 150));
    }
    throw new Error(`waitFor timeout: ${predicateJS}`);
  };

  const setVal = async (sel, val) => {
    const ok = await evalJS(`((s, v) => {
      const el = document.querySelector(s);
      if (!el) return false;
      el.value = v;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })(${JSON.stringify(sel)}, ${JSON.stringify(val)})`);
    assert.equal(ok, true, `Element not found: ${sel}`);
  };

  const click = async (sel) => {
    const ok = await evalJS(`((s) => {
      const el = document.querySelector(s);
      if (!el) return false;
      el.click();
      return true;
    })(${JSON.stringify(sel)})`);
    assert.equal(ok, true, `Clickable element not found: ${sel}`);
  };

  return {
    goto,
    waitFor,
    evalJS,
    setVal,
    click,
    async close() {
      try { ws.close(); } catch {}
      try { proc.kill(); } catch {}
      await new Promise(r => setTimeout(r, 250));
      try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
    }
  };
}

test('E2E browser flow: Admin registration -> Group schedule -> Client booking -> Multi-admin cabinet -> Cancel -> Webhooks UI', async (t) => {
  const chromePath = findChrome();
  if (!chromePath) {
    t.skip('Chrome binary not found; set CHROME_BIN to run browser E2E tests');
    return;
  }

  const app = createApp({ dbPath: ':memory:', seed: true });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const port = app.server.address().port;
  const base = `http://127.0.0.1:${port}`;
  app.setBaseUrl(base);

  const debugPort = 19222 + Math.floor(Math.random() * 500);
  const browser = await launchHeadlessChrome(chromePath, debugPort);

  try {
    // 1. Admin Registration via UI (/admin)
    await browser.goto(`${base}/admin`);
    await browser.waitFor(`!!document.querySelector('#tab-signup')`);
    await browser.click('#tab-signup');
    await browser.waitFor(`!!document.querySelector('#adm-first')`);

    await browser.setVal('#adm-first', 'Елена');
    await browser.setVal('#adm-last', 'Танцы');
    await browser.setVal('#adm-biz', 'Бачата Клуб E2E');
    await browser.setVal('#adm-phone', '+79008880001');
    await browser.setVal('#adm-code', '0000');
    await browser.click('#btn-adm-submit');

    // Wait for Admin dashboard & generated public link
    await browser.waitFor(`!!document.querySelector('#pub-link-text')`);
    const pubLink = await browser.evalJS(`document.querySelector('#pub-link-text').innerText.trim()`);
    assert.match(pubLink, /\/b\/bachata-klub-e2e-[0-9a-f]{4}$/);

    // Configure Group schedule (max 2 participants) and save
    await browser.setVal('#sch-format', 'group');
    await browser.setVal('#sch-max', '2');
    await browser.click('#btn-save-sched');
    await browser.waitFor(`document.querySelector('#sch-format')?.value === 'group'`);

    // 2. Client books a 60-min slot on Admin's public calendar
    await browser.goto(pubLink);
    await browser.waitFor(`document.querySelectorAll('.date-tab').length >= 2`);
    await browser.click('.date-tab:nth-child(2)');
    await browser.waitFor(`!!document.querySelector('.slot-btn:not(:disabled)')`);

    const chosenSlot = await browser.evalJS(`document.querySelector('.slot-btn:not(:disabled)').dataset.slot`);
    await browser.click('.slot-btn:not(:disabled)');
    await browser.waitFor(`!!document.querySelector('#cli-first')`);

    await browser.setVal('#cli-first', 'Дмитрий');
    await browser.setVal('#cli-last', 'Клиент');
    await browser.setVal('#cli-phone', '+79008880099');
    await browser.setVal('#cli-code', '0000');
    await browser.click('#btn-confirm-book');

    // Redirected to /client with active booking
    await browser.waitFor(`location.pathname === '/client' && document.body.innerText.includes('Бачата Клуб E2E')`);

    // Reopen calendar and confirm remaining seats decremented to "Свободно 1 из 2"
    await browser.goto(pubLink);
    await browser.waitFor(`document.querySelectorAll('.date-tab').length >= 2`);
    await browser.click('.date-tab:nth-child(2)');
    await browser.waitFor(`!!document.querySelector('.slot-btn[data-slot="${chosenSlot}"]')`);
    const slotText = await browser.evalJS(`document.querySelector('.slot-btn[data-slot="${chosenSlot}"]').innerText`);
    assert.match(slotText, /Свободно 1 из 2/);

    // 3. Same client books a second admin (individual calendar: /b/anna-solo)
    await browser.goto(`${base}/b/anna-solo`);
    await browser.waitFor(`document.querySelectorAll('.date-tab').length >= 2`);
    await browser.click('.date-tab:nth-child(2)');
    await browser.waitFor(`!!document.querySelector('.slot-btn:not(:disabled)')`);
    const soloSlot = await browser.evalJS(`document.querySelector('.slot-btn:not(:disabled)').dataset.slot`);
    await browser.click('.slot-btn:not(:disabled)');
    await browser.waitFor(`!!document.querySelector('#btn-confirm-book')`);
    await browser.click('#btn-confirm-book');

    // Client cabinet now shows BOTH bookings across 2 admins
    await browser.waitFor(`location.pathname === '/client' && document.querySelectorAll('.booking-item').length === 2`);
    const cabText = await browser.evalJS(`document.body.innerText`);
    assert.ok(cabText.includes('Бачата Клуб E2E'));
    assert.ok(cabText.includes('Индивидуальная постановка танца'));

    // Cancel the individual booking (anna-solo)
    await browser.evalJS(`(() => {
      const items = [...document.querySelectorAll('.booking-item')];
      const solo = items.find(i => i.innerText.includes('Индивидуальная постановка танца'));
      solo.querySelector('.btn-cancel').click();
    })()`);
    await browser.waitFor(`document.body.innerText.includes('Отменена')`);

    // Verify slot on /b/anna-solo is automatically free again!
    await browser.goto(`${base}/b/anna-solo`);
    await browser.waitFor(`document.querySelectorAll('.date-tab').length >= 2`);
    await browser.click('.date-tab:nth-child(2)');
    await browser.waitFor(`!!document.querySelector('.slot-btn[data-slot="${soloSlot}"]')`);
    const isFreeAgain = await browser.evalJS(`(() => {
      const b = document.querySelector('.slot-btn[data-slot="${soloSlot}"]');
      return !b.disabled && b.innerText.includes('Свободно');
    })()`);
    assert.equal(isFreeAgain, true);

    // 4. Verify Webhook Monitor UI displays both booking.created and booking.cancelled
    await browser.goto(`${base}/webhooks`);
    await browser.waitFor(`document.body.innerText.includes('booking.cancelled')`);
    const whText = await browser.evalJS(`document.body.innerText`);
    assert.ok(whText.includes('booking.created'));
    assert.ok(whText.includes('booking.cancelled'));
    assert.ok(whText.includes('HTTP 200'));
    assert.ok(whText.includes('RECEIVED'));
  } finally {
    await browser.close();
    await app.close();
  }
});
