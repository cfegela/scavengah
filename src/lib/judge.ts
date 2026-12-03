import { z } from "zod";

export const JudgeResult = z.object({ verified: z.boolean(), comment: z.string().min(1) });
export type JudgeResult = z.infer<typeof JudgeResult>;
export type JudgeUsage = { promptTokens?: number; outputTokens?: number; totalTokens?: number };

/** Chunked so large buffers don't blow the argument limit of String.fromCharCode. */
export function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export const judgeEnabled = (flag?: string) => !/^(off|0|false|no)$/i.test((flag ?? "").trim());

/**
 * The verdict gates the task's points: verified=false holds them until the team overrules.
 * Throws on API/parse failure or timeout; the caller then awards the points anyway.
 */
export async function judgePhoto(
  apiKey: string, model: string, baseUrl: string,
  task: { stopName: string; prompt: string }, jpeg: ArrayBuffer,
): Promise<{ result: JudgeResult; usage: JudgeUsage }> {
  const instruction = `You are the playful, slightly snarky judge of a scavenger hunt photo challenge.
Place: ${task.stopName}
Challenge: ${task.prompt}

Decide whether the photo plausibly shows what the challenge asks. Be generous: silly, partial or creative attempts count.
Set verified=false only if it clearly doesn't match (unrelated subject, blank, too dark or blurry to tell, or a screenshot/stock image).
comment: ONE short witty sentence (max 120 characters) reacting to the photo. Tease the attempt, never anyone's looks, body or identity, and don't name people.`;

  const res = await fetch(`${baseUrl}/v1beta/models/${model}:generateContent`, {
    method: "POST",
    signal: AbortSignal.timeout(20000), // stay well inside waitUntil's budget so the caller's fallback runs
    headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: instruction }, { inlineData: { mimeType: "image/jpeg", data: toBase64(jpeg) } }] }],
      generationConfig: {
        temperature: 0.8,
        responseMimeType: "application/json",
        responseSchema: { type: "OBJECT", properties: { verified: { type: "BOOLEAN" }, comment: { type: "STRING" } }, required: ["verified", "comment"] },
      },
    }),
  });
  if (!res.ok) throw new Error(`Gemini judge ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data: any = await res.json();
  const text: string = (data.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? "").join("");
  const parsed = JudgeResult.parse(JSON.parse(text));
  const u = data.usageMetadata ?? {};
  return {
    result: { verified: parsed.verified, comment: parsed.comment.trim().slice(0, 160) },
    usage: { promptTokens: u.promptTokenCount, outputTokens: u.candidatesTokenCount, totalTokens: u.totalTokenCount },
  };
}
