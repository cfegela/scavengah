# Scavengah

> Real places. Real challenges. Play dead later.

A zero-bloat, mobile-first scavenger hunt generator. Pick a start point, a time budget and a vibe, and Scavengah builds a walkable loop of **real, Google Maps-confirmed places** with silly challenges. One co-op team of 1-4 players shares a live hunt, timer, score and photo gallery. No accounts.

Live: https://scavengah.com

The original design lives in [`Scavengah — Architecture & Build Plan.txt`](./Scavengah%20%E2%80%94%20Architecture%20%26%20Build%20Plan.txt). The app has since diverged in a few places: there is no setup map or pin drop (address search instead), no hunt-code entry field (join by invite link or QR only), durations are 1, 2 or 3 hours in the UI, and the AI photo judge shipped.

## Status

v1 (co-op edition) is feature-complete, including the optional AI photo judge.

| Phase | Scope | Status |
|---|---|---|
| 1 | Worker + Hono + D1 schema, geo-hint/geocode, setup UI with GPS / address search | done |
| 2 | Gemini + Maps-grounded hunt generator, radius math, Haversine filter, short hunt codes | done |
| 3 | Join / start / state API, lobby (invite link, QR, roster), 5s polling, session restore | done |
| 4 | Stop cards, task completion, Leaflet map + own GPS dot, photo pipeline to R2, offline queue | done |
| 5 | Host finish, finish screen (score, per-player stats, gallery), shareable recap collage | done |
| - | AI photo judge: playful Gemini vision commentary on photo challenges (optional, can be switched off) | done |

Deferred by design (see the plan, section 8): competing teams, Durable Object websockets, accounts, live teammate GPS sharing.

## Stack

- **Cloudflare Workers + Hono**: one Worker serves the static PWA (Workers Static Assets) and `/api/*`
- **D1 (SQLite)**: hunts, players, stops, photo metadata, rate-limit counters
- **R2**: compressed JPEGs, 7-day expiry lifecycle rule
- **Gemini API with Google Maps grounding**: generates stops from live Maps data
- **Leaflet + Mapbox tiles** (`streets-v12`): the live hunt map
- Vanilla ES modules on the client (no build step), `qrcode-generator` vendored in `public/vendor/`

## How it works

- **Choosing a start:** GPS only when the host taps "Use My Location"; otherwise they search for a full street address and pick a result, which fills the search bar and becomes the start point. Editing the bar clears the selection so what is shown is always what is used. Duration is 1, 2 or 3 hours in the UI (default 2); the API accepts 30-240 minutes.
- **Generation:** the search radius is `min(maxDistance / 2.2, hours * speed)`. Gemini proposes stops with Maps grounding. The server then snaps each stop to Maps' real coordinates, drops stops Maps didn't confirm, and Haversine-filters anything beyond `radius * 1.25`. Malformed JSON from the model is repaired, with one retry.
- **Challenges:** each stop has a main challenge and an optional bonus, each either `photo` (proof by camera, commented on by the AI photo judge) or `text` (typed answer). Honor-system `action` challenges were retired: the prompt asks only for photo or text, and any `action` the model still returns is converted to `photo` by the schema. Hunts created earlier still show their action challenges with a "We did it!" button.
- **Co-op sync:** clients poll `GET /api/hunts/:code` every 5s (paused when the tab is hidden, immediate on action or `visibilitychange`). Timers derive from `started_at` with server clock-skew correction. Stops stay hidden in the lobby.
- **Joining:** teammates join through the invite link (`/h/CODE`) or its QR code; there is no code-entry field. The 4-player cap and unique display names are enforced atomically in a single SQL insert. Players hold an opaque token in `localStorage`; only its SHA-256 hash is stored.
- **Photos:** camera capture, resize to 1024px, JPEG 0.75, saved to IndexedDB, uploaded with retry. Client-generated ids make retries idempotent. Photo URLs are unguessable UUID capability links (cacheable, expire in 7 days).
- **Finishing:** the host ends the hunt; otherwise it auto-finishes 15 minutes after the time budget. Queued photos are still accepted for 30 minutes afterward (gallery only, score is locked).
- **Map:** Leaflet with Mapbox `streets-v12` raster tiles. The Mapbox token is a public `pk.` token, URL-restricted in the Mapbox account, kept out of the repo as the `MAPBOX_TOKEN` Worker secret and served to the page by `GET /api/config` when the map first opens. The map's credits show only the required "© Mapbox © OpenStreetMap" (Leaflet's prefix is turned off). To rotate the token, run `wrangler secret put MAPBOX_TOKEN` again; no redeploy is needed.
- **Privacy:** each phone shows only its own GPS dot. No coordinates are sent to the server.
- **AI photo judge:** after a photo uploads (the response returns first), Gemini vision compares it to the challenge and writes a one-line quip plus a verdict. The verdict gates the points: with the judge on, a photo task's points wait for the verdict ("The judge is studying your photo…") and are awarded when it accepts. A "not convinced" verdict holds them and shows an "Overrule the judge" button; overruling awards them to the photo's uploader while the hunt is active. If the judge fails or times out (20s), the points are awarded anyway, so a broken judge never blocks anyone. Each photo task shows its own photos and the judge's notes on the stop card, under its photo button (photos record their task, see `migrations/0004_photo_task.sql`). Each call logs its token counts (`photo-judge verified=… tokens in=… out=…`, visible in `wrangler tail`) so the real cost can be measured. About 1.2k tokens in and 30 out per photo in testing. Disable it with `PHOTO_JUDGE=off` (in `.dev.vars` locally; in the `[vars]` block of `wrangler.toml` for production, then redeploy).
- **Generating screen:** hunt generation is one opaque model call (about 4-7s in testing), so the progress bar is time-based: it eases toward ~92% and never reaches 100% on its own, then sprints to the end when the hunt arrives. If generation fails (for example "Couldn't find enough nearby stops"), the form comes back and the message shows in a modal. The modal is a plain overlay positioned over `window.visualViewport`, not a `<dialog>` or `position:fixed`, because on phones an open keyboard or zoom offsets the visual viewport and fixed elements landed lower-right, half off screen.
- **Cost guard:** hunt generation is rate limited per IP (3/minute, 20/hour) in D1, because each hunt costs a Gemini call.

