# Pillion — Ride Along With Someone Already Riding

*Working name. Prototype-stage product description.*

## One-liner

Pillion connects people who are **already out riding their bike for fun** with people who **need a short, cheap ride**. The rider gets fuel money, company, or both. The passenger pays a fraction of what a bike-taxi costs.

## The problem

**On the rider side:** On any evening in Bangalore, thousands of people take their bikes out with no destination: they're bored, unwinding after work, exploring a new area, or just enjoying the ride. The pillion seat is empty and they pay for all the fuel.

**On the passenger side:** Short trips (2–10 km) on bike taxis like Rapido feel expensive for students, interns and budget-conscious commuters, especially for trips that aren't urgent. Buses are cheap but slow and don't always go where you need. Walking 3 km in Bangalore traffic isn't fun.

**The gap:** Riders already moving through the city with a spare seat, and passengers who'd happily wait a bit longer for a much cheaper ride, have no way of finding each other.

## The solution

A lightweight app with two modes:

### 1. Roamer (the person riding)

- Taps **"I'm out riding"** and sets:
  - **Area / direction:** e.g. "Around Indiranagar → Koramangala" or "anywhere within 5 km of me"
  - **Time window:** e.g. "next 90 minutes"
  - **What they're open to:** 💰 *Fuel money*, 🤝 *Company*, or both
  - **Max detour:** how far they're willing to go out of their way (e.g. 3 km)
  - **Preferences:** passenger gender preference, language, "chatty / quiet"
- Gets nearby ride requests that fit their route and decides whether to take them. No penalties for ignoring or declining. The roamer is **never obligated**: they're out for fun, not on shift.

### 2. Passenger

- Enters pickup, drop and **how flexible they are** ("need to leave within 10 / 20 / 30 min").
- Sees an upfront, low price (see Pricing).
- Gets matched with a roamer heading roughly their way, sees their profile, bike and rating, and confirms.

### Matching logic (core idea)

Unlike Rapido, where a driver goes *anywhere* the customer wants, Pillion matches on **route overlap**:

> Show a request to a roamer only if the passenger's pickup → drop fits inside the roamer's roam area and adds no more than their max detour.

The ride is something the roamer was going to do *anyway*, slightly bent to drop someone off. That's why it can be cheap.

## Pricing

Positioned as **cost-sharing**, not a taxi fare.

| | Rapido bike taxi (approx.) | Pillion (target) |
|---|---|---|
| 5 km trip | ~₹50–70 | ~₹20–30 |
| Basis | Commercial fare | Fuel share + small tip |
| Surge pricing | Yes | No |

*Rapido numbers are rough estimates and need checking against current Bangalore fares.*

- **Suggested model:** a flat ~₹4–5/km fuel share (a commuter bike costs roughly ₹2–3/km in fuel), capped per trip.
- **"Company" rides:** a roamer who only wants company can set the price to ₹0 or "pay what you want".
- **Platform revenue (later):** a small booking fee from the passenger (₹2–5), a premium subscription for roamers (priority visibility, badges), or local brand partnerships (cafés and hangout spots as drop points).

The ~50–60% discount comes from the fact that the rider isn't making a living from this. They're recovering costs on a trip they'd take anyway.

## Who it's for

**Roamers**
- Young working professionals and students who ride for leisure in the evenings or on weekends
- People new to Bangalore who want to meet people and explore
- Anyone who wants their weekend ride to pay for itself

**Passengers**
- Students and interns on tight budgets
- People making non-urgent short trips (to a café, a friend's place, a metro station)
- Last-mile metro connectivity: "drop me from Indiranagar metro to 12th Main"

## Why this is different

| | Rapido / Uber Moto | Carpool apps (Quick Ride, etc.) | **Pillion** |
|---|---|---|---|
| Driver's intent | Earning a living | Commuting to a fixed destination | **Leisure roaming** |
| Driver commitment | Full shift | Fixed daily route | **Zero. Ride when you feel like it** |
| Route | Goes wherever the customer wants | Fixed office route | **Flexible area, small detours** |
| Price | Commercial | Cost-share | **Cost-share, or free for company** |
| Social element | None | Some | **First-class: "company" is a feature** |
| Timing | Peak commute hours | Office hours | **Evenings, weekends, late afternoons** |

Pillion runs at different times and for different reasons than both. It fills the leisure-hours gap.

## Trust & safety (non-negotiable)

Two strangers on one bike with a "company" angle makes safety the product's make-or-break.

- **Verified identity** for everyone (Aadhaar / DigiLocker KYC), and a driving licence and RC check for roamers
- **Gender-preference matching** that either side can turn on (e.g. women-only rides)
- **Live trip sharing** with emergency contacts, an in-app **SOS** button, and trip recording (route + timestamps)
- **Two-way ratings**, with quick removal for misconduct
- **Pillion helmet:** roamers must confirm they carry a second helmet (helmets are mandatory for pillion riders in Karnataka)
- **Clear positioning:** "company" means a friendly chat on the way, not dating or anything else. Community guidelines and reporting tools must reinforce this.

## Prototype (MVP) scope

What to build first to test the core idea:

1. **Sign up / login** (phone OTP) with a basic profile: photo, name, gender, bio, bike details for roamers
2. **Roamer: "Go Live"** with area (map pin + radius), time window, mode (money / company / both), max detour
3. **Passenger: request ride** with pickup, drop, flexibility window, and the price shown upfront
4. **Matching:** show requests to live roamers whose area and detour fit
5. **Accept, then ride:** both see each other on a map, pickup confirmation by OTP, ride start and end
6. **Payment:** UPI deep link or cash (no wallet in the MVP)
7. **Rating** after the ride
8. **Safety basics:** share trip link and SOS button

**Out of scope for the prototype:** in-app wallet, subscriptions, multi-stop rides, cars, chat beyond basic messaging.

## Success metrics for the pilot

- % of passenger requests that get matched within their flexibility window
- Rides per live roamer session
- Repeat usage (roamers going live again within 7 days)
- Average rating and safety incidents (target: zero serious incidents)
- Price perception: passengers saying "much cheaper than Rapido"

## Key risks & open questions

1. **Regulation (biggest risk).** Carrying paying passengers on a private (white-plate) vehicle is restricted under the Motor Vehicles Act, and Karnataka has cracked down hard on bike taxis and private-vehicle carpooling in recent years. Framing it as non-profit **cost-sharing** (fuel share only, no surge, no earnings target) may help, but **get a legal opinion before launch.** This may decide the whole business model.
2. **Insurance.** Personal two-wheeler policies may not cover a passenger who is paying. Explore trip-level insurance partnerships.
3. **Reliability.** Roamers aren't committed, so supply is unpredictable. That's fine if passengers are told up front that it's *flexible and cheap, not guaranteed*. Don't compete with Rapido for urgent rides.
4. **Cold start.** A two-sided marketplace needs density. Launch in 1–2 neighbourhoods (e.g. Koramangala, HSR, Indiranagar) or on a college campus first.
5. **Safety perception.** One bad incident can kill trust. Over-invest here early.
6. **Disintermediation.** Regular pairs might swap numbers and skip the app. That's acceptable early on, but it limits monetisation.
