// Pillion prototype server: zero dependencies, in-memory state, Server-Sent Events for live updates.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { randomUUID, randomInt } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { networkInterfaces } from 'node:os';
import {
  PLACES, REAL_SPEED_KMH, roadKm, fuelShare, bikeTaxiEstimate,
  moveToward, randomPointNear, nearestPlace, inBangalore,
} from './public/geo.js';

const PUBLIC_DIR = fileURLToPath(new URL('./public/', import.meta.url));
const PORT = Number(process.env.PORT) || 3000;

const TICK_MS = 1000;
const RIDE_STEP_KM = 0.06;          // per tick: roughly 10x real speed so demos don't drag
const WANDER_STEP_KM = 0.012;       // idle bot roamers drift around their area
const BOT_ACCEPT_DELAY_MS = 7000;   // humans get first dibs on requests
const BOT_START_DELAY_MS = 3000;
const BOT_REQUEST_EVERY_MS = 12000;
const BOT_REQUEST_FLEX_MIN = 2;
const PRUNE_AFTER_MS = 60 * 60_000;
const USER_IDLE_MS = 6 * 60 * 60_000;    // forget signed-out/idle people after 6h
const MAX_STREAMS_PER_IP = 20;
const RATE_LIMITS = { api: [240, 60_000], register: [20, 10 * 60_000] }; // [requests, per window]

const ACTIVE = new Set(['to_pickup', 'arrived', 'in_progress']);

/** @type {Map<string, any>} */ const users = new Map();
/** @type {Map<string, any>} */ const sessions = new Map();  // roamer userId -> live roam session
/** @type {Map<string, any>} */ const requests = new Map();
/** @type {Map<string, any>} */ const rides = new Map();
/** @type {Map<string, Set<http.ServerResponse>>} */ const clients = new Map();
const botPassengerIds = [];
let demoBots = process.env.DEMO_BOTS !== 'off';
let lastBotRequestAt = 0;

const now = () => Date.now();
const clamp = (v, min, max) => Math.min(max, Math.max(min, Number(v) || min));

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (message, status = 400) => { throw new HttpError(status, message); };

// ---------------------------------------------------------------- users

function upsertUser(data) {
  const clean = (v) => (typeof v === 'string' ? v.trim().slice(0, 60) : '');
  let u = data.id && users.get(data.id);
  if (!u) {
    const id = typeof data.id === 'string' && /^[\w-]{8,64}$/.test(data.id) ? data.id : randomUUID();
    u = { id, ratingSum: 0, ratingCount: 0, rides: 0, isBot: !!data.isBot, createdAt: now() };
    users.set(id, u);
  }
  for (const k of ['name', 'phone', 'gender', 'vibe', 'bike', 'plate']) {
    if (data[k] !== undefined) u[k] = clean(data[k]);
  }
  return u;
}

function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id, name: u.name, gender: u.gender, vibe: u.vibe, bike: u.bike, plate: u.plate,
    rides: u.rides, isBot: u.isBot,
    rating: u.ratingCount ? +(u.ratingSum / u.ratingCount).toFixed(1) : null,
  };
}

function getUser(b) {
  const u = users.get(b?.uid) || fail('Your session expired. Please sign in again.', 401);
  u.lastSeen = now();
  return u;
}

// ---------------------------------------------------------------- abuse protection (it's on the public internet)

const hits = new Map(); // `${bucket}:${ip}` -> { count, resetAt }
function rateLimit(bucket, ip) {
  const [max, windowMs] = RATE_LIMITS[bucket];
  const key = `${bucket}:${ip}`;
  const t = now();
  let h = hits.get(key);
  if (!h || h.resetAt < t) { h = { count: 0, resetAt: t + windowMs }; hits.set(key, h); }
  if (++h.count > max) fail('Too many requests. Slow down a little.', 429);
}

const clientIp = (req) => String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '?';
const streamsByIp = new Map();

