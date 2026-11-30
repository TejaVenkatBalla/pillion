import { PLACES, BLR_CENTER, FUEL_SHARE_PER_KM, roadKm, fuelShare, bikeTaxiEstimate, nearestPlace, inBangalore } from './geo.js';

/* global L */

// ================================================================ helpers

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const initial = (n) => esc((n || '?').trim().charAt(0).toUpperCase());

const isStandalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

// Login token + small preferences. (To test two people at once, use a second browser or a private window.)
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* storage unavailable */ } },
};

const GENDER = { M: '♂', F: '♀', O: '⚧' };
const MODE = {
  money: { icon: '💰', label: 'Fuel money', desc: `Passengers chip in a fuel share (₹${FUEL_SHARE_PER_KM}/km).` },
  company: { icon: '🤝', label: 'Company', desc: 'Rides are free. You just want someone to talk to on the way.' },
  both: { icon: '✨', label: 'Both', desc: 'Passengers chip in a fuel share, and you’re up for a chat.' },
};
const asPlace = (p) => ({ lat: p.lat, lng: p.lng, label: p.name });

const roleParam = new URLSearchParams(location.search).get('role'); // from home-screen shortcuts

const S = {
  token: store.get('pillion.token'),
  config: { otpDemo: false, demoBots: false, canToggleBots: false },
  role: ['ride', 'roam'].includes(roleParam) ? roleParam : store.get('pillion.role') || 'ride',
  state: null,
  skew: 0,
  viewKey: null,
  picking: null,
  es: null,
  quote: null,
  ride: { pickup: null, drop: null, flexMin: 20, genderPref: 'any' },
  roam: { center: asPlace(PLACES[0]), radiusKm: 5, minutes: 60, mode: 'both', maxDetourKm: 3, genderPref: 'any', spareHelmet: false, bike: null, plate: null },
  rating: { stars: 0, tags: new Set() },
};

