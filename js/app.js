import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { connectCaptainApp } from './connected.js';

const connected = import.meta.env.VITE_DELIVERY_DEMO === 'true' ? null :
  connectCaptainApp({ navigate: navigateTo, notify: showToast });

/**
 * TOP CHEF CAPTAIN DELIVERY - STATE-DRIVEN APP LOGIC
 * Front-end flow ready for backend integration
 */

// Global Application State
const state = {
  auth: {
    isAuthenticated: true,
    accountStatus: 'active', // 'active' | 'pending' | 'rejected'
    user: {
      id: 12,
      username: 'ahmed_captain',
      fullName: 'أحمد عبد الحميد',
      phone: '01012345678',
      role: 'delivery',
      vehicle: 'دراجة نارية • سكوتر'
    },
    pendingRegistration: null,
    token: 'jwt_mock_token_topchef_2026'
  },

  captain: {
    status: 'online', // 'online' | 'break' | 'offline'
    branchName: 'فرع الزقازيق الرئيسي',
    branchCoords: [30.5877, 31.5020],
    currentCoords: [30.5870, 31.4930],
    shiftStartedAt: '١٢:٣٠ ظهراً'
  },

  finances: {
    cashInHand: 1450,
    restaurantDue: 1210,
    riderFeesEarned: 240,
    digitalAmount: 285,
    nextTripSeq: 3,
    unpaidTrips: [
      { id: 'trip-1', label: 'الرحلة الأولى', remainingDue: 720 },
      { id: 'trip-2', label: 'الرحلة الثانية', remainingDue: 490 }
    ],
    settlementsHistory: [
      {
        id: 'SET-901',
        amount: 800,
        remainingInHand: 1450,
        receiver: 'كاشير الفرع',
        status: 'confirmed', // 'pending' | 'confirmed' | 'rejected'
        time: 'منذ ساعتين',
        notes: ''
      }
    ]
  },

  currentView: 'home',
  isLoading: false,

  // Active route orders (order 1428 is cash, order 1429 is instapay)
  orders: [
    {
      id: '1428',
      stopNumber: 2,
      totalStops: 3,
      etaText: '١٤ دقيقة',
      distanceOnly: '٨٥٠ متر',
      distanceText: '٨٥٠ متر • ١٤ دقيقة',
      coords: [30.5865, 31.4839],
      areaTitle: 'حي الجامعة — عمارة السعادة',
      areaSubtitle: 'حي الجامعة، بجوار مسجد القدس',
      addressDetails: 'الدور الرابع • شقة ٨',
      customerName: 'م. كريم عبد العزيز',
      customerPhone: '01012345678',
      notes: 'رن الجرس، عدم ترك الطلب بالخارج مطلقا',
      status: 'active', // 'active' | 'pending' | 'completed' | 'failed'
      paymentMethod: 'cash', // 'cash' | 'instapay' | 'wallet'
      deliveryFee: 30,
      items: [
        { name: 'نصف فرخة مشوية على الفحم', qty: 1, price: 150 },
        { name: 'شيش طاووق على الفحم بصوص خاص', qty: 1, price: 120 },
        { name: 'كانز بيبسي + ثومية إضافية', qty: 2, price: 25 }
      ]
    },
    {
      id: '1429',
      stopNumber: 3,
      totalStops: 3,
      etaText: '١٠ دقائق',
      distanceOnly: '١.٢ كم',
      distanceText: '١.٢ كم • ١٠ دقائق',
      coords: [30.5812, 31.4968],
      areaTitle: 'شارع المحافظة — برج النيل',
      areaSubtitle: 'شارع المحافظة، أمام مبنى المحافظة',
      addressDetails: 'الدور الثاني • شقة ٤',
      customerName: 'أ. سارة محمود',
      customerPhone: '01098765432',
      notes: 'الرجاء الاتصال عند الوصول للبوابة الرئيسية',
      status: 'pending',
      paymentMethod: 'instapay',
      deliveryFee: 30,
      items: [
        { name: 'كفتة مشوية على الفحم (نصف كيلو)', qty: 1, price: 210 },
        { name: 'سلطة طحينة + عيش بلدي ساخن', qty: 2, price: 25 }
      ]
    }
  ],

  history: [
    { id: '1427', customer: 'د. طارق الحفناوي', location: 'المشاية السفلية', time: 'منذ ٢٥ دقيقة', amount: 420, method: 'نقدي', status: 'delivered', fee: 30 },
    { id: '1426', customer: 'أ. محمود عزت', location: 'شارع جيهان', time: 'منذ ٤٥ دقيقة', amount: 285, method: 'إنستا باي', status: 'delivered', fee: 30 },
    { id: '1425', customer: 'م. شادي سمير', location: 'حي الجامعة', time: 'منذ ١ ساعة', amount: 510, method: 'نقدي', status: 'delivered', fee: 30 },
    { id: '1424', customer: 'أ. فاطمة رضوان', location: 'شارع قناة السويس', time: 'منذ ساعتين', amount: 340, method: 'نقدي', status: 'delivered', fee: 30 }
  ]
};

// ==========================================================================
// Helpers
// ==========================================================================
function getCurrentOrder() {
  return state.orders.find(o => o.status === 'active') || null;
}

function calcOrderTotals(order) {
  const subtotal = order.items.reduce((sum, item) => sum + item.qty * item.price, 0);
  const totalAmount = subtotal + order.deliveryFee;
  return { subtotal, totalAmount };
}

function getPaymentLabel(method) {
  if (method === 'instapay') return 'إنستاباي';
  if (method === 'wallet') return 'محفظة إلكترونية';
  return 'نقدي';
}

function formatNum(num) {
  return Number(num || 0).toLocaleString('ar-EG');
}

