const app = document.getElementById('app');
const WEEKDAYS = [
  { id: 1, short: 'Пн' }, { id: 2, short: 'Вт' }, { id: 3, short: 'Ср' },
  { id: 4, short: 'Чт' }, { id: 5, short: 'Пт' }, { id: 6, short: 'Сб' },
  { id: 7, short: 'Вс' }
];
const MONTHS_RU = ['янв','фев','мар','апр','май','июн','июл','авг','сен','окт','ноя','дек'];

const LOGO_SVG = `
  <svg width="34" height="34" viewBox="0 0 36 36" fill="none" aria-hidden="true">
    <polygon points="9,3 15,13 3,13" fill="#ffcf52" />
    <rect x="19" y="3" width="12" height="12" rx="3" fill="#46bcaa" />
    <polygon points="9,16 14,19 14,25 9,28 4,25 4,19" fill="#f35421" />
    <rect x="19" y="18" width="12" height="7" rx="3.5" fill="#6c5dd3" />
    <circle cx="9" cy="32" r="4" fill="#4d69fa" />
  </svg>
`;

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
}

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add('hidden'), 3200);
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function fmtDateLabel(dateStr, weekday) {
  const [, m, d] = dateStr.split('-').map(Number);
  const wd = WEEKDAYS.find(w => w.id === weekday)?.short || '';
  return `${wd}, ${d} ${MONTHS_RU[m - 1]}`;
}

function fmtSlot(slotStart) {
  const [datePart, timePart] = String(slotStart).split('T');
  const [y, m, d] = datePart.split('-').map(Number);
  const h = Number(timePart.split(':')[0]);
  const endH = String(h + 1).padStart(2, '0');
  return `${d} ${MONTHS_RU[m - 1]} ${y}, ${timePart} - ${endH}:00`;
}

function navigate(path) {
  history.pushState({}, '', path);
  render();
}

document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-link]');
  if (a) {
    e.preventDefault();
    navigate(a.getAttribute('href'));
  }
});
window.addEventListener('popstate', render);

function setActiveNav(path) {
  document.querySelectorAll('.nav-pill-bar a').forEach(a => a.classList.remove('active'));
  if (path === '/') document.getElementById('nav-home')?.classList.add('active');
  else if (path.startsWith('/admin')) document.getElementById('nav-admin')?.classList.add('active');
  else if (path.startsWith('/client')) document.getElementById('nav-client')?.classList.add('active');
  else if (path.startsWith('/webhooks')) document.getElementById('nav-webhooks')?.classList.add('active');
}

async function render() {
  const path = location.pathname;
  setActiveNav(path);
  try {
    if (path === '/') return await renderHome();
    if (path === '/admin') return await renderAdmin();
    if (path === '/client') return await renderClient();
    if (path === '/webhooks') return await renderWebhooks();
    const bMatch = /^\/b\/([a-z0-9-]+)$/i.exec(path);
    if (bMatch) return await renderBookingPage(bMatch[1]);
    app.innerHTML = `<div class="card center"><h2>Страница не найдена</h2><a class="btn btn-primary" href="/" data-link>На главную</a></div>`;
  } catch (err) {
    app.innerHTML = `<div class="card"><div class="alert alert-err">${esc(err.message)}</div><a class="btn btn-outline" href="/" data-link>На главную</a></div>`;
  }
}