function pruneIdleUsers() {
  const t = now();
  for (const [key, h] of hits) if (h.resetAt < t) hits.delete(key);
  for (const [id, u] of users) {
    if (u.isBot || clients.has(id) || sessions.has(id) || t - (u.lastSeen || u.createdAt) < USER_IDLE_MS) continue;
    if ([...rides.values()].some((r) => ACTIVE.has(r.status) && (r.passengerId === id || r.roamerId === id))) continue;
    users.delete(id);
  }
}

function place(p) {
  if (!p || !inBangalore({ lat: Number(p.lat), lng: Number(p.lng) })) return null;
  const pt = { lat: Number(p.lat), lng: Number(p.lng) };
  const label = typeof p.label === 'string' && p.label.trim() ? p.label.trim().slice(0, 60) : `Near ${nearestPlace(pt).name}`;
  return { ...pt, label };
}

// ---------------------------------------------------------------- lookups

const openRequestOf = (uid) => [...requests.values()].find((r) => r.passengerId === uid && r.status === 'open');

const activeRideOf = (uid) =>
  [...rides.values()].find((r) => ACTIVE.has(r.status) && (r.passengerId === uid || r.roamerId === uid));

/** The ride a user should currently see: active, or completed but not yet rated/closed by them. */
function visibleRideOf(uid) {
  let found = null;
  for (const r of rides.values()) {
    if ((r.passengerId === uid || r.roamerId === uid) && !r.closed[uid] && r.status !== 'cancelled') found = r;
  }
  return found;
}

// ---------------------------------------------------------------- matching

/** Can this live roamer take this request without leaving their roam plan? */
function fits(s, r) {
  const t = now();
  if (!s || s.rideId || s.until < t || (s.isBot && !demoBots)) return false;
  if (r.status !== 'open' || r.expiresAt < t) return false;
  if (r.passengerId === s.userId || r.declinedBy.has(s.userId)) return false;

  const roamer = users.get(s.userId);
  const passenger = users.get(r.passengerId);
  if (!roamer || !passenger) return false;
  const sameGender = roamer.gender === passenger.gender;
  if ((s.genderPref === 'same' || r.genderPref === 'same') && !sameGender) return false;

  if (roadKm(s.pos, r.pickup) > s.maxDetourKm) return false;                 // pickup is a small detour
  if (roadKm(s.center, r.drop) > s.radiusKm + s.maxDetourKm) return false;   // drop is within the roam area
  return true;
}

function offersFor(s) {
  return [...requests.values()]
    .filter((r) => fits(s, r))
    .map((r) => ({
      id: r.id, pickup: r.pickup, drop: r.drop, distanceKm: r.distanceKm, expiresAt: r.expiresAt,
      fare: s.mode === 'company' ? 0 : r.fare,
      toPickupKm: +roadKm(s.pos, r.pickup).toFixed(1),
      passenger: publicUser(users.get(r.passengerId)),
    }))
    .sort((a, b) => a.toPickupKm - b.toPickupKm);
}

const countFitting = (r) => [...sessions.values()].filter((s) => fits(s, r)).length;

// ---------------------------------------------------------------- lifecycle

function createRequest(passengerId, pickup, drop, flexMin, genderPref, isBot = false) {
  const distanceKm = +roadKm(pickup, drop).toFixed(1);
  const r = {
    id: randomUUID(), passengerId, pickup, drop, distanceKm,
    fare: fuelShare(distanceKm), taxiEst: bikeTaxiEstimate(distanceKm),
    flexMin, genderPref, createdAt: now(), expiresAt: now() + flexMin * 60_000,
    status: 'open', declinedBy: new Set(), rideId: null, isBot,
  };
  requests.set(r.id, r);
  for (const s of sessions.values()) {
    if (!s.isBot && fits(s, r)) toast(s.userId, `New ride request near you: ${pickup.label}`);
  }
  return r;
}