const serverNow = () => Date.now() + S.skew;
function fmtLeft(ms) {
  if (!Number.isFinite(ms)) return '∞';
  const s = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(s / 60);
  if (m >= 60) return `${Math.floor(m / 60)}h ${m % 60}m`;
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

const sheetEl = $('#sheet');
const bind = (name, html) => { const el = sheetEl.querySelector(`[data-b="${name}"]`); if (el) el.innerHTML = html; return el; };

// ================================================================ toast & modal

let toastTimer;
function toast(msg, kind = '') {
  const el = $('#toast');
  el.textContent = msg;
  el.className = `toast show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = 'toast'; }, 3800);
}

function openModal(html, mount) {
  const modal = $('#modal');
  // Fresh element each time so listeners from earlier modals don't pile up.
  const card = $('#modalCard').cloneNode(false);
  $('#modalCard').replaceWith(card);
  card.innerHTML = html;
  modal.hidden = false;
  mount?.(card);
}
function closeModal() { $('#modal').hidden = true; $('#modalCard').innerHTML = ''; }
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });

// ================================================================ server comms

async function api(path, data = {}) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(S.token ? { authorization: `Bearer ${S.token}` } : {}) },
    body: JSON.stringify(data),
  });
  const out = await res.json().catch(() => ({}));
  if (res.status === 401 && S.token) signOutLocally('Please sign in again.');
  if (!res.ok) throw new Error(out.error || 'Something went wrong.');
  return out;
}

async function act(fn) {
  try { await fn(); } catch (e) { toast(e.message, 'error'); }
}

function connect() {
  S.es?.close();
  const es = new EventSource(`/api/events?token=${encodeURIComponent(S.token)}`);
  S.es = es;
  es.addEventListener('state', (e) => {
    S.state = JSON.parse(e.data);
    S.skew = S.state.time - Date.now();
    render();
  });
  es.addEventListener('toast', (e) => toast(JSON.parse(e.data).msg));
  // Our login is no longer valid (signed out elsewhere, or account deleted).
  es.addEventListener('unknown', () => { es.close(); signOutLocally('Please sign in again.'); });
}

function signOutLocally(msg) {
  S.es?.close();
  S.es = null;
  S.token = null;
  S.state = null;
  S.viewKey = null;
  store.del('pillion.token');
  showOnboardStep('phone');
  render();
  if (msg) toast(msg);
}

// ================================================================ map

const map = L.map('map', { zoomControl: false }).setView([BLR_CENTER.lat, BLR_CENTER.lng], 13);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
}).addTo(map);

const layers = new Map();
const icon = (cls, html = '') => L.divIcon({ className: 'mk', html: `<div class="${cls}">${html}</div>`, iconSize: [0, 0] });

function drawMap() {
  const want = new Set();
  const put = (key, make, update) => {
    want.add(key);
    const l = layers.get(key);
    if (l) update(l); else layers.set(key, make().addTo(map));
  };
  const marker = (key, p, cls, html) => p && put(key,
    () => L.marker([p.lat, p.lng], { icon: icon(cls, html), interactive: false, keyboard: false }),
    (l) => l.setLatLng([p.lat, p.lng]));
  const circle = (key, p, km) => p && put(key,
    () => L.circle([p.lat, p.lng], { radius: km * 1000, className: 'roam-circle', interactive: false }),
    (l) => { l.setLatLng([p.lat, p.lng]); l.setRadius(km * 1000); });
  const line = (key, a, b) => a && b && put(key,
    () => L.polyline([[a.lat, a.lng], [b.lat, b.lng]], { className: 'route-line', interactive: false }),
    (l) => l.setLatLngs([[a.lat, a.lng], [b.lat, b.lng]]));

  const st = S.state;
  const v = S.viewKey || '';
  if (st && ['request', 'searching', 'golive', 'live'].includes(v)) {
    for (const r of st.roamers) marker(`r:${r.id}`, r, 'bike', '🏍️');
  }
  if (v === 'request') {
    marker('pickup', S.ride.pickup, 'pin pick');
    marker('drop', S.ride.drop, 'pin drop');
    line('route', S.ride.pickup, S.ride.drop);
  }
  if (v === 'searching' && st.request) {
    marker('pickup', st.request.pickup, 'pin pick');
    marker('drop', st.request.drop, 'pin drop');
    line('route', st.request.pickup, st.request.drop);
  }
  if (v === 'golive') {
    circle('area', S.roam.center, S.roam.radiusKm);
    marker('center', S.roam.center, 'pin area');
  }
  if (v === 'live' && st.session) {
    circle('area', st.session.center, st.session.radiusKm);
    for (const o of st.offers) marker(`o:${o.id}`, o.pickup, 'dot-pick');
    marker('me', st.session.pos, 'bike me', '🏍️');
  }
  if (v.startsWith('ride:') && st.ride) {
    const r = st.ride;
    marker('pickup', r.pickup, 'pin pick');
    marker('drop', r.drop, 'pin drop');
    line('route', r.pickup, r.drop);
    marker(r.role === 'roamer' ? 'me' : 'rider', r.roamerPos, r.role === 'roamer' ? 'bike me' : 'bike', '🏍️');
  }
  for (const [k, l] of layers) if (!want.has(k)) { map.removeLayer(l); layers.delete(k); }
}

const pad = () => ({ paddingTopLeft: [30, 90], paddingBottomRight: [30, sheetEl.offsetHeight + 30], maxZoom: 16 });

function fitCircle(c, km) {
  if (c) map.fitBounds(L.latLng(c.lat, c.lng).toBounds(km * 2000), pad());
}

function fitView() {
  const st = S.state;
  const v = S.viewKey || '';
  let pts = [];
  if (v === 'request') pts = [S.ride.pickup, S.ride.drop];
  else if (v === 'searching') pts = [st.request?.pickup, st.request?.drop];
  else if (v === 'golive') return fitCircle(S.roam.center, S.roam.radiusKm);
  else if (v === 'live') return fitCircle(st.session?.center, st.session?.radiusKm);
  else if (v.startsWith('ride:')) pts = [st.ride?.pickup, st.ride?.drop, st.ride?.roamerPos];
  pts = pts.filter(Boolean);
  if (!pts.length) return;
  if (pts.length === 1) {
    map.setView([pts[0].lat, pts[0].lng], 15);
    map.panBy([0, sheetEl.offsetHeight / 2]);
    return;
  }
  map.fitBounds(L.latLngBounds(pts.map((p) => [p.lat, p.lng])), pad());
}

map.on('move', () => {
  if (!S.picking) return;
  const c = map.getCenter();
  bind('pinlabel', `Near ${esc(nearestPlace({ lat: c.lat, lng: c.lng }).name)}`);
});

// ================================================================ shared bits of UI

const chips = (scope, field, options) => `<div class="chips">${options.map(([val, label]) =>
  `<button class="chip ${S[scope][field] === val ? 'on' : ''}" data-chip="${field}" data-scope="${scope}" data-val="${esc(val)}">${label}</button>`).join('')}</div>`;

const routeBlock = (a, b, meta = '') => `<div class="route">
  <div class="stop"><span class="dot green"></span>${esc(a.label)}</div>
  <div class="stop"><span class="dot red"></span>${esc(b.label)}</div>
  ${meta ? `<div class="small muted">${meta}</div>` : ''}</div>`;

const ratingTag = (u) => (u.rating ? `<span class="rating">★ ${u.rating}</span>` : '<span class="pill">New</span>')
  + (u.isBot ? ' <span class="pill" title="Simulated user for testing">🤖 Demo</span>' : '');

const personCard = (u, extra) => `<div class="person">
  <div class="avatar">${initial(u.name)}</div>
  <div class="grow"><div><b>${esc(u.name)}</b> <span class="muted">${GENDER[u.gender] || ''}</span> ${ratingTag(u)}</div>
  <div class="small muted">${extra}</div></div></div>`;

const vibeText = (u) => (u.vibe === 'quiet' ? '🎧 Prefers quiet rides' : '💬 Likes to chat');

const pinBox = (otp, name) => `<div class="pin-box">
  <div class="small muted">Your ride PIN. Tell ${esc(name)} at pickup.</div>
  <div class="pin-digits">${otp.split('').map((d) => `<span>${d}</span>`).join('')}</div></div>`;

const safetyRow = `<div class="row">
  <button class="btn ghost sm grow" data-act="share">🔗 Share live trip</button>
  <button class="btn danger sm grow" data-act="sos">🆘 SOS</button></div>`;

function ratingBlock(r) {
  const tags = r.role === 'passenger'
    ? ['Safe riding', 'Friendly', 'Great chat', 'On time']
    : ['Friendly', 'On time', 'Great chat', 'Respectful'];
  return `<div class="rate">
    <div class="small muted">How was your ride with ${esc(r.other.name)}?</div>
    <div class="stars">${[1, 2, 3, 4, 5].map((n) => `<button class="star" data-star="${n}" aria-label="${n} stars">★</button>`).join('')}</div>
    <div class="chips">${tags.map((t) => `<button class="chip" data-tag="${esc(t)}">${esc(t)}</button>`).join('')}</div>
    <button class="btn primary block" data-act="rate">Submit &amp; done</button>
    <button class="btn link block" data-act="skipRate">Skip</button></div>`;
}

const demoNote = '<p class="note">Prototype: bike movement is simulated at about 10× real speed.</p>';

// ================================================================ views

const VIEWS = {
  loading: {
    html: () => `<div class="empty"><div class="radar"></div><p class="muted">Connecting…</p>
      <p class="small muted">If nobody has used Pillion for a while, the free server takes up to a minute to wake up.</p></div>`,
  },

  picking: {
    html: () => {
      const label = { pickup: 'pickup', drop: 'drop', center: 'roam area' }[S.picking.field];
      return `<h2>Move the map to set your ${label}</h2>
        <p class="sub" data-b="pinlabel"></p>
        <div class="row"><button class="btn ghost grow" data-act="pinCancel">Cancel</button>
        <button class="btn primary grow" data-act="pinConfirm">Set ${label}</button></div>`;
    },
    update: () => {
      const c = map.getCenter();
      bind('pinlabel', `Near ${esc(nearestPlace({ lat: c.lat, lng: c.lng }).name)}`);
    },
  },

  // ---------------- passenger: build a request
  request: {
    html: () => `<h2>Where to?</h2>
      <p class="sub">Hop on with someone already riding your way.</p>
      <div class="loc-group">
        <button class="loc" data-pick="pickup" data-scope="ride"><span class="dot green"></span><span data-b="pickup"></span><span class="chev">›</span></button>
        <button class="loc" data-pick="drop" data-scope="ride"><span class="dot red"></span><span data-b="drop"></span><span class="chev">›</span></button>
      </div>
      <div class="lbl">I can wait up to</div>
      ${chips('ride', 'flexMin', [[10, '10 min'], [20, '20 min'], [30, '30 min']])}
      <div class="lbl">Ride with</div>
      ${chips('ride', 'genderPref', [['any', 'Anyone'], ['same', 'Same gender only']])}
      <div class="quote" data-b="quote"></div>
      <button class="btn primary block" data-act="request">Find a roamer</button>`,
    update: () => {
      const { pickup, drop } = S.ride;
      bind('pickup', pickup ? esc(pickup.label) : '<span class="placeholder">Pickup location</span>');
      bind('drop', drop ? esc(drop.label) : '<span class="placeholder">Where are you going?</span>');
      const ok = pickup && drop && roadKm(pickup, drop) >= 0.5;
      sheetEl.querySelector('[data-act="request"]').disabled = !ok;
      if (!ok) return bind('quote', pickup && drop ? '<p>Pickup and drop are too close. That’s walking distance!</p>' : '');
      const km = +roadKm(pickup, drop).toFixed(1);
      const fare = fuelShare(km);
      const taxi = bikeTaxiEstimate(km);
      const n = S.quote?.fitting;
      const supply = n == null ? ''
        : n > 0 ? `<p>🏍️ <b>${n} roamer${n > 1 ? 's' : ''}</b> riding nearby could take this right now.</p>`
          : '<p>No roamers on this route right now. You can still request: people go live all the time.</p>';
      bind('quote', `<div class="quote-row">
          <div><div class="big">₹${fare}</div><div class="small muted">fuel share · ${km} km</div></div>
          <div><div class="strike">~₹${taxi}</div><div class="small muted">bike taxi (est.)</div></div>
          <div class="save">Save ${Math.round((1 - fare / taxi) * 100)}%</div></div>
        ${supply}<p class="muted">Free if you're picked up by a roamer who's out for company.</p>`);
    },
  },

  // ---------------- passenger: waiting
  searching: {
    html: () => {
      const r = S.state.request;
      return `<h2>Finding a roamer…</h2>
        <p class="sub">Asking people already riding near you</p>
        <div class="radar-wrap"><div class="radar"></div></div>
        ${routeBlock(r.pickup, r.drop, `${r.distanceKm} km · ₹${r.fare} fuel share, or free with a company roamer`)}
        <p class="small" data-b="fitting"></p>
        <p class="small muted">Waiting up to <b data-exp="${r.expiresAt}"></b> more</p>
        <p class="note">Roamers ride for fun, not on duty, so it can take a minute.</p>
        <button class="btn ghost block" data-act="cancelRequest">Cancel request</button>`;
    },
    update: () => {
      const n = S.state.request.fitting;
      bind('fitting', n > 0 ? `🏍️ ${n} roamer${n > 1 ? 's' : ''} on your route can see your request` : 'No roamers on your route yet. Hang tight.');
    },
  },

  // ---------------- roamer: set up a session
  golive: {
    html: () => {
      const R = S.roam;
      const me = S.state.me;
      if (R.bike == null) R.bike = me.bike || '';
      if (R.plate == null) R.plate = me.plate || '';
      return `<h2>Go roaming</h2>
        <p class="sub">Out riding anyway? Pick people up along your way.</p>
        <div class="lbl">Roam area</div>
        <button class="loc" data-pick="center" data-scope="roam"><span class="dot accent"></span><span data-b="center"></span><span class="chev">›</span></button>
        <div class="lbl">Radius <span data-b="radiusKm"></span></div>
        <input type="range" min="2" max="10" step="1" value="${R.radiusKm}" data-range="radiusKm" data-scope="roam" aria-label="Roam radius">
        <div class="lbl">For the next</div>
        ${chips('roam', 'minutes', [[30, '30 min'], [60, '1 hr'], [90, '1.5 hr'], [120, '2 hr']])}
        <div class="lbl">I'm open to</div>
        ${chips('roam', 'mode', Object.entries(MODE).map(([k, m]) => [k, `${m.icon} ${m.label}`]))}
        <p class="hint" data-b="modeDesc"></p>
        <div class="lbl">Max detour <span data-b="maxDetourKm"></span></div>
        <input type="range" min="1" max="5" step="0.5" value="${R.maxDetourKm}" data-range="maxDetourKm" data-scope="roam" aria-label="Max detour">
        <p class="hint">How far you'll go out of your way to pick someone up.</p>
        <div class="lbl">Who can ride with me</div>
        ${chips('roam', 'genderPref', [['any', 'Anyone'], ['same', 'Same gender only']])}
        <div class="grid2">
          <div><div class="lbl">Bike</div><input class="input" data-field="bike" value="${esc(R.bike)}" placeholder="Honda Shine"></div>
          <div><div class="lbl">Number plate</div><input class="input" data-field="plate" value="${esc(R.plate)}" placeholder="KA 01 AB 1234"></div>
        </div>
        <label class="check"><input type="checkbox" data-field="spareHelmet" ${R.spareHelmet ? 'checked' : ''}> I'm carrying a spare helmet for my pillion</label>
        <button class="btn primary block" data-act="goLive">Go live 🟢</button>`;
    },
    update: () => {
      const R = S.roam;
      bind('center', esc(R.center.label));
      bind('radiusKm', `${R.radiusKm} km`);
      bind('maxDetourKm', `${R.maxDetourKm} km`);
      bind('modeDesc', MODE[R.mode].desc);
    },
  },

  // ---------------- roamer: live, receiving requests
  live: {
    html: () => `<div class="live-head"><span class="live-dot"></span>
        <div class="grow"><b>You're live</b><div class="small muted" data-b="liveinfo"></div></div>
        <button class="btn ghost sm" data-act="stopRoam">Go offline</button></div>
      <div data-b="offers"></div>`,
    update: () => {
      const s = S.state.session;
      const m = MODE[s.mode];
      bind('liveinfo', `${esc(s.centerLabel)} · ${s.radiusKm} km · ${m.icon} ${m.label} · <span data-exp="${s.endsAt}"></span> left`);
      const offers = S.state.offers;
      const el = sheetEl.querySelector('[data-b="offers"]');
      const sig = offers.map((o) => `${o.id}:${o.toPickupKm}`).join('|');
      if (el.dataset.sig === sig) return;
      el.dataset.sig = sig;
      el.innerHTML = !offers.length
        ? `<div class="empty"><div class="radar"></div><b>Enjoy the ride</b>
            <p class="muted small">Requests that fit your route will pop up here. No pressure: skip anything you don't like.</p></div>`
        : `<div class="section-title">Ride requests on your route (${offers.length})</div>${offers.map((o) => `
          <div class="offer">
            <div class="offer-top">
              <div class="avatar">${initial(o.passenger.name)}</div>
              <div class="grow"><div><b>${esc(o.passenger.name)}</b> <span class="muted">${GENDER[o.passenger.gender] || ''}</span> ${ratingTag(o.passenger)}</div>
                <div class="small muted">Pickup ${o.toPickupKm} km from you · trip ${o.distanceKm} km</div></div>
              ${o.fare ? `<div class="fare">₹${o.fare}</div>` : '<div class="fare free">Company</div>'}
            </div>
            ${routeBlock(o.pickup, o.drop)}
            <div class="offer-actions">
              <span class="small muted grow">${o.passenger.vibe === 'quiet' ? '🎧' : '💬'} · expires in <span data-exp="${o.expiresAt}"></span></span>
              <button class="btn ghost" data-act="decline" data-id="${o.id}">Skip</button>
              <button class="btn primary" data-act="accept" data-id="${o.id}">Accept</button>
            </div>
          </div>`).join('')}`;
    },
  },

  // ---------------- both sides: the ride itself
  ride: {
    html: () => {
      const r = S.state.ride;
      const o = r.other;
      const P = r.role === 'passenger';
      const n = esc(o.name);
      const card = personCard(o, P
        ? `${esc(o.bike || 'Bike')} · <span class="plate">${esc(o.plate || '')}</span> · ${o.vibe === 'quiet' ? '🎧' : '💬'}`
        : `${vibeText(o)} · ${o.rides} rides`);
      const fareLine = r.fare === 0
        ? `<div class="banner green">🤝 ${P ? `${n} is out for company, so this ride is free.` : 'Company ride, no fuel share. Enjoy the chat!'}</div>`
        : `<div class="banner">💰 Fuel share <b>₹${r.fare}</b> ${P ? '· pay at drop via UPI or cash' : `· ${n} pays at drop`}${r.mode === 'both' ? ' · up for a chat' : ''}</div>`;
      const cancel = '<button class="btn link block" data-act="cancelRide">Cancel ride</button>';

      switch (r.status) {
        case 'to_pickup':
          return P
            ? `<h2>${n} is on the way</h2><p class="sub">Arriving in <b data-b="eta"></b> · <span data-b="remaining"></span> km away</p>
               ${card}${pinBox(r.otp, o.name)}${fareLine}${safetyRow}${cancel}${demoNote}`
            : `<h2>Pick up ${n}</h2><p class="sub"><span data-b="remaining"></span> km to pickup · about <span data-b="eta"></span></p>
               ${card}${routeBlock(r.pickup, r.drop, `${r.distanceKm} km trip`)}${fareLine}${cancel}${demoNote}`;
        case 'arrived':
          return P
            ? `<h2>${n} has arrived 📍</h2><p class="sub">Match the number plate, put on the spare helmet, then share your PIN.</p>
               ${card}${pinBox(r.otp, o.name)}${safetyRow}${cancel}`
            : `<h2>Ask ${n} for their PIN</h2><p class="sub">Hand over the spare helmet, then enter the 4-digit PIN to start.</p>
               ${card}
               <div class="pin-entry"><input id="pin" class="input pin-input" inputmode="numeric" maxlength="4" placeholder="••••" autocomplete="off">
               <button class="btn primary" data-act="verify">Start ride</button></div>
               ${r.demoOtp ? `<p class="note">Demo: ${n} is a simulated passenger. Their PIN is <b>${r.demoOtp}</b>.</p>` : ''}${cancel}`;
        case 'in_progress':
          return `<h2>${P ? 'Enjoy the ride 🏍️' : `Dropping ${n}`}</h2>
            <p class="sub"><span data-b="remaining"></span> km to ${esc(r.drop.label)} · about <span data-b="eta"></span></p>
            ${card}${routeBlock(r.pickup, r.drop)}${safetyRow}${demoNote}`;
        case 'completed': {
          const head = `<h2>${P ? 'You’ve arrived 🎉' : 'Ride complete 🙌'}</h2><p class="sub">${r.distanceKm} km with ${n}</p>`;
          if (!P) return `${head}<div class="banner" data-b="paid"></div>${ratingBlock(r)}`;
          if (r.fare > 0 && !r.paid) {
            return `${head}<div class="pay"><div class="big">₹${r.fare}</div><div class="small muted">Fuel share for ${n}</div>
              <div class="row"><button class="btn primary grow" data-act="pay" data-method="upi">Pay via UPI</button>
              <button class="btn ghost grow" data-act="pay" data-method="cash">Paid in cash</button></div>
              <p class="note">Prototype: UPI is simulated. No money moves.</p></div>`;
          }
          return `${head}<div class="banner green">${r.fare > 0 ? `✓ Paid ₹${r.fare}` : '🤝 Free company ride'}</div>${ratingBlock(r)}`;
        }
        default:
          return '';
      }
    },
    update: () => {
      const r = S.state.ride;
      if (r.etaMin != null) bind('eta', `${r.etaMin} min`);
      if (r.remainingKm != null) bind('remaining', r.remainingKm);
      if (r.status === 'completed' && r.role === 'roamer') {
        const n = esc(r.other.name);
        bind('paid', r.fare === 0 ? '🤝 Company ride, no fuel share'
          : r.paid ? `✓ ${n} paid ₹${r.fare} via ${r.paid === 'upi' ? 'UPI' : 'cash'}`
            : `⏳ Waiting for ${n} to pay ₹${r.fare}`);
      }
    },
  },
};