// ---------------- HOME ----------------
async function renderHome() {
  const { admins } = await api('/api/public/admins');
  app.innerHTML = `
    <div class="card">
      <div class="between">
        <div style="max-width:600px">
          <span class="badge" style="margin-bottom:10px">Онлайн-запись · 60 мин</span>
          <h1>Простая запись для сервисного бизнеса</h1>
          <p class="muted" style="margin:6px 0 0">Регистрация по номеру телефона (тестовый код <code>0000</code>), настройка индивидуальных и групповых слотов, личный кабинет клиента с отменой и webhook-интеграция.</p>
        </div>
      </div>
      <div class="row" style="margin-top:20px">
        <a href="/admin" data-link class="btn btn-primary">Создать календарь</a>
        <a href="/client" data-link class="btn btn-dark">Кабинет клиента</a>
        <a href="/webhooks" data-link class="btn btn-outline">Webhook-монитор</a>
      </div>
    </div>

    <div class="card">
      <h2>Готовые календари для проверки</h2>
      <p class="muted small" style="margin-bottom:18px">Выберите календарь, забронируйте свободный 60-минутный слот с кодом <code>0000</code> и проверьте доставку webhook.</p>
      <div class="grid-2">
        ${admins.map(a => `
          <div class="card-inner">
            <div class="between" style="margin-bottom:10px">
              <span class="badge ${a.booking_format === 'group' ? 'badge-ok' : 'badge-warn'}">
                ${a.booking_format === 'group' ? `Групповой · до ${a.max_participants} чел.` : 'Индивидуальный · 1 чел.'}
              </span>
              <span class="small muted">${a.start_hour}:00 - ${a.end_hour}:00</span>
            </div>
            <h3>${esc(a.business_name || `${a.first_name} ${a.last_name}`)}</h3>
            <p class="muted small" style="margin:4px 0 16px">Администратор: ${esc(a.first_name)} ${esc(a.last_name)}</p>
            <a href="/b/${esc(a.slug)}" data-link class="btn btn-primary" style="width:100%">Открыть расписание</a>
          </div>
        `).join('')}
      </div>
    </div>
  `;
}

