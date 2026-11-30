// Storage layer.
// - DATABASE_URL set  → Postgres (e.g. Supabase). Survives restarts and deploys.
// - DATABASE_URL unset → in-memory maps, so local development needs zero setup.
// Both implement the same async interface, so server.js doesn't care which one it gets.
//
// Only durable data lives here: people, login sessions, ride history, ratings, SOS events.
// Fast-changing live state (who's roaming, bike positions, open requests) stays in server memory.

const SCHEMA = `
create table if not exists users (
  id           uuid primary key,
  phone        text unique not null,
  name         text not null default '',
  gender       text not null default '',
  vibe         text not null default '',
  bike         text not null default '',
  plate        text not null default '',
  rating_sum   integer not null default 0,
  rating_count integer not null default 0,
  rides        integer not null default 0,
  created_at   timestamptz not null default now(),
  last_seen    timestamptz
);

create table if not exists auth_sessions (
  token_hash text primary key,
  user_id    uuid not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  last_used  timestamptz not null default now()
);
create index if not exists auth_sessions_user_idx on auth_sessions(user_id);

create table if not exists rides (
  id           uuid primary key,
  passenger_id uuid references users(id) on delete set null,
  roamer_id    uuid references users(id) on delete set null,
  bot_name     text,
  status       text not null,
  mode         text,
  fare         integer,
  distance_km  real,
  pickup       jsonb,
  drop_point   jsonb,
  paid         text,
  cancelled_by uuid,
  created_at   timestamptz not null,
  started_at   timestamptz,
  ended_at     timestamptz
);
create index if not exists rides_passenger_idx on rides(passenger_id);
create index if not exists rides_roamer_idx on rides(roamer_id);

create table if not exists ratings (
  id         bigserial primary key,
  ride_id    uuid references rides(id) on delete cascade,
  rater_id   uuid,
  ratee_id   uuid,
  stars      smallint not null,
  tags       text[] not null default '{}',
  created_at timestamptz not null default now()
);

create table if not exists sos_events (
  id         bigserial primary key,
  ride_id    uuid,
  user_id    uuid,
  created_at timestamptz not null default now()
);
`;

const ACTIVE_STATUSES = ['to_pickup', 'arrived', 'in_progress'];
const ts = (ms) => (ms ? new Date(ms) : null);

export async function createStore(databaseUrl) {
  if (!databaseUrl) return memoryStore();
  const { default: pg } = await import('pg');
  const local = /@(localhost|127\.0\.0\.1)[:/]/.test(databaseUrl);
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: 5,
    ssl: local ? false : { rejectUnauthorized: false }, // Supabase/Render use TLS
  });
  pool.on('error', (e) => console.error('[db] idle client error:', e.message));
  await pool.query(SCHEMA);
  return pgStore(pool);
}

// ---------------------------------------------------------------- Postgres

function rowToUser(r) {
  if (!r) return null;
  return {
    id: r.id, phone: r.phone, name: r.name, gender: r.gender, vibe: r.vibe, bike: r.bike, plate: r.plate,
    ratingSum: r.rating_sum, ratingCount: r.rating_count, rides: r.rides,
    createdAt: new Date(r.created_at).getTime(), isBot: false,
  };
}

