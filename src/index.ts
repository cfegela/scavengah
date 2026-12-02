import { Hono } from "hono";
import { hunts } from "./routes/hunts";
import { UUID_RE } from "./lib/schema";

export type Env = {
  DB: D1Database;
  PHOTOS: R2Bucket;
  ASSETS: Fetcher;
  GEMINI_API_KEY: string;
  GEMINI_MODEL?: string;
  GEMINI_BASE_URL?: string; // test override
  PHOTO_JUDGE?: string;     // set to "off" to disable the AI photo judge
  MAPBOX_TOKEN?: string;    // public, URL-restricted pk. token (wrangler secret, kept out of git)
};

const app = new Hono<{ Bindings: Env }>();

// Client config. The Mapbox token is public by design (URL-restricted in the Mapbox account); it is
// served from here only so it stays out of the repo.
app.get("/api/config", (c) => {
  c.header("cache-control", "public, max-age=300");
  return c.json({ mapbox_token: c.env.MAPBOX_TOKEN ?? null });
});

// Rough, IP-based center for the setup map preview only (never a final anchor).
app.get("/api/geo-hint", (c) => {
  const cf = (c.req.raw as any).cf ?? {};
  return c.json({
    lat: Number(cf.latitude) || 39.8283,
    lng: Number(cf.longitude) || -98.5795,
    city: cf.city ?? null,
    region: cf.region ?? null,
    approximate: !cf.latitude,
  });
});

// Nominatim proxy: returns up to 5 { label, lat, lng }.
app.get("/api/geocode", async (c) => {
  const q = (c.req.query("q") ?? "").trim();
  if (q.length < 2 || q.length > 200) return c.json({ error: "Query must be 2-200 characters" }, 400);
  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.search = new URLSearchParams({ q, format: "jsonv2", limit: "5" }).toString();
  const res = await fetch(url, {
    headers: { "User-Agent": "Scavengah/0.1 (scavenger hunt app)" },
    cf: { cacheTtl: 86400, cacheEverything: true },
  } as RequestInit);
  if (!res.ok) return c.json({ error: "Geocoder unavailable" }, 502);
  const rows = (await res.json()) as { display_name: string; lat: string; lon: string }[];
  return c.json(rows.map((r) => ({ label: r.display_name, lat: +r.lat, lng: +r.lon })));
});

app.route("/api/hunts", hunts);

// Photo URLs are unguessable capability links (random UUIDs, 7-day expiry), so <img> tags
// can load them without custom headers and they stay cacheable.
app.get("/api/photos/:huntId/:stopId/:file", async (c) => {
  const { huntId, stopId, file } = c.req.param();
  const m = file.match(/^([0-9a-f-]{36})\.jpg$/);
  if (!m || !UUID_RE.test(huntId) || !UUID_RE.test(stopId) || !UUID_RE.test(m[1])) return c.json({ error: "Not found" }, 404);
  const obj = await c.env.PHOTOS.get(`hunts/${huntId}/${stopId}/${file}`);
  if (!obj) return c.json({ error: "Not found" }, 404);
  return new Response(obj.body, {
    headers: { "content-type": "image/jpeg", "cache-control": "public, max-age=86400", "x-content-type-options": "nosniff" },
  });
});

app.notFound((c) => (c.req.path.startsWith("/api/") ? c.json({ error: "Not found" }, 404) : c.env.ASSETS.fetch(c.req.raw)));

export default app;