function currentView() {
  const st = S.state;
  if (!st) return 'loading';
  if (S.picking) return 'picking';
  if (st.ride) {
    S.role = st.ride.role === 'roamer' ? 'roam' : 'ride';
    const r = st.ride;
    return `ride:${r.status}${r.status === 'completed' ? `:${r.paid ? 'paid' : 'unpaid'}` : ''}`;
  }
  if (S.role === 'roam') return st.session ? 'live' : 'golive';
  return st.request ? 'searching' : 'request';
}

function updateTimers() {
  for (const el of $$('[data-exp]')) el.textContent = fmtLeft(Number(el.dataset.exp || Infinity) - serverNow());
}

function updateTopbar() {
  const st = S.state;
  const locked = !!(st && (st.ride || st.request || st.session));
  for (const b of $$('.seg button')) {
    b.classList.toggle('on', b.dataset.role === S.role);
    b.disabled = locked && b.dataset.role !== S.role;
    b.title = b.disabled ? 'Finish what you’re doing first' : '';
  }
  $('#profileBtn').textContent = initial(S.state?.me?.name);
}

function render() {
  // Signed in but never finished the profile (e.g. closed the app at that step): finish it first.
  const needsProfile = !!(S.token && S.state?.me && !S.state.me.name);
  if (needsProfile) showOnboardStep('profile');
  document.body.classList.toggle('signed-out', !S.token || needsProfile);
  if (!S.token || needsProfile) return;
  const key = currentView();
  const base = key.split(':')[0];
  if (key !== S.viewKey) {
    const prev = S.viewKey || '';
    S.viewKey = key;
    sheetEl.innerHTML = VIEWS[base].html();
    sheetEl.scrollTop = 0;
    document.body.classList.toggle('picking', base === 'picking');
    if (key.startsWith('ride:completed') && !prev.startsWith('ride:completed')) S.rating = { stars: 0, tags: new Set() };
    VIEWS[base].update?.();
    drawMap();
    if (base !== 'picking' && base !== 'loading') requestAnimationFrame(fitView);
  } else {
    VIEWS[base].update?.();
    drawMap();
  }
  updateTopbar();
  updateTimers();
}

