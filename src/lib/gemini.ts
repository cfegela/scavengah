import { GeneratedHunt, type CreateHuntInput } from "./schema";
import { parseLooseJson } from "./json-repair";
import { parsePlaces, type GroundedPlace } from "./grounding";

const VIBES: Record<string, string> = {
  classic: "well-loved landmarks, parks, shops, public art and local institutions",
  weird_local: "quirky, obscure, offbeat local oddities and hidden gems that only locals know",
  bar_hop: "bars, breweries and lively spots (adults only; keep challenges playful and safe, never require drinking)",
  family: "kid-friendly, safe, daytime-appropriate places and simple challenges",
};

export const stopCount = (durationMinutes: number) => Math.min(10, Math.max(3, Math.round(durationMinutes / 20)));

async function generateOnce(
  apiKey: string, model: string, input: CreateHuntInput, radius: number,
  baseUrl = "https://generativelanguage.googleapis.com",
): Promise<{ hunt: GeneratedHunt; places: GroundedPlace[] }> {
  const n = stopCount(input.duration_minutes);
  const prompt = `You design real-world scavenger hunts. Use Google Maps to find REAL, currently open-to-the-public places.

Start point: "${input.anchor.label}" (${input.anchor.lat}, ${input.anchor.lng}).
Travel mode: ${input.mode}. Time budget: ${input.duration_minutes} minutes. Vibe: ${VIBES[input.vibe]}.
Choose ${n} stops that form a sensible loop starting and ending near the start point. Every stop MUST be within ${radius.toFixed(2)} miles of the start point, and consecutive stops should be close together.
Each stop gets one main challenge (type photo|text, 50-100 points) and an optional bonus (15-40 points). Never use any other type. If a challenge is about doing something (a pose, a reenactment, a stunt), make it a photo challenge that asks for a photo of the team doing it, so there is proof. Challenges must be safe, legal, doable from public space and not require entering a business or buying anything. Be witty, not cruel.
Every stop MUST be a specific place that exists in Google Maps (no generic areas like "Downtown" or "viewpoint"). Use the exact name Maps shows.

Respond with ONLY a JSON object, no prose, no code fences, in this shape:
{"title":string,"est_miles":number,"stops":[{"order":1,"name":string,"lat":number,"lng":number,"blurb":string,"challenge":{"type":"photo","prompt":string,"points":number},"bonus":{"type":"text","prompt":string,"points":number}}]}`;

  const res = await fetch(
    `${baseUrl}/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        tools: [{ googleMaps: {} }],
        toolConfig: { retrievalConfig: { latLng: { latitude: input.anchor.lat, longitude: input.anchor.lng } } },
        generationConfig: { temperature: 0.8 },
      }),
    },
  );
  if (!res.ok) throw new Error(`Gemini ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data: any = await res.json();
  const cand = data.candidates?.[0];
  const text: string = (cand?.content?.parts ?? []).map((p: any) => p.text ?? "").join("");
  let hunt: GeneratedHunt;
  try {
    hunt = GeneratedHunt.parse(parseLooseJson(text));
  } catch (e) {
    console.error("unparseable model output:", text.slice(0, 4000));
    throw e;
  }
  const places = parsePlaces(cand?.groundingMetadata?.groundingChunks ?? []);
  console.log(`grounded places: ${places.length}`);
  return { hunt, places };
}

/** Tools + JSON mode can't be combined, so malformed output is possible: retry once on a bad parse. */
export async function generateHunt(
  apiKey: string, model: string, input: CreateHuntInput, radius: number, baseUrl?: string,
): Promise<{ hunt: GeneratedHunt; places: GroundedPlace[] }> {
  try {
    return await generateOnce(apiKey, model, input, radius, baseUrl);
  } catch (e) {
    if (e instanceof Error && e.message.startsWith("Gemini ")) throw e; // HTTP/quota errors: don't pay twice
    console.warn("retrying after bad model output");
    return generateOnce(apiKey, model, input, radius, baseUrl);
  }
}