// ---------------- ADMIN ----------------
async function renderAdmin() {
  let me = null;
  try { me = await api('/api/admin/me'); } catch {}

  if (!me) {
    let authTab = 'login'; // 'login' | 'signup'

    function drawAuth() {
      app.innerHTML = `
        <div class="zen-auth-wrap">
          <div class="card">
            <div class="center" style="display:flex; align-items:center; justify-content:center; gap:10px; margin-bottom:6px">
              ${LOGO_SVG}
              <span style="font-weight:700; font-size:26px; color:var(--text); letter-spacing:-0.03em">ipanema</span>
            </div>

            <div class="segmented">
              <button class="segmented-btn ${authTab === 'login' ? 'active' : ''}" id="tab-login">Вход</button>
              <button class="segmented-btn ${authTab === 'signup' ? 'active' : ''}" id="tab-signup">Регистрация</button>
            </div>

            <div class="center" style="margin-bottom:18px">
              <h2 style="margin-bottom:4px">${authTab === 'login' ? 'Добро пожаловать,' : 'Создать календарь,'}</h2>
              <div class="muted small">${authTab === 'login' ? 'Войдите по номеру телефона, чтобы управлять расписанием' : 'Заполните данные администратора - это займёт 15 секунд'}</div>
            </div>

            <div class="alert alert-info">
              <strong>Тестовый код:</strong> <code>0000</code><br />
              Демо-админы: <code>+79990001111</code> (группа), <code>+79990002222</code> (индив.)
            </div>

            <div id="admin-auth-err" class="alert alert-err hidden"></div>

            ${authTab === 'signup' ? `
              <div class="field">
                <label>Имя *</label>
                <input type="text" id="adm-first" placeholder="Иван" />
              </div>
              <div class="field">
                <label>Фамилия *</label>
                <input type="text" id="adm-last" placeholder="Петров" />
              </div>
              <div class="field">
                <label>Название бизнеса (опционально)</label>
                <input type="text" id="adm-biz" placeholder="Студия танцев Ипанема" />
              </div>
            ` : ''}

            <div class="field">
              <label>Номер телефона *</label>
              <input type="tel" id="adm-phone" value="${authTab === 'login' ? '+79990001111' : ''}" placeholder="+7 900 123-45-67" />
            </div>

            <div class="field">
              <label>Код подтверждения *</label>
              <input type="text" id="adm-code" value="0000" />
            </div>

            <button class="btn btn-primary" id="btn-adm-submit" style="width:100%">
              ${authTab === 'login' ? 'Продолжить' : 'Зарегистрироваться'}
            </button>

            <div class="divider-or">или</div>
            <a href="/client" data-link class="btn btn-outline" style="width:100%">Войти как клиент</a>
          </div>
        </div>
      `;

      document.getElementById('tab-login').onclick = () => { authTab = 'login'; drawAuth(); };
      document.getElementById('tab-signup').onclick = () => { authTab = 'signup'; drawAuth(); };

      document.getElementById('btn-adm-submit').onclick = async () => {
        const errBox = document.getElementById('admin-auth-err');
        errBox.classList.add('hidden');
        try {
          const phone = document.getElementById('adm-phone').value;
          const code = document.getElementById('adm-code').value;
          const payload = { phone, code };
          if (authTab === 'signup') {
            payload.first_name = document.getElementById('adm-first').value;
            payload.last_name = document.getElementById('adm-last').value;
            payload.business_name = document.getElementById('adm-biz').value;
          }
          await api('/api/admin/auth/verify', { method: 'POST', body: payload });
          showToast('Вы вошли как администратор');
          renderAdmin();
        } catch (e) {
          errBox.textContent = e.message;
          errBox.classList.remove('hidden');
        }
      };
    }

    drawAuth();
    return;
  }

  const { admin, public_url } = me;
  const { bookings } = await api('/api/admin/bookings');
  const selectedDays = new Set(admin.work_days);

  const hourOptions = (selected) => Array.from({ length: 25 }, (_, h) =>
    `<option value="${h}" ${h === selected ? 'selected' : ''}>${String(h).padStart(2, '0')}:00</option>`
  ).join('');

  app.innerHTML = `
    <div class="card">
      <div class="between">
        <div>
          <span class="badge badge-ok" style="margin-bottom:6px">Кабинет администратора</span>
          <h2 style="margin-bottom:2px">${esc(admin.first_name)} ${esc(admin.last_name)}</h2>
          <div class="muted small">${esc(admin.phone)}${admin.business_name ? ' · ' + esc(admin.business_name) : ''}</div>
        </div>
        <button class="btn btn-outline" id="btn-adm-logout">Выйти</button>
      </div>
      <div style="margin-top:18px">
        <label class="small muted" style="font-weight:600; display:block; margin-bottom:6px">Уникальная ссылка для записи клиентов:</label>
        <div class="link-box">
          <span style="flex:1" id="pub-link-text">${esc(public_url)}</span>
          <button class="btn btn-secondary" id="btn-copy-link" style="padding:7px 13px">Копировать</button>
          <a href="/b/${esc(admin.slug)}" data-link class="btn btn-primary" style="padding:7px 13px">Открыть</a>
        </div>
      </div>
    </div>

    <div class="card">
      <h2>Настройка расписания (слот 60 минут)</h2>
      <div id="sched-err" class="alert alert-err hidden"></div>

      <div class="field">
        <label>Название бизнеса / услуги (опционально)</label>
        <input type="text" id="sch-biz" value="${esc(admin.business_name)}" placeholder="Например: Студия танцев Ипанема" />
      </div>

      <div class="field">
        <label>Рабочие дни</label>
        <div class="days-grid" id="days-grid">
          ${WEEKDAYS.map(w => `<div class="day-chip ${selectedDays.has(w.id) ? 'selected' : ''}" data-day="${w.id}">${w.short}</div>`).join('')}
        </div>
      </div>

      <div class="grid-2">
        <div class="field">
          <label>Начало рабочего дня</label>
          <select id="sch-start">${hourOptions(admin.start_hour)}</select>
        </div>
        <div class="field">
          <label>Окончание рабочего дня</label>
          <select id="sch-end">${hourOptions(admin.end_hour)}</select>
        </div>
      </div>

      <div class="grid-2">
        <div class="field">
          <label>Формат записи</label>
          <select id="sch-format">
            <option value="individual" ${admin.booking_format === 'individual' ? 'selected' : ''}>Индивидуальный (1 клиент на слот)</option>
            <option value="group" ${admin.booking_format === 'group' ? 'selected' : ''}>Групповой (несколько участников)</option>
          </select>
        </div>
        <div class="field" id="max-part-wrap" style="${admin.booking_format === 'group' ? '' : 'opacity:0.45'}">
          <label>Максимум участников в слоте</label>
          <input type="number" id="sch-max" min="2" max="100" value="${Math.max(2, admin.max_participants)}" ${admin.booking_format === 'group' ? '' : 'disabled'} />
        </div>
      </div>

      <div class="field">
        <label>Webhook URL для уведомлений о бронировании (опционально)</label>
        <input type="url" id="sch-webhook" value="${esc(admin.webhook_url)}" placeholder="По умолчанию: встроенный приёмник /api/webhook-sink" />
        <div class="muted small" style="margin-top:5px">Если поле пустое, события <code>booking.created</code> и <code>booking.cancelled</code> отправляются во встроенный имитатор внешней системы (вкладка Webhooks).</div>
      </div>

      <button class="btn btn-primary" id="btn-save-sched">Сохранить расписание</button>
    </div>

    <div class="card">
      <div class="between" style="margin-bottom:14px">
        <h2 style="margin:0">Записи клиентов (${bookings.filter(b => b.status === 'active').length} активных)</h2>
        <a href="/webhooks" data-link class="btn btn-outline" style="padding:7px 13px">Лог webhook</a>
      </div>
      ${bookings.length === 0
        ? '<p class="muted">Записей пока нет. Отправьте клиентам ссылку на календарь.</p>'
        : bookings.map(b => `
          <div class="booking-item">
            <div>
              <div style="font-weight:700">${fmtSlot(b.slot_start)}</div>
              <div class="small muted">${esc(b.client_first_name)} ${esc(b.client_last_name)} · ${esc(b.client_phone)}</div>
            </div>
            <span class="badge ${b.status === 'active' ? 'badge-ok' : 'badge-muted'}">
              ${b.status === 'active' ? 'Активна' : 'Отменена'}
            </span>
          </div>
        `).join('')}
    </div>
  `;

  document.getElementById('btn-adm-logout').onclick = async () => {
    await api('/api/admin/logout', { method: 'POST' });
    renderAdmin();
  };

  document.getElementById('btn-copy-link').onclick = async () => {
    await navigator.clipboard.writeText(public_url);
    showToast('Ссылка скопирована');
  };

  document.getElementById('days-grid').onclick = (e) => {
    const chip = e.target.closest('.day-chip');
    if (!chip) return;
    const d = Number(chip.dataset.day);
    if (selectedDays.has(d)) { selectedDays.delete(d); chip.classList.remove('selected'); }
    else { selectedDays.add(d); chip.classList.add('selected'); }
  };

  document.getElementById('sch-format').onchange = (e) => {
    const isGroup = e.target.value === 'group';
    const maxInput = document.getElementById('sch-max');
    maxInput.disabled = !isGroup;
    document.getElementById('max-part-wrap').style.opacity = isGroup ? '1' : '0.45';
  };

  document.getElementById('btn-save-sched').onclick = async () => {
    const err = document.getElementById('sched-err');
    err.classList.add('hidden');
    try {
      await api('/api/admin/schedule', {
        method: 'PUT',
        body: {
          business_name: document.getElementById('sch-biz').value,
          work_days: [...selectedDays],
          start_hour: Number(document.getElementById('sch-start').value),
          end_hour: Number(document.getElementById('sch-end').value),
          booking_format: document.getElementById('sch-format').value,
          max_participants: Number(document.getElementById('sch-max').value),
          webhook_url: document.getElementById('sch-webhook').value
        }
      });
      showToast('Расписание сохранено');
      renderAdmin();
    } catch (e) {
      err.textContent = e.message;
      err.classList.remove('hidden');
    }
  };
}