// ================================================================ interactions

function onForm(scope, refit = false) {
  const base = (S.viewKey || '').split(':')[0];
  VIEWS[base]?.update?.();
  drawMap();
  if (scope === 'ride') refreshQuote();
  if (refit) fitView();
}

let quoteTimer;
function refreshQuote() {
  clearTimeout(quoteTimer);
  quoteTimer = setTimeout(async () => {
    const { pickup, drop, genderPref } = S.ride;
    if (!pickup || !drop) { S.quote = null; return; }
    try { S.quote = await api('/api/quote', { pickup, drop, genderPref }); } catch { S.quote = null; }
    if (S.viewKey === 'request') VIEWS.request.update();
  }, 250);
}

function setPlace(scope, field, p) {
  S[scope][field] = p;
  onForm(scope, true);
}

function useGps(scope, field) {
  if (!navigator.geolocation) return toast('Location isn’t available in this browser.');
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const p = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      if (!inBangalore(p)) return toast('You seem to be outside Bangalore. Pick a spot from the list or the map.');
      setPlace(scope, field, { ...p, label: 'My location' });
    },
    () => toast('Couldn’t get your location. Pick a spot instead.'),
    { timeout: 8000, enableHighAccuracy: true },
  );
}

function openPlacePicker(scope, field) {
  const title = { pickup: 'Pickup', drop: 'Drop', center: 'Roam area' }[field];
  openModal(`<h3>${title}</h3>
    <input class="input" id="placeSearch" placeholder="Search areas…" autocomplete="off">
    <div class="place-list">
      <button class="place" data-place="map">📍 <span>Pin it on the map</span></button>
      ${field !== 'drop' ? '<button class="place" data-place="gps">📡 <span>Use my current location</span></button>' : ''}
      ${PLACES.map((p, i) => `<button class="place" data-place="${i}" data-name="${esc(p.name.toLowerCase())}">🏙️ <span>${esc(p.name)}</span></button>`).join('')}
    </div>`, (card) => {
    $('#placeSearch', card).addEventListener('input', (e) => {
      const q = e.target.value.toLowerCase();
      for (const b of $$('[data-name]', card)) b.hidden = !b.dataset.name.includes(q);
    });
    card.addEventListener('click', (e) => {
      const b = e.target.closest('[data-place]');
      if (!b) return;
      const v = b.dataset.place;
      closeModal();
      if (v === 'map') {
        S.picking = { scope, field };
        const cur = S[scope][field];
        map.setView(cur ? [cur.lat, cur.lng] : map.getCenter(), 15);
        render();
        return;
      }
      if (v === 'gps') return useGps(scope, field);
      setPlace(scope, field, asPlace(PLACES[Number(v)]));
    });
  });
}