function pgStore(pool) {
  const q = (text, params) => pool.query(text, params);
  const findUserByPhone = async (phone) => rowToUser((await q('select * from users where phone = $1', [phone])).rows[0]);

  return {
    kind: 'postgres',
    findUserByPhone,
    async getUser(id) {
      return rowToUser((await q('select * from users where id = $1', [id])).rows[0]);
    },
    async createUser({ id, phone }) {
      await q('insert into users (id, phone) values ($1, $2) on conflict (phone) do nothing', [id, phone]);
      return findUserByPhone(phone);
    },
    async saveProfile(u) {
      await q('update users set name=$2, gender=$3, vibe=$4, bike=$5, plate=$6 where id=$1',
        [u.id, u.name, u.gender, u.vibe, u.bike, u.plate]);
    },
    async saveStats(u) {
      await q('update users set rating_sum=$2, rating_count=$3, rides=$4, last_seen=now() where id=$1',
        [u.id, u.ratingSum, u.ratingCount, u.rides]);
    },
    async deleteUser(id) {
      await q('delete from users where id = $1', [id]);
    },
    async createSession(tokenHash, userId) {
      await q('insert into auth_sessions (token_hash, user_id) values ($1, $2)', [tokenHash, userId]);
    },
    async getSessionUser(tokenHash) {
      const { rows } = await q('update auth_sessions set last_used = now() where token_hash = $1 returning user_id', [tokenHash]);
      return rows[0]?.user_id ?? null;
    },
    async deleteSession(tokenHash) {
      await q('delete from auth_sessions where token_hash = $1', [tokenHash]);
    },
    async saveRide(r) {
      await q(`insert into rides (id, passenger_id, roamer_id, bot_name, status, mode, fare, distance_km,
                 pickup, drop_point, paid, cancelled_by, created_at, started_at, ended_at)
               values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
               on conflict (id) do update set status=excluded.status, paid=excluded.paid,
                 cancelled_by=excluded.cancelled_by, started_at=excluded.started_at, ended_at=excluded.ended_at`,
      [r.id, r.passengerId, r.roamerId, r.botName, r.status, r.mode, r.fare, r.distanceKm,
        JSON.stringify(r.pickup), JSON.stringify(r.drop), r.paid, r.cancelledBy,
        ts(r.createdAt), ts(r.startedAt), ts(r.endedAt)]);
    },
    async saveRating({ rideId, raterId, rateeId, stars, tags }) {
      await q('insert into ratings (ride_id, rater_id, ratee_id, stars, tags) values ($1,$2,$3,$4,$5)',
        [rideId, raterId, rateeId, stars, tags]);
    },
    async saveSos(rideId, userId) {
      await q('insert into sos_events (ride_id, user_id) values ($1, $2)', [rideId, userId]);
    },
    async interruptActiveRides() {
      const { rowCount } = await q("update rides set status = 'interrupted' where status = any($1)", [ACTIVE_STATUSES]);
      return rowCount;
    },
    async counts() {
      const { rows } = await q('select (select count(*) from users)::int as users, (select count(*) from rides)::int as rides');
      return rows[0];
    },
  };
}

// ---------------------------------------------------------------- in-memory (local dev)

function memoryStore() {
  const users = new Map();
  const sessions = new Map();
  const rides = new Map();
  const ratings = [];
  const sos = [];
  const copy = (u) => (u ? { ...u } : null);
  const findUserByPhone = async (phone) => copy([...users.values()].find((u) => u.phone === phone));

  return {
    kind: 'memory',
    findUserByPhone,
    async getUser(id) { return copy(users.get(id)); },
    async createUser({ id, phone }) {
      const existing = await findUserByPhone(phone);
      if (existing) return existing;
      const u = { id, phone, name: '', gender: '', vibe: '', bike: '', plate: '', ratingSum: 0, ratingCount: 0, rides: 0, createdAt: Date.now(), isBot: false };
      users.set(id, u);
      return copy(u);
    },
    async saveProfile(u) {
      const s = users.get(u.id);
      if (s) Object.assign(s, { name: u.name, gender: u.gender, vibe: u.vibe, bike: u.bike, plate: u.plate });
    },
    async saveStats(u) {
      const s = users.get(u.id);
      if (s) Object.assign(s, { ratingSum: u.ratingSum, ratingCount: u.ratingCount, rides: u.rides });
    },
    async deleteUser(id) {
      users.delete(id);
      for (const [h, uid] of sessions) if (uid === id) sessions.delete(h);
    },
    async createSession(tokenHash, userId) { sessions.set(tokenHash, userId); },
    async getSessionUser(tokenHash) { return sessions.get(tokenHash) ?? null; },
    async deleteSession(tokenHash) { sessions.delete(tokenHash); },
    async saveRide(r) { rides.set(r.id, { ...r }); },
    async saveRating(r) { ratings.push(r); },
    async saveSos(rideId, userId) { sos.push({ rideId, userId, at: Date.now() }); },
    async interruptActiveRides() { return 0; },
    async counts() { return { users: users.size, rides: rides.size }; },
  };
}
