# Scavengah

> Real places. Real challenges. Play dead later.

A zero-bloat, mobile-first scavenger hunt generator. Pick a start point, a time budget and a vibe, and Scavengah builds a walkable loop of **real, Google Maps-confirmed places** with silly challenges. One co-op team of 1-4 players shares a live hunt, timer, score and photo gallery. No accounts.

Live: https://scavengah.cfegela.workers.dev

The full design lives in [`Scavengah — Architecture & Build Plan.txt`](./Scavengah%20%E2%80%94%20Architecture%20%26%20Build%20Plan.txt).

## Status

v1 (co-op edition) is feature-complete except the optional stretch goal.

| Phase | Scope | Status |
|---|---|---|
| 1 | Worker + Hono + D1 schema, geo-hint/geocode, setup UI with GPS / address search | done |
| 2 | Gemini + Maps-grounded hunt generator, radius math, Haversine filter, room codes | done |
| 3 | Join / start / state API, lobby (code, invite link, QR, roster), 5s polling, session restore | done |
| 4 | Stop cards, task completion, Leaflet map + own GPS dot, photo pipeline to R2, offline queue | done |
| 5 | Host finish, finish screen (score, per-player stats, gallery), shareable recap collage | done |
| - | AI photo judge (stretch goal) | not built |

Deferred by design (see the plan, section 8): competing teams, Durable Object websockets, accounts, live teammate GPS sharing.

## Stack

- **Cloudflare Workers + Hono**: one Worker serves the static PWA (Workers Static Assets) and `/api/*`
- **D1 (SQLite)**: hunts, players, stops, photo metadata, rate-limit counters
- **R2**: compressed JPEGs, 7-day expiry lifecycle rule
- **Gemini API with Google Maps grounding**: generates stops from live Maps data
- **Leaflet + OpenStreetMap**: the live hunt map
- Vanilla ES modules on the client (no build step), `qrcode-generator` vendored in `public/vendor/`

## How it works

- **Choosing a start:** GPS only when the host taps "Use My Location"; otherwise they search for a full street address and pick a result, which fills the search bar and becomes the start point. Editing the bar clears the selection so what is shown is always what is used.
- **Generation:** the search radius is `min(maxDistance / 2.2, hours * speed)`. Gemini proposes stops with Maps grounding. The server then snaps each stop to Maps' real coordinates, drops stops Maps didn't confirm, and Haversine-filters anything beyond `radius * 1.25`. Malformed JSON from the model is repaired, with one retry.
- **Co-op sync:** clients poll `GET /api/hunts/:code` every 5s (paused when the tab is hidden, immediate on action or `visibilitychange`). Timers derive from `started_at` with server clock-skew correction. Stops stay hidden in the lobby.
- **Joining:** the 4-player cap and unique display names are enforced atomically in a single SQL insert. Players hold an opaque token in `localStorage`; only its SHA-256 hash is stored.
- **Photos:** camera capture, resize to 1024px, JPEG 0.75, saved to IndexedDB, uploaded with retry. Client-generated ids make retries idempotent. Photo URLs are unguessable UUID capability links (cacheable, expire in 7 days).
- **Finishing:** the host ends the hunt; otherwise it auto-finishes 15 minutes after the time budget. Queued photos are still accepted for 30 minutes afterward (gallery only, score is locked).
- **Privacy:** each phone shows only its own GPS dot. No coordinates are sent to the server.
- **Cost guard:** hunt generation is rate limited per IP (3/minute, 20/hour) in D1, because each hunt costs a Gemini call.

## API

| Method & path | Auth | Purpose |
|---|---|---|
| `GET /api/geo-hint` | none | Approximate city from `request.cf` (currently unused by the UI) |
| `GET /api/geocode?q=` | none | Nominatim proxy |
| `POST /api/hunts` | none (rate limited) | Generate and create a hunt, returns code and host token |
| `POST /api/hunts/:code/join` | none | Join (max 4), returns player token |
| `POST /api/hunts/:code/start` | host | Start the timer |
| `GET /api/hunts/:code` | player | Full live state |
| `POST /api/hunts/:code/stops/:id/complete` | player | Complete or undo a challenge or bonus |
| `PUT /api/hunts/:code/stops/:id/photo?task=` | player | Upload a JPEG (500 KB max) |
| `POST /api/hunts/:code/finish` | host | End the hunt |
| `GET /api/photos/:huntId/:stopId/:file` | capability URL | Stream a photo from R2 |

Authenticated routes take `Authorization: Bearer <player_token>`.

## Local development

Requires Node 20+ and a Gemini API key.

```bash
npm install
npm run db:local                      # apply migrations to the local D1
printf 'GEMINI_API_KEY=your-key\nGEMINI_MODEL=gemini-3.5-flash-lite\n' > .dev.vars   # gitignored
npm run dev                           # http://localhost:8787
npm test                              # unit tests (geo, JSON repair, grounding)
npm run typecheck
```

> **Maps grounding needs billing.** The `googleMaps` tool returns `429 quota exceeded` on free-tier keys. Enable billing on the Google Cloud project that owns the key and check current Maps grounding pricing. `gemini-2.5-flash` is closed to new accounts; the default model is `gemini-3.5-flash-lite` (override with `GEMINI_MODEL`).

For offline testing without a key, set `GEMINI_BASE_URL` in `.dev.vars` to a mock server that speaks the `generateContent` response shape.

## Deploying

One-time setup on a Cloudflare account:

```bash
npx wrangler login
npx wrangler d1 create scavengah          # paste database_id into wrangler.toml
npx wrangler r2 bucket create scavengah-photos
npx wrangler r2 bucket lifecycle add scavengah-photos expire-7d --expire-days 7 --force
npm run db:remote                         # apply migrations remotely
npx wrangler secret put GEMINI_API_KEY
```

Then `npm run deploy`. R2 must be enabled in the Cloudflare dashboard first. After deploying, confirm new API routes respond; if one 404s, deploy again.

## Layout

```
src/
  index.ts            Worker entry: geo-hint, geocode, photo streaming, static fallback
  routes/hunts.ts     create / join / start / state / complete / photo / finish
  lib/                geo math, Gemini client, grounding, JSON repair, ids, Zod schemas
migrations/           D1 schema (0001 init, 0002 rate limits)
public/               PWA: landing, setup, lobby, active hunt, finish/recap
  hunt.js             /h/CODE router, polling, lobby, join
  active.js           stop cards, map, completion
  finish.js, recap.js finish screen and canvas recap collage
  photo.js            compress, IndexedDB queue, retrying uploader
test/                 node:test unit tests
```
