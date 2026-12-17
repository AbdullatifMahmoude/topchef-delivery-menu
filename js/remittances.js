const el = id => document.getElementById(id);
const currency = new Intl.NumberFormat('ar-EG', { style: 'currency', currency: 'EGP' });
const money = piastres => currency.format(piastres / 100);

function piastres(value) {
  const match = /^([0-9]{1,10})(?:\.([0-9]{1,2}))?$/.exec(value);
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'));
}

function fillList(list, lines, empty) {
  list.replaceChildren(...(lines.length ? lines : [empty]).map(line => {
    const item = document.createElement('li');
    item.textContent = line;
    return item;
  }));
}

export function connectRemittances({ request, isVisible, currentToken, showError, notify }) {
  let data;
  let loading;
  let submitting;
  let key;
  let renderedOpen = '';

  function render() {
    const form = el('remittance-form');
    const message = el('remittance-message');
    const input = el('remittance-amount');
    if (!data) {
      form.hidden = true;
      message.textContent = 'جاري تحميل العهدة…';
      return;
    }
    if (!Array.isArray(data.orders) || !Array.isArray(data.requests)) {
      form.hidden = true;
      message.textContent = 'التوريد متاح عند تشغيل الربط مع السيستم الرئيسي.';
      return;
    }
    const open = data.requests.find(item => item.status === 'pending' || item.status === 'returned');
    const identity = open ? `${open.id}:${open.version}` : 'new';
    if (renderedOpen !== identity) {
      input.value = open?.status === 'returned' ? (open.counted_piastres / 100).toFixed(2) : '';
      renderedOpen = identity;
      key = null;
    }
    el('remittance-balance').textContent = money(data.balance_piastres);
    form.hidden = open?.status === 'pending' || !data.balance_piastres;
    form.querySelector('button').disabled = Boolean(submitting);
    form.querySelector('button').textContent = open?.status === 'returned' ? 'إعادة إرسال الطلب' : 'إرسال طلب التوريد';
    input.max = (data.balance_piastres / 100).toFixed(2);
    message.textContent = open?.status === 'pending'
      ? `في انتظار تأكيد الكاشير استلام ${money(open.amount_piastres)}.`
      : open?.status === 'returned'
        ? `الكاشير رجّع الطلب بعد ما عدّ ${money(open.counted_piastres)}. راجع المبلغ وابعت الطلب تاني.`
        : '';
    fillList(el('remittance-orders'), data.orders.map(order =>
      `طلب ${order.order_number || order.order_id} · ${money(order.balance_piastres)}`), 'مفيش مبالغ متبقية للتوريد');
    const labels = { pending: 'قيد التأكيد', returned: 'راجع للتعديل', confirmed: 'تم التوريد' };
    fillList(el('remittance-history'), data.requests.map(item =>
      `#${item.id} · ${money(item.amount_piastres)} · ${labels[item.status]}`), 'مفيش طلبات توريد');
  }

  async function refresh() {
    if (!isVisible() || loading || submitting) return;
    const credential = currentToken();
    const run = {};
    loading = run;
    if (!data) render();
    try {
      const result = await request('/finances/summary', { credential });
      if (loading === run && credential === currentToken()) {
        data = result;
        if (isVisible()) render();
      }
    } catch (error) {
      if (loading === run && credential === currentToken()) {
        if (!data) el('remittance-message').textContent = 'تعذّر تحميل العهدة. حاول مرة تانية.';
        showError(error, credential);
      }
    } finally {
      if (loading === run) loading = null;
    }
  }

  async function submit(event) {
    event.preventDefault();
    if (!data || submitting) return;
    const open = data.requests.find(item => item.status === 'pending' || item.status === 'returned');
    if (open?.status === 'pending') return;
    const amount = piastres(el('remittance-amount').value);
    if (!amount || amount > data.balance_piastres) {
      notify('ادخل مبلغ صحيح في حدود العهدة', 'error');
      return;
    }
    const credential = currentToken();
    const run = {};
    loading = null;
    submitting = run;
    if (!open && key?.amount !== amount) key = { amount, id: crypto.randomUUID() };
    render();
    try {
      const row = await request(open ? `/remittances/${open.id}` : '/remittances', {
        method: open ? 'PATCH' : 'POST', credential,
        body: open ? { amount_piastres: amount, version: open.version } :
          { amount_piastres: amount, request_key: key.id }
      });
      if (submitting !== run) return;
      data.requests = [row, ...data.requests.filter(item => item.id !== row.id)];
      notify('اترسل للكاشير للتأكيد', 'success');
      render();
    } catch (error) {
      if (submitting !== run) return;
      if (error.status === 409) notify('العهدة أو حالة الطلب اتغيّرت. راجع البيانات بعد التحديث.', 'error');
      else showError(error, credential);
    } finally {
      if (submitting === run) {
        submitting = null;
        render();
        refresh();
      }
    }
  }

  function reset() {
    data = loading = submitting = key = null;
    renderedOpen = '';
    el('remittance-balance').textContent = '—';
    el('remittance-orders').replaceChildren();
    el('remittance-history').replaceChildren();
    el('remittance-amount').value = '';
    render();
  }

  return { boot: () => el('remittance-form').addEventListener('submit', submit), refresh, reset };
}