// Subtle Web Audio Haptic & Chimes
function playChime(type = 'success') {
  try {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;
    const ctx = new AudioContext();

    if (type === 'success') {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(523.25, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(659.25, ctx.currentTime + 0.12);
      osc.frequency.exponentialRampToValueAtTime(783.99, ctx.currentTime + 0.25);
      gain.gain.setValueAtTime(0.14, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.35);
    } else if (type === 'click') {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(400, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(220, ctx.currentTime + 0.04);
      gain.gain.setValueAtTime(0.05, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.04);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.04);
    }
  } catch (e) {
    // Audio autoplay restrictions handled
  }
}

// Toast Notification
function showToast(message, type = 'normal', duration = 3000) {
  const toast = document.getElementById('appToast');
  const toastMsg = document.getElementById('toastMessage');
  const toastIcon = document.getElementById('toastIcon');
  if (!toast) return;

  toast.className = 'toast-alert show';
  if (type === 'success') toast.classList.add('success');
  if (type === 'error') toast.classList.add('error');

  toastIcon.textContent = type === 'success' ? 'check_circle' : (type === 'error' ? 'error' : 'info');
  toastMsg.textContent = message;

  setTimeout(() => {
    toast.className = 'toast-alert';
  }, duration);
}

// Screen Router & Navigation
function navigateTo(viewId) {
  if (connected) viewId = connected.nextView(viewId);
  playChime('click');
  state.currentView = viewId;

  document.querySelectorAll('.app-view').forEach(view => {
    view.classList.remove('active');
  });

  const targetView = document.getElementById(`view-${viewId}`);
  if (targetView) {
    targetView.classList.add('active');
    const scrollContainer = document.querySelector('.screen-content');
    if (scrollContainer) scrollContainer.scrollTop = 0;
  }

  document.querySelectorAll('.nav-item').forEach(item => {
    item.classList.toggle('active', item.dataset.view === viewId);
  });

  const header = document.querySelector('.app-header');
  const bottomNav = document.querySelector('.bottom-nav-wrapper');
  const screenContent = document.querySelector('.screen-content');
  const isAuthView = ['auth', 'register', 'otp', 'pending'].includes(viewId);

  if (screenContent) {
    screenContent.classList.toggle('is-auth-screen', isAuthView);
  }

  if (header && bottomNav) {
    header.style.display = isAuthView ? 'none' : 'flex';
    bottomNav.style.display = isAuthView ? 'none' : 'flex';
  }

  if (viewId === 'trip' && !connected) {
    setTimeout(() => {
      initOrUpdateMap();
      if (deliveryMapInstance) deliveryMapInstance.invalidateSize();
    }, 60);
  }
  connected?.onView(viewId);
}

// Loading Skeletons Simulation
function simulateLoading(callback) {
  state.isLoading = true;
  const normalContainers = document.querySelectorAll('.data-loaded-content');
  const skeletonContainers = document.querySelectorAll('.data-skeleton-content');

  normalContainers.forEach(el => el.style.display = 'none');
  skeletonContainers.forEach(el => el.style.display = 'block');

  setTimeout(() => {
    state.isLoading = false;
    normalContainers.forEach(el => el.style.display = 'block');
    skeletonContainers.forEach(el => el.style.display = 'none');
    if (typeof callback === 'function') callback();
  }, 1000);
}

// ==========================================================================
// Theme Management (Light / Dark / System Mode)
// ==========================================================================
function getSystemTheme() {
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function applyTheme(theme) {
  const effectiveTheme = theme === 'auto' ? getSystemTheme() : theme;
  if (effectiveTheme === 'dark') {
    document.documentElement.setAttribute('data-theme', 'dark');
  } else {
    document.documentElement.removeAttribute('data-theme');
  }

  const icon = document.getElementById('themeToggleIcon');
  if (icon) {
    icon.textContent = effectiveTheme === 'dark' ? 'light_mode' : 'dark_mode';
  }

  updateMapTileTheme(effectiveTheme);
}

function setAppTheme(theme) {
  localStorage.setItem('topchef_theme', theme);
  applyTheme(theme);
  playChime('click');
  showToast(`تم تفعيل: ${theme === 'dark' ? 'الوضع الليلي' : (theme === 'light' ? 'الوضع الفاتح' : 'المظهر التلقائي')}`, 'normal');
}

function toggleTheme() {
  const current = localStorage.getItem('topchef_theme') || 'light';
  const effective = current === 'auto' ? getSystemTheme() : current;
  setAppTheme(effective === 'dark' ? 'light' : 'dark');
}

function initTheme() {
  const saved = localStorage.getItem('topchef_theme') || 'light';
  applyTheme(saved);
}

// Minimalist Clean Splash / Launch Screen
function triggerAppSplash(onComplete) {
  const splash = document.getElementById('appSplashScreen');
  const status = document.getElementById('splashStatusText');
  if (!splash) return;

  const savedTheme = localStorage.getItem('topchef_theme') || 'light';
  applyTheme(savedTheme);

  splash.classList.remove('fade-out');
  splash.classList.remove('is-playing');
  void splash.offsetWidth;
  splash.classList.add('is-playing');
  if (status) status.textContent = 'جاري الاتصال بالنظام...';

  setTimeout(() => {
    if (status) status.textContent = 'جاهز للوردية';
  }, 900);

  setTimeout(() => {
    const activeSheet = document.querySelector('.app-view.active .auth-dark-sheet');
    if (activeSheet) {
      activeSheet.classList.remove('sheet-rise-in');
      void activeSheet.offsetWidth;
      activeSheet.classList.add('sheet-rise-in');
    }
    splash.classList.add('fade-out');
    if (typeof onComplete === 'function') onComplete();
  }, 1750);
}

// Toggle Online / Break Status
function toggleBreak() {
  if (connected) return connected.toggleAvailability();
  playChime('click');
  const btn = document.getElementById('breakToggleBtn');
  const statusLabel = document.getElementById('captainStatusLabel');
  const statusDot = document.getElementById('statusDot');
  const statusPillDot = document.getElementById('statusPillDot');

  if (state.captain.status === 'online') {
    state.captain.status = 'break';
    btn.classList.add('active');
    btn.innerHTML = '<span class="material-symbols-outlined text-[15px]">play_arrow</span><span>استئناف</span>';
    btn.title = 'إنهاء الاستراحة واستئناف العمل';
    statusLabel.textContent = 'في استراحة';
    statusLabel.parentElement.hidden = false;
    statusDot?.setAttribute('aria-hidden', 'true');
    if (statusDot) statusDot.classList.add('break');
    if (statusPillDot) statusPillDot.classList.add('break');
    showToast('تم تفعيل وضع الاستراحة - تم إيقاف التكليفات مؤقتاً', 'normal');
  } else {
    state.captain.status = 'online';
    btn.classList.remove('active');
    btn.innerHTML = '<span class="material-symbols-outlined text-[15px]">bedtime</span><span>استراحة</span>';
    btn.title = 'أخذ استراحة مؤقتة';
    statusLabel.parentElement.hidden = true;
    statusDot?.setAttribute('aria-hidden', 'false');
    if (statusDot) statusDot.classList.remove('break');
    if (statusPillDot) statusPillDot.classList.remove('break');
    showToast('تم استئناف استقبال الطلبات', 'success');
  }
}

function renderStageProgress(activeStep = 3) {
  const stages = ['جاهز', 'استلمت', 'في الطريق', 'سُلّم'];
  const clamped = Math.max(1, Math.min(4, activeStep));
  const fillWidths = { 1: '18%', 2: '44%', 3: '72%', 4: 'calc(100% - 8px)' };

  const dots = stages.map((_, idx) => {
    const stepNum = idx + 1;
    const cls = stepNum < clamped ? 'done' : (stepNum === clamped ? 'current' : '');
    return `<span class="stage-dot ${cls}"></span>`;
  }).join('');

  const labels = stages.map((label, idx) => {
    const stepNum = idx + 1;
    const cls = stepNum < clamped ? 'done' : (stepNum === clamped ? 'current' : '');
    return `<span class="${cls}">${label}</span>`;
  }).join('');

  return `
    <div class="stage-progress">
      <div class="stage-track">
        <div class="stage-fill" style="width: ${fillWidths[clamped]};"></div>
        ${dots}
      </div>
      <div class="stage-labels">${labels}</div>
    </div>`;
}

// ==========================================================================
// Dynamic Renderers (Home, Trip, Order Details)
// ==========================================================================
function renderHomeOrderCard() {
  const container = document.getElementById('homeOrderCard');
  if (!container) return;

  const order = getCurrentOrder();
  if (!order) {
    container.innerHTML = `
      <div class="empty-state-box">
        <div class="empty-state-icon">
          <span class="material-symbols-outlined text-[30px]">two_wheeler</span>
        </div>
        <div class="empty-state-title">مفيش طلبات دلوقتي</div>
      </div>
    `;
    return;
  }

  const { totalAmount } = calcOrderTotals(order);
  const isCash = order.paymentMethod === 'cash';

  const paymentRow = isCash
    ? `
      <div class="hero-amount-row">
        <div class="hero-amount-label">
          <span class="material-symbols-outlined text-[20px]" style="color: var(--price-gold);">payments</span>
          <span>المطلوب كاش</span>
        </div>
        <div class="cash-strip-amount">
          <span class="cash-strip-val">${formatNum(totalAmount)}</span>
          <span class="cash-strip-currency">ج.م</span>
        </div>
      </div>`
    : `
      <div class="hero-digital-pill">
        <span class="material-symbols-outlined text-[19px]">verified</span>
        <span>الفلوس اتحولت • ${getPaymentLabel(order.paymentMethod)}</span>
      </div>`;

  container.innerHTML = `
    <div class="delivery-hero-card">
      <div class="card-top-bar">
        <div class="stop-pill">
          <span class="dot"></span>
          <span>المحطة ${formatNum(order.stopNumber)} من ${formatNum(order.totalStops)}</span>
        </div>
        <div class="distance-tag">
          <span class="material-symbols-outlined text-[16px]">near_me</span>
          <span>${order.distanceText}</span>
        </div>
      </div>

      <div class="destination-info">
        <span class="dest-subtitle">طلب ${order.id}</span>
        <h1 class="dest-title">${order.areaTitle}</h1>
      </div>

      <div class="customer-strip">
        <div class="customer-details">
          <div class="customer-avatar">
            <span class="material-symbols-outlined text-[20px]">person</span>
          </div>
          <div class="customer-name">${order.customerName}</div>
        </div>

        <a href="tel:${order.customerPhone}" class="call-btn call-btn-circle" aria-label="اتصال" title="اتصال">
          <span class="material-symbols-outlined text-[19px]">call</span>
        </a>
      </div>

      <div class="hero-dark-panel">
        ${renderStageProgress(3)}
        ${paymentRow}
        <button class="btn-primary has-arrow" onclick="navigateTo('trip')">
          <span style="display: inline-flex; align-items: center; gap: 8px;">
            <span class="material-symbols-outlined">navigation</span>
            <span>فتح الملاحة والمسار</span>
          </span>
          <span class="btn-arrow-circle"><span class="material-symbols-outlined">chevron_left</span></span>
        </button>
        <button class="card-link-btn" onclick="navigateTo('details')">
          <span class="material-symbols-outlined text-[16px]">receipt_long</span>
          <span>أصناف الطلب وتأكيد التسليم</span>
        </button>
      </div>
    </div>
  `;
}

function renderTripStops() {
  const stopTag = document.getElementById('tripStopTag');
  const customerBar = document.getElementById('tripCustomerBar');
  const stageBar = document.getElementById('tripStageBar');
  const stopsList = document.getElementById('tripStopsList');
  const noteBox = document.getElementById('tripNoteBox');
  const arrivedWrap = document.getElementById('arrivedBtnWrapper');

  const current = getCurrentOrder();
  if (stopTag) {
    stopTag.textContent = current
      ? `المحطة ${formatNum(current.stopNumber)} من ${formatNum(current.totalStops)}`
      : 'لا توجد محطات نشطة';
  }

  if (customerBar) {
    customerBar.innerHTML = current
      ? `
        <div class="trip-customer-bar">
          <div class="trip-customer-meta">
            <div class="trip-customer-avatar">
              <span class="material-symbols-outlined text-[20px]">person</span>
            </div>
            <div>
              <div class="trip-customer-name">${current.customerName}</div>
              <div class="trip-customer-area">${current.areaTitle}</div>
            </div>
          </div>
          <a href="tel:${current.customerPhone}" class="trip-call-btn" aria-label="اتصال" title="اتصال">
            <span class="material-symbols-outlined text-[19px]">call</span>
          </a>
        </div>`
      : '';
  }

  if (stageBar) {
    stageBar.innerHTML = current ? renderStageProgress(3) : '';
  }

  if (stopsList) {
    const branchRow = `
      <div class="stop-row done">
        <div class="stop-circle">✓</div>
        <div class="stop-info">
          <div class="stop-title">${state.captain.branchName}</div>
          <div class="stop-sub">تم الاستلام</div>
        </div>
      </div>`;

    const orderRows = state.orders.map(order => {
      const { totalAmount } = calcOrderTotals(order);
      const isDone = order.status === 'completed' || order.status === 'failed';
      const rowClass = isDone ? 'done' : (order.status === 'active' ? 'active' : 'next');
      const circleText = order.status === 'completed' ? '✓' : (order.status === 'failed' ? '✕' : formatNum(order.stopNumber));
      const payDesc = order.paymentMethod === 'cash'
        ? `${formatNum(totalAmount)} ج.م نقداً`
        : `مدفوع ${getPaymentLabel(order.paymentMethod)}`;
      const statusText = order.status === 'completed'
        ? 'تم التسليم'
        : (order.status === 'failed' ? 'لم يُسلَّم' : payDesc);

      return `
        <div class="stop-row ${rowClass}">
          <div class="stop-circle">${circleText}</div>
          <div class="stop-info">
            <div class="stop-title">${order.areaTitle} — ${order.customerName}</div>
            <div class="stop-sub">${statusText}</div>
          </div>
        </div>`;
    }).join('');

    stopsList.innerHTML = branchRow + orderRows;
  }

  if (noteBox) {
    noteBox.innerHTML = current && current.notes
      ? `<div class="note-box" style="margin-bottom: 16px;">
           <span class="material-symbols-outlined text-[18px]">info</span>
           <span>${current.notes}</span>
         </div>`
      : '';
  }

  if (arrivedWrap) {
    arrivedWrap.style.display = current ? 'flex' : 'none';
  }

  initOrUpdateMap();
}

// ==========================================================================
// Real Minimal Delivery Map (Leaflet + CartoDB Voyager / Dark Matter)
// ==========================================================================
let deliveryMapInstance = null;
let deliveryTileLayer = null;
let deliveryRouteLayerGroup = null;

function getTileUrlForTheme(theme) {
  return theme === 'dark'
    ? 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png'
    : 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png';
}

function updateMapTileTheme(effectiveTheme) {
  if (!deliveryMapInstance || !deliveryTileLayer) return;
  deliveryTileLayer.setUrl(getTileUrlForTheme(effectiveTheme));
}

function initOrUpdateMap() {
  const mapEl = document.getElementById('deliveryMap');
  if (!mapEl) return;

  const order = getCurrentOrder();
  const branchCoords = state.captain.branchCoords;
  const captainCoords = state.captain.currentCoords;
  const destCoords = order && order.coords ? order.coords : branchCoords;

  // Update floating ETA & Google Maps link
  const etaMain = document.getElementById('mapEtaMain');
  const etaSub = document.getElementById('mapEtaSub');
  const gmapsLink = document.getElementById('openGoogleMapsLink');

  if (order) {
    if (etaMain) etaMain.textContent = order.etaText || '١٠ دقائق';
    if (etaSub) etaSub.textContent = `${order.distanceOnly || ''} • ${order.areaTitle.split('—')[0].trim()}`;
    if (gmapsLink) {
      gmapsLink.href = `https://www.google.com/maps/dir/?api=1&destination=${destCoords[0]},${destCoords[1]}`;
      gmapsLink.style.display = 'inline-flex';
    }
  } else {
    if (etaMain) etaMain.textContent = 'لا توجد رحلة نشطة';
    if (etaSub) etaSub.textContent = state.captain.branchName;
    if (gmapsLink) gmapsLink.style.display = 'none';
  }

  if (!deliveryMapInstance) {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    deliveryMapInstance = L.map(mapEl, {
      zoomControl: false,
      attributionControl: false
    }).setView(captainCoords, 15);

    deliveryTileLayer = L.tileLayer(getTileUrlForTheme(isDark ? 'dark' : 'light'), {
      maxZoom: 19,
      subdomains: 'abcd'
    }).addTo(deliveryMapInstance);

    deliveryRouteLayerGroup = L.layerGroup().addTo(deliveryMapInstance);
  }

  deliveryRouteLayerGroup.clearLayers();

  const branchIcon = L.divIcon({
    className: 'map-pin-wrapper',
    html: '<div class="map-pin-branch"><span class="material-symbols-outlined">storefront</span></div>',
    iconSize: [28, 28],
    iconAnchor: [14, 14]
  });

  const captainIcon = L.divIcon({
    className: 'map-pin-wrapper',
    html: '<div class="map-pin-captain"><span class="material-symbols-outlined">two_wheeler</span></div>',
    iconSize: [34, 34],
    iconAnchor: [17, 17]
  });

  const customerIcon = L.divIcon({
    className: 'map-pin-wrapper',
    html: '<div class="map-pin-customer"><span class="material-symbols-outlined">location_on</span></div>',
    iconSize: [32, 32],
    iconAnchor: [16, 28]
  });

  L.marker(branchCoords, { icon: branchIcon }).addTo(deliveryRouteLayerGroup);
  L.marker(captainCoords, { icon: captainIcon }).addTo(deliveryRouteLayerGroup);

  if (order) {
    L.marker(destCoords, { icon: customerIcon }).addTo(deliveryRouteLayerGroup);

    // Completed leg (subtle) + active leg (crisp brand line)
    L.polyline([branchCoords, captainCoords], {
      color: '#78716c',
      weight: 4,
      opacity: 0.65,
      dashArray: '6, 6'
    }).addTo(deliveryRouteLayerGroup);

    L.polyline([captainCoords, destCoords], {
      color: '#d62327',
      weight: 5,
      opacity: 0.95,
      lineCap: 'round'
    }).addTo(deliveryRouteLayerGroup);

    recenterDeliveryMap();
  } else {
    deliveryMapInstance.setView(branchCoords, 15);
  }
}

function recenterDeliveryMap() {
  if (!deliveryMapInstance) return;
  const order = getCurrentOrder();
  if (order && order.coords) {
    const bounds = L.latLngBounds([state.captain.branchCoords, state.captain.currentCoords, order.coords]);
    deliveryMapInstance.fitBounds(bounds, { paddingTopLeft: [30, 88], paddingBottomRight: [30, 44] });
  } else {
    deliveryMapInstance.setView(state.captain.branchCoords, 15);
  }
}

function renderOrderDetails() {
  const container = document.getElementById('orderDetailsContainer');
  const tag = document.getElementById('detailsOrderTag');
  if (!container) return;

  const order = getCurrentOrder();
  if (!order) {
    if (tag) tag.textContent = 'لا يوجد طلب';
    container.innerHTML = `
      <div class="empty-state-box">
        <div class="empty-state-icon">
          <span class="material-symbols-outlined text-[30px]">receipt_long</span>
        </div>
        <div class="empty-state-title">لا يوجد طلب نشط حالياً</div>
        <div class="empty-state-desc">تم إنهاء جميع المحطات المسندة إليك</div>
      </div>`;
    return;
  }

  if (tag) tag.textContent = `طلب ${order.id}`;
  const { subtotal, totalAmount } = calcOrderTotals(order);
  const isCash = order.paymentMethod === 'cash';

  const itemsHtml = order.items.map(item => `
    <div class="item-line">
      <div class="item-name-wrap">
        <span class="item-qty-tag">${formatNum(item.qty)}×</span>
        <span>${item.name}</span>
      </div>
      <span class="item-cost">${formatNum(item.qty * item.price)} ج.م</span>
    </div>
  `).join('');

  const paymentBadgeHtml = isCash
    ? '<span class="payment-method-badge cash">نقدي عند الاستلام</span>'
    : `<span class="payment-method-badge digital">مدفوع إلكترونياً • ${getPaymentLabel(order.paymentMethod)}</span>`;

  const collectionBoxHtml = isCash
    ? `
      <div class="hero-dark-panel" style="margin: 0 0 14px 0;">
        ${renderStageProgress(3)}
        <div class="hero-amount-row">
          <span style="font-size: 13px; font-weight: 700; color: rgba(255,255,255,0.85);">المطلوب نقداً</span>
          <div class="cash-strip-amount">
            <span class="cash-strip-val">${formatNum(totalAmount)}</span>
            <span class="cash-strip-currency">ج.م</span>
          </div>
        </div>

        <label class="cash-check-label" for="cashCheckbox">
          <span style="font-size: 13px; font-weight: 700;">استلمت ${formatNum(totalAmount)} ج.م كاش</span>
          <input type="checkbox" id="cashCheckbox" style="display: none;">
          <div class="custom-checkbox">
            <span class="material-symbols-outlined">check</span>
          </div>
        </label>

        <button class="btn-primary btn-success-action has-arrow" id="completeDeliveryBtn" onclick="completeDelivery()" disabled>
          <span style="display: inline-flex; align-items: center; gap: 8px;">
            <span class="material-symbols-outlined">task_alt</span>
            <span>تأكيد التسليم</span>
          </span>
          <span class="btn-arrow-circle"><span class="material-symbols-outlined">chevron_left</span></span>
        </button>

        <button class="btn-ghost-danger" onclick="openFailedDeliveryModal()">
          <span>تعذّر التسليم</span>
        </button>
      </div>`
    : `
      <div class="hero-dark-panel" style="margin: 0 0 14px 0;">
        ${renderStageProgress(3)}
        <div class="hero-digital-pill">
          <span class="material-symbols-outlined text-[20px]">verified</span>
          <span>الفلوس اتحولت • ${getPaymentLabel(order.paymentMethod)} — ${formatNum(totalAmount)} ج.م</span>
        </div>

        <button class="btn-primary btn-success-action has-arrow" id="completeDeliveryBtn" onclick="completeDelivery()">
          <span style="display: inline-flex; align-items: center; gap: 8px;">
            <span class="material-symbols-outlined">task_alt</span>
            <span>تأكيد التسليم</span>
          </span>
          <span class="btn-arrow-circle"><span class="material-symbols-outlined">chevron_left</span></span>
        </button>

        <button class="btn-ghost-danger" onclick="openFailedDeliveryModal()">
          <span>تعذّر التسليم</span>
        </button>
      </div>`;

  container.innerHTML = `
    <div class="details-customer-card">
      <div class="customer-header-row">
        <div class="customer-name" style="font-size: 15px;">${order.customerName}</div>
        <a href="tel:${order.customerPhone}" class="call-btn call-btn-circle" aria-label="اتصال" title="اتصال">
          <span class="material-symbols-outlined text-[19px]">call</span>
        </a>
      </div>

      <div class="address-row">
        <span class="material-symbols-outlined text-[18px]" style="color: var(--primary); margin-top: 2px;">location_on</span>
        <div style="font-weight: 700;">${order.areaSubtitle}</div>
      </div>

      ${order.notes ? `
        <div class="note-box">
          <span class="material-symbols-outlined text-[16px]">notifications_active</span>
          <span>${order.notes}</span>
        </div>` : ''}
    </div>

    <div class="items-card">
      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px;">
        <span class="items-header" style="margin-bottom: 0;">أصناف الطلب</span>
        ${paymentBadgeHtml}
      </div>

      ${itemsHtml}

      <div style="margin-top: 14px; padding-top: 12px; border-top: 1px dashed var(--border);">
        <div style="display: flex; justify-content: space-between; font-size: 13px; color: var(--text-muted); margin-bottom: 6px;">
          <span>قيمة طعام المطعم:</span>
          <span style="font-weight: 700; color: var(--text-primary);">${formatNum(subtotal)} ج.م</span>
        </div>
        <div style="display: flex; justify-content: space-between; font-size: 13px; color: var(--text-muted); margin-bottom: 6px;">
          <span>أتعاب التوصيل المستحقة:</span>
          <span style="font-weight: 800; color: var(--success);">+${formatNum(order.deliveryFee)} ج.م</span>
        </div>
        <div style="display: flex; justify-content: space-between; font-size: 14px; font-weight: 800; color: var(--text-primary); padding-top: 6px; border-top: 1px solid var(--surface-muted);">
          <span>الإجمالي:</span>
          <span>${formatNum(totalAmount)} ج.م</span>
        </div>
      </div>
    </div>

    ${collectionBoxHtml}
  `;

  if (isCash) {
    const cashCheck = document.getElementById('cashCheckbox');
    const completeBtn = document.getElementById('completeDeliveryBtn');
    if (cashCheck && completeBtn) {
      cashCheck.addEventListener('change', () => {
        playChime('click');
        completeBtn.disabled = !cashCheck.checked;
      });
    }
  }
}

// ==========================================================================
// Delivery Completion & Failed Delivery
// ==========================================================================
function advanceToNextOrder() {
  const nextOrder = state.orders.find(o => o.status === 'pending');
  if (nextOrder) {
    nextOrder.status = 'active';
  }
}

function completeDelivery() {
  const order = getCurrentOrder();
  if (!order) return;

  const completeBtn = document.getElementById('completeDeliveryBtn');
  const cashCheckbox = document.getElementById('cashCheckbox');

  if (order.paymentMethod === 'cash' && (!cashCheckbox || !cashCheckbox.checked)) {
    showToast('يرجى تأكيد استلام المبلغ النقدي أولاً', 'error');
    playChime('click');
    return;
  }

  const { subtotal, totalAmount } = calcOrderTotals(order);

  if (completeBtn) {
    completeBtn.disabled = true;
    completeBtn.innerHTML = '<span class="material-symbols-outlined animate-spin">progress_activity</span> جاري الحفظ وتحديث السيستم...';
  }

  setTimeout(() => {
    playChime('success');

    if (order.paymentMethod === 'cash') {
      state.finances.cashInHand += totalAmount;
      state.finances.restaurantDue += subtotal;
      const tripNum = state.finances.nextTripSeq++;
      state.finances.unpaidTrips.push({
        id: `trip-${order.id}`,
        label: getTripOrdinalLabel(tripNum),
        remainingDue: subtotal
      });
    } else {
      state.finances.digitalAmount += totalAmount;
    }
    state.finances.riderFeesEarned += order.deliveryFee;

    order.status = 'completed';

    state.history.unshift({
      id: order.id,
      customer: order.customerName,
      location: order.areaTitle.split('—')[0].trim(),
      time: 'الآن',
      amount: totalAmount,
      method: getPaymentLabel(order.paymentMethod),
      status: 'delivered',
      fee: order.deliveryFee
    });

    advanceToNextOrder();
    updateUI();

    showToast(`تم تسليم طلب ${order.id} وإضافته لسجل الحسابات بنجاح`, 'success');
    navigateTo('home');
  }, 650);
}

function openFailedDeliveryModal() {
  playChime('click');
  const modal = document.getElementById('failedDeliveryModal');
  const notes = document.getElementById('failedDeliveryNotes');
  const noteGroup = document.getElementById('failedReasonNoteGroup');
  const chips = document.querySelectorAll('#failedReasonsGrid .quick-chip');
  chips.forEach((c, idx) => c.classList.toggle('active', idx === 0));
  if (notes) notes.value = '';
  if (noteGroup) noteGroup.style.display = 'none';
  if (modal) modal.classList.add('show');
}

function closeFailedDeliveryModal() {
  playChime('click');
  const modal = document.getElementById('failedDeliveryModal');
  if (modal) modal.classList.remove('show');
}

function submitFailedDelivery() {
  const order = getCurrentOrder();
  if (!order) return;

  const activeChip = document.querySelector('#failedReasonsGrid .quick-chip.active');
  const notesInput = document.getElementById('failedDeliveryNotes');
  const rawReason = activeChip ? activeChip.dataset.reason : 'العميل لا يرد على الهاتف';
  const notesText = notesInput ? notesInput.value.trim() : '';

  if (rawReason === 'other' && !notesText) {
    showToast('يرجى كتابة سبب عدم التسليم في الملاحظة', 'error');
    return;
  }

  const finalReason = rawReason === 'other'
    ? notesText
    : (notesText ? `${rawReason} (${notesText})` : rawReason);

  const btn = document.getElementById('confirmFailedDeliveryBtn');
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span class="material-symbols-outlined animate-spin">progress_activity</span> جاري التسجيل...';
  }

  setTimeout(() => {
    playChime('click');
    const { totalAmount } = calcOrderTotals(order);

    // No financial impact on cashInHand, restaurantDue, or riderFeesEarned
    order.status = 'failed';

    state.history.unshift({
      id: order.id,
      customer: order.customerName,
      location: order.areaTitle.split('—')[0].trim(),
      time: 'الآن',
      amount: totalAmount,
      method: 'لم يُسلَّم',
      status: 'failed',
      failReason: finalReason,
      fee: 0
    });

    advanceToNextOrder();
    updateUI();
    closeFailedDeliveryModal();

    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<span>تأكيد تعذّر التسليم</span>';
    }

    showToast(`تم تسجيل تعذّر تسليم طلب ${order.id} — يرجى إرجاع الطلب للفرع`, 'normal', 4000);
    navigateTo('home');
  }, 600);
}

