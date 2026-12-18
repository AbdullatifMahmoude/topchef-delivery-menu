import { connectNavigation } from './navigation.js';
import { connectRegistration } from './registration.js';
import { connectRemittances } from './remittances.js';

const API = '/api/v1';
const SESSION_KEY = 'topchef_delivery_session';
const statusLabels = {
  pending: 'في انتظار الجاهزية',
  ready: 'جاهز للاستلام',
  out_for_delivery: 'خرج للتوصيل',
  delivered: 'تم التسليم',
  awaiting_return: 'في انتظار تسليم المرتجع للفرع',
  returned: 'الفرع استلم المرتجع',
  failed: 'تعذّر التسليم'
};
const availabilityLabels = { online: 'متصل', break: 'في استراحة', offline: 'غير متصل' };
const payments = { cash: 'نقدي', instapay: 'إنستاباي', wallet: 'محفظة إلكترونية' };
const currency = new Intl.NumberFormat('ar-EG', { style: 'currency', currency: 'EGP' });
const el = id => document.getElementById(id);
const formatMoney = piastres => currency.format(piastres / 100);
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[char]);

async function prepareAvatar(file) {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    const size = Math.min(image.naturalWidth, image.naturalHeight);
    canvas.width = canvas.height = 320;
    canvas.getContext('2d').drawImage(image, (image.naturalWidth - size) / 2,
      (image.naturalHeight - size) / 2, size, size, 0, 0, 320, 320);
    return canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
  } finally {
    URL.revokeObjectURL(url);
  }
}

class ApiError extends Error {
  constructor(status, detail) {
    super(`Delivery API error ${status}`);
    this.status = status;
    this.detail = detail;
  }
}

