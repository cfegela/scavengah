import { el } from "/dom.js";
import { createActive } from "/active.js";
import { createFinish } from "/finish.js";

const POLL_MS = 5000;
const code = (location.pathname.split("/")[2] || "").toUpperCase();
const sessKey = "scavengah:session:" + code;
const app = document.getElementById("app");
const session = () => JSON.parse(localStorage.getItem(sessKey) || "null");

let state = null, view = null, offset = 0, pollTimer = null, polling = false;
const refs = {};

const mount = (...nodes) => { app.replaceChildren(...nodes); };
const logo = () => el("a", { href: "/", "aria-label": "Scavengah home" }, el("img", { class: "mini-logo", src: "/logo-512.png", alt: "Scavengah", width: 208, height: 208 }));
const api = (path, opts = {}) => {
  const s = session();
  return fetch("/api/hunts/" + code + path, {
    ...opts,
    headers: { "content-type": "application/json", ...(s ? { authorization: "Bearer " + s.token } : {}) },
  });
};

const active = createActive({
  code, mount, api,
  getToken: () => session()?.token,
  poll: () => poll(),
});

const finish = createFinish({ code, mount, api });

/* ---------- screens ---------- */
function showMessage(text) {
  clearTimers(); view = "message";
  mount(logo(), el("h1", {}, text), el("p", { class: "center" }, el("a", { href: "/" }, "Back to Scavengah")));
}

function showJoin(error) {
  clearTimers(); view = "join";
  const input = el("input", { maxlength: 24, required: "", placeholder: "Your display name", autocomplete: "off" });
  const msg = el("p", { class: "hint", role: "status" }, error || "");
  const btn = el("button", { class: "btn big", type: "submit" }, "Join Hunt");
  const form = el("form", { class: "card" }, el("h2", {}, "Join the team"), input, el("p"), btn, msg);
  form.addEventListener("submit", async (e) => {
    e.preventDefault(); btn.disabled = true; msg.textContent = "";
    try {
      const res = await fetch(`/api/hunts/${code}/join`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: input.value.trim() }) });
      const data = await res.json();
      if (res.status === 404) return showMessage("Hunt not found");
      if (!res.ok) throw new Error(data.error || "Couldn't join");
      localStorage.setItem(sessKey, JSON.stringify({ token: data.player_token, name: data.player.display_name }));
      poll();
    } catch (err) { msg.textContent = err.message; btn.disabled = false; }
  });
  mount(logo(), el("h1", {}, "Hunt " + code), form);
}

function showLobby() {
  view = "lobby";
  const link = `${location.origin}/h/${code}`;
  refs.banner = el("div", { class: "banner", hidden: "" }, "Offline — retrying…");
  refs.title = el("h1");
  refs.meta = el("p", { class: "hint center" });
  refs.count = el("h2");
  refs.roster = el("ul", { class: "roster" });
  refs.action = el("div");
  const copy = el("button", { class: "btn", type: "button" }, "Copy");
  copy.onclick = async () => {
    try { await navigator.clipboard.writeText(link); copy.textContent = "Copied!"; } catch { refs.invite.select(); }
    setTimeout(() => (copy.textContent = "Copy"), 1500);
  };
  refs.invite = el("input", { readonly: "", value: link, "aria-label": "Invite link" });
  mount(
    refs.banner, logo(), refs.title, refs.meta,
    el("section", { class: "card" }, el("h2", { class: "center" }, "Hunt code"), el("div", { class: "code" }, code),
      el("div", { class: "invite" }, refs.invite, copy), qrSvg(link)),
    el("section", { class: "card" }, refs.count, refs.roster),
    refs.action,
  );
}

function qrSvg(text) {
  const box = el("div", { class: "qr", role: "img", "aria-label": "QR code for the invite link" });
  try {
    const qr = qrcode(0, "M"); qr.addData(text); qr.make();
    const n = qr.getModuleCount(); let d = "";
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", `0 0 ${n} ${n}`); svg.setAttribute("shape-rendering", "crispEdges");
    const path = document.createElementNS(NS, "path"); path.setAttribute("d", d); path.setAttribute("fill", "#0b1230");
    svg.append(path); box.append(svg);
  } catch { box.remove(); return el("span"); }
  return box;
}

function updateLobby() {
  const { hunt, players, me, max_players } = state;
  refs.title.textContent = hunt.title;
  refs.meta.textContent = `${hunt.stop_count} stops · ${fmtDur(hunt.duration_minutes)} · ${hunt.mode} · ${hunt.anchor.label}`;
  refs.count.textContent = `Team ${players.length}/${max_players}`;
  const items = players.map((p) => el("li", {}, el("span", {}, p.display_name + (p.id === me.id ? " (you)" : "")), p.is_host ? el("span", { class: "host" }, "HOST") : null));
  for (let i = players.length; i < max_players; i++) items.push(el("li", { class: "empty" }, "Waiting for teammate…"));
  refs.roster.replaceChildren(...items);
  if (!refs.action.firstChild) {
    if (me.is_host) {
      const b = el("button", { class: "btn big", type: "button" }, "Start Hunt");
      b.onclick = async () => {
        b.disabled = true;
        const res = await api("/start", { method: "POST" }).catch(() => null);
        if (!res || !res.ok) b.disabled = false;
        poll();
      };
      refs.action.append(b);
    } else refs.action.append(el("p", { class: "center hint" }, "Waiting for the host to start the hunt…"));
  }
}

/* ---------- helpers ---------- */
const fmtDur = (m) => (m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ""}`);
function clearTimers() { clearTimeout(pollTimer); active.destroy(); finish.destroy(); }

/* ---------- polling ---------- */
function setOffline(v) {
  if (refs.banner) refs.banner.hidden = !v;
  if (view === "active") active.setOffline(v);
}

async function poll() {
  if (polling) return;
  polling = true; clearTimeout(pollTimer);
  try {
    const t0 = Date.now();
    const res = await api("");
    if (res.status === 401) { localStorage.removeItem(sessKey); return showJoin(); }
    if (res.status === 404) return showMessage("Hunt not found");
    if (!res.ok) throw new Error("bad status " + res.status);
    state = await res.json();
    offset = Date.parse(state.server_now) - (t0 + Date.now()) / 2; // server-vs-client clock skew
    const want = state.hunt.status;
    if (view !== want) {
      if (view === "active") active.destroy();
      if (view === "finished") finish.destroy();
      refs.banner = null;
      if (want === "lobby") showLobby();
      else if (want === "active") { view = "active"; active.show(state); }
      else { view = "finished"; window.scrollTo(0, 0); finish.show(state); }
    }
    if (want === "lobby") updateLobby();
    else if (want === "active") active.update(state, offset);
    else finish.update(state);
    setOffline(false);
  } catch {
    setOffline(true);
  } finally {
    polling = false;
    if (!document.hidden && view !== "join" && view !== "message") pollTimer = setTimeout(poll, view === "finished" ? POLL_MS * 3 : POLL_MS); // finished: slow poll for late photos
  }
}
document.addEventListener("visibilitychange", () => { if (document.hidden) clearTimeout(pollTimer); else if (session()) poll(); });

if (!/^[A-Z0-9]{4}$/.test(code)) showMessage("Invalid hunt link");
else if (!session()) showJoin();
else poll();