function acceptRequest(s, r) {
  const ride = {
    id: randomUUID(), requestId: r.id, passengerId: r.passengerId, roamerId: s.userId,
    status: 'to_pickup', otp: String(randomInt(1000, 10000)),
    fare: s.mode === 'company' ? 0 : r.fare, mode: s.mode,
    pickup: r.pickup, drop: r.drop, distanceKm: r.distanceKm,
    createdAt: now(), arrivedAt: null, startedAt: null, endedAt: null,
    paid: null, ratings: {}, closed: {}, sos: [],
  };
  rides.set(ride.id, ride);
  r.status = 'matched';
  r.rideId = ride.id;
  s.rideId = ride.id;
  toast(r.passengerId, `${users.get(s.userId).name} is coming to pick you up!`);
  return ride;
}

function startRide(ride) {
  ride.status = 'in_progress';
  ride.startedAt = now();
  toast(ride.passengerId, 'Ride started. Enjoy! 🏍️');
}

function rate(ride, uid, stars, tags = []) {
  if (stars > 0 && !ride.ratings[uid]) {
    ride.ratings[uid] = { stars, tags };
    const other = users.get(uid === ride.passengerId ? ride.roamerId : ride.passengerId);
    if (other) { other.ratingSum += stars; other.ratingCount += 1; }
  }
  ride.closed[uid] = true;
}

function finishRide(ride) {
  ride.status = 'completed';
  ride.endedAt = now();
  const s = sessions.get(ride.roamerId);
  if (s) s.rideId = null;
  const req = requests.get(ride.requestId);
  if (req) req.status = 'completed';
  for (const id of [ride.passengerId, ride.roamerId]) {
    const u = users.get(id);
    if (u) u.rides += 1;
  }
  // Simulated users settle their side immediately.
  const passenger = users.get(ride.passengerId);
  const roamer = users.get(ride.roamerId);
  if (passenger?.isBot) {
    if (ride.fare > 0) {
      ride.paid = 'upi';
      toast(ride.roamerId, `${passenger.name} paid ₹${ride.fare} via UPI`);
    }
    rate(ride, passenger.id, Math.random() < 0.25 ? 4 : 5);
  }
  if (roamer?.isBot) rate(ride, roamer.id, 5);
}

function cancelRide(ride, byUid) {
  ride.status = 'cancelled';
  ride.cancelledBy = byUid;
  ride.closed[ride.passengerId] = true;
  ride.closed[ride.roamerId] = true;
  const s = sessions.get(ride.roamerId);
  if (s) s.rideId = null;
  const req = requests.get(ride.requestId);
  if (!req) return;
  if (byUid === ride.roamerId) {
    // Put the passenger back in the queue for someone else.
    req.status = 'open';
    req.rideId = null;
    req.declinedBy.add(byUid);
    req.expiresAt = now() + req.flexMin * 60_000;
    toast(ride.passengerId, `${users.get(byUid).name} had to cancel. Finding you another roamer…`);
  } else {
    req.status = 'cancelled';
    toast(ride.roamerId, `${users.get(byUid).name} cancelled the ride.`);
  }
}

// ---------------------------------------------------------------- demo bots

