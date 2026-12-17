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
const availabilityLabels = { online: 'متصل وجاهز', break: 'في استراحة', offline: 'غير متصل' };
const payments = { cash: 'نقدي', instapay: 'إنستاباي', wallet: 'محفظة إلكترونية' };
const currency = new Intl.NumberFormat('ar-EG', { style: 'currency', currency: 'EGP' });
const el = id => document.getElementById(id);
const formatMoney = piastres => currency.format(piastres / 100);
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[char]);

class ApiError extends Error {
  constructor(status) {
    super(`Delivery API error ${status}`);
    this.status = status;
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
    if (!response.ok) throw new ApiError(response.status);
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
    const name = profile.name || profile.username;
    for (const item of document.querySelectorAll('.captain-name, .profile-name')) item.textContent = name;
    el('captainStatusLabel').textContent = availabilityLabels[profile.availability] || availabilityLabels.offline;
    const button = el('breakToggleBtn');
    button.disabled = availabilityBusy;
    button.querySelector('span:last-child').textContent = {
      online: 'استراحة', break: 'استئناف الشغل', offline: 'اتصال'
    }[profile.availability] || 'اتصال';
    button.classList.toggle('active', profile.availability === 'break');
    for (const id of ['statusDot', 'statusPillDot']) el(id).classList.toggle('break', profile.availability !== 'online');
  }

  function renderOrders(message = '') {
    el('homeOrderCard').innerHTML = orders.length ? orders.map(order => `
      <article class="delivery-hero-card" style="margin-bottom: 12px;">
        <div class="card-top-bar"><span class="stop-pill"><span class="dot"></span>${statusLabels[order.status]}</span>
          <span>طلب ${escape(order.order_number || order.order_id)}</span></div>
        <h2 class="dest-title">${escape(order.customer_name || 'عميل')}</h2>
        <p class="dest-subtitle">${escape(order.customer_address || 'العنوان غير مسجّل')}</p>
        <div class="cash-strip"><span>${payments[order.payment_method]}</span>
          <strong>${formatMoney(order.amount_due_piastres)}</strong></div>
        <button class="btn-primary" data-order="${escape(order.order_id)}">عرض الطلب</button>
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
        <div class="customer-header-row"><strong>${escape(order.customer_name || 'عميل')}</strong>
          ${phone ? `<a class="call-btn" href="tel:${phone}">اتصال</a>` : ''}</div>
        <p class="address-row">${escape(order.customer_address || 'العنوان غير مسجّل')}</p>
        ${order.notes ? `<p class="note-box">${escape(order.notes)}</p>` : ''}
      </div>
      <div class="items-card">
        <span class="items-header">أصناف الطلب</span>
        ${(order.items || []).map(item => `<div class="item-line"><span>${escape(item.name || 'صنف')}</span>
          <span>× ${Number(item.quantity)}</span></div>`).join('')}
        <div class="item-line"><span>${payments[order.payment_method]}</span><strong>${total}</strong></div>
      </div>
      <div class="details-customer-card" role="status">${statusLabels[order.status]}</div>
      ${order.failure_reason ? `<p class="note-box">سبب التعذّر: ${escape(order.failure_reason)}</p>` : ''}
      ${canDeliver && cash ? `<label class="cash-check-label"><input id="connectedCash" type="checkbox"> استلمت ${total} كاش</label>` : ''}
      ${order.status === 'ready' ? '<button class="btn-primary" data-action="pickup">استلمت الأوردر</button>' : ''}
      ${canDeliver ? `<button class="btn-primary btn-success-action" data-action="deliver" ${cash ? 'disabled' : ''}>تم التسليم</button>` : ''}
      ${canDeliver ? `<details class="details-customer-card"><summary>تعذّر التسليم</summary>
        <label for="connectedFailureReason">سبب التعذّر</label>
        <textarea id="connectedFailureReason" class="form-input" rows="3" maxlength="255" required></textarea>
        <button class="btn-primary" data-action="fail">سجّل التعذّر</button>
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
    el('homeOrderCard').addEventListener('click', event => {
      const button = event.target.closest('[data-order]');
      if (button && !busy) openOrder(button.dataset.order);
    });
    el('orderDetailsContainer').addEventListener('click', event => {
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
    return ['home', 'details', 'history', 'profile', 'finances'].includes(target) ? target : 'home';
  }

  function onView(target) {
    view = target;
    if (target === 'home') {
      selected = null;
      renderOrders(activeRequest ? 'جاري تحميل الطلبات…' : '');
      refreshOrders();
    } else if (target === 'history') loadHistory();
    else if (target === 'finances') remittances.refresh();
  }

  return { boot, nextView, onView, login, logout, toggleAvailability, filterHistory: loadHistory, registration };
}