async function shareTrip() {
  const url = `${location.origin}/trip.html?id=${S.state.ride.id}`;
  try {
    if (navigator.share) await navigator.share({ title: 'My Pillion ride', text: 'Track my ride live', url });
    else { await navigator.clipboard.writeText(url); toast('Trip link copied. Send it to a friend.'); }
  } catch (e) {
    if (e?.name !== 'AbortError') window.prompt('Copy this link and send it to someone you trust:', url);
  }
}

function openSos() {
  act(() => api('/api/ride/sos'));
  openModal(`<div class="sos"><div class="sos-icon">🆘</div><h3>Emergency help</h3>
    <p>We've flagged this ride to the Pillion safety team. <span class="muted">(Simulated in this prototype.)</span></p>
    <a class="btn danger block" href="tel:112">Call 112 (emergency)</a>
    <button class="btn ghost block" data-m="share">🔗 Share live trip link</button>
    <button class="btn link block" data-m="close">I'm OK, close</button></div>`, (card) => {
    card.addEventListener('click', (e) => {
      const m = e.target.closest('[data-m]')?.dataset.m;
      if (m === 'share') shareTrip();
      if (m === 'close') closeModal();
    });
  });
}

function openProfile() {
  const me = S.state?.me;
  if (!me) return;
  openModal(`<div class="person" style="border:0;padding:0">
      <div class="avatar">${initial(me.name)}</div>
      <div class="grow"><b>${esc(me.name)}</b><div class="small muted">+91 ${esc(me.phone)} · ${vibeText(me)}</div></div></div>
    <div class="stats"><div><b>${me.rides ?? 0}</b><span>rides</span></div><div><b>${me.rating ?? '–'}</b><span>rating</span></div></div>
    ${S.config.canToggleBots ? `<label class="toggle"><input type="checkbox" id="botsToggle" ${S.state.demoBots ? 'checked' : ''}>
      <span><b>Demo bots</b><br><span class="small muted">Simulated roamers and passengers (marked 🤖 Demo) so you can try every flow alone. Turn off to test two real people against each other.</span></span></label>`
    : S.state.demoBots ? '<p class="note">🤖 Riders marked <b>Demo</b> are simulated, so you can try Pillion before many real people join.</p>' : ''}
    <details><summary>How Pillion keeps rides safe</summary><ul>
      <li>Verified phone numbers (ID checks in the real launch)</li>
      <li>Same-gender matching that either side can turn on</li>
      <li>4-digit PIN so you get on the right bike</li>
      <li>Live trip sharing and an SOS button on every ride</li>
      <li>Roamers must carry a spare helmet</li>
      <li>Two-way ratings after every ride</li></ul></details>
    ${!isStandalone ? '<button class="btn primary block" id="installFromProfile">📲 Install on this phone</button>' : ''}
    <button class="btn ghost block" id="signOut">Sign out</button>
    <button class="btn link block" id="deleteAccount" style="color:var(--red)">Delete my account</button>`, (card) => {
    $('#installFromProfile', card)?.addEventListener('click', () => { closeModal(); install(); });
    $('#botsToggle', card)?.addEventListener('change', (e) => act(async () => {
      const out = await api('/api/demo', { bots: e.target.checked });
      toast(out.demoBots ? 'Demo bots on' : 'Demo bots off');
    }));
    $('#signOut', card).addEventListener('click', async () => {
      closeModal();
      await api('/api/auth/logout').catch(() => { /* signing out locally anyway */ });
      signOutLocally('Signed out.');
    });
    $('#deleteAccount', card).addEventListener('click', () => {
      if (!window.confirm('Delete your Pillion account? Your profile, rating and login are removed permanently. This can’t be undone.')) return;
      act(async () => {
        await api('/api/account/delete');
        closeModal();
        signOutLocally('Your account has been deleted.');
      });
    });
  });
}