const BOT_ROAMERS = [
  ['Arjun', 'M', 'Royal Enfield Classic 350', 'KA 01 HE 4521', 'Koramangala 5th Block', 'both', 'chatty'],
  ['Priya', 'F', 'Honda Activa 6G', 'KA 03 MK 7781', 'Indiranagar 100 Ft Rd', 'company', 'chatty'],
  ['Rahul', 'M', 'Bajaj Pulsar NS200', 'KA 05 JR 1290', 'HSR Layout', 'money', 'quiet'],
  ['Sneha', 'F', 'TVS Ntorq 125', 'KA 51 EX 3302', 'Jayanagar 4th Block', 'both', 'chatty'],
  ['Karthik', 'M', 'KTM Duke 250', 'KA 04 MN 8810', 'MG Road', 'company', 'chatty'],
  ['Vikram', 'M', 'Yamaha FZ-S', 'KA 02 HL 6654', 'BTM Layout', 'money', 'quiet'],
  ['Ananya', 'F', 'Ather 450X', 'KA 53 EV 2207', 'Domlur', 'both', 'quiet'],
  ['Farhan', 'M', 'Honda CB350', 'KA 01 KR 9043', 'Malleshwaram', 'both', 'chatty'],
  ['Deepa', 'F', 'Suzuki Access 125', 'KA 01 JS 5512', 'Koramangala 5th Block', 'money', 'chatty'],
  ['Nikhil', 'M', 'Hero Splendor+', 'KA 03 HP 7720', 'Indiranagar Metro', 'both', 'quiet'],
];
const BOT_PASSENGERS = [['Meera', 'F'], ['Rohan', 'M'], ['Divya', 'F'], ['Aditya', 'M'], ['Nisha', 'F'], ['Sameer', 'M']];

function seedRating(u) {
  u.ratingCount = 20 + randomInt(70);
  u.ratingSum = Math.round(u.ratingCount * (4.5 + Math.random() * 0.45));
  u.rides = u.ratingCount + randomInt(10);
}

function seedBots() {
  for (const [name, gender, bike, plate, area, mode, vibe] of BOT_ROAMERS) {
    const u = upsertUser({ name, gender, bike, plate, vibe, phone: '', isBot: true });
    seedRating(u);
    const pl = PLACES.find((p) => p.name === area);
    const center = { lat: pl.lat, lng: pl.lng, label: pl.name };
    const radiusKm = 4 + randomInt(4);
    sessions.set(u.id, {
      userId: u.id, center, centerLabel: pl.name, radiusKm, until: Infinity, mode,
      maxDetourKm: 2.5 + randomInt(4) * 0.5, genderPref: 'any',
      pos: randomPointNear(center, 2), wp: randomPointNear(center, radiusKm * 0.7),
      rideId: null, startedAt: now(), isBot: true,
    });
  }
  for (const [name, gender] of BOT_PASSENGERS) {
    const u = upsertUser({ name, gender, vibe: Math.random() < 0.6 ? 'chatty' : 'quiet', phone: '', isBot: true });
    seedRating(u);
    botPassengerIds.push(u.id);
  }
}

function botsAccept(t) {
  for (const r of requests.values()) {
    if (r.status !== 'open' || r.isBot || t - r.createdAt < BOT_ACCEPT_DELAY_MS) continue;
    let best = null;
    let bestKm = Infinity;
    for (const s of sessions.values()) {
      if (!s.isBot || !fits(s, r)) continue;
      const km = roadKm(s.pos, r.pickup);
      if (km < bestKm) { best = s; bestKm = km; }
    }
    if (best) acceptRequest(best, r);
  }
}

function botsRequest(t) {
  if (t - lastBotRequestAt < BOT_REQUEST_EVERY_MS) return;
  lastBotRequestAt = t;
  const busy = new Set();
  for (const r of requests.values()) if (r.status === 'open') busy.add(r.passengerId);
  for (const ride of rides.values()) if (ACTIVE.has(ride.status)) busy.add(ride.passengerId);

  for (const s of sessions.values()) {
    if (s.isBot || s.rideId || s.until < t) continue;
    const pending = [...requests.values()].filter((r) => r.isBot && fits(s, r)).length;
    if (pending >= 2) continue;
    const roamer = users.get(s.userId);
    const pool = botPassengerIds.filter((id) => !busy.has(id) && (s.genderPref !== 'same' || users.get(id).gender === roamer.gender));
    if (!pool.length) continue;
    const pid = pool[randomInt(pool.length)];

    let pickup; let drop; let km = 0;
    for (let i = 0; i < 12 && km < 1.5; i++) {
      pickup = randomPointNear(s.pos, s.maxDetourKm * 0.6);
      drop = randomPointNear(s.center, s.radiusKm * 0.8);
      km = roadKm(pickup, drop);
    }
    if (km < 1.5 || !inBangalore(pickup) || !inBangalore(drop)) continue;
    createRequest(pid, place(pickup), place(drop), BOT_REQUEST_FLEX_MIN, 'any', true);
    busy.add(pid);
  }
}

