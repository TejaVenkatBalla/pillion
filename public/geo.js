// Shared geo + pricing helpers (imported by both the server and the browser).

export const BLR_CENTER = { lat: 12.955, lng: 77.62 };
const BLR_BOUNDS = { minLat: 12.75, maxLat: 13.25, minLng: 77.35, maxLng: 77.85 };

export const ROAD_FACTOR = 1.3;       // straight-line → rough road distance
export const FUEL_SHARE_PER_KM = 4;   // ₹/km, cost-sharing (a commuter bike burns ~₹2–3/km)
export const MIN_FARE = 15;
export const MAX_FARE = 99;
export const REAL_SPEED_KMH = 20;     // typical Bangalore bike speed, used for ETAs

export const PLACES = [
  { name: 'Koramangala 5th Block', lat: 12.9352, lng: 77.6245 },
  { name: 'Indiranagar 100 Ft Rd', lat: 12.9719, lng: 77.6412 },
  { name: 'Indiranagar Metro', lat: 12.9784, lng: 77.6408 },
  { name: 'HSR Layout', lat: 12.9116, lng: 77.6474 },
  { name: 'BTM Layout', lat: 12.9166, lng: 77.6101 },
  { name: 'MG Road', lat: 12.9755, lng: 77.6067 },
  { name: 'Church Street', lat: 12.9752, lng: 77.6030 },
  { name: 'Cubbon Park', lat: 12.9763, lng: 77.5929 },
  { name: 'Lalbagh', lat: 12.9507, lng: 77.5848 },
  { name: 'Jayanagar 4th Block', lat: 12.9250, lng: 77.5838 },
  { name: 'JP Nagar', lat: 12.9077, lng: 77.5851 },
  { name: 'Domlur', lat: 12.9610, lng: 77.6387 },
  { name: 'Ulsoor Lake', lat: 12.9830, lng: 77.6200 },
  { name: 'Bellandur', lat: 12.9260, lng: 77.6762 },
  { name: 'Malleshwaram', lat: 13.0035, lng: 77.5710 },
];

const toRad = (d) => (d * Math.PI) / 180;

export function haversineKm(a, b) {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

export const roadKm = (a, b) => haversineKm(a, b) * ROAD_FACTOR;

export const fuelShare = (km) => Math.min(MAX_FARE, Math.max(MIN_FARE, Math.round(km * FUEL_SHARE_PER_KM)));

// Rough commercial bike-taxi fare, for comparison only. Not an official number.
export const bikeTaxiEstimate = (km) => Math.round(20 + 9 * km);

export function moveToward(from, to, stepKm) {
  const d = haversineKm(from, to);
  if (d <= stepKm) return { pos: { lat: to.lat, lng: to.lng }, arrived: true };
  const f = stepKm / d;
  return { pos: { lat: from.lat + (to.lat - from.lat) * f, lng: from.lng + (to.lng - from.lng) * f }, arrived: false };
}

export function randomPointNear(c, radiusKm) {
  const r = radiusKm * Math.sqrt(Math.random());
  const t = Math.random() * 2 * Math.PI;
  return {
    lat: c.lat + (r * Math.cos(t)) / 111,
    lng: c.lng + (r * Math.sin(t)) / (111 * Math.cos(toRad(c.lat))),
  };
}

export function nearestPlace(p) {
  let best = PLACES[0];
  let bestKm = Infinity;
  for (const pl of PLACES) {
    const d = haversineKm(p, pl);
    if (d < bestKm) { bestKm = d; best = pl; }
  }
  return best;
}

export const inBangalore = (p) =>
  !!p && Number.isFinite(p.lat) && Number.isFinite(p.lng) &&
  p.lat >= BLR_BOUNDS.minLat && p.lat <= BLR_BOUNDS.maxLat &&
  p.lng >= BLR_BOUNDS.minLng && p.lng <= BLR_BOUNDS.maxLng;