export function connectCaptainApp({ navigate, notify }) {
  const registration = connectRegistration({ request, navigate, notify });
  let token = sessionStorage.getItem(SESSION_KEY);
  let profile = null;
  let view = 'auth';
  let orders = [];
  let selected = null;
  let activeRequest = null;
  let historyVersion = 0;
  let historyOffset = null;
  let historyPayment = 'all';
  let busy = false;
  let availabilityBusy = false;
  let availabilityRequest = null;
  const avatarFallback = document.querySelector('.avatar-img').src;
  const navigation = connectNavigation({
    notify,
    async saveDestination(order, [latitude, longitude]) {
      const credential = token;
      try {
        return await request(`/orders/${encodeURIComponent(order.order_id)}/destination`, {
          method: 'PUT', credential, body: { attempt: order.attempt ?? 1, latitude, longitude },
        });
      } catch (error) {
        showError(error, credential);
        return null;
      }
    }
  });
  const remittances = connectRemittances({
    request, notify, showError, currentToken: () => token,
    isVisible: () => Boolean(profile && view === 'finances' && !document.hidden)
  });

  async function request(path, { method = 'GET', body, credential = token, timeout = 12000 } = {}) {
    const response = await fetch(`${API}${path}`, {
      method,
      headers: {
        ...(credential ? { Authorization: `Bearer ${credential}` } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
      cache: 'no-store'
    });
    if (!response.ok) {
      const data = path.startsWith('/registration/') ? await response.json().catch(() => null) : null;
      throw new ApiError(response.status, typeof data?.detail === 'string' ? data.detail : undefined);
    }
    return response.status === 204 ? null : response.json();
  }

  function endSession() {
    token = null;
    profile = null;
    orders = [];
    selected = null;
    activeRequest = null;
    busy = false;
    availabilityBusy = false;
    ++historyVersion;
    sessionStorage.removeItem(SESSION_KEY);
    remittances.reset();
    setAvatar(null);
    for (const id of ['homeOrderCard', 'orderDetailsContainer', 'historyItemsList']) el(id).replaceChildren();
    el('detailsOrderTag').textContent = '';
    navigate('auth');
  }

  function showError(error, credential) {
    if (credential !== token) return;
    if (error.status === 401 || error.status === 403) {
      endSession();
      notify('سجّل الدخول بحساب كابتن نشط', 'error');
    } else if (error.status === 404 || error.status === 409) {
      notify('الطلب اتغيّر. حدّث القائمة وحاول تاني.', 'error');
    } else {
      notify('تعذّر الاتصال أو حفظ التغيير. حاول تاني.', 'error');
    }
  }

  function renderProfile() {
    const name = profile.captain_profile?.display_name || profile.name || profile.username;
    for (const item of document.querySelectorAll('.captain-name, .profile-name')) item.textContent = name;
    setAvatar(profile.captain_profile?.photo);
    const online = profile.availability === 'online';
    const statusLabel = el('captainStatusLabel');
    statusLabel.textContent = availabilityLabels[profile.availability] || availabilityLabels.offline;
    statusLabel.parentElement.hidden = online;
    el('statusDot').setAttribute('aria-hidden', String(!online));
    const button = el('breakToggleBtn');
    button.disabled = availabilityBusy;
    button.querySelector('span:last-child').textContent = {
      online: 'استراحة', break: 'استئناف الشغل', offline: 'اتصال'
    }[profile.availability] || 'اتصال';
    button.classList.toggle('active', profile.availability === 'break');
    for (const id of ['statusDot', 'statusPillDot']) el(id).classList.toggle('break', !online);
  }

  function setAvatar(photo) {
    const source = photo ? `data:image/jpeg;base64,${photo}` : avatarFallback;
    for (const image of document.querySelectorAll('.avatar-img')) if (image.src !== source) image.src = source;
  }

  function fillProfileForm() {
    const data = profile.captain_profile;
    el('connectedProfileForm').hidden = !data;
    el('connectedProfileName').value = data?.display_name || '';
    el('connectedProfileVehicle').value = data?.vehicle || '';
    el('connectedProfilePhoto').value = '';
    el('connectedRemovePhoto').hidden = !data?.photo;
  }

  async function saveProfile(removePhoto = false) {
    const form = el('connectedProfileForm');
    const button = form.querySelector('[type="submit"]');
    const remove = el('connectedRemovePhoto');
    if (button.disabled || !profile?.captain_profile) return;
    const credential = token;
    button.disabled = remove.disabled = true;
    const file = el('connectedProfilePhoto').files[0];
    const body = { display_name: el('connectedProfileName').value.trim(), vehicle: el('connectedProfileVehicle').value.trim() };
    try {
      if (removePhoto) body.photo = null;
      else if (file) body.photo = await prepareAvatar(file);
      const saved = await request('/me/profile', { method: 'PUT', body, credential });
      if (credential !== token || !profile) return;
      profile.captain_profile = saved;
      renderProfile();
      fillProfileForm();
      notify('اتحفظ بروفايل الكابتن', 'success');
    } catch (error) {
      if (credential === token && (error.status === 422 || !error.status)) notify('راجع البيانات ونوع الصورة', 'error');
      else showError(error, credential);
    } finally {
      button.disabled = remove.disabled = false;
    }
  }

  function stageBar(status) {
    const activeStep = status === 'ready' ? 1 : (status === 'out_for_delivery' ? 3 : 4);
    const stages = ['جاهز', 'استلمت', 'في الطريق', 'سُلّم'];
    const widths = { 1: '18%', 2: '44%', 3: '72%', 4: 'calc(100% - 8px)' };
    const dots = stages.map((_, i) => {
      const n = i + 1;
      const cls = n < activeStep ? 'done' : (n === activeStep ? 'current' : '');
      return `<span class="stage-dot ${cls}"></span>`;
    }).join('');
    const labels = stages.map((t, i) => {
      const n = i + 1;
      const cls = n < activeStep ? 'done' : (n === activeStep ? 'current' : '');
      return `<span class="${cls}">${t}</span>`;
    }).join('');
    return `<div class="stage-progress"><div class="stage-track"><div class="stage-fill" style="width:${widths[activeStep]};"></div>${dots}</div><div class="stage-labels">${labels}</div></div>`;
  }

  function renderOrders(message = '') {
    el('homeOrderCard').innerHTML = orders.length ? orders.map(order => `
      <article class="delivery-hero-card" style="margin-bottom: 14px;">
        <div class="card-top-bar">
          <span class="stop-pill"><span class="dot"></span>${statusLabels[order.status]}</span>
          <span class="dest-subtitle">طلب ${escape(order.order_number || order.order_id)}</span>
        </div>
        <h2 class="dest-title">${escape(order.customer_name || 'عميل')}</h2>
        <p class="dest-details">${escape(order.customer_address || 'العنوان غير مسجّل')}</p>
        <div class="hero-dark-panel">
          ${stageBar(order.status)}
          <div class="hero-amount-row">
            <span class="hero-amount-label">${payments[order.payment_method]}</span>
            <span class="cash-strip-val" style="font-size: 20px;">${formatMoney(order.amount_due_piastres)}</span>
          </div>
          <button class="btn-primary has-arrow" data-order="${escape(order.order_id)}">
            <span>عرض الطلب</span>
            <span class="btn-arrow-circle"><span class="material-symbols-outlined">chevron_left</span></span>
          </button>
        </div>
      </article>
    `).join('') : `<div class="empty-state-box">${escape(message || 'مفيش طلبات مسندة ليك دلوقتي')}</div>`;
  }

  async function refreshOrders(force = false) {
    if (!profile || activeRequest || busy || (!force && (view !== 'home' || document.hidden))) return;
    const credential = token;
    const run = {};
    activeRequest = run;
    try {
      const loaded = [];
      let offset = 0;
      while (offset !== null && credential === token) {
        const page = await request(`/orders?limit=50&offset=${offset}`, { credential });
        loaded.push(...page.orders);
        offset = page.next_offset;
      }
      if (credential !== token || activeRequest !== run) return;
      orders = loaded;
      renderOrders();
    } catch (error) {
      if (view === 'home' && credential === token) {
        renderOrders('تعذّر تحميل الطلبات. اضغط تحديث للمحاولة مرة تانية.');
        if (force || error.status === 401 || error.status === 403) showError(error, credential);
      }
    } finally {
      if (activeRequest === run) activeRequest = null;
    }
  }

  function renderDetails(order) {
    const canDeliver = order.status === 'out_for_delivery';
    const cash = order.payment_method === 'cash';
    const total = formatMoney(order.amount_due_piastres);
    const phone = String(order.customer_phone ?? '').replace(/[^+0-9]/g, '');
    el('detailsOrderTag').textContent = `طلب ${order.order_number || order.order_id}`;
    el('orderDetailsContainer').innerHTML = `
      <div class="details-customer-card">
        <div class="customer-header-row">
          <strong style="font-size: 15px;">${escape(order.customer_name || 'عميل')}</strong>
          ${phone ? `<a class="call-btn call-btn-circle" href="tel:${phone}" aria-label="اتصال" title="اتصال"><span class="material-symbols-outlined text-[19px]">call</span></a>` : ''}
        </div>
        <p class="address-row">${escape(order.customer_address || 'العنوان غير مسجّل')}</p>
        ${order.notes ? `<p class="note-box">${escape(order.notes)}</p>` : ''}
      </div>
      <div class="items-card">
        <span class="items-header">أصناف الطلب</span>
        ${(order.items || []).map(item => `<div class="item-line"><span>${escape(item.name || 'صنف')}</span>
          <span>× ${Number(item.quantity)}</span></div>`).join('')}
        <div class="item-line"><span>${payments[order.payment_method]}</span><strong>${total}</strong></div>
      </div>
      ${order.failure_reason ? `<p class="note-box">سبب التعذّر: ${escape(order.failure_reason)}</p>` : ''}
      <div class="hero-dark-panel" style="margin: 0 0 14px 0;">
        ${stageBar(order.status)}
        <div class="hero-amount-row" role="status">
          <span class="hero-amount-label">${statusLabels[order.status]}</span>
          <span class="cash-strip-val" style="font-size: 20px;">${total}</span>
        </div>
        ${canDeliver && cash ? `<label class="cash-check-label"><input id="connectedCash" type="checkbox"> استلمت ${total} كاش</label>` : ''}
        ${order.status === 'ready' ? '<button class="btn-primary has-arrow" data-action="pickup"><span>استلمت الأوردر</span><span class="btn-arrow-circle"><span class="material-symbols-outlined">chevron_left</span></span></button>' : ''}
        ${canDeliver ? `<button class="btn-primary btn-success-action has-arrow" data-action="deliver" ${cash ? 'disabled' : ''}><span>تم التسليم</span><span class="btn-arrow-circle"><span class="material-symbols-outlined">chevron_left</span></span></button>` : ''}
      </div>
      ${canDeliver ? '<button class="btn-secondary" type="button" data-open-navigation>افتح الخريطة</button>' : ''}
      ${canDeliver ? `<details class="details-customer-card"><summary style="font-weight: 700; cursor: pointer;">تعذّر التسليم</summary>
        <label for="connectedFailureReason" class="form-label">سبب التعذّر</label>
        <textarea id="connectedFailureReason" class="form-input" style="height: auto; padding: 10px 14px;" rows="3" maxlength="255" required></textarea>
        <button class="btn-ghost-danger" data-action="fail">سجّل التعذّر</button>
      </details>` : ''}
    `;
  }

  async function openOrder(id) {
    const credential = token;
    const selection = { id };
    selected = selection;
    navigate('details');
    el('detailsOrderTag').textContent = '';
    el('orderDetailsContainer').textContent = 'جاري تحميل الطلب…';
    try {
      const order = await request(`/orders/${encodeURIComponent(id)}`, { credential });
      if (credential === token && selected === selection && view === 'details') {
        selection.order = order;
        renderDetails(order);
      }
    } catch (error) {
      if (credential !== token || selected !== selection) return;
      navigate('home');
      showError(error, credential);
    }
  }

  async function action(button) {
    const order = selected?.order;
    if (!order || busy) return;
    const actionName = button.dataset.action;
    const cash = Boolean(el('connectedCash')?.checked);
    const body = { attempt: order.attempt ?? 1 };
    if (actionName === 'deliver') body.cash_collected = cash;
    if (actionName === 'fail') {
      const input = el('connectedFailureReason');
      body.reason = input.value.trim();
      if (!body.reason) {
        notify('اكتب سبب التعذّر', 'error');
        input.focus();
        return;
      }
    }
    const credential = token;
    busy = true;
    button.disabled = true;
    const checkbox = el('connectedCash');
    if (checkbox) checkbox.disabled = true;
    try {
      const changed = await request(`/orders/${encodeURIComponent(order.order_id)}/${actionName}`, {
        method: 'POST', credential, body
      });
      if (credential !== token) return;
      activeRequest = null;
      orders = orders.flatMap(item => item.order_id !== changed.order_id ? [item] :
        changed.status === 'delivered' ? [] : [{ ...item, status: changed.status }]);
      if (selected?.order === order) {
        if (changed.status === 'delivered') navigate('home');
        else if (view === 'details') {
          selected.order = changed;
          renderDetails(changed);
        }
      }
      const messages = { pickup: 'تم تسجيل الاستلام', deliver: 'تم تسجيل التسليم', fail: 'تم تسجيل التعذّر. سلّم الأوردر للكاشير في الفرع.' };
      notify(messages[actionName], 'success');
    } catch (error) {
      showError(error, credential);
      if (credential === token && (error.status === 404 || error.status === 409)) navigate('home');
    } finally {
      if (credential === token) {
        busy = false;
        button.disabled = false;
        if (checkbox) checkbox.disabled = false;
        if (view === 'home') refreshOrders();
      }
    }
  }

  async function loadHistory(reset = true) {
    const credential = token;
    const version = ++historyVersion;
    const container = el('historyItemsList');
    if (reset) {
      container.textContent = 'جاري تحميل السجل…';
      historyPayment = el('historyFilterInput').value;
      historyOffset = 0;
    }
    el('connectedHistoryMore').textContent = 'عرض المزيد';
    el('connectedHistoryMore').hidden = true;
    try {
      const failed = historyPayment === 'failed';
      const filters = failed ? 'outcome=failed' : `payment=${encodeURIComponent(historyPayment)}`;
      const result = await request(`/orders?view=history&${filters}&offset=${historyOffset}`, { credential });
      if (credential !== token || version !== historyVersion || view !== 'history') return;
      const rows = result.orders.map(order => `
        <div class="history-item"><div class="ledger-row">
          <span class="history-order-num">طلب ${escape(order.order_number || order.order_id)} — ${escape(order.customer_name || 'عميل')}</span>
          ${failed ? '' : `<strong>${formatMoney(order.amount_due_piastres)}</strong>`}
        </div><div class="history-meta">${failed ? `${statusLabels[order.status]} · ${escape(order.failure_reason)}` : `${payments[order.payment_method]} · تم التسليم`}</div></div>
      `).join('');
      if (reset) container.innerHTML = rows || '<p class="empty-state-box">مفيش طلبات في السجل</p>';
      else container.insertAdjacentHTML('beforeend', rows);
      historyOffset = result.next_offset;
      el('connectedHistoryMore').hidden = historyOffset === null;
    } catch (error) {
      if (credential !== token || version !== historyVersion) return;
      if (reset) container.textContent = 'تعذّر تحميل السجل';
      el('connectedHistoryMore').textContent = 'إعادة المحاولة';
      el('connectedHistoryMore').hidden = false;
      showError(error, credential);
    }
  }

  async function loadProfile(credential) {
    const result = await request('/me', { credential });
    if (token !== credential) return;
    profile = result;
    renderProfile();
    navigate('home');
  }

  async function login() {
    const username = el('loginUsername').value.trim();
    const password = el('loginPassword').value;
    const button = el('loginSubmitBtn');
    if (button.disabled) return;
    if (!username || !password) {
      notify('ادخل اسم المستخدم وكلمة المرور', 'error');
      return;
    }
    button.disabled = true;
    try {
      const result = await request('/auth/login', { method: 'POST', body: { username, password }, credential: null });
      token = result.access_token;
      await loadProfile(token);
      sessionStorage.setItem(SESSION_KEY, token);
      el('loginPassword').value = '';
    } catch (error) {
      endSession();
      notify([400, 401, 403, 422].includes(error.status) ? 'راجع بيانات دخول حساب الكابتن' : 'تعذّر تسجيل الدخول. حاول تاني.', 'error');
    } finally {
      button.disabled = false;
    }
  }

  async function logout() {
    const credential = token;
    const pendingAvailability = availabilityRequest;
    endSession();
    try {
      if (pendingAvailability) await pendingAvailability.catch(() => {});
      await request('/auth/logout', { method: 'POST', credential });
    } catch (error) {
      if (error.status !== 401 && !token) notify('تم الخروج من الجهاز، وتعذّر إنهاء الجلسة على السيرفر.', 'error');
    }
  }

  async function toggleAvailability() {
    if (!profile || availabilityBusy) return;
    const credential = token;
    const value = profile.availability === 'online' ? 'break' : 'online';
    availabilityBusy = true;
    renderProfile();
    const change = request('/me/availability', { method: 'PATCH', body: { availability: value }, credential });
    availabilityRequest = change;
    try {
      const result = await change;
      if (credential === token && profile) profile.availability = result.availability;
    } catch (error) {
      showError(error, credential);
    } finally {
      if (availabilityRequest === change) availabilityRequest = null;
      if (credential === token && profile) {
        availabilityBusy = false;
        renderProfile();
      }
    }
  }

  async function boot() {
    const credential = token;
    document.body.classList.add('connected-delivery');
    registration.boot();
    remittances.boot();
    navigation.boot();
    el('connectedTripBack').addEventListener('click', () => navigate('details'));
    el('connectedProfileForm').addEventListener('submit', event => {
      event.preventDefault();
      saveProfile();
    });
    el('connectedRemovePhoto').addEventListener('click', () => saveProfile(true));
    el('homeOrderCard').addEventListener('click', event => {
      const button = event.target.closest('[data-order]');
      if (button && !busy) openOrder(button.dataset.order);
    });
    el('orderDetailsContainer').addEventListener('click', event => {
      if (event.target.closest('[data-open-navigation]')) {
        if (!busy && selected?.order?.status === 'out_for_delivery') navigate('trip');
        return;
      }
      const button = event.target.closest('[data-action]');
      if (button && !button.disabled) action(button);
    });
    el('orderDetailsContainer').addEventListener('change', event => {
      if (event.target.id === 'connectedCash') {
        el('orderDetailsContainer').querySelector('[data-action="deliver"]').disabled = !event.target.checked;
      }
    });
    el('connectedRefreshOrders').addEventListener('click', () => refreshOrders(true));
    el('connectedHistoryMore').addEventListener('click', () => loadHistory(historyOffset === 0));
    for (const id of ['loginUsername', 'loginPassword']) {
      el(id).addEventListener('keydown', event => { if (event.key === 'Enter') login(); });
    }
    function refreshVisible() {
      if (view === 'finances') remittances.refresh();
      else if (!document.hidden && !busy && view === 'details' &&
        ['pending', 'ready', 'awaiting_return'].includes(selected?.order?.status)) {
        const selection = selected;
        const previous = selection.order;
        const credential = token;
        const isCurrent = () => token === credential && !busy && view === 'details' &&
          selected === selection && selection.order === previous;
        request(`/orders/${encodeURIComponent(selection.id)}`, { credential }).then(order => {
          if (isCurrent() && (order.status !== previous.status || order.attempt !== previous.attempt)) {
            selection.order = order;
            renderDetails(order);
          }
        }).catch(error => {
          if (isCurrent() && error.status === 404) navigate('home');
        });
      }
      else refreshOrders();
    }
    setInterval(refreshVisible, 20000);
    document.addEventListener('visibilitychange', refreshVisible);
    navigate('auth');
    if (!credential) return;
    const button = el('loginSubmitBtn');
    button.disabled = true;
    try {
      await loadProfile(credential);
    } catch (error) {
      showError(error, credential);
    } finally {
      button.disabled = false;
    }
  }

  function nextView(target) {
    if (!profile) return registration.allows(target) ? target : 'auth';
    if (target === 'trip') return selected?.order?.status === 'out_for_delivery' ? 'trip' : 'home';
    return ['home', 'details', 'history', 'profile', 'finances'].includes(target) ? target : 'home';
  }

  function onView(target) {
    if (view === 'trip' && target !== 'trip') navigation.close();
    view = target;
    if (target === 'home') {
      selected = null;
      renderOrders(activeRequest ? 'جاري تحميل الطلبات…' : '');
      refreshOrders();
    } else if (target === 'history') loadHistory();
    else if (target === 'finances') remittances.refresh();
    else if (target === 'profile') fillProfileForm();
    else if (target === 'trip') navigation.open(selected.order);
  }

  return { boot, nextView, onView, login, logout, toggleAvailability, filterHistory: loadHistory, registration };
}