// ---------------------------------------------------------------- simulation tick

function tick() {
  const t = now();

  for (const r of requests.values()) {
    if (r.status === 'open' && r.expiresAt < t) {
      r.status = 'expired';
      if (!users.get(r.passengerId)?.isBot) toast(r.passengerId, 'No roamer was free on your route this time. Try again in a bit!');
    }
  }

  for (const [uid, s] of sessions) {
    if (s.isBot) {
      if (!s.rideId) {
        const m = moveToward(s.pos, s.wp, WANDER_STEP_KM);
        s.pos = m.pos;
        if (m.arrived) s.wp = randomPointNear(s.center, s.radiusKm * 0.7);
      }
    } else if (!s.rideId && s.until < t) {
      sessions.delete(uid);
      toast(uid, 'Your roam session ended. Hope it was a good ride!');
    }
  }

  for (const ride of rides.values()) {
    if (!ACTIVE.has(ride.status)) continue;
    const s = sessions.get(ride.roamerId);
    if (!s) continue;
    if (ride.status === 'to_pickup') {
      const m = moveToward(s.pos, ride.pickup, RIDE_STEP_KM);
      s.pos = m.pos;
      if (m.arrived) {
        ride.status = 'arrived';
        ride.arrivedAt = t;
        toast(ride.passengerId, `${users.get(ride.roamerId).name} has arrived at your pickup`);
      }
    } else if (ride.status === 'arrived') {
      if (users.get(ride.roamerId).isBot && t - ride.arrivedAt > BOT_START_DELAY_MS) startRide(ride);
    } else if (ride.status === 'in_progress') {
      const m = moveToward(s.pos, ride.drop, RIDE_STEP_KM);
      s.pos = m.pos;
      if (m.arrived) finishRide(ride);
    }
  }

  if (demoBots) {
    botsAccept(t);
    botsRequest(t);
  }

  for (const [id, r] of requests) if (r.status !== 'open' && t - r.createdAt > PRUNE_AFTER_MS) requests.delete(id);
  for (const [id, r] of rides) if (!ACTIVE.has(r.status) && t - r.createdAt > PRUNE_AFTER_MS) rides.delete(id);

  broadcast();
}

// ---------------------------------------------------------------- views sent to clients

function rideView(ride, uid) {
  const role = uid === ride.roamerId ? 'roamer' : 'passenger';
  const other = users.get(role === 'roamer' ? ride.passengerId : ride.roamerId);
  const pos = sessions.get(ride.roamerId)?.pos ?? null;
  let remainingKm = null;
  if (pos && ride.status === 'to_pickup') remainingKm = roadKm(pos, ride.pickup);
  if (pos && ride.status === 'in_progress') remainingKm = roadKm(pos, ride.drop);
  return {
    id: ride.id, role, status: ride.status, fare: ride.fare, mode: ride.mode,
    pickup: ride.pickup, drop: ride.drop, distanceKm: ride.distanceKm, roamerPos: pos,
    remainingKm: remainingKm == null ? null : +remainingKm.toFixed(1),
    etaMin: remainingKm == null ? null : Math.max(1, Math.round((remainingKm / REAL_SPEED_KMH) * 60)),
    otp: role === 'passenger' ? ride.otp : undefined,
    demoOtp: role === 'roamer' && other?.isBot ? ride.otp : undefined,
    other: publicUser(other), paid: ride.paid, rated: !!ride.ratings[uid],
  };
}

