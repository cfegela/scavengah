import { Hono } from "hono";
import type { Env } from "../index";
import { CompleteInput, CreateHuntInput, JoinInput, UUID_RE } from "../lib/schema";
import { filterByRadius, radiusMiles } from "../lib/geo";
import { generateHunt } from "../lib/gemini";
import { judgeEnabled, judgePhoto } from "../lib/judge";
import { groundStop } from "../lib/grounding";
import { hashToken, newToken, roomCode } from "../lib/ids";

export const hunts = new Hono<{ Bindings: Env }>();
const MIN_STOPS = 3;
const LIMIT_PER_MINUTE = 3;
const LIMIT_PER_HOUR = 20;

hunts.post("/", async (c) => {
  const parsed = CreateHuntInput.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid hunt setup", issues: parsed.error.issues }, 400);
  const input = parsed.data;
  if (!c.env.GEMINI_API_KEY) return c.json({ error: "Server is missing GEMINI_API_KEY" }, 500);

  // Gemini calls cost money: cap per-IP generation (atomic insert-if-under-limit).
  const ipKey = await hashToken("ip:" + (c.req.header("cf-connecting-ip") ?? "unknown"));
  const nowMs = Date.now();
  const slot = await c.env.DB.prepare(
    `INSERT INTO rate_limits (key, ts) SELECT ?1, ?2
     WHERE (SELECT COUNT(*) FROM rate_limits WHERE key = ?1 AND ts > ?2 - 60000) < ${LIMIT_PER_MINUTE}
       AND (SELECT COUNT(*) FROM rate_limits WHERE key = ?1 AND ts > ?2 - 3600000) < ${LIMIT_PER_HOUR}`)
    .bind(ipKey, nowMs).run();
  if (!slot.meta.changes) return c.json({ error: "Too many hunts too fast. Give it a minute and try again." }, 429);
  c.executionCtx.waitUntil(c.env.DB.prepare("DELETE FROM rate_limits WHERE ts < ?").bind(nowMs - 3600000).run());

  const radius = radiusMiles(input.mode, input.max_distance_miles, input.duration_minutes);

  let generated;
  try {
    generated = await generateHunt(c.env.GEMINI_API_KEY, c.env.GEMINI_MODEL || "gemini-3.5-flash-lite", input, radius, c.env.GEMINI_BASE_URL || undefined);
  } catch (e) {
    console.error("generation failed", e);
    return c.json({ error: "Couldn't generate a hunt right now. Please try again." }, 502);
  }

  // Snap stops to Maps' real coordinates, then range-filter. Prefer Maps-confirmed places;
  // only keep unconfirmed ones if we'd otherwise fall below the minimum.
  const snapped = generated.hunt.stops.map((st) => groundStop(st, generated.places));
  const inRange = filterByRadius(snapped, input.anchor, radius).sort((a, b) => a.order - b.order);
  const confirmed = inRange.filter((st) => st.grounded);
  const chosen = confirmed.length >= MIN_STOPS ? confirmed : inRange;
  if (chosen.length < MIN_STOPS) {
    return c.json({ error: "Couldn't find enough nearby stops. Try a longer duration, bigger distance, or a busier start point." }, 422);
  }

  const now = new Date().toISOString();
  const huntId = crypto.randomUUID();
  const playerId = crypto.randomUUID();
  const token = newToken();
  const tokenHash = await hashToken(token);
  const stops = chosen.map((s, i) => ({
    id: crypto.randomUUID(), order: i + 1, name: s.name, lat: s.lat, lng: s.lng,
    maps_url: s.maps_url, blurb: s.blurb,
    challenge: s.challenge, bonus: s.bonus ?? null,
  }));

  // Collision-checked code: retry if the UNIQUE constraint trips.
  for (let attempt = 0; attempt < 8; attempt++) {
    const code = roomCode();
    const batch = [
      c.env.DB.prepare(`INSERT INTO hunts (id, code, title, anchor_label, anchor_lat, anchor_lng, duration_minutes, mode, max_distance_miles, vibe, status, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,'lobby',?)`)
        .bind(huntId, code, generated.hunt.title, input.anchor.label, input.anchor.lat, input.anchor.lng,
          input.duration_minutes, input.mode, input.max_distance_miles, input.vibe, now),
      c.env.DB.prepare(`INSERT INTO players (id, hunt_id, token_hash, display_name, is_host, joined_at) VALUES (?,?,?,?,1,?)`)
        .bind(playerId, huntId, tokenHash, input.name, now),
      ...stops.map((s) =>
        c.env.DB.prepare(`INSERT INTO stops (id, hunt_id, stop_order, name, lat, lng, maps_url, blurb, challenge_type, challenge_prompt, challenge_points, bonus_type, bonus_prompt, bonus_points)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
          .bind(s.id, huntId, s.order, s.name, s.lat, s.lng, s.maps_url, s.blurb,
            s.challenge.type, s.challenge.prompt, s.challenge.points,
            s.bonus?.type ?? null, s.bonus?.prompt ?? null, s.bonus?.points ?? 0)),
    ];
    try {
      await c.env.DB.batch(batch);
    } catch (e) {
      if (/UNIQUE/i.test(String(e))) continue;
      console.error("insert failed", e);
      return c.json({ error: "Couldn't save the hunt" }, 500);
    }
    return c.json({
      code,
      player_token: token,
      player: { id: playerId, display_name: input.name, is_host: true },
      hunt: {
        id: huntId, code, title: generated.hunt.title, status: "lobby",
        anchor: input.anchor, duration_minutes: input.duration_minutes,
        mode: input.mode, max_distance_miles: input.max_distance_miles, vibe: input.vibe,
        radius_miles: radius, stops,
      },
    }, 201);
  }
  return c.json({ error: "Couldn't allocate a room code, try again" }, 503);
});

export const MAX_PLAYERS = 4;

type HuntRow = {
  id: string; code: string; title: string; anchor_label: string; anchor_lat: number; anchor_lng: number;
  duration_minutes: number; mode: string; max_distance_miles: number; vibe: string;
  status: "lobby" | "active" | "finished"; started_at: string | null; finished_at: string | null;
};
type PlayerRow = { id: string; display_name: string; is_host: number; joined_at: string };

const getHunt = (db: D1Database, code: string) =>
  db.prepare("SELECT * FROM hunts WHERE code = ?").bind(code.toUpperCase()).first<HuntRow>();

/** Resolve the Bearer token to a player of this hunt, or null. */
async function authPlayer(c: { req: { header: (n: string) => string | undefined }; env: Env }, huntId: string) {
  const token = c.req.header("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return null;
  return c.env.DB.prepare("SELECT id, display_name, is_host, joined_at FROM players WHERE hunt_id = ? AND token_hash = ?")
    .bind(huntId, await hashToken(token)).first<PlayerRow>();
}

hunts.post("/:code/join", async (c) => {
  const parsed = JoinInput.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Enter a display name (1-24 characters)" }, 400);
  const hunt = await getHunt(c.env.DB, c.req.param("code"));
  if (!hunt) return c.json({ error: "Hunt not found" }, 404);
  if (hunt.status === "finished") return c.json({ error: "This hunt has already finished" }, 410);

  const name = parsed.data.name;
  const token = newToken();
  const id = crypto.randomUUID();
  // Single statement: the cap and name-uniqueness checks happen atomically with the insert.
  const res = await c.env.DB.prepare(
    `INSERT INTO players (id, hunt_id, token_hash, display_name, is_host, joined_at)
     SELECT ?, ?, ?, ?, 0, ?
     WHERE (SELECT COUNT(*) FROM players WHERE hunt_id = ?) < ${MAX_PLAYERS}
       AND NOT EXISTS (SELECT 1 FROM players WHERE hunt_id = ? AND lower(display_name) = lower(?))`)
    .bind(id, hunt.id, await hashToken(token), name, new Date().toISOString(), hunt.id, hunt.id, name).run();

  if (!res.meta.changes) {
    const { n } = (await c.env.DB.prepare("SELECT COUNT(*) AS n FROM players WHERE hunt_id = ?").bind(hunt.id).first<{ n: number }>())!;
    return c.json({ error: n >= MAX_PLAYERS ? `This hunt team is full (${MAX_PLAYERS}/${MAX_PLAYERS} players)` : "That name is already taken on this team" }, 409);
  }
  return c.json({ player_token: token, player: { id, display_name: name, is_host: false } }, 201);
});

hunts.post("/:code/start", async (c) => {
  const hunt = await getHunt(c.env.DB, c.req.param("code"));
  if (!hunt) return c.json({ error: "Hunt not found" }, 404);
  const player = await authPlayer(c, hunt.id);
  if (!player) return c.json({ error: "Not a member of this hunt" }, 401);
  if (!player.is_host) return c.json({ error: "Only the host can start the hunt" }, 403);
  const res = await c.env.DB.prepare("UPDATE hunts SET status = 'active', started_at = ? WHERE id = ? AND status = 'lobby'")
    .bind(new Date().toISOString(), hunt.id).run();
  if (!res.meta.changes) return c.json({ error: "Hunt has already started" }, 409);
  return c.json({ ok: true });
});

hunts.get("/:code", async (c) => {
  const hunt = await getHunt(c.env.DB, c.req.param("code"));
  if (!hunt) return c.json({ error: "Hunt not found" }, 404);
  const me = await authPlayer(c, hunt.id);
  if (!me) return c.json({ error: "Not a member of this hunt" }, 401);

  if (hunt.status === "active" && hunt.started_at) {
    const deadline = Date.parse(hunt.started_at) + hunt.duration_minutes * 60000 + AUTO_FINISH_GRACE_MS;
    if (Date.now() > deadline) {
      hunt.finished_at = new Date(deadline).toISOString();
      const res = await c.env.DB.prepare("UPDATE hunts SET status = 'finished', finished_at = ? WHERE id = ? AND status = 'active'")
        .bind(hunt.finished_at, hunt.id).run();
      if (res.meta.changes) hunt.status = "finished";
      else { const fresh = await getHunt(c.env.DB, hunt.code); if (fresh) Object.assign(hunt, fresh); }
    }
  }

  const [players, stopRows, photoRows] = await c.env.DB.batch([
    c.env.DB.prepare("SELECT id, display_name, is_host FROM players WHERE hunt_id = ? ORDER BY joined_at").bind(hunt.id),
    c.env.DB.prepare("SELECT * FROM stops WHERE hunt_id = ? ORDER BY stop_order").bind(hunt.id),
    // Photos from before the task column existed belong to whichever task on the stop is a photo task.
    c.env.DB.prepare(`SELECT p.id, p.stop_id, p.uploaded_by, p.ai_verified, p.ai_comment, p.ai_overruled_by, p.created_at,
        COALESCE(p.task, CASE WHEN s.challenge_type = 'photo' THEN 'challenge' ELSE 'bonus' END) AS task
      FROM stop_photos p JOIN stops s ON s.id = p.stop_id WHERE p.hunt_id = ? ORDER BY p.created_at`).bind(hunt.id),
  ]);

  const stops = (stopRows.results as any[]).map((s) => ({
    id: s.id, order: s.stop_order, name: s.name, lat: s.lat, lng: s.lng, maps_url: s.maps_url, blurb: s.blurb,
    challenge: { type: s.challenge_type, prompt: s.challenge_prompt, points: s.challenge_points,
      done_by: s.challenge_done_by, done_at: s.challenge_done_at, text_answer: s.challenge_text_answer },
    bonus: s.bonus_type ? { type: s.bonus_type, prompt: s.bonus_prompt, points: s.bonus_points,
      done_by: s.bonus_done_by, done_at: s.bonus_done_at, text_answer: s.bonus_text_answer } : null,
  }));
  const score = stops.reduce((t, s) =>
    t + (s.challenge.done_by ? s.challenge.points : 0) + (s.bonus?.done_by ? s.bonus.points : 0), 0);
  const tasks_total = stops.reduce((t, s) => t + 1 + (s.bonus ? 1 : 0), 0);
  const tasks_done = stops.reduce((t, s) => t + (s.challenge.done_by ? 1 : 0) + (s.bonus?.done_by ? 1 : 0), 0);

  return c.json({
    server_now: new Date().toISOString(),
    me: { id: me.id, display_name: me.display_name, is_host: !!me.is_host },
    hunt: {
      code: hunt.code, title: hunt.title, status: hunt.status, started_at: hunt.started_at, finished_at: hunt.finished_at,
      anchor: { label: hunt.anchor_label, lat: hunt.anchor_lat, lng: hunt.anchor_lng },
      duration_minutes: hunt.duration_minutes, mode: hunt.mode, max_distance_miles: hunt.max_distance_miles, vibe: hunt.vibe,
      stop_count: stops.length,
    },
    players: (players.results as any[]).map((p) => ({ id: p.id, display_name: p.display_name, is_host: !!p.is_host })),
    max_players: MAX_PLAYERS,
    // Stops stay hidden in the lobby so the route is a surprise.
    stops: hunt.status === "lobby" ? [] : stops,
    photos: hunt.status === "lobby" ? [] : (photoRows.results as any[]).map((p) => ({
      ...p, url: `/api/photos/${hunt.id}/${p.stop_id}/${p.id}.jpg`,
    })),
    score, tasks_total, tasks_done,
  });
});

hunts.post("/:code/finish", async (c) => {
  const hunt = await getHunt(c.env.DB, c.req.param("code"));
  if (!hunt) return c.json({ error: "Hunt not found" }, 404);
  const player = await authPlayer(c, hunt.id);
  if (!player) return c.json({ error: "Not a member of this hunt" }, 401);
  if (!player.is_host) return c.json({ error: "Only the host can finish the hunt" }, 403);
  if (hunt.status === "lobby") return c.json({ error: "The hunt hasn't started yet" }, 409);
  if (hunt.status === "active") {
    await c.env.DB.prepare("UPDATE hunts SET status = 'finished', finished_at = ? WHERE id = ? AND status = 'active'")
      .bind(new Date().toISOString(), hunt.id).run();
  }
  return c.json({ ok: true }); // already finished: idempotent
});

const MAX_PHOTO_BYTES = 500 * 1024;
const PHOTO_GRACE_MS = 30 * 60 * 1000;      // late photo uploads after finish
const AUTO_FINISH_GRACE_MS = 15 * 60 * 1000; // host never tapped Finish
const MAX_PHOTOS_PER_HUNT = 100;

/** Shared checks for stop-level actions: hunt exists, caller is a member, hunt is active, stop belongs to hunt. */
type StopCtx =
  | { err: Response; hunt?: undefined; player?: undefined; stop?: undefined }
  | { err?: undefined; hunt: HuntRow; player: PlayerRow; stop: Record<string, any> };

async function stopContext(c: any, opts: { photoGrace?: boolean } = {}): Promise<StopCtx> {
  const hunt = await getHunt(c.env.DB, c.req.param("code"));
  if (!hunt) return { err: c.json({ error: "Hunt not found" }, 404) };
  const player = await authPlayer(c, hunt.id);
  if (!player) return { err: c.json({ error: "Not a member of this hunt" }, 401) };
  // Teammates' queued photos may still be uploading when the host finishes: accept them for a while.
  const graceOk = opts.photoGrace && hunt.status === "finished" && hunt.finished_at !== null
    && Date.now() - Date.parse(hunt.finished_at) < PHOTO_GRACE_MS;
  if (hunt.status !== "active" && !graceOk) return { err: c.json({ error: hunt.status === "lobby" ? "The hunt hasn't started yet" : "This hunt is over" }, 409) };
  const stop = await c.env.DB.prepare("SELECT * FROM stops WHERE id = ? AND hunt_id = ?").bind(c.req.param("stopId"), hunt.id).first();
  if (!stop) return { err: c.json({ error: "Stop not found" }, 404) };
  return { hunt, player, stop: stop as Record<string, any> };
}

// Column prefixes are whitelisted (never user input), so interpolating them into SQL is safe.
const col = (task: "challenge" | "bonus") => (task === "challenge" ? "challenge" : "bonus");

hunts.post("/:code/stops/:stopId/complete", async (c) => {
  const parsed = CompleteInput.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid request" }, 400);
  const { task, done, text_answer } = parsed.data;
  const ctx = await stopContext(c);
  if (ctx.err) return ctx.err;
  const { player, stop } = ctx;
  const p = col(task);
  const type = stop[`${p}_type`] as string | null;
  if (!type) return c.json({ error: "This stop has no bonus" }, 400);

  if (!done) {
    await c.env.DB.prepare(`UPDATE stops SET ${p}_done_by = NULL, ${p}_done_at = NULL, ${p}_text_answer = NULL WHERE id = ?`).bind(stop.id).run();
    return c.json({ ok: true, changed: true });
  }
  if (type === "photo") return c.json({ error: "Photo challenges are completed by taking a photo" }, 400);
  if (type === "text" && !text_answer) return c.json({ error: "Type an answer first" }, 400);
  // First finisher keeps credit; a simultaneous second tap is a no-op.
  const res = await c.env.DB.prepare(
    `UPDATE stops SET ${p}_done_by = ?, ${p}_done_at = ?, ${p}_text_answer = ? WHERE id = ? AND ${p}_done_by IS NULL`)
    .bind(player.display_name, new Date().toISOString(), type === "text" ? text_answer : null, stop.id).run();
  return c.json({ ok: true, changed: !!res.meta.changes });
});

hunts.put("/:code/stops/:stopId/photo", async (c) => {
  const task = c.req.query("task") === "bonus" ? "bonus" : "challenge";
  const photoId = c.req.header("x-photo-id") ?? crypto.randomUUID();
  if (!UUID_RE.test(photoId)) return c.json({ error: "Bad photo id" }, 400);
  const ctx = await stopContext(c, { photoGrace: true });
  if (ctx.err) return ctx.err;
  const { hunt, player, stop } = ctx;
  const type = stop[`${col(task)}_type`] as string | null;
  if (!type) return c.json({ error: "This stop has no bonus" }, 400);

  if (Number(c.req.header("content-length") ?? 0) > MAX_PHOTO_BYTES) return c.json({ error: "Photo too large (500 KB max)" }, 413);
  const buf = await c.req.arrayBuffer();
  if (!buf.byteLength) return c.json({ error: "Empty upload" }, 400);
  if (buf.byteLength > MAX_PHOTO_BYTES) return c.json({ error: "Photo too large (500 KB max)" }, 413);
  const b = new Uint8Array(buf, 0, 3);
  if (!(b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)) return c.json({ error: "Photos must be JPEG" }, 415);

  const { n } = (await c.env.DB.prepare("SELECT COUNT(*) AS n FROM stop_photos WHERE hunt_id = ?").bind(hunt.id).first<{ n: number }>())!;
  if (n >= MAX_PHOTOS_PER_HUNT) return c.json({ error: "Photo limit reached for this hunt" }, 429);

  const key = `hunts/${hunt.id}/${stop.id}/${photoId}.jpg`;
  await c.env.PHOTOS.put(key, buf, { httpMetadata: { contentType: "image/jpeg" } });
  // INSERT OR IGNORE makes the offline-queue retry of an already-stored photo idempotent.
  const ins = await c.env.DB.prepare("INSERT OR IGNORE INTO stop_photos (id, hunt_id, stop_id, task, uploaded_by, r2_key, created_at) VALUES (?,?,?,?,?,?,?)")
    .bind(photoId, hunt.id, stop.id, task, player.display_name, key, new Date().toISOString()).run();
  // Late uploads (after finish) add to the gallery but never change the final score.
  const award: Award | null = type === "photo" && hunt.status === "active" ? { stopId: stop.id as string, task, by: player.display_name } : null;
  const judged = type === "photo" && !!c.env.GEMINI_API_KEY && judgeEnabled(c.env.PHOTO_JUDGE);
  if (judged) {
    // The judge runs after the response so uploads stay fast; it awards the points if it accepts the photo.
    // (A retried upload that was already stored was judged the first time round.)
    if (ins.meta.changes) c.executionCtx.waitUntil(runJudge(c.env, photoId, stop.name as string, stop[`${col(task)}_prompt`] as string, buf, award));
  } else if (award) {
    await awardTask(c.env.DB, award);
  }
  return c.json({ ok: true, id: photoId, url: `/api/photos/${hunt.id}/${stop.id}/${photoId}.jpg` }, 201);
});

type Award = { stopId: string; task: "challenge" | "bonus"; by: string };

/** Mark a photo task done (first credited photo keeps it). */
const awardTask = (db: D1Database, a: Award) => {
  const p = col(a.task);
  return db.prepare(`UPDATE stops SET ${p}_done_by = ?, ${p}_done_at = ? WHERE id = ? AND ${p}_done_by IS NULL`)
    .bind(a.by, new Date().toISOString(), a.stopId).run();
};

/** A "not convinced" verdict withholds the points until the team overrules; a broken judge never blocks them. */
async function runJudge(env: Env, photoId: string, stopName: string, prompt: string, jpeg: ArrayBuffer, award: Award | null) {
  let verified = true;
  try {
    const { result, usage } = await judgePhoto(env.GEMINI_API_KEY, env.GEMINI_MODEL || "gemini-3.5-flash-lite",
      env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com", { stopName, prompt }, jpeg);
    verified = result.verified;
    await env.DB.prepare("UPDATE stop_photos SET ai_verified = ?, ai_comment = ? WHERE id = ?")
      .bind(result.verified ? 1 : 0, result.comment, photoId).run();
    // Token counts make the judge's real cost visible in `wrangler tail`.
    console.log(`photo-judge verified=${result.verified} tokens in=${usage.promptTokens} out=${usage.outputTokens} total=${usage.totalTokens}`);
  } catch (e) {
    console.error("photo judge failed (awarding anyway):", String(e).slice(0, 300));
  }
  if (verified && award) await awardTask(env.DB, award).catch((e) => console.error("award failed", e));
}

// "Count it anyway": the team can overrule a skeptical judge, which awards the held points while the hunt is on.
hunts.post("/:code/photos/:photoId/overrule", async (c) => {
  const photoId = c.req.param("photoId");
  if (!UUID_RE.test(photoId)) return c.json({ error: "Bad photo id" }, 400);
  const hunt = await getHunt(c.env.DB, c.req.param("code"));
  if (!hunt) return c.json({ error: "Hunt not found" }, 404);
  const player = await authPlayer(c, hunt.id);
  if (!player) return c.json({ error: "Not a member of this hunt" }, 401);
  const photo = await c.env.DB.prepare(
    `SELECT p.uploaded_by, p.stop_id, COALESCE(p.task, CASE WHEN s.challenge_type = 'photo' THEN 'challenge' ELSE 'bonus' END) AS task
     FROM stop_photos p JOIN stops s ON s.id = p.stop_id WHERE p.id = ? AND p.hunt_id = ?`)
    .bind(photoId, hunt.id).first<{ uploaded_by: string; stop_id: string; task: string }>();
  if (!photo) return c.json({ error: "Photo not found" }, 404);
  const res = await c.env.DB.prepare("UPDATE stop_photos SET ai_verified = 1, ai_overruled_by = ? WHERE id = ? AND ai_verified = 0")
    .bind(player.display_name, photoId).run();
  if (res.meta.changes && hunt.status === "active") { // the score is locked once the hunt is over
    await awardTask(c.env.DB, { stopId: photo.stop_id, task: photo.task === "bonus" ? "bonus" : "challenge", by: photo.uploaded_by });
  }
  return c.json({ ok: true, changed: !!res.meta.changes });
});