// ==========================================================================
// FINANCES & PENDING APPROVAL SETTLEMENT LOGIC
// ==========================================================================
let selectedSettlementTripId = null;

function getTripOrdinalLabel(num) {
  const ordinals = [
    '',
    'الرحلة الأولى',
    'الرحلة الثانية',
    'الرحلة الثالثة',
    'الرحلة الرابعة',
    'الرحلة الخامسة',
    'الرحلة السادسة',
    'الرحلة السابعة',
    'الرحلة الثامنة',
    'الرحلة التاسعة',
    'الرحلة العاشرة'
  ];
  return ordinals[num] || `الرحلة ${formatNum(num)}`;
}

function getPendingTripIds() {
  return new Set(
    state.finances.settlementsHistory
      .filter(s => s.status === 'pending' && s.tripId)
      .map(s => s.tripId)
  );
}

function renderSettlementTripChips() {
  const container = document.getElementById('settlementTripChips');
  if (!container) return;

  const activeTrips = state.finances.unpaidTrips.filter(t => t.remainingDue > 0);
  if (activeTrips.length === 0) {
    container.innerHTML = '';
    container.style.display = 'none';
    selectedSettlementTripId = null;
    return;
  }

  container.style.display = 'grid';
  const pendingIds = getPendingTripIds();

  if (!selectedSettlementTripId || !activeTrips.some(t => t.id === selectedSettlementTripId)) {
    const firstAvailable = activeTrips.find(t => !pendingIds.has(t.id)) || activeTrips[0];
    selectedSettlementTripId = firstAvailable.id;
  }

  container.innerHTML = activeTrips.map(trip => {
    const isPending = pendingIds.has(trip.id);
    const isActive = !isPending && selectedSettlementTripId === trip.id;
    return `
      <button type="button"
        class="quick-chip ${isActive ? 'active' : ''}"
        ${isPending ? 'disabled style="opacity: 0.55; cursor: not-allowed;"' : ''}
        onclick="selectSettlementTrip('${trip.id}')">
        ${trip.label} • ${formatNum(trip.remainingDue)} ج.م${isPending ? ' ⏳' : ''}
      </button>`;
  }).join('');
}