function snapshot(uid) {
  const u = users.get(uid);
  const s = sessions.get(uid);
  const req = openRequestOf(uid);
  const ride = visibleRideOf(uid);
  return {
    time: now(),
    demoBots,
    me: u ? { ...publicUser(u), phone: u.phone } : null,
    session: s ? {
      center: s.center, centerLabel: s.centerLabel, radiusKm: s.radiusKm, mode: s.mode,
      maxDetourKm: s.maxDetourKm, genderPref: s.genderPref, pos: s.pos, endsAt: s.until,
    } : null,
    offers: s && !s.rideId ? offersFor(s) : [],
    request: req ? {
      id: req.id, pickup: req.pickup, drop: req.drop, distanceKm: req.distanceKm, fare: req.fare,
      taxiEst: req.taxiEst, flexMin: req.flexMin, expiresAt: req.expiresAt, fitting: countFitting(req),
    } : null,
    ride: ride ? rideView(ride, uid) : null,
    roamers: [...sessions.values()]
      .filter((x) => x.userId !== uid && !x.rideId && x.until > now() && (demoBots || !x.isBot))
      .map((x) => ({ id: x.userId.slice(0, 8), lat: x.pos.lat, lng: x.pos.lng, mode: x.mode })),
  };
}

// ---------------------------------------------------------------- push (SSE)

function write(uid, event, data) {
  const set = clients.get(uid);
  if (!set?.size) return;
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of set) res.write(msg);
}

const toast = (uid, msg) => write(uid, 'toast', { msg });

function broadcast() {
  for (const uid of clients.keys()) write(uid, 'state', snapshot(uid));
}

function openStream(uid, req, res) {
  const ip = clientIp(req);
  if ((streamsByIp.get(ip) || 0) >= MAX_STREAMS_PER_IP) fail('Too many open connections.', 429);
  res.writeHead(200, {
    'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive',
    'x-accel-buffering': 'no', // don't let hosting proxies buffer the live feed
  });
  if (!users.has(uid)) {
    res.write('event: unknown\ndata: {}\n\n');
    return res.end();
  }
  users.get(uid).lastSeen = now();
  streamsByIp.set(ip, (streamsByIp.get(ip) || 0) + 1);
  res.write('retry: 2000\n\n');
  if (!clients.has(uid)) clients.set(uid, new Set());
  clients.get(uid).add(res);
  write(uid, 'state', snapshot(uid));
  req.on('close', () => {
    const set = clients.get(uid);
    set?.delete(res);
    if (set && !set.size) clients.delete(uid);
    const n = (streamsByIp.get(ip) || 1) - 1;
    if (n > 0) streamsByIp.set(ip, n); else streamsByIp.delete(ip);
    const u = users.get(uid);
    if (u) u.lastSeen = now();
  });
}

// ---------------------------------------------------------------- API