const ACTIONS = {
  request: () => act(async () => {
    const { pickup, drop, flexMin, genderPref } = S.ride;
    await api('/api/request', { pickup, drop, flexMin, genderPref });
  }),
  cancelRequest: () => act(() => api('/api/request/cancel')),
  goLive: () => act(async () => {
    await api('/api/roam/start', { ...S.roam, pos: S.roam.center });
    toast('You’re live! Requests along your route will show up here.');
  }),
  stopRoam: () => act(() => api('/api/roam/stop')),
  accept: (t) => act(() => api('/api/offer/accept', { requestId: t.dataset.id })),
  decline: (t) => act(() => api('/api/offer/decline', { requestId: t.dataset.id })),
  verify: () => act(() => api('/api/ride/verify', { otp: $('#pin')?.value })),
  cancelRide: () => { if (window.confirm('Cancel this ride?')) act(() => api('/api/ride/cancel')); },
  share: shareTrip,
  sos: openSos,
  pay: (t) => act(async () => {
    await api('/api/ride/pay', { method: t.dataset.method });
    toast(t.dataset.method === 'upi' ? 'Payment sent (simulated)' : 'Marked as paid in cash');
  }),
  rate: () => {
    if (!S.rating.stars) return toast('Tap a star to rate, or skip.');
    finishRating(S.rating.stars);
  },
  skipRate: () => finishRating(0),
  pinCancel: () => { S.picking = null; render(); },
  pinConfirm: () => {
    const c = map.getCenter();
    const p = { lat: c.lat, lng: c.lng };
    if (!inBangalore(p)) return toast('Pick a spot inside Bangalore.');
    const { scope, field } = S.picking;
    S.picking = null;
    S[scope][field] = { ...p, label: `Near ${nearestPlace(p).name}` };
    render();
    onForm(scope, true);
  },
};