function selectSettlementTrip(tripId) {
  const trip = state.finances.unpaidTrips.find(t => t.id === tripId && t.remainingDue > 0);
  if (!trip) return;
  if (getPendingTripIds().has(tripId)) return;

  playChime('click');
  selectedSettlementTripId = tripId;

  const input = document.getElementById('settlementAmountInput');
  if (input) input.value = trip.remainingDue;

  renderSettlementTripChips();
}

function deductFromUnpaidTrips(amount, targetTripId) {
  let remainingToDeduct = amount;

  if (targetTripId) {
    const targetTrip = state.finances.unpaidTrips.find(t => t.id === targetTripId && t.remainingDue > 0);
    if (targetTrip) {
      const deducted = Math.min(targetTrip.remainingDue, remainingToDeduct);
      targetTrip.remainingDue -= deducted;
      remainingToDeduct -= deducted;
    }
  }

  if (remainingToDeduct > 0) {
    for (const trip of state.finances.unpaidTrips) {
      if (remainingToDeduct <= 0) break;
      if (trip.remainingDue > 0) {
        const deducted = Math.min(trip.remainingDue, remainingToDeduct);
        trip.remainingDue -= deducted;
        remainingToDeduct -= deducted;
      }
    }
  }

  // Keep only trips that still have unpaid dues
  state.finances.unpaidTrips = state.finances.unpaidTrips.filter(t => t.remainingDue > 0);
}