// ---------------- PUBLIC BOOKING PAGE ----------------
async function renderBookingPage(slug) {
  const data = await api(`/api/public/calendar/${encodeURIComponent(slug)}`);
  let meClient = null;
  try { meClient = (await api('/api/client/me')).client; } catch {}

  const { admin, days } = data;
  let activeDayIdx = 0;
  let selectedSlot = null;

  function draw() {
    const currentDay = days[activeDayIdx];
    app.innerHTML = `
      <div class="card">
        <div class="between">
          <div>
            <span class="badge ${admin.booking_format === 'group' ? 'badge-ok' : 'badge-warn'}" style="margin-bottom:8px">
              ${admin.booking_format === 'group' ? `Групповая запись · до ${admin.max_participants} чел.` : 'Индивидуальная запись · 1 клиент'} · 60 мин
            </span>
            <h1>${esc(admin.business_name || `${admin.first_name} ${admin.last_name}`)}</h1>
            <p class="muted small" style="margin:0">Администратор: ${esc(admin.first_name)} ${esc(admin.last_name)}</p>
          </div>
          <a href="/client" data-link class="btn btn-outline">Мои записи</a>
        </div>
      </div>

      <div class="card">
        <h2>1. Выберите дату и время</h2>
        ${days.length === 0 ? '<p class="muted">Нет доступных слотов на ближайшие 14 дней.</p>' : `
          <div class="date-tabs" id="date-tabs">
            ${days.map((d, i) => `
              <button class="date-tab ${i === activeDayIdx ? 'active' : ''}" data-idx="${i}">
                <div style="font-weight:600; font-size:13px">${fmtDateLabel(d.date, d.weekday)}</div>
              </button>
            `).join('')}
          </div>

          <div class="slots-grid" id="slots-grid">
            ${currentDay.slots.map(s => `
              <button class="slot-btn ${selectedSlot === s.slot_start ? 'selected' : ''}"
                      data-slot="${s.slot_start}" ${s.available ? '' : 'disabled'}>
                <div class="slot-time">${s.label}</div>
                <div class="slot-meta">
                  ${!s.available
                    ? 'Мест нет'
                    : (s.capacity > 1 ? `Свободно ${s.remaining} из ${s.capacity}` : 'Свободно')}
                </div>
              </button>
            `).join('')}
          </div>
        `}
      </div>

      ${selectedSlot ? `
        <div class="card" id="book-form-card">
          <h2>2. Подтвердите запись: ${fmtSlot(selectedSlot)}</h2>
          <div class="alert alert-info">Для подтверждения номера используйте тестовый код <code>0000</code>.</div>
          <div id="book-err" class="alert alert-err hidden"></div>
          <div class="grid-2">
            <div class="field">
              <label>Имя *</label>
              <input type="text" id="cli-first" value="${esc(meClient?.first_name || '')}" placeholder="Анна" />
            </div>
            <div class="field">
              <label>Фамилия *</label>
              <input type="text" id="cli-last" value="${esc(meClient?.last_name || '')}" placeholder="Иванова" />
            </div>
          </div>
          <div class="grid-2">
            <div class="field">
              <label>Номер телефона *</label>
              <input type="tel" id="cli-phone" value="${esc(meClient?.phone || '')}" placeholder="+7 900 555-35-35" />
            </div>
            <div class="field">
              <label>Код подтверждения (0000) *</label>
              <input type="text" id="cli-code" value="0000" />
            </div>
          </div>
          <button class="btn btn-primary" id="btn-confirm-book">Подтвердить запись</button>
        </div>
      ` : ''}
    `;

    const dateTabs = document.getElementById('date-tabs');
    if (dateTabs) {
      dateTabs.onclick = (e) => {
        const tab = e.target.closest('.date-tab');
        if (!tab) return;
        activeDayIdx = Number(tab.dataset.idx);
        selectedSlot = null;
        draw();
      };
    }

    const slotsGrid = document.getElementById('slots-grid');
    if (slotsGrid) {
      slotsGrid.onclick = (e) => {
        const btn = e.target.closest('.slot-btn');
        if (!btn || btn.disabled) return;
        selectedSlot = btn.dataset.slot;
        draw();
        document.getElementById('book-form-card')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      };
    }

    const confirmBtn = document.getElementById('btn-confirm-book');
    if (confirmBtn) {
      confirmBtn.onclick = async () => {
        const errBox = document.getElementById('book-err');
        errBox.classList.add('hidden');
        confirmBtn.disabled = true;
        try {
          await api('/api/public/bookings', {
            method: 'POST',
            body: {
              slug,
              slot_start: selectedSlot,
              first_name: document.getElementById('cli-first').value,
              last_name: document.getElementById('cli-last').value,
              phone: document.getElementById('cli-phone').value,
              code: document.getElementById('cli-code').value
            }
          });
          showToast('Вы успешно записаны! Webhook отправлен.');
          navigate('/client');
        } catch (e) {
          errBox.textContent = e.message;
          errBox.classList.remove('hidden');
          confirmBtn.disabled = false;
        }
      };
    }
  }

  draw();
}