function finishRating(stars) {
  const r = S.state.ride;
  act(async () => {
    await api('/api/ride/rate', { stars, tags: [...S.rating.tags] });
    if (r.role === 'passenger') {
      // You're now standing at your drop point.
      S.ride.pickup = { ...r.drop };
      S.ride.drop = null;
    }
    toast(stars ? 'Thanks for rating!' : 'Done');
  });
}

sheetEl.addEventListener('click', (e) => {
  const t = e.target.closest('[data-chip],[data-pick],[data-act],[data-star],[data-tag]');
  if (!t) return;
  const d = t.dataset;
  if (d.chip) {
    S[d.scope][d.chip] = Number.isNaN(Number(d.val)) ? d.val : Number(d.val);
    for (const b of $$(`[data-chip="${d.chip}"][data-scope="${d.scope}"]`, sheetEl)) b.classList.toggle('on', b === t);
    return onForm(d.scope);
  }
  if (d.pick) return openPlacePicker(d.scope, d.pick);
  if (d.star) {
    S.rating.stars = Number(d.star);
    for (const b of $$('.star', sheetEl)) b.classList.toggle('on', Number(b.dataset.star) <= S.rating.stars);
    return;
  }
  if (d.tag) {
    if (S.rating.tags.has(d.tag)) S.rating.tags.delete(d.tag); else S.rating.tags.add(d.tag);
    t.classList.toggle('on');
    return;
  }
  ACTIONS[d.act]?.(t);
});

sheetEl.addEventListener('input', (e) => {
  const t = e.target;
  if (t.dataset.range) {
    S[t.dataset.scope][t.dataset.range] = Number(t.value);
    onForm(t.dataset.scope);
  } else if (t.dataset.field) {
    S.roam[t.dataset.field] = t.type === 'checkbox' ? t.checked : t.value;
  }
});

sheetEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.id === 'pin') ACTIONS.verify();
});

for (const b of $$('.seg button')) {
  b.addEventListener('click', () => {
    if (b.disabled) return;
    S.role = b.dataset.role;
    store.set('pillion.role', S.role);
    render();
  });
}
$('#profileBtn').addEventListener('click', openProfile);

// ================================================================ onboarding

function showOnboardStep(step) {
  $('#obPhoneStep').hidden = step !== 'phone';
  $('#obCodeStep').hidden = step !== 'code';
  $('#obProfileStep').hidden = step !== 'profile';
}