function openSettlementModal() {
  playChime('click');
  const modal = document.getElementById('settlementModal');
  const input = document.getElementById('settlementAmountInput');
  const maxLabel = document.getElementById('maxRestaurantDueLabel');

  const due = state.finances.restaurantDue;
  if (maxLabel) {
    maxLabel.textContent = `${formatNum(due)} ج.م`;
  }

  const pendingIds = getPendingTripIds();
  const activeTrips = state.finances.unpaidTrips.filter(t => t.remainingDue > 0);
  const defaultTrip = activeTrips.find(t => !pendingIds.has(t.id)) || activeTrips[0];
  selectedSettlementTripId = defaultTrip ? defaultTrip.id : null;

  if (input) {
    input.value = defaultTrip ? defaultTrip.remainingDue : due;
  }

  renderSettlementTripChips();
  if (modal) modal.classList.add('show');
}

function closeSettlementModal() {
  playChime('click');
  const modal = document.getElementById('settlementModal');
  if (modal) modal.classList.remove('show');
}

function submitSettlement() {
  const input = document.getElementById('settlementAmountInput');
  const notesInput = document.getElementById('settlementNotesInput');
  const amount = parseFloat(input.value) || 0;

  if (amount <= 0) {
    showToast('يرجى تحديد مبلغ صحيح للتوريد', 'error');
    return;
  }

  if (amount > state.finances.restaurantDue) {
    showToast(`المبلغ أكبر من مستحقات المطعم: ${formatNum(state.finances.restaurantDue)} ج.م`, 'error');
    return;
  }

  if (amount > state.finances.cashInHand) {
    showToast(`المبلغ أكبر من الكاش المتوفر معك: ${formatNum(state.finances.cashInHand)} ج.م`, 'error');
    return;
  }

  const btn = document.getElementById('confirmSettlementBtn');
  btn.disabled = true;
  btn.innerHTML = '<span class="material-symbols-outlined animate-spin">progress_activity</span> جاري إرسال الطلب...';

  const targetTripId = selectedSettlementTripId;

  setTimeout(() => {
    playChime('click');
    const notesText = notesInput ? notesInput.value.trim() : '';
    const settlementId = `SET-${Math.floor(100 + Math.random() * 900)}`;

    // Do NOT deduct cashInHand or restaurantDue until confirmed by cashier/admin
    state.finances.settlementsHistory.unshift({
      id: settlementId,
      tripId: targetTripId,
      amount: amount,
      remainingInHand: state.finances.cashInHand,
      receiver: 'كاشير الفرع',
      status: 'pending',
      time: 'الآن',
      notes: notesText
    });

    updateUI();
    closeSettlementModal();

    btn.disabled = false;
    btn.innerHTML = '<span class="material-symbols-outlined">send</span><span>إرسال طلب التوريد</span>';

    showToast(`تم إرسال طلب توريد ${formatNum(amount)} ج.م — بانتظار تأكيد الكاشير`, 'normal', 3500);

    // Mock cashier/admin confirmation after 4 seconds so both states can be previewed
    setTimeout(() => {
      const target = state.finances.settlementsHistory.find(s => s.id === settlementId);
      if (target && target.status === 'pending') {
        target.status = 'confirmed';
        state.finances.cashInHand = Math.max(0, state.finances.cashInHand - target.amount);
        state.finances.restaurantDue = Math.max(0, state.finances.restaurantDue - target.amount);
        target.remainingInHand = state.finances.cashInHand;
        deductFromUnpaidTrips(target.amount, target.tripId);
        updateUI();
        renderSettlementTripChips();
        playChime('success');
        showToast(`تم تأكيد استلام ${formatNum(target.amount)} ج.م من الكاشير`, 'success');
      }
    }, 4000);
  }, 600);
}

