import { haversineMiles } from "./geo.ts";

export type GroundedPlace = { title: string; uri: string; lat?: number; lng?: number };

type Chunk = { maps?: { uri?: string; title?: string; text?: string } };

/** Turn Gemini groundingChunks into clean places (real Maps coordinates included). */
export function parsePlaces(chunks: Chunk[]): GroundedPlace[] {
  const seen = new Set<string>();
  const out: GroundedPlace[] = [];
  for (const { maps: m } of chunks) {
    if (!m?.uri || !m.title || /^review of /i.test(m.title)) continue; // review snippets aren't places
    const title = m.title.replace(/\s*-\s*Google Maps$/i, "").trim();
    if (seen.has(m.uri)) continue;
    seen.add(m.uri);
    const loc = m.text?.match(/\*\*Location:\*\*\s*(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/);
    out.push({ title, uri: m.uri, lat: loc ? +loc[1] : undefined, lng: loc ? +loc[2] : undefined });
  }
  return out;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

type StopLike = { name: string; lat: number; lng: number; maps_url?: string };
export type GroundedStop<T extends StopLike> = T & { grounded: boolean; maps_url: string };

/**
 * Match a stop to a Maps-grounded place by name, else by proximity (<= 0.1 mi).
 * Matched stops take Maps' coordinates and URL; unmatched ones get a search link.
 */
export function groundStop<T extends StopLike>(stop: T, places: GroundedPlace[]): GroundedStop<T> {
  const key = norm(stop.name);
  let hit = places.find((p) => norm(p.title) === key)
    ?? places.find((p) => key.length > 3 && (norm(p.title).includes(key) || key.includes(norm(p.title))));
  if (!hit) {
    hit = places
      .filter((p) => p.lat != null && p.lng != null && haversineMiles(stop.lat, stop.lng, p.lat!, p.lng!) <= 0.1)
      .sort((a, b) => haversineMiles(stop.lat, stop.lng, a.lat!, a.lng!) - haversineMiles(stop.lat, stop.lng, b.lat!, b.lng!))[0];
  }
  if (hit) {
    return { ...stop, lat: hit.lat ?? stop.lat, lng: hit.lng ?? stop.lng, maps_url: hit.uri, grounded: true };
  }
  const fallback = stop.maps_url?.startsWith("https://")
    ? stop.maps_url
    : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(stop.name)}%20${stop.lat},${stop.lng}`;
  return { ...stop, maps_url: fallback, grounded: false };
}