// ---------------- CLIENT CABINET ----------------
async function renderClient() {
  let me = null;
  try { me = await api('/api/client/me'); } catch {}

  if (!me) {
    app.innerHTML = `
      <div class="zen-auth-wrap">
        <div class="card">
          <div class="center" style="display:flex; align-items:center; justify-content:center; gap:10px; margin-bottom:14px">
            ${LOGO_SVG}
            <span style="font-weight:700; font-size:26px; color:var(--text); letter-spacing:-0.03em">ipanema</span>
          </div>

          <div class="center" style="margin-bottom:18px">
            <h2 style="margin-bottom:4px">Кабинет клиента</h2>
            <div class="muted small">Просмотр всех записей к разным администраторам и отмена в один клик</div>
          </div>

          <div class="alert alert-info">
            <strong>Тестовый код подтверждения:</strong> <code>0000</code>
          </div>

          <div id="cli-auth-err" class="alert alert-err hidden"></div>

          <div class="field">
            <label>Номер телефона</label>
            <input type="tel" id="c-phone" placeholder="+7 900 555-35-35" />
          </div>
          <div class="field">
            <label>Код подтверждения (0000)</label>
            <input type="text" id="c-code" value="0000" />
          </div>
          <button class="btn btn-primary" id="btn-c-login" style="width:100%">Войти</button>

          <div class="divider-or">или</div>
          <a href="/admin" data-link class="btn btn-outline" style="width:100%">Войти как администратор</a>
        </div>
      </div>
    `;
    document.getElementById('btn-c-login').onclick = async () => {
      const err = document.getElementById('cli-auth-err');
      err.classList.add('hidden');
      try {
        await api('/api/client/auth/verify', {
          method: 'POST',
          body: { phone: document.getElementById('c-phone').value, code: document.getElementById('c-code').value }
        });
        showToast('Вы вошли в кабинет клиента');
        renderClient();
      } catch (e) {
        err.textContent = e.message;
        err.classList.remove('hidden');
      }
    };
    return;
  }

  const { client } = me;
  const { bookings } = await api('/api/client/bookings');

  app.innerHTML = `
    <div class="card">
      <div class="between">
        <div>
          <span class="badge" style="margin-bottom:6px">Личный кабинет клиента</span>
          <h2 style="margin-bottom:2px">${esc(client.first_name)} ${esc(client.last_name)}</h2>
          <div class="muted small">${esc(client.phone)}</div>
        </div>
        <div class="row">
          <a href="/" data-link class="btn btn-primary">Записаться ещё</a>
          <button class="btn btn-outline" id="btn-c-logout">Выйти</button>
        </div>
      </div>
    </div>

    <div class="card">
      <h2>Мои записи (${bookings.length})</h2>
      ${bookings.length === 0
        ? '<p class="muted">У вас пока нет записей. Выберите календарь на главной странице.</p>'
        : bookings.map(b => `
          <div class="booking-item">
            <div>
              <div style="font-weight:700">${fmtSlot(b.slot_start)}</div>
              <div class="small" style="margin-top:3px">
                <a href="/b/${esc(b.admin_slug)}" data-link style="color:var(--indigo); font-weight:600; text-decoration:none">
                  ${esc(b.business_name || `${b.admin_first_name} ${b.admin_last_name}`)}
                </a>
                <span class="muted"> · ${b.booking_format === 'group' ? 'Групповой' : 'Индивидуальный'} · 60 мин</span>
              </div>
            </div>
            <div class="row">
              <span class="badge ${b.status === 'active' ? 'badge-ok' : 'badge-muted'}">
                ${b.status === 'active' ? 'Активна' : 'Отменена'}
              </span>
              ${b.status === 'active' ? `<button class="btn btn-danger btn-cancel" data-id="${b.id}" style="padding:8px 13px">Отменить</button>` : ''}
            </div>
          </div>
        `).join('')}
    </div>
  `;

  document.getElementById('btn-c-logout').onclick = async () => {
    await api('/api/client/logout', { method: 'POST' });
    renderClient();
  };

  app.querySelectorAll('.btn-cancel').forEach(btn => {
    btn.onclick = async () => {
      btn.disabled = true;
      try {
        await api(`/api/client/bookings/${btn.dataset.id}/cancel`, { method: 'POST' });
        showToast('Запись отменена, место снова свободно');
        renderClient();
      } catch (e) {
        showToast(e.message);
        btn.disabled = false;
      }
    };
  });
}