// ==========================================================================
// AUTHENTICATION LOGIC (Login, Register, OTP, Pending Admin Approval)
// ==========================================================================
function renderPendingView() {
  const reg = state.auth.pendingRegistration || {
    fullName: state.auth.user.fullName,
    phone: state.auth.user.phone,
    vehicle: state.auth.user.vehicle,
    branch: state.captain.branchName
  };

  const nameEl = document.getElementById('pendingName');
  const phoneEl = document.getElementById('pendingPhone');
  const vehicleEl = document.getElementById('pendingVehicle');
  const branchEl = document.getElementById('pendingBranch');
  const headingEl = document.getElementById('pendingHeading');
  const subheadingEl = document.getElementById('pendingSubheading');
  const iconBox = document.getElementById('pendingStatusIconBox');
  const iconEl = document.getElementById('pendingStatusIcon');

  if (nameEl) nameEl.textContent = reg.fullName;
  if (phoneEl) phoneEl.textContent = reg.phone;
  if (vehicleEl) vehicleEl.textContent = reg.vehicle;
  if (branchEl) branchEl.textContent = reg.branch;

  if (state.auth.accountStatus === 'rejected') {
    if (headingEl) headingEl.textContent = 'تم رفض طلب الانضمام';
    if (subheadingEl) subheadingEl.textContent = 'يرجى التواصل مع إدارة الفرع لمراجعة بياناتك';
    if (iconBox) {
      iconBox.style.backgroundColor = 'var(--error-bg)';
      iconBox.style.color = 'var(--error)';
    }
    if (iconEl) iconEl.textContent = 'cancel';
  } else {
    if (headingEl) headingEl.textContent = 'حسابك قيد المراجعة';
    if (subheadingEl) subheadingEl.textContent = 'تم إرسال بياناتك بنجاح إلى إدارة المطعم لتفعيل الحساب';
    if (iconBox) {
      iconBox.style.backgroundColor = 'var(--price-gold-bg)';
      iconBox.style.color = 'var(--price-gold-text)';
    }
    if (iconEl) iconEl.textContent = 'hourglass_top';
  }
}

function checkAccountStatus() {
  if (connected) return connected.registration.status();
  playChime('click');
  const btn = document.getElementById('checkApprovalBtn');
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span class="material-symbols-outlined animate-spin">progress_activity</span> جاري التحقق...';
  }

  setTimeout(() => {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<span class="material-symbols-outlined">refresh</span><span>تحديث حالة الحساب</span>';
    }

    if (state.auth.accountStatus === 'active') {
      state.auth.isAuthenticated = true;
      playChime('success');
      showToast('تم تفعيل حسابك! أهلاً بك في الوردية', 'success');
      navigateTo('home');
    } else if (state.auth.accountStatus === 'rejected') {
      renderPendingView();
      showToast('الحساب مرفوض — يرجى التواصل مع إدارة الفرع', 'error');
    } else {
      showToast('الطلب ما زال قيد مراجعة الأدمن', 'normal');
    }
  }, 600);
}

function handleLogin() {
  if (connected) return connected.login();
  const usernameInput = document.getElementById('loginUsername');
  const passwordInput = document.getElementById('loginPassword');
  const branchInput = document.getElementById('loginBranchInput');
  const btn = document.getElementById('loginSubmitBtn');

  if (!usernameInput.value.trim() || !passwordInput.value.trim()) {
    showToast('يرجى إدخال رقم الهاتف وكلمة المرور', 'error');
    return;
  }

  btn.disabled = true;
  btn.innerHTML = '<span class="material-symbols-outlined animate-spin">progress_activity</span> جاري التحقق...';

  setTimeout(() => {
    btn.disabled = false;
    btn.innerHTML = '<span class="material-symbols-outlined">login</span><span>تسجيل الدخول للوردية</span>';

    if (state.auth.accountStatus !== 'active') {
      renderPendingView();
      navigateTo('pending');
      showToast(state.auth.accountStatus === 'rejected' ? 'الحساب غير مفعّل' : 'حسابك ما زال قيد مراجعة الأدمن', 'normal');
      return;
    }

    playChime('success');
    state.auth.isAuthenticated = true;
    state.auth.user.username = usernameInput.value.trim();
    if (branchInput && branchInput.value) {
      state.captain.branchName = branchInput.value;
      const profileBranchEl = document.querySelector('.profile-branch');
      if (profileBranchEl) {
        profileBranchEl.textContent = `${branchInput.value} • وردية نشطة`;
      }
    }
    showToast('تم تسجيل الدخول بنجاح! وردية موفقة', 'success');
    navigateTo('home');
  }, 650);
}

