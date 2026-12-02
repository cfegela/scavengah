/** Draws the shareable "Hunt Recap" collage on a canvas and returns it as a JPEG blob. */
const W = 1080, PAD = 48, GAP = 20, COLS = 3, MAX_PHOTOS = 9;
const NAVY = "#0b1230", GOLD = "#f2a81d", MUTED = "#5b6485";

const loadImg = (src) => new Promise((res) => {
  const img = new Image();
  img.onload = () => res(img);
  img.onerror = () => res(null); // a missing photo shouldn't sink the whole recap
  img.src = src;
});

/** Pick up to 9 photos, spreading across stops before doubling up on any one. */
export function pickPhotos(stops, photos) {
  const byStop = new Map(stops.map((s) => [s.id, photos.filter((p) => p.stop_id === s.id)]));
  const picked = [];
  for (let round = 0; picked.length < MAX_PHOTOS; round++) {
    let added = false;
    for (const s of stops) {
      const p = byStop.get(s.id)?.[round];
      if (p && picked.length < MAX_PHOTOS) { picked.push(p); added = true; }
    }
    if (!added) break;
  }
  return picked;
}

function fitText(ctx, text, maxWidth, startPx, weight = "800") {
  let px = startPx;
  do { ctx.font = `${weight} ${px}px system-ui, -apple-system, sans-serif`; px -= 2; }
  while (ctx.measureText(text).width > maxWidth && px > 20);
}

export async function buildRecap({ title, location, score, tasksDone, tasksTotal, players, photoUrls }) {
  const [logo, ...imgs] = await Promise.all([loadImg("/logo-1024.png"), ...photoUrls.map(loadImg)]);
  const photos = imgs.filter(Boolean);
  const cell = Math.floor((W - PAD * 2 - GAP * (COLS - 1)) / COLS);
  const rows = Math.ceil(photos.length / COLS);
  const gridH = rows ? rows * cell + (rows - 1) * GAP : 0;
  const LOGO = 300;
  const H = PAD + LOGO + 30 + 70 + 50 + 150 + 50 + 60 + (rows ? gridH + 50 : 20) + 70;

  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, W, H);
  ctx.textAlign = "center"; ctx.textBaseline = "alphabetic";

  let y = PAD;
  if (logo) ctx.drawImage(logo, (W - LOGO) / 2, y, LOGO, LOGO);
  y += LOGO + 30;
  ctx.fillStyle = NAVY; fitText(ctx, title, W - PAD * 2, 64);
  y += 60; ctx.fillText(title, W / 2, y);
  ctx.fillStyle = MUTED; ctx.font = "500 30px system-ui, sans-serif";
  y += 50; ctx.fillText(location, W / 2, y);
  ctx.fillStyle = GOLD; ctx.font = "900 150px system-ui, sans-serif";
  y += 150; ctx.fillText(`${score} pts`, W / 2, y);
  ctx.fillStyle = NAVY; ctx.font = "600 34px system-ui, sans-serif";
  y += 56; ctx.fillText(`${tasksDone}/${tasksTotal} tasks · ${players.join(", ")}`.slice(0, 70), W / 2, y);
  y += 40;

  photos.forEach((img, i) => {
    const x = PAD + (i % COLS) * (cell + GAP), py = y + Math.floor(i / COLS) * (cell + GAP);
    const side = Math.min(img.width, img.height); // center-crop to a square
    ctx.save();
    ctx.beginPath(); ctx.roundRect(x, py, cell, cell, 18); ctx.clip();
    ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, x, py, cell, cell);
    ctx.restore();
  });
  y += rows ? gridH + 50 : 20;
  ctx.fillStyle = MUTED; ctx.font = "500 28px system-ui, sans-serif";
  ctx.fillText(`${location.split(",")[0]} · ${new Date().toLocaleDateString()} · ${self.location.host}`, W / 2, y + 20);

  const blob = await new Promise((res) => c.toBlob(res, "image/jpeg", 0.9));
  if (!blob) throw new Error("Couldn't build the recap image");
  return blob;
}
