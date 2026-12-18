import L from 'leaflet';

const el = id => document.getElementById(id);

function coordinates(value) {
  const match = String(value || '').trim().match(/^([+-]?\d+(?:\.\d+)?)[,،]\s*([+-]?\d+(?:\.\d+)?)$/);
  if (!match) return null;
  const lat = Number(match[1]);
  const lng = Number(match[2]);
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? [lat, lng] : null;
}

function googleMapsLink(address, destination) {
  if (!destination && !address) return '';
  if (!destination) {
    try {
      const link = new URL(address);
      if (link.protocol === 'https:' && !link.username && !link.password &&
          ['maps.app.goo.gl', 'www.google.com', 'maps.google.com'].includes(link.hostname)) return link.href;
    } catch {
      // A street address can be passed directly to Maps Directions.
    }
  }
  const parameters = new URLSearchParams({ api: '1', destination: destination?.join(',') || address,
    travelmode: 'driving', dir_action: 'navigate' });
  return `https://www.google.com/maps/dir/?${parameters}`;
}

export function connectNavigation({ saveDestination, notify }) {
  let map;
  let order;
  let watchId = null;
  let watchVersion = 0;
  let captainMarker;
  let accuracyCircle;
  let destinationMarker;
  let position;
  let follow = true;

  function destinationFor(trip) {
    const pin = trip.destination;
    return pin ? [pin.latitude, pin.longitude] : coordinates(trip.customer_address);
  }

  function renderDestination() {
    const destination = destinationFor(order);
    const address = order.customer_address?.trim();
    destinationMarker?.remove();
    destinationMarker = destination ? L.circleMarker(destination, {
      radius: 8, color: '#ffffff', weight: 2, fillColor: '#d62327', fillOpacity: 1,
    }).bindTooltip('موقع العميل').addTo(map) : null;
    const href = googleMapsLink(address, destination);
    const link = el('openGoogleMapsLink');
    if (href) link.href = href;
    else link.removeAttribute('href');
    link.style.display = href ? '' : 'none';
    el('mapEtaSub').textContent = address && !address.startsWith('https://') ? address :
      destination ? 'نقطة التسليم محفوظة' : address ? 'رابط موقع العميل' : 'أضف نقطة التسليم لو مفيش عنوان';
    el('connectedDestination').value = destination?.join(', ') || '';
  }

  function frame() {
    const destination = destinationFor(order);
    if (position && destination) {
      map.fitBounds(L.latLngBounds(position, destination), { padding: [36, 36], maxZoom: 16 });
    } else if (position || destination) {
      map.setView(position || destination, 16);
    }
  }

  function stopWatch() {
    ++watchVersion;
    if (watchId !== null) navigator.geolocation.clearWatch(watchId);
    watchId = null;
  }

  function startWatch() {
    if (!order || watchId !== null || document.hidden) return;
    const title = el('mapEtaMain');
    if (!window.isSecureContext || !navigator.geolocation) {
      title.textContent = 'GPS يحتاج متصفح بيدعم الموقع واتصال HTTPS';
      return;
    }
    title.textContent = 'جاري تحديد موقعك…';
    const version = ++watchVersion;
    watchId = navigator.geolocation.watchPosition(({ coords }) => {
      if (!map || version !== watchVersion) return;
      const firstFix = !position;
      position = [coords.latitude, coords.longitude];
      if (!captainMarker) {
        captainMarker = L.circleMarker(position, { radius: 8, fillColor: '#2563eb', color: '#fff', weight: 2, fillOpacity: 1 })
          .bindTooltip('موقعك الحالي').addTo(map);
        accuracyCircle = L.circle(position, { stroke: false, fillColor: '#2563eb', fillOpacity: .12 }).addTo(map);
      }
      captainMarker.setLatLng(position);
      accuracyCircle.setLatLng(position).setRadius(coords.accuracy);
      if (title.textContent !== 'موقعك الحالي على الخريطة') title.textContent = 'موقعك الحالي على الخريطة';
      if (follow && firstFix) frame();
      else if (follow) map.panTo(position, { animate: false });
    }, error => {
      if (version !== watchVersion) return;
      title.textContent = error.code === 1 ? 'اسمح للتطبيق باستخدام موقعك ثم اضغط زر الموقع' : 'لسه مش قادرين نحدد موقعك';
      if (error.code === 1) stopWatch();
    }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 12000 });
  }

  function close() {
    stopWatch();
    map?.remove();
    map = order = captainMarker = accuracyCircle = destinationMarker = position = null;
  }

  function open(trip) {
    close();
    order = trip;
    follow = true;
    el('tripStopTag').textContent = `طلب ${trip.order_number || trip.order_id}`;
    el('mapEtaMain').setAttribute('role', 'status');
    const dark = document.documentElement.getAttribute('data-theme') === 'dark';
    const tiles = dark ? 'dark_all' : 'rastertiles/voyager';
    const cartoKey = import.meta.env.VITE_CARTO_BASEMAP_KEY;
    const tileUrl = cartoKey ? `https://basemaps.cartocdn.com/${tiles}/{z}/{x}/{y}{r}.png?key=${encodeURIComponent(cartoKey)}` :
      'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
    const osmCredit = '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
    map = L.map(el('deliveryMap'), { zoomControl: false }).setView([26.8, 30.8], 6);
    L.tileLayer(tileUrl, {
      maxZoom: 19, attribution: cartoKey ? `${osmCredit} © <a href="https://carto.com/attributions">CARTO</a>` : osmCredit,
    }).addTo(map);
    map.on('dragstart', () => { follow = false; });
    renderDestination();
    frame();
    const activeMap = map;
    requestAnimationFrame(() => { if (map === activeMap) map.invalidateSize(); });
    startWatch();
  }

  function boot() {
    el('connectedMapRecenter').addEventListener('click', () => {
      if (!map) return;
      follow = true;
      frame();
      startWatch();
    });
    el('connectedDestinationForm').addEventListener('submit', async event => {
      event.preventDefault();
      if (!order) return;
      const destination = coordinates(el('connectedDestination').value);
      if (!destination) {
        notify('اكتب خط العرض وخط الطول مفصولين بفاصلة', 'error');
        return;
      }
      const trip = order;
      const button = event.submitter;
      if (button) button.disabled = true;
      try {
        const saved = await saveDestination(trip, destination);
        if (!saved || order !== trip) return;
        trip.destination = saved;
        renderDestination();
        frame();
        notify('اتحفظت نقطة التسليم', 'success');
      } finally {
        if (button) button.disabled = false;
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) stopWatch();
      else startWatch();
    });
  }

  return { boot, open, close };
}