function handleRegister() {
  if (connected) return connected.registration.start();
  const nameInput = document.getElementById('regFullName');
  const phoneInput = document.getElementById('regPhone');
  const vehicleSelect = document.getElementById('regVehicle');
  const branchInput = document.getElementById('regBranchInput');
  const btn = document.getElementById('registerSubmitBtn');

  if (!nameInput.value.trim() || !phoneInput.value.trim()) {
    showToast('يرجى ملء جميع الحقول المطلوبة', 'error');
    return;
  }

  btn.disabled = true;
  btn.innerHTML = '<span class="material-symbols-outlined animate-spin">progress_activity</span> جاري إرسال الطلب...';

  setTimeout(() => {
    playChime('click');
    const regData = {
      fullName: nameInput.value.trim(),
      phone: phoneInput.value.trim(),
      vehicle: vehicleSelect ? vehicleSelect.value : 'دراجة نارية',
      branch: branchInput ? branchInput.value : state.captain.branchName
    };
    state.auth.pendingRegistration = regData;
    state.auth.user.fullName = regData.fullName;
    state.auth.user.phone = regData.phone;
    state.auth.user.vehicle = regData.vehicle;
    state.captain.branchName = regData.branch;

    btn.disabled = false;
    btn.innerHTML = '<span class="material-symbols-outlined">how_to_reg</span><span>إنشاء الحساب ومتابعة التحقق</span>';

    const targetPhoneLabel = document.getElementById('otpTargetPhone');
    if (targetPhoneLabel) targetPhoneLabel.textContent = regData.phone;

    showToast('تم إرسال كود التحقق السداسي عبر WhatsApp / SMS', 'normal');
    navigateTo('otp');
    startOtpCountdown();
  }, 600);
}

function handleOtpVerify() {
  if (connected) return connected.registration.verify();
  const inputs = document.querySelectorAll('.otp-box');
  const code = Array.from(inputs).map(i => i.value).join('');
  const btn = document.getElementById('verifyOtpBtn');

  if (code.length < 6) {
    showToast('يرجى إدخال كود التحقق السداسي كاملاً', 'error');
    return;
  }

  btn.disabled = true;
  btn.innerHTML = '<span class="material-symbols-outlined animate-spin">progress_activity</span> جاري تأكيد الرمز...';

  setTimeout(() => {
    playChime('success');
    state.auth.isAuthenticated = false;
    state.auth.accountStatus = 'pending';

    btn.disabled = false;
    btn.innerHTML = '<span class="material-symbols-outlined">verified</span><span>تأكيد الرمز وإرسال الطلب للأدمن</span>';

    renderPendingView();
    showToast('تم تأكيد الموبايل وإرسال طلبك لمراجعة الأدمن', 'success');
    navigateTo('pending');
  }, 650);
}

let otpTimerInterval = null;
function startOtpCountdown() {
  let timeLeft = 45;
  const timerLabel = document.getElementById('otpCountdownLabel');
  const resendBtn = document.getElementById('otpResendBtn');

  if (resendBtn) resendBtn.style.display = 'none';
  if (otpTimerInterval) clearInterval(otpTimerInterval);

  otpTimerInterval = setInterval(() => {
    timeLeft--;
    if (timerLabel) {
      const sec = timeLeft < 10 ? '0' + timeLeft : timeLeft;
      timerLabel.textContent = `00:${sec}`;
    }
    if (timeLeft <= 0) {
      clearInterval(otpTimerInterval);
      if (resendBtn) resendBtn.style.display = 'inline-flex';
    }
  }, 1000);
}

function resendOtp() {
  playChime('click');
  showToast('تمت إعادة إرسال كود التحقق إلى هاتفك المسجل', 'normal');
  startOtpCountdown();
  document.querySelectorAll('.otp-box').forEach(box => box.value = '');
  const first = document.querySelector('.otp-box');
  if (first) first.focus();
}

function logout() {
  if (connected) return connected.logout();
  playChime('click');
  state.auth.isAuthenticated = false;
  showToast('تم تسجيل الخروج بنجاح', 'normal');
  navigateTo('auth');
}

function initOtpInputs() {
  const boxes = document.querySelectorAll('.otp-box');
  boxes.forEach((box, index) => {
    box.addEventListener('input', (e) => {
      const val = e.target.value.replace(/[^0-9]/g, '');
      e.target.value = val ? val[0] : '';
      if (val && index < boxes.length - 1) {
        boxes[index + 1].focus();
      }
    });

    box.addEventListener('keydown', (e) => {
      if (e.key === 'Backspace' && !e.target.value && index > 0) {
        boxes[index - 1].focus();
      }
    });

    box.addEventListener('paste', (e) => {
      e.preventDefault();
      const paste = (e.clipboardData || window.clipboardData).getData('text').replace(/[^0-9]/g, '');
      if (paste) {
        paste.slice(0, 6).split('').forEach((char, i) => {
          if (boxes[i]) boxes[i].value = char;
        });
        const targetIndex = Math.min(paste.length, boxes.length - 1);
        boxes[targetIndex].focus();
      }
    });
  });
}

// ==========================================================================
// Update Dynamic UI Fields
// ==========================================================================
function updateUI() {
  renderHomeOrderCard();
  renderTripStops();
  renderOrderDetails();

  const deliveredCount = state.history.filter(h => h.status !== 'failed').length;
  const statOrders = document.getElementById('statCompletedOrders');
  const statCash = document.getElementById('statCashCustody');
  if (statOrders) statOrders.textContent = `${formatNum(deliveredCount)} طلبات`;
  if (statCash) statCash.textContent = `${formatNum(state.finances.cashInHand)} ج.م`;

  const historyCountTag = document.getElementById('historyCountTag');
  if (historyCountTag) historyCountTag.textContent = `${formatNum(state.history.length)} طلبات اليوم`;

  const finCashInHand = document.getElementById('finCashInHand');
  const finRestaurantDue = document.getElementById('finRestaurantDue');
  const finRiderFees = document.getElementById('finRiderFees');
  const finDigitalAmount = document.getElementById('finDigitalAmount');
  const profileCustodyCash = document.getElementById('profileCustodyCash');

  if (finCashInHand) finCashInHand.textContent = `${formatNum(state.finances.cashInHand)} ج.م`;
  if (finRestaurantDue) finRestaurantDue.textContent = `${formatNum(state.finances.restaurantDue)} ج.م`;
  if (finRiderFees) finRiderFees.textContent = `${formatNum(state.finances.riderFeesEarned)} ج.م`;
  if (finDigitalAmount) finDigitalAmount.textContent = `${formatNum(state.finances.digitalAmount)} ج.م`;
  if (profileCustodyCash) profileCustodyCash.textContent = `${formatNum(state.finances.cashInHand)} ج.م`;

  const pendingTotal = state.finances.settlementsHistory
    .filter(s => s.status === 'pending')
    .reduce((sum, s) => sum + s.amount, 0);
  const finPendingRow = document.getElementById('finPendingRow');
  const finPendingAmount = document.getElementById('finPendingAmount');
  if (finPendingRow && finPendingAmount) {
    finPendingRow.style.display = pendingTotal > 0 ? 'flex' : 'none';
    finPendingAmount.textContent = `${formatNum(pendingTotal)} ج.م`;
  }

  const ledgerContainer = document.getElementById('settlementsLedgerList');
  if (ledgerContainer) {
    if (state.finances.settlementsHistory.length === 0) {
      ledgerContainer.innerHTML = '<div style="text-align: center; color: var(--text-muted); font-size: 12px; padding: 12px;">لا توجد عمليات توريد سابقة اليوم</div>';
    } else {
      ledgerContainer.innerHTML = state.finances.settlementsHistory.map(item => {
        const statusLabel = item.status === 'confirmed'
          ? '✓ تم التأكيد'
          : (item.status === 'rejected' ? '✕ مرفوض' : '⏳ قيد التأكيد');
        const statusClass = item.status === 'confirmed' ? 'confirmed' : (item.status === 'rejected' ? 'rejected' : 'pending');

        return `
          <div class="ledger-item">
            <div class="ledger-row">
              <span class="ledger-item-title">${item.receiver} <span class="ledger-item-time">• ${item.time}</span></span>
              <span class="ledger-item-amount">- ${formatNum(item.amount)} ج.م</span>
            </div>
            <div class="ledger-row">
              <span class="status-badge ${statusClass}">${statusLabel}</span>
              <span class="ledger-item-rem">المتبقي: ${formatNum(item.remainingInHand)} ج.م</span>
            </div>
            ${item.notes ? `<div class="ledger-item-time">${item.notes}</div>` : ''}
          </div>`;
      }).join('');
    }
  }

  const currentFilter = document.getElementById('historyFilterInput')?.value || 'all';
  renderHistoryList(currentFilter);
}

