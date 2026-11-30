# Pillion (prototype)

Ride along with people who are already out riding their bikes around Bangalore. Passengers get a cheap ride (a fuel share, or free), and roamers get fuel money, company, or both. See [PRODUCT.md](PRODUCT.md) for the product idea.

## Run it

```bash
npm start          # or: npm run dev  (restarts on file changes)
```

Open http://localhost:3000. It needs Node 20 or newer and has no npm dependencies. Maps come from OpenStreetMap, so you need internet access.

To try it from your phone on the same Wi-Fi, open `http://<your-laptop-ip>:3000`. "Use my current location" only works on localhost or HTTPS.

## Permanent link (Render)

**Live at https://pillion.onrender.com**

The app is deployed as a free Render web service from this repo (see [render.yaml](render.yaml)). Render pulls from the public repo URL, so after pushing to `main`, redeploy from the Render dashboard: **pillion → Manual Deploy → Deploy latest commit**.

- **Free tier sleeps after about 15 minutes idle.** The installed app still opens instantly from its cache, but connecting takes up to a minute while the server wakes.
- **State is in memory**, so every deploy or sleep resets users, rides and ratings. People sign up again automatically when they reopen the app.
- It's public: anyone with the link can use it. There are per-IP rate limits, but no real login yet.

To set it up from scratch: push this repo to GitHub, then in Render go to **New → Blueprint**, pick the repo and click **Apply**.

## Install on your phone

Pillion is a Progressive Web App: it installs to your home screen with its own icon, opens full-screen and stays signed in. Open the Render link on your phone and:
- **Android (Chrome):** tap the **Install** banner, or ⋮ menu → **Install app**.
- **iPhone (Safari):** Share → **Add to Home Screen** → Add.

To test on your phone against your *laptop* instead (for example while developing), phones still need https:

**Option A: HTTPS tunnel (works on Android and iPhone, on any network)**
```bash
brew install cloudflared                      # one time
npm start                                     # terminal 1
cloudflared tunnel --url http://localhost:3000   # terminal 2: prints https://<random>.trycloudflare.com
```
Open that https link on your phone, then:
- **Android (Chrome):** tap the **Install** banner, or ⋮ menu → **Install app**.
- **iPhone (Safari):** Share → **Add to Home Screen** → Add.

⚠️ Anyone with the tunnel link can open the prototype while the tunnel runs, and there's no real login. Stop it with Ctrl+C when you're done.

**Option B: same Wi-Fi, no tunnel (iPhone only)**
Open `http://<laptop-ip>:3000` in Safari (the server prints the address on startup), then Share → **Add to Home Screen**. It opens full-screen, but without offline caching, and GPS "use my location" won't work over http. On Android, plain http only gives you a bookmark, not an installed app.

## Try it

The OTP is always **1234**. Each browser tab is a separate user.

**Solo, with demo bots (the default).** About 10 simulated roamers drift around Koramangala, Indiranagar, HSR, MG Road and other areas.
- **As a passenger (Ride tab):** pick a pickup and drop, check the price against a bike taxi, then tap *Find a roamer*. If no real user accepts within about 7 seconds, a bot does. Watch the bike come to you, share your PIN, ride, pay (simulated) and rate.
- **As a roamer (Roam tab):** set an area, radius, time, mode (💰 / 🤝 / ✨) and detour, then go live. Simulated passengers send requests on your route every few seconds. Accept one, ride to the pickup, enter the PIN (shown in demo mode), drop them off and rate.

**Two real people.** Open two tabs (or a normal window and an incognito one). Sign up as different people. One goes live in **Roam**, the other requests in **Ride** with the pickup inside the roamer's detour range. You can turn demo bots off from the profile menu so they don't take the request.

## What's in the prototype

| Area | What it does |
|---|---|
| Onboarding | Name, phone, gender (for same-gender matching) and ride vibe (chatty or quiet). The OTP is a stub. |
| Roamer | Go live with roam area, radius, duration, mode (fuel money / company / both), max detour and gender preference. Requires bike, plate and a spare-helmet confirmation. |
| Passenger | Pickup and drop from preset areas, a map pin or GPS. Flexibility window (10, 20 or 30 min), live quote with a bike-taxi comparison, and a count of roamers who could take the ride. |
| Matching | A request is shown to a roamer only if the pickup is within their max detour and the drop is inside their roam area, with gender preferences respected on both sides. The first roamer to accept gets it. Humans get about 7 seconds before bots. |
| Pricing | Fuel share of ₹4/km (minimum ₹15, maximum ₹99). Free if the roamer's mode is *company*. |
| Ride | Bike moves toward the pickup, then a PIN check, then the ride to the drop. Either side can cancel before the ride starts. If the roamer cancels, the passenger is put back in the queue. |
| Safety | Ride PIN, shareable live-trip page (`/trip.html?id=…`), SOS modal (tel:112, flags the ride), two-way ratings. |
| After the ride | Simulated UPI or cash payment, star rating and tags. |

## Architecture

- `server.js`: plain `node:http` server. All state is in memory and is lost on restart. Clients reconnect and re-register automatically. It pushes a personalised snapshot to every client once a second over Server-Sent Events. A 1-second simulation tick moves bikes, expires requests and runs the bots.
- `public/geo.js`: distance, pricing and place helpers shared by the server and the browser.
- `public/app.js`: vanilla JS single-page app with a Leaflet map and a bottom-sheet UI.
- `public/trip.html`: public live-tracking page for trip sharing.

## Known shortcuts (prototype only)

- Distances are straight-line × 1.3, not real road routing. Bikes move in straight lines at about 10× real speed.
- No real OTP, KYC, payments or persistence. Bike-taxi prices are rough estimates for comparison only.
- No authentication beyond a user id held in the tab's session storage. Don't expose this server publicly.
