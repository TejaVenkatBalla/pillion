# Pillion (prototype)

Ride along with people who are already out riding their bikes around Bangalore. Passengers get a cheap ride (a fuel share, or free), and roamers get fuel money, company, or both. See [PRODUCT.md](PRODUCT.md) for the product idea.

**Live at https://pillion.onrender.com**

## Run it locally

```bash
npm install
npm start          # or: npm run dev  (restarts on file changes)
```

Open http://localhost:3000. You need Node 20 or newer. With no configuration it keeps data in memory and shows login codes on screen, so it runs with zero setup.

## Configuration

All settings are environment variables. On Render, set them under **pillion → Environment**.

| Variable | What it does | Default |
|---|---|---|
| `DATABASE_URL` | Postgres connection string. When set, people, logins, ride history and ratings survive restarts. Tables are created automatically on startup. | unset: in memory |
| `OTP_PROVIDER` | `console` shows the login code on screen (prototype only: anyone can sign in as any number). `twilio` sends real SMS. | `console` |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_VERIFY_SID` | Needed when `OTP_PROVIDER=twilio` | none |
| `DEMO_BOTS` | `on` or `off`. Simulated riders and passengers, labelled "🤖 Demo" in the app. | `on` |
| `NODE_ENV` | `production` hides the in-app demo-bot toggle | none |

### Database (Supabase, free)

1. Create a project at [supabase.com](https://supabase.com). Choose the **Mumbai (ap-south-1)** region and save the database password.
2. Click **Connect** at the top of the project, then copy the **Session pooler** connection string (it looks like `postgresql://postgres.xxxx:[YOUR-PASSWORD]@aws-0-ap-south-1.pooler.supabase.com:5432/postgres`). Put your password in place of `[YOUR-PASSWORD]`.
   - Use the *Session pooler*, not the *Direct connection*. The direct connection only works over IPv6, which Render doesn't support.
3. Set it as `DATABASE_URL` on Render and redeploy. `/healthz` should then show `"storage":"postgres"`.

Tables: `users`, `auth_sessions` (only hashes of login tokens are stored), `rides`, `ratings` and `sos_events`. Live state (who's roaming, bike positions, open requests) intentionally stays in memory. If the server restarts mid-ride, that ride is marked `interrupted`.

### Real SMS codes (Twilio Verify)

1. Sign up at [twilio.com](https://www.twilio.com). The trial includes free credit, but can only text numbers you've verified in Twilio.
2. In the Twilio console, go to **Verify → Services → Create**. Copy the Service SID (starts with `VA…`), plus your Account SID and Auth Token.
3. Set `OTP_PROVIDER=twilio` and the three `TWILIO_*` variables on Render.

Twilio Verify handles India's SMS template rules (DLT), so you don't need to register a sender ID. Expect a few rupees per verification.

## Deploying

Render deploys from this repo using [render.yaml](render.yaml). After pushing to `main`, redeploy from the Render dashboard: **pillion → Manual Deploy → Deploy latest commit**.

- **The free tier sleeps after about 15 minutes idle.** The installed app still opens instantly from its cache, but connecting takes up to a minute while the server wakes.
- Installed apps update themselves: the new version loads on the next launch.

## Install on your phone

Pillion is a Progressive Web App: it installs to your home screen with its own icon, opens full-screen and stays signed in. Open the live link on your phone and:
- **Android (Chrome):** tap the **Install** banner, or ⋮ menu → **Install app**.
- **iPhone (Safari):** Share → **Add to Home Screen** → Add.

To test your *laptop's* server on your phone, phones need https. Run `cloudflared tunnel --url http://localhost:3000` (install it with `brew install cloudflared`) and open the `trycloudflare.com` link it prints. Anyone with that link can reach your laptop's server while the tunnel runs.

## Try it

Sign in with any Indian mobile number. In demo mode the code is shown on screen. Returning numbers go straight in, and new numbers set up a profile (name, gender, chatty or quiet).

**Solo, with demo bots.** About 10 simulated roamers (🤖 Demo) drift around Koramangala, Indiranagar, HSR, MG Road and other areas.
- **As a passenger (Ride tab):** pick a pickup and drop, then tap *Find a roamer*. If no real person accepts within about 7 seconds, a bot does. Share your PIN, ride, pay (simulated) and rate.
- **As a roamer (Roam tab):** set an area, radius, time, mode (💰 / 🤝 / ✨) and detour, then go live. Simulated passengers send requests on your route. Accept one, enter their PIN (shown for demo passengers), drop them off and rate.

**Two real people.** Use two browsers, or a normal window and a private one, signed in with different numbers. One goes live in **Roam**, the other requests in **Ride** with the pickup inside the roamer's detour range.

## What's in the prototype

| Area | What it does |
|---|---|
| Login | Phone number and a 6-digit code (expires after 5 minutes, at most 5 tries, rate-limited per number and per IP). Login tokens are random and stored only as hashes. Sign out, and delete your account from the profile. |
| Roamer | Go live with roam area, radius, duration, mode (fuel money / company / both), max detour and gender preference. Requires bike, plate and a spare-helmet confirmation. |
| Passenger | Pickup and drop from preset areas, a map pin or GPS. Flexibility window, a live quote with a bike-taxi comparison, and a count of roamers who could take the ride. |
| Matching | A request is shown to a roamer only if the pickup is within their max detour and the drop is inside their roam area, with gender preferences respected on both sides. The first to accept gets it. Humans get about 7 seconds before bots. |
| Pricing | Fuel share of ₹4/km (minimum ₹15, maximum ₹99). Free if the roamer's mode is *company*. |
| Ride | The bike heads to the pickup, then a PIN check, then the ride to the drop. Either side can cancel before the ride starts. If the roamer cancels, the passenger is put back in the queue. |
| Safety | Ride PIN, shareable live-trip page (`/trip.html?id=…`), SOS (tel:112, logged to the database), two-way ratings. |

## Architecture

- `server.js`: plain `node:http` server with the API, matching, ride lifecycle and bots. It pushes a personalised snapshot to every phone once a second over Server-Sent Events.
- `lib/store.js`: storage. Postgres when `DATABASE_URL` is set, in memory otherwise, both with the same interface.
- `lib/otp.js`: login codes. On-screen demo codes, or Twilio Verify.
- `public/app.js`: vanilla JS single-page app with a Leaflet map and a bottom-sheet UI. `public/geo.js` holds distance and pricing helpers shared with the server.
- `public/sw.js` and `manifest.webmanifest`: the installable app (PWA).

## Known shortcuts (prototype only)

- Distances are straight-line × 1.3, not real road routing. Bikes move in straight lines at about 10× real speed.
- Payments are simulated. There are no ID checks (KYC) yet. Bike-taxi prices are rough estimates for comparison only.
- Live state lives in a single server's memory, so it can't run as several copies yet. Redis would be the next step for that.
