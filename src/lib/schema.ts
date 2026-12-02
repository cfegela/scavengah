import { z } from "zod";

export const CreateHuntInput = z.object({
  anchor: z.object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    label: z.string().trim().min(1).max(200),
  }),
  name: z.string().trim().min(1).max(24),
  duration_minutes: z.number().int().min(30).max(240),
  mode: z.enum(["walk", "bike", "car"]),
  max_distance_miles: z.number().min(0.5).max(50),
  vibe: z.enum(["classic", "weird_local", "bar_hop", "family"]),
});
export type CreateHuntInput = z.infer<typeof CreateHuntInput>;

const Task = z.object({
  // "action" challenges (honor-system "we did it") were retired: any the model still emits become photo challenges.
  type: z.enum(["photo", "text", "action"]).transform((t) => (t === "action" ? "photo" : t)),
  prompt: z.string().min(3).max(300),
  points: z.number().int().min(0).max(500),
});

export const GeneratedHunt = z.object({
  title: z.string().min(1).max(80),
  est_miles: z.number().optional(),
  stops: z.array(z.object({
    order: z.number().int(),
    name: z.string().min(1).max(120),
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    maps_url: z.string().optional(),
    blurb: z.string().min(1).max(300),
    challenge: Task,
    bonus: Task.nullable().optional(),
  })).min(1),
});
export type GeneratedHunt = z.infer<typeof GeneratedHunt>;

export const JoinInput = z.object({ name: z.string().trim().min(1).max(24) });

export const CompleteInput = z.object({
  task: z.enum(["challenge", "bonus"]),
  done: z.boolean(),
  text_answer: z.string().trim().max(280).optional(),
});

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