## API

| Method & path | Auth | Purpose |
|---|---|---|
| `GET /api/config` | none | Client config: the public Mapbox token |
| `GET /api/geo-hint` | none | Approximate city from `request.cf` (currently unused by the UI) |
| `GET /api/geocode?q=` | none | Nominatim proxy |
| `POST /api/hunts` | none (rate limited) | Generate and create a hunt, returns code and host token |
| `POST /api/hunts/:code/join` | none | Join (max 4), returns player token |
| `POST /api/hunts/:code/start` | host | Start the timer |
| `GET /api/hunts/:code` | player | Full live state |
| `POST /api/hunts/:code/stops/:id/complete` | player | Complete or undo a challenge or bonus |
| `PUT /api/hunts/:code/stops/:id/photo?task=` | player | Upload a JPEG (500 KB max) |
| `POST /api/hunts/:code/finish` | host | End the hunt |
| `POST /api/hunts/:code/photos/:photoId/overrule` | player | Overrule the AI judge's "not convinced" verdict (awards the held points) |
| `GET /api/photos/:huntId/:stopId/:file` | capability URL | Stream a photo from R2 |

Authenticated routes take `Authorization: Bearer <player_token>`.

## Local development

Requires Node 20+ and a Gemini API key.

```bash
npm install
npm run db:local                      # apply migrations to the local D1
printf 'GEMINI_API_KEY=your-key\nGEMINI_MODEL=gemini-3.5-flash-lite\nMAPBOX_TOKEN=pk.your-token\n' > .dev.vars   # gitignored
npm run dev                           # http://localhost:8787
npm test                              # unit tests (geo, JSON repair, grounding)
npm run typecheck
```

> **Maps grounding needs billing.** The `googleMaps` tool returns `429 quota exceeded` on free-tier keys. Enable billing on the Google Cloud project that owns the key and check current Maps grounding pricing. `gemini-2.5-flash` is closed to new accounts; the default model is `gemini-3.5-flash-lite` (override with `GEMINI_MODEL`).

For map tiles locally, the Mapbox token's allowed URLs must include `http://localhost:8787`.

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
npx wrangler secret put MAPBOX_TOKEN     # public pk. token, URL-restricted to your domain
```

Then `npm run deploy`. R2 must be enabled in the Cloudflare dashboard first.

The custom domain (`scavengah.com` and `www.scavengah.com`) is declared in `wrangler.toml` under `routes` and is created on deploy; the domain's zone must be in the same Cloudflare account. `www` redirects to the apex with a small inline script in `public/index.html`. `workers_dev = false` disables the default `*.workers.dev` address, so the custom domains are the only way in.

For later releases: if a release adds a migration, run `npm run db:remote` **before** `npm run deploy` (the new code expects the new columns). After deploying, confirm new API routes respond; once a deploy skipped the Worker code and a second `npm run deploy` fixed it.

## Layout

```
src/
  index.ts            Worker entry: config, geo-hint, geocode, photo streaming, static fallback
  routes/hunts.ts     create / join / start / state / complete / photo / finish / overrule, photo judge runner
  lib/                geo math, Gemini client, grounding, photo judge, JSON repair, ids, Zod schemas
migrations/           D1 schema (0001 init, 0002 rate limits, 0003 photo judge overrule)
public/               PWA (no build step)
  index.html          landing page, setup form and generating screen; picks the screen by URL
  setup.js            /new: location + hunt options, generate, progress bar, error modal
  hunt.js             /h/CODE: join, lobby, polling, screen switching
  active.js           stop cards, map, completion, judge notes
  dom.js              tiny element builder (text only, never parsed as HTML)
  finish.js, recap.js finish screen and canvas recap collage
  photo.js            compress, IndexedDB queue, retrying uploader
test/                 node:test unit tests
```
