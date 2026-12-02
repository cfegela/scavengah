const DB_NAME = "scavengah", STORE = "photos";
const MAX_EDGE = 1024, QUALITY = 0.75;

/** Resize so the longest edge is 1024px and re-encode as JPEG (~100–150 KB from a phone photo). */
export async function compressImage(file) {
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: "from-image" }); }
  catch { bmp = await loadImage(file); }
  const w0 = bmp.width, h0 = bmp.height;
  const scale = Math.min(1, MAX_EDGE / Math.max(w0, h0));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w0 * scale); canvas.height = Math.round(h0 * scale);
  canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close?.();
  const blob = await new Promise((res) => canvas.toBlob(res, "image/jpeg", QUALITY));
  if (!blob) throw new Error("Couldn't process that photo");
  return blob;
}

function loadImage(file) {
  return new Promise((res, rej) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => { URL.revokeObjectURL(url); res(img); };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error("Couldn't read that photo")); };
    img.src = url;
  });
}

/* ---- tiny IndexedDB store, with an in-memory fallback (e.g. private browsing) ---- */
const mem = new Map();
let dbPromise = null;
const getDb = () => (dbPromise ??= new Promise((res) => {
  try {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: "id" });
    r.onsuccess = () => res(r.result);
    r.onerror = () => res(null);
  } catch { res(null); }
}));

async function run(mode, fn) {
  const db = await getDb();
  if (!db) return null;
  return new Promise((res, rej) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => res(req?.result);
    t.onerror = () => rej(t.error);
  });
}
const putItem = async (item) => { if ((await run("readwrite", (s) => s.put(item))) === null) mem.set(item.id, item); };
const delItem = async (id) => { mem.delete(id); await run("readwrite", (s) => s.delete(id)); };
const allItems = async () => [...mem.values(), ...((await run("readonly", (s) => s.getAll())) ?? [])];

/**
 * Compress → persist locally → upload with retry. The queue survives reloads and dead zones;
 * each photo has a client-generated id so a retry after a half-finished upload can't duplicate it.
 */
export function createUploader({ code, getToken, onChange, onUploaded, onRejected }) {
  let busy = false;
  const urls = new Map(); // item id -> object URL for optimistic thumbnails

  const mine = async () => (await allItems()).filter((i) => i.code === code).sort((a, b) => a.created - b.created);

  async function add(stopId, task, file) {
    const blob = await compressImage(file);
    await putItem({ id: crypto.randomUUID(), code, stopId, task, blob, created: Date.now() });
    await onChange();
    flush();
  }

  async function flush() {
    if (busy) return;
    busy = true;
    try {
      for (const it of await mine()) {
        let res;
        try {
          res = await fetch(`/api/hunts/${code}/stops/${it.stopId}/photo?task=${it.task}`, {
            method: "PUT",
            headers: { "content-type": "image/jpeg", "x-photo-id": it.id, authorization: "Bearer " + getToken() },
            body: it.blob,
          });
        } catch { break; } // offline: keep everything queued
        if (res.ok) { await drop(it); onUploaded(); }
        else if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
          // Permanent rejection (hunt over, bad photo…): retrying can't help.
          const msg = (await res.json().catch(() => ({}))).error;
          await drop(it); onRejected?.(msg || "A photo couldn't be uploaded");
        } else break; // 5xx / rate limit: try again later
      }
    } finally { busy = false; await onChange(); }
  }

  async function drop(it) {
    await delItem(it.id);
    const u = urls.get(it.id); if (u) { URL.revokeObjectURL(u); urls.delete(it.id); }
  }

  /** Queued photos with a local preview URL. */
  async function pending() {
    return (await mine()).map((i) => {
      if (!urls.has(i.id)) urls.set(i.id, URL.createObjectURL(i.blob));
      return { id: i.id, stopId: i.stopId, task: i.task, url: urls.get(i.id) };
    });
  }

  return { add, flush, pending };
}