function renderHistoryList(filterType = 'all') {
  const historyContainer = document.getElementById('historyItemsList');
  if (!historyContainer) return;

  let items = state.history;
  if (filterType === 'cash') {
    items = items.filter(i => i.status !== 'failed' && i.method === 'نقدي');
  } else if (filterType === 'digital') {
    items = items.filter(i => i.status !== 'failed' && i.method !== 'نقدي');
  } else if (filterType === 'failed') {
    items = items.filter(i => i.status === 'failed');
  }

  if (items.length === 0) {
    historyContainer.innerHTML = '<div style="text-align: center; color: var(--text-muted); font-size: 13px; padding: 24px;">لا توجد طلبات في هذا التصنيف اليوم</div>';
    return;
  }

  historyContainer.innerHTML = items.map(item => {
    const isFailed = item.status === 'failed';
    const metaText = `${item.location} • ${item.time}`;

    return `
      <div class="history-item ${isFailed ? 'failed' : ''}">
        <div class="ledger-row">
          <span class="history-order-num">طلب ${item.id} — ${item.customer}</span>
          <span class="history-amount ${isFailed ? 'failed' : ''}">${isFailed ? 'لم يُسلَّم' : `${formatNum(item.amount)} ج.م`}</span>
        </div>
        <div class="ledger-row">
          <span class="history-meta">${metaText}</span>
          <span style="font-size: 12px; color: var(--text-muted); font-weight: 600; white-space: nowrap;">${item.method}</span>
        </div>
        ${isFailed && item.failReason ? `<div class="history-meta" style="color: var(--error);">${item.failReason}</div>` : ''}
      </div>`;
  }).join('');
}

function filterHistoryOrders(filterType) {
  if (connected) return connected.filterHistory();
  renderHistoryList(filterType);
}

// ==========================================================================
// APP CUSTOM DROPDOWN INTERACTIVE SYSTEM
// ==========================================================================
function toggleCustomDropdown(dropdownId) {
  const target = document.getElementById(dropdownId);
  if (!target) return;
  const wasOpen = target.classList.contains('open');

  document.querySelectorAll('.app-custom-dropdown.open').forEach(dd => {
    dd.classList.remove('open');
  });

  if (!wasOpen) {
    target.classList.add('open');
    playChime('click');
  }
}

function selectDropdownOption(dropdownId, value, icon, text) {
  const container = document.getElementById(dropdownId);
  if (!container) return;

  const hiddenInput = container.querySelector('input[type="hidden"]');
  const labelEl = container.querySelector('.dropdown-selected-label');
  const iconEl = container.querySelector('.dropdown-item-icon');

  if (hiddenInput) {
    hiddenInput.value = value;
    hiddenInput.dispatchEvent(new Event('change', { bubbles: true }));
  }
  if (labelEl) labelEl.textContent = text || value;
  if (iconEl && icon) iconEl.textContent = icon;

  container.querySelectorAll('.dropdown-option-item').forEach(item => {
    const isThis = item.getAttribute('data-value') === value;
    item.classList.toggle('selected', isThis);
  });

  container.classList.remove('open');
  playChime('click');
}

// Initial Boot
document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('.nav-item').forEach(button => {
    button.addEventListener('click', () => {
      const view = button.dataset.view;
      if (view) navigateTo(view);
    });
  });

  const breakBtn = document.getElementById('breakToggleBtn');
  if (breakBtn) breakBtn.addEventListener('click', toggleBreak);

  const arrivedBtn = document.getElementById('arrivedAtCustomerBtn');
  if (arrivedBtn) {
    arrivedBtn.addEventListener('click', () => {
      playChime('click');
      navigateTo('details');
    });
  }

  document.querySelectorAll('#failedReasonsGrid .quick-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      playChime('click');
      document.querySelectorAll('#failedReasonsGrid .quick-chip').forEach(c => c.classList.remove('active'));
      chip.classList.add('active');

      const noteGroup = document.getElementById('failedReasonNoteGroup');
      const notesInput = document.getElementById('failedDeliveryNotes');
      const isOther = chip.dataset.reason === 'other';
      if (noteGroup) noteGroup.style.display = isOther ? 'block' : 'none';
      if (isOther && notesInput) notesInput.focus();
    });
  });

  initOtpInputs();
  initTheme();
  if (connected) connected.boot();
  else updateUI();

  document.addEventListener('click', (e) => {
    if (!e.target.closest('.app-custom-dropdown')) {
      document.querySelectorAll('.app-custom-dropdown.open').forEach(dd => {
        dd.classList.remove('open');
      });
    }
  });

  triggerAppSplash();
});

function togglePasswordVisibility(inputId, btn) {
  const input = document.getElementById(inputId);
  if (!input) return;
  const showing = input.type === 'text';
  input.type = showing ? 'password' : 'text';
  const icon = btn ? btn.querySelector('.material-symbols-outlined') : null;
  if (icon) icon.textContent = showing ? 'visibility' : 'visibility_off';
}

// Expose globals for onclick handlers
window.navigateTo = navigateTo;
window.toggleBreak = toggleBreak;
window.showToast = showToast;
window.simulateLoading = simulateLoading;
window.triggerAppSplash = triggerAppSplash;
window.setAppTheme = setAppTheme;
window.toggleTheme = toggleTheme;
window.applyTheme = applyTheme;
window.completeDelivery = completeDelivery;
window.openFailedDeliveryModal = openFailedDeliveryModal;
window.closeFailedDeliveryModal = closeFailedDeliveryModal;
window.submitFailedDelivery = submitFailedDelivery;
window.openSettlementModal = openSettlementModal;
window.closeSettlementModal = closeSettlementModal;
window.selectSettlementTrip = selectSettlementTrip;
window.submitSettlement = submitSettlement;
window.handleLogin = handleLogin;
window.handleRegister = handleRegister;
window.handleOtpVerify = handleOtpVerify;
window.checkAccountStatus = checkAccountStatus;
window.resendOtp = resendOtp;
window.logout = logout;
window.toggleCustomDropdown = toggleCustomDropdown;
window.selectDropdownOption = selectDropdownOption;
window.filterHistoryOrders = filterHistoryOrders;
window.recenterDeliveryMap = recenterDeliveryMap;
window.togglePasswordVisibility = togglePasswordVisibility;