function setupOnboarding() {
  const ob = $('#onboard');
  const data = { phone: '', gender: '', vibe: 'chatty' };
  let resendAt = 0;

  ob.addEventListener('click', (e) => {
    const c = e.target.closest('[data-ob]');
    if (!c) return;
    data[c.dataset.ob] = c.dataset.val;
    for (const b of $$(`[data-ob="${c.dataset.ob}"]`, ob)) b.classList.toggle('on', b === c);
  });

  const busy = async (btn, fn) => {
    btn.disabled = true;
    try { await fn(); } catch (e) { toast(e.message, 'error'); } finally { btn.disabled = false; }
  };

  const sendCode = () => busy($('#obSend'), async () => {
    const phone = $('#obPhone').value.replace(/\D/g, '');
    if (!/^[6-9]\d{9}$/.test(phone)) throw new Error('Please enter a valid 10-digit mobile number.');
    const out = await api('/api/auth/start', { phone });
    data.phone = phone;
    resendAt = Date.now() + 30_000;
    $('#obPhoneShow').textContent = `+91 ${phone}`;
    $('#obDemo').hidden = !out.demoCode;
    if (out.demoCode) $('#obDemo').innerHTML = `Prototype: no SMS is sent yet. Your code is <b>${esc(out.demoCode)}</b>.`;
    $('#obOtp').value = '';
    showOnboardStep('code');
    $('#obOtp').focus();
  });

  const verify = () => busy($('#obVerify'), async () => {
    const code = $('#obOtp').value.replace(/\D/g, '');
    if (code.length < 4) throw new Error('Enter the code we sent you.');
    const out = await api('/api/auth/verify', { phone: data.phone, code });
    S.token = out.token;
    store.set('pillion.token', out.token);
    if (out.needsProfile) {
      showOnboardStep('profile');
      $('#obName').focus();
    }
    connect(); // returning users go straight in once the first state arrives
  });

  const saveProfile = () => busy($('#obSave'), async () => {
    const name = $('#obName').value.trim();
    if (name.length < 2) throw new Error('Please enter your name.');
    if (!data.gender) throw new Error('Please select your gender. It’s used for same-gender ride matching.');
    await api('/api/profile', { name, gender: data.gender, vibe: data.vibe });
  });

  $('#obSend').addEventListener('click', sendCode);
  $('#obPhone').addEventListener('keydown', (e) => { if (e.key === 'Enter') sendCode(); });
  $('#obVerify').addEventListener('click', verify);
  $('#obOtp').addEventListener('keydown', (e) => { if (e.key === 'Enter') verify(); });
  $('#obSave').addEventListener('click', saveProfile);
  $('#obChange').addEventListener('click', () => showOnboardStep('phone'));
  $('#obResend').addEventListener('click', () => {
    const wait = Math.ceil((resendAt - Date.now()) / 1000);
    if (wait > 0) return toast(`You can resend in ${wait}s.`);
    $('#obPhone').value = data.phone;
    sendCode();
  });
}

// ================================================================ install (PWA)

let installPrompt = null;
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const local = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
};

function showInstallBanner() {
  if (isStandalone || local.get('pillion.installDismissed')) return;
  if (!installPrompt && !isIOS) return;
  $('#installText').textContent = installPrompt
    ? 'Add it to your home screen for a full-screen app.'
    : 'Tap Share, then “Add to Home Screen”.';
  $('#installBtn').textContent = installPrompt ? 'Install' : 'How?';
  $('#installBanner').hidden = false;
}

function install() {
  if (installPrompt) {
    installPrompt.prompt();
    installPrompt.userChoice.finally(() => { installPrompt = null; $('#installBanner').hidden = true; });
    return;
  }
  const steps = isIOS
    ? `<ol><li>Open this page in <b>Safari</b>.</li><li>Tap the <b>Share</b> button (square with an arrow).</li>
       <li>Scroll down and tap <b>Add to Home Screen</b>.</li><li>Tap <b>Add</b>. Pillion now opens full-screen from your home screen.</li></ol>`
    : `<ol><li>Open this page in <b>Chrome</b>.</li><li>Tap the <b>⋮</b> menu.</li>
       <li>Tap <b>Install app</b> (or <b>Add to Home screen</b>).</li></ol>
       ${window.isSecureContext ? '' : '<p class="note">Chrome only offers a full install over <b>https://</b>. This page is plain http, so open the https link instead.</p>'}`;
  openModal(`<h3>📲 Install Pillion</h3>${steps}<button class="btn primary block" data-m="ok">Got it</button>`,
    (card) => card.querySelector('[data-m="ok"]').addEventListener('click', closeModal));
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  showInstallBanner();
});
window.addEventListener('appinstalled', () => {
  installPrompt = null;
  $('#installBanner').hidden = true;
  toast('Pillion installed! Open it from your home screen.');
});
$('#installBtn').addEventListener('click', install);
$('#installClose').addEventListener('click', () => {
  $('#installBanner').hidden = true;
  local.set('pillion.installDismissed', '1');
});

if ('serviceWorker' in navigator && window.isSecureContext) {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('/sw.js').catch(() => { /* app works without it */ });
  // A new version was deployed and its service worker took over: reload once into the new code.
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && !reloaded) { reloaded = true; location.reload(); }
  });
}

// Phones suspend background apps: reconnect the live feed when we come back.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && S.token && (!S.es || S.es.readyState === EventSource.CLOSED)) connect();
});

// ================================================================ boot

showInstallBanner();
setupOnboarding();
fetch('/api/config').then((r) => r.json()).then((c) => { S.config = c; }).catch(() => { /* defaults are fine */ });
if (S.token) connect();
render();
setInterval(updateTimers, 1000);
setInterval(() => { if (S.viewKey === 'request') refreshQuote(); }, 8000);