const routes = {
  'GET /healthz': () => ({ ok: true, users: users.size, live: sessions.size }),

  'POST /api/register': (b) => {
    const name = String(b.name || '').trim();
    const phone = String(b.phone || '').replace(/\D/g, '');
    if (name.length < 2) fail('Please enter your name.');
    if (phone.length !== 10) fail('Please enter a 10-digit mobile number.');
    if (!['M', 'F', 'O'].includes(b.gender)) fail('Please select your gender.');
    const u = upsertUser({ ...b, name, phone, isBot: false });
    return { user: publicUser(u) };
  },

  'POST /api/demo': (b) => {
    getUser(b);
    demoBots = !!b.bots;
    return { demoBots };
  },

  'POST /api/roam/start': (b) => {
    const u = getUser(b);
    if (openRequestOf(u.id)) fail('Cancel your ride request before going live.');
    if (activeRideOf(u.id)) fail('Finish your current ride first.');
    const center = place(b.center) || fail('Pick a roam area in Bangalore.');
    const bike = String(b.bike || '').trim();
    const plate = String(b.plate || '').trim().toUpperCase();
    if (!bike || plate.length < 6) fail('Add your bike model and number plate so passengers can find you.');
    if (!b.spareHelmet) fail('Carry a spare helmet for your pillion. Helmets are mandatory for pillion riders in Karnataka.');
    upsertUser({ id: u.id, bike, plate });
    sessions.set(u.id, {
      userId: u.id, center, centerLabel: center.label,
      radiusKm: clamp(b.radiusKm, 2, 10),
      until: now() + clamp(b.minutes, 15, 240) * 60_000,
      mode: ['money', 'company', 'both'].includes(b.mode) ? b.mode : 'both',
      maxDetourKm: clamp(b.maxDetourKm, 1, 5),
      genderPref: b.genderPref === 'same' ? 'same' : 'any',
      pos: place(b.pos) || center,
      rideId: null, startedAt: now(), isBot: false,
    });
    return { ok: true };
  },

  'POST /api/roam/stop': (b) => {
    const u = getUser(b);
    if (sessions.get(u.id)?.rideId) fail('Finish your current ride first.');
    sessions.delete(u.id);
    return { ok: true };
  },

  'POST /api/quote': (b) => {
    const u = getUser(b);
    const pickup = place(b.pickup) || fail('Pick a pickup point in Bangalore.');
    const drop = place(b.drop) || fail('Pick a drop point in Bangalore.');
    const distanceKm = +roadKm(pickup, drop).toFixed(1);
    const probe = {
      passengerId: u.id, pickup, drop, status: 'open', expiresAt: now() + 60_000,
      declinedBy: new Set(), genderPref: b.genderPref === 'same' ? 'same' : 'any',
    };
    return { distanceKm, fare: fuelShare(distanceKm), taxiEst: bikeTaxiEstimate(distanceKm), fitting: countFitting(probe) };
  },

  'POST /api/request': (b) => {
    const u = getUser(b);
    if (sessions.has(u.id)) fail('Go offline from roaming before booking a ride.');
    if (openRequestOf(u.id) || activeRideOf(u.id)) fail('You already have a ride in progress.');
    const pickup = place(b.pickup) || fail('Pick a pickup point in Bangalore.');
    const drop = place(b.drop) || fail('Pick a drop point in Bangalore.');
    if (roadKm(pickup, drop) < 0.5) fail('Pickup and drop are too close. That’s walking distance!');
    const r = createRequest(u.id, pickup, drop, clamp(b.flexMin, 5, 60), b.genderPref === 'same' ? 'same' : 'any');
    return { id: r.id };
  },

  'POST /api/request/cancel': (b) => {
    const r = openRequestOf(getUser(b).id);
    if (r) r.status = 'cancelled';
    return { ok: true };
  },

  'POST /api/offer/accept': (b) => {
    const u = getUser(b);
    const s = sessions.get(u.id) || fail('You’re not live right now.');
    if (s.rideId) fail('You’re already on a ride.');
    const r = requests.get(b.requestId);
    if (!r || !fits(s, r)) fail('This request is no longer available.', 409);
    return { rideId: acceptRequest(s, r).id };
  },

  'POST /api/offer/decline': (b) => {
    const u = getUser(b);
    requests.get(b.requestId)?.declinedBy.add(u.id);
    return { ok: true };
  },

  'POST /api/ride/verify': (b) => {
    const u = getUser(b);
    const ride = activeRideOf(u.id);
    if (!ride || ride.roamerId !== u.id || ride.status !== 'arrived') fail('There’s no pickup waiting for a PIN.');
    if (String(b.otp || '').trim() !== ride.otp) fail('Wrong PIN. Ask the passenger to check their app.');
    startRide(ride);
    return { ok: true };
  },

  'POST /api/ride/cancel': (b) => {
    const u = getUser(b);
    const ride = activeRideOf(u.id) || fail('No active ride to cancel.');
    if (ride.status === 'in_progress') fail('The ride has already started. Use SOS if something is wrong.');
    cancelRide(ride, u.id);
    return { ok: true };
  },

  'POST /api/ride/pay': (b) => {
    const u = getUser(b);
    const ride = visibleRideOf(u.id);
    if (!ride || ride.passengerId !== u.id || ride.status !== 'completed') fail('Nothing to pay for.');
    if (!['upi', 'cash'].includes(b.method)) fail('Choose UPI or cash.');
    ride.paid = b.method;
    toast(ride.roamerId, `${u.name} paid ₹${ride.fare} via ${b.method === 'upi' ? 'UPI' : 'cash'}`);
    return { ok: true };
  },

  'POST /api/ride/rate': (b) => {
    const u = getUser(b);
    const ride = visibleRideOf(u.id);
    if (!ride || ride.status !== 'completed') fail('No finished ride to rate.');
    if (ride.passengerId === u.id && ride.fare > 0 && !ride.paid) fail('Please settle the fuel share first.');
    const tags = Array.isArray(b.tags) ? b.tags.filter((x) => typeof x === 'string').slice(0, 4).map((x) => x.slice(0, 30)) : [];
    rate(ride, u.id, Math.round(clamp(b.stars, 0, 5)), tags);
    return { ok: true };
  },

  'POST /api/ride/sos': (b) => {
    const u = getUser(b);
    const ride = visibleRideOf(u.id) || fail('No ride found.');
    ride.sos.push({ by: u.id, at: now() });
    console.warn(`[SOS] ride ${ride.id} raised by ${u.name} (${u.phone})`);
    return { ok: true };
  },

  'GET /api/trip': (_b, q) => {
    const ride = rides.get(q.get('id')) || fail('Trip not found.', 404);
    const roamer = users.get(ride.roamerId);
    return {
      status: ride.status, pickup: ride.pickup, drop: ride.drop,
      roamerPos: sessions.get(ride.roamerId)?.pos ?? null,
      roamer: { name: roamer.name, bike: roamer.bike, plate: roamer.plate },
      passenger: { name: users.get(ride.passengerId).name },
      startedAt: ride.startedAt, endedAt: ride.endedAt,
    };
  },
};