// ---------------- WEBHOOK MONITOR ----------------
async function renderWebhooks() {
  const { deliveries, received } = await api('/api/webhooks/log');
  app.innerHTML = `
    <div class="card">
      <div class="between">
        <div>
          <span class="badge" style="margin-bottom:6px">Интеграция</span>
          <h2 style="margin-bottom:4px">Webhook-монитор (имитация внешней системы)</h2>
          <p class="muted small" style="margin:0">При создании и отмене записи сервер отправляет подписанный HMAC-SHA256 POST-запрос на URL администратора или на встроенный приёмник <code>/api/webhook-sink</code>.</p>
        </div>
        <button class="btn btn-primary" id="btn-wh-refresh">Обновить</button>
      </div>
    </div>

    <div class="card">
      <h3>Отправленные webhook-уведомления (${deliveries.length})</h3>
      ${deliveries.length === 0 ? '<p class="muted">Событий пока нет. Создайте тестовую запись, чтобы увидеть отправку webhook.</p>' :
        deliveries.map(d => `
          <div class="card-inner" style="margin-bottom:12px">
            <div class="between">
              <div class="row">
                <span class="badge ${d.status_code >= 200 && d.status_code < 300 ? 'badge-ok' : 'badge-danger'}">HTTP ${d.status_code || 'ERR'}</span>
                <strong>${esc(d.event)}</strong>
                <span class="small muted">${d.duration_ms} мс · ${esc(d.created_at)} UTC</span>
              </div>
              <span class="small muted">${esc(d.target_url)}</span>
            </div>
            ${d.error ? `<div class="alert alert-err" style="margin-top:8px; margin-bottom:0">${esc(d.error)}</div>` : ''}
            <pre class="json-box">${esc(JSON.stringify(JSON.parse(d.payload), null, 2))}</pre>
          </div>
        `).join('')}
    </div>

    <div class="card">
      <h3>Принято внешней системой <code>/api/webhook-sink</code> (${received.length})</h3>
      ${received.length === 0 ? '<p class="muted">Входящих событий пока нет.</p>' :
        received.map(r => `
          <div class="card-inner" style="margin-bottom:12px">
            <div class="between">
              <div class="row">
                <span class="badge badge-ok">RECEIVED</span>
                <strong>${esc(r.event)}</strong>
                <span class="small muted">${esc(r.received_at)} UTC</span>
              </div>
              <span class="small muted">sig: ${esc((r.signature || '').slice(0, 22))}...</span>
            </div>
            <pre class="json-box">${esc(JSON.stringify(JSON.parse(r.payload), null, 2))}</pre>
          </div>
        `).join('')}
    </div>
  `;

  document.getElementById('btn-wh-refresh').onclick = () => renderWebhooks();
}

render();