// ---------------------------------------------------------------- HTTP plumbing

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
};

async function readBody(req) {
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 100_000) fail('Request too large.', 413);
  }
  if (!data) return {};
  try { return JSON.parse(data); } catch { return fail('Invalid JSON.'); }
}

function sendJson(res, status, obj) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
}

async function serveStatic(pathname, res) {
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const file = normalize(join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) fail('Not found', 404);
  let data;
  try { data = await readFile(file); } catch { fail('Not found', 404); }
  res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
  res.end(data);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'GET' && url.pathname === '/api/events') return openStream(url.searchParams.get('uid'), req, res);
    const route = routes[`${req.method} ${url.pathname}`];
    if (route) {
      const ip = clientIp(req);
      rateLimit('api', ip);
      if (url.pathname === '/api/register') rateLimit('register', ip);
      const body = req.method === 'POST' ? await readBody(req) : {};
      const out = await route(body, url.searchParams);
      if (req.method === 'POST') broadcast();
      return sendJson(res, 200, out);
    }
    if (url.pathname.startsWith('/api/')) fail('Not found', 404);
    if (req.method !== 'GET') fail('Method not allowed', 405);
    return await serveStatic(url.pathname, res);
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    if (status === 500) console.error(e);
    if (!res.headersSent) sendJson(res, status, { error: status === 500 ? 'Something went wrong.' : e.message });
  }
});

seedBots();
setInterval(tick, TICK_MS);
setInterval(pruneIdleUsers, 10 * 60_000);
server.listen(PORT, () => {
  console.log(`Pillion prototype running → http://localhost:${PORT}  (demo bots: ${demoBots ? 'on' : 'off'})`);
  const lan = Object.values(networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal);
  for (const i of lan) console.log(`  on your phone (same Wi-Fi): http://${i.address}:${PORT}`);
  console.log('  To install as an app, phones need https. See README → "Install on your phone".');
});
