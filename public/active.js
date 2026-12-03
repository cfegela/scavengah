import { el } from "/dom.js";
import { createUploader } from "/photo.js";

const TRAVEL = { walk: "walking", bike: "bicycling", car: "driving" };
const MAPBOX_STYLE = "streets-v12";
// The (public, URL-restricted) Mapbox token comes from the worker so it stays out of the repo.
let configP = null;
const loadConfig = () => (configP ??= fetch("/api/config").then((r) => r.json()).catch(() => ({})));
const pad = (n) => String(n).padStart(2, "0");
const fmtClock = (s) => `${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
const JUDGING_MS = 60000; // no verdict by then means the judge gave up (and the server awarded the points)
const safeUrl = (u) => (typeof u === "string" && u.startsWith("https://") ? u : "#");

/**
 * The live hunt screen: HUD, stop cards (built once and updated in place so open cards and
 * half-typed answers survive polling), and a Leaflet map with this phone's own GPS dot.
 */
export function createActive(ctx) {
  let r = null, state = null, offset = 0;
  let cards = new Map(), pending = [];
  let tickId = null, toastId = null;
  let map = null, markers = new Map(), meDot = null, watchId = null, view = "list";

  const uploader = createUploader({
    code: ctx.code,
    getToken: ctx.getToken,
    onChange: async () => { pending = await uploader.pending(); if (r) updateCards(); },
    onUploaded: () => ctx.poll(),
    onRejected: (m) => toast(m),
  });

  /* ---------- screen ---------- */
  function show(s) {
    state = s; cards = new Map(); markers = new Map(); view = "list";
    r = {
      banner: el("div", { class: "banner", hidden: "" }, "Offline — photos will upload when you're back in signal."),
      toast: el("div", { class: "toast", hidden: "", role: "status" }),
      title: el("h1"), timer: el("div", { class: "timer" }), score: el("div", { class: "score" }),
      bar: el("i"), progress: el("p", { class: "hint" }), team: el("p", { class: "hint center" }),
      list: el("div"),
      finish: el("button", { class: "btn secondary finish", type: "button", hidden: "", onclick: finishHunt }, "🏁 Finish hunt"),
      mapEl: el("div", { id: "huntmap", "aria-label": "Hunt map" }),
    };
    r.mapWrap = el("div", { hidden: "" }, r.mapEl);
    r.listBtn = el("button", { type: "button", "aria-pressed": "true", onclick: () => setView("list") }, "List");
    r.mapBtn = el("button", { type: "button", "aria-pressed": "false", onclick: () => setView("map") }, "Map");
    ctx.mount(
      r.banner, r.toast, r.title,
      el("section", { class: "card" },
        el("div", { class: "hud" }, r.timer, r.score), el("div", { class: "bar" }, r.bar), r.progress),
      el("div", { class: "seg", role: "group", "aria-label": "View" }, r.listBtn, r.mapBtn),
      r.list, r.mapWrap, r.finish, r.team,
      el("p", { class: "attrib" }, "Place data from ", el("span", { translate: "no" }, "Google Maps"), "."), // tile credit lives in the map's own attribution control (required by Mapbox)
    );
    tickId = setInterval(updateTimer, 1000);
    uploader.pending().then((p) => { pending = p; if (r) updateCards(); });
    uploader.flush();
  }

  function update(s, off) {
    if (!r) return;
    state = s; offset = off;
    const { hunt, score, tasks_done, tasks_total, players, stops } = s;
    r.title.textContent = hunt.title;
    r.score.replaceChildren(`${score} pts`, el("small", {}, "team score"));
    r.bar.style.width = (tasks_total ? (tasks_done / tasks_total) * 100 : 0) + "%";
    r.progress.textContent = `${tasks_done}/${tasks_total} tasks done`;
    r.finish.hidden = !s.me.is_host;
    r.team.textContent = "Team: " + players.map((p) => p.display_name).join(", ");
    for (const stop of stops) {
      if (!cards.has(stop.id)) {
        const card = makeCard(stop);
        cards.set(stop.id, card);
        r.list.append(card.root);
      }
    }
    updateCards();
    updateMap();
    updateTimer();
    uploader.flush(); // new signal? retry anything queued
  }

  function updateCards() {
    for (const stop of state.stops) {
      cards.get(stop.id)?.update(
        stop,
        state.photos.filter((p) => p.stop_id === stop.id),
        pending.filter((p) => p.stopId === stop.id),
      );
    }
  }

  function updateTimer() {
    if (!r || !state) return;
    const { hunt } = state;
    const end = Date.parse(hunt.started_at) + hunt.duration_minutes * 60000;
    const left = Math.max(0, Math.round((end - (Date.now() + offset)) / 1000));
    r.timer.textContent = left === 0 ? "Time's up!" : fmtClock(left);
    r.timer.classList.toggle("low", left > 0 && left < 300);
    r.finish.classList.toggle("urgent", left === 0);
  }

  function toast(msg) {
    if (!r) return;
    r.toast.textContent = msg; r.toast.hidden = false;
    clearTimeout(toastId); toastId = setTimeout(() => r && (r.toast.hidden = true), 4500);
  }

  async function finishHunt() {
    if (!confirm("Finish the hunt for everyone? Scores will be locked in.")) return;
    r.finish.disabled = true;
    try {
      const res = await ctx.api("/finish", { method: "POST" });
      if (!res.ok) toast((await res.json().catch(() => ({}))).error || "Couldn't finish the hunt");
    } catch { toast("You're offline — try again once you have signal."); }
    if (r) r.finish.disabled = false;
    ctx.poll();
  }

  async function complete(stopId, task, done, answer) {
    try {
      const res = await ctx.api(`/stops/${stopId}/complete`, { method: "POST", body: JSON.stringify({ task, done, text_answer: answer }) });
      if (!res.ok) toast((await res.json().catch(() => ({}))).error || "Something went wrong");
    } catch { toast("You're offline — try again once you have signal."); }
    ctx.poll();
  }

  /* ---------- stop cards ---------- */
  const directionsUrl = (stop) =>
    `https://www.google.com/maps/dir/?api=1&destination=${stop.lat},${stop.lng}&travelmode=${TRAVEL[state.hunt.mode] || "walking"}`;

  function makeTask(stop, which) {
    const t = stop[which];
    const tick = el("span", { class: "tick", "aria-hidden": "true" });
    const by = el("p", { class: "by", hidden: "" });
    const pend = el("p", { class: "pending", hidden: "" });
    const undo = el("button", { class: "btn ghost small", type: "button", onclick: () => complete(stop.id, which, false) }, "Undo");
    const controls = el("div", { class: "controls" });
    const kindIcon = { photo: "📷", text: "✍️", action: "🎬" }[t.type];
    const root = el("div", { class: "task" },
      el("div", { class: "head" }, tick,
        el("div", { class: "label" }, el("div", { class: "kind" }, `${which === "bonus" ? "Bonus" : "Challenge"} · ${kindIcon} ${t.type}`), el("div", {}, t.prompt)),
        el("span", { class: "pts" }, `+${t.points}`)),
      by, pend, controls);

    let snapBtn = null, photoArea = null;
    if (t.type === "text") {
      const ta = el("textarea", { maxlength: 280, placeholder: "Your answer…", "aria-label": "Your answer" });
      const btn = el("button", { class: "btn small", type: "button" }, "Submit answer");
      btn.onclick = async () => {
        if (!ta.value.trim()) return;
        btn.disabled = true; await complete(stop.id, which, true, ta.value.trim()); btn.disabled = false;
      };
      controls.append(ta, btn);
    } else if (t.type === "action") {
      const btn = el("button", { class: "btn small", type: "button" }, "✅ We did it!");
      btn.onclick = async () => { btn.disabled = true; await complete(stop.id, which, true); btn.disabled = false; };
      controls.append(btn);
    } else {
      const input = el("input", { type: "file", accept: "image/*", capture: "environment", hidden: "" });
      snapBtn = el("button", { class: "btn small", type: "button", onclick: () => input.click() }, "📷 Take photo");
      input.onchange = async () => {
        const file = input.files[0]; input.value = "";
        if (!file) return;
        try { await uploader.add(stop.id, which, file); } catch (e) { toast(e.message || "Couldn't process that photo"); }
      };
      controls.append(snapBtn, input);
      photoArea = makePhotoArea();
      root.append(photoArea.thumbs, photoArea.judge);
    }

    return {
      root,
      update(task, pendingItems = [], photos = []) {
        const pendingForTask = pendingItems.length;
        const done = !!task.done_by;
        root.classList.toggle("done", done);
        tick.textContent = done ? "✓" : "";
        by.hidden = !done;
        if (done) {
          by.replaceChildren(`Completed by ${task.done_by} • +${task.points} pts`,
            ...(task.text_answer ? [el("br"), el("q", {}, task.text_answer)] : []), " ", undo);
        }
        pend.hidden = !pendingForTask;
        if (pendingForTask) pend.textContent = `📷 ${pendingForTask} photo${pendingForTask > 1 ? "s" : ""} waiting to upload…`;
        if (snapBtn) snapBtn.textContent = done ? "📷 Add another photo" : photos.length ? "📷 Try another photo" : "📷 Take photo";
        else controls.hidden = done;
        photoArea?.update(task, photos, pendingItems);
      },
    };
  }

  /** Thumbnails and the judge's notes for one photo task, shown under its photo button. */
  function makePhotoArea() {
    const thumbs = el("div", { class: "thumbs", hidden: "" });
    const judge = el("div", { class: "judge", hidden: "" });
    const thumbNodes = new Map();
    return {
      thumbs, judge,
      update(task, photos, pend) {
        // Keyed reconcile so existing <img> nodes aren't recreated on every poll.
        const want = [
          ...photos.map((p) => ({ key: "s:" + p.id, url: p.url, who: p.uploaded_by, up: false })),
          ...pend.map((p) => ({ key: "p:" + p.id, url: p.url, who: "uploading…", up: true })),
        ];
        const next = want.map((w) => {
          let f = thumbNodes.get(w.key);
          if (!f) {
            f = el("figure", { class: w.up ? "uploading" : "" },
              el("a", { href: w.url, target: "_blank", rel: "noopener" }, el("img", { src: w.url, alt: `Photo by ${w.who}`, loading: "lazy" })),
              el("figcaption", {}, w.who));
            thumbNodes.set(w.key, f);
          }
          return f;
        });
        for (const k of [...thumbNodes.keys()]) if (!want.some((w) => w.key === k)) thumbNodes.delete(k);
        thumbs.replaceChildren(...next);
        thumbs.hidden = next.length === 0;

        const done = !!task.done_by;
        const now = Date.parse(state.server_now);
        // A fresh photo with no verdict yet: the judge is still looking, and the points wait for it.
        const judging = !done && photos.some((p) => p.ai_verified == null && !p.ai_comment && now - Date.parse(p.created_at) < JUDGING_MS);
        const lines = photos.filter((p) => p.ai_comment).map((p) => judgeLine(p, done));
        if (judging) lines.push(el("p", { class: "judge-line" }, el("span", { class: "mark", "aria-hidden": "true" }, "⏳"), "The judge is studying your photo…"));
        judge.hidden = lines.length === 0;
        judge.replaceChildren(...(lines.length ? [el("div", { class: "judge-title" }, "🤖 The judge's notes")] : []), ...lines);
      },
    };
  }

  async function overrule(photoId) {
    try {
      const res = await ctx.api(`/photos/${photoId}/overrule`, { method: "POST" });
      if (!res.ok) toast((await res.json().catch(() => ({}))).error || "Couldn't overrule the judge");
    } catch { toast("You're offline — try again once you have signal."); }
    ctx.poll();
  }

  // A doubtful verdict holds the task's points until someone overrules it.
  function judgeLine(p, taskDone) {
    const doubtful = p.ai_verified === 0;
    const mark = doubtful ? "🤨" : p.ai_overruled_by ? "👑" : "✅";
    const line = el("p", { class: "judge-line" + (doubtful ? " doubt" : "") },
      el("span", { class: "mark", "aria-hidden": "true" }, mark),
      el("span", {}, `${p.uploaded_by}'s photo: “${p.ai_comment}”`));
    if (doubtful) {
      if (!taskDone) line.append(el("span", { class: "held" }, "No points unless you overrule the judge."));
      line.append(" ", el("button", { class: "btn ghost small", type: "button", onclick: () => overrule(p.id) }, "Overrule the judge"));
    }
    if (p.ai_overruled_by) line.append(` (overruled by ${p.ai_overruled_by})`);
    return line;
  }

  function makeCard(stop) {
    const prog = el("span", { class: "prog" });
    const ch = makeTask(stop, "challenge");
    const bo = stop.bonus ? makeTask(stop, "bonus") : null;
    const root = el("details", { class: "stop", id: "stop-" + stop.id },
      el("summary", {}, el("span", { class: "num" }, String(stop.order)), el("span", { class: "name" }, stop.name), prog),
      el("div", { class: "stop-body" },
        el("p", { class: "blurb" }, stop.blurb), ch.root, bo?.root,
        el("div", { class: "links" },
          el("a", { href: directionsUrl(stop), target: "_blank", rel: "noopener" }, "Directions ↗"),
          el("a", { href: safeUrl(stop.maps_url), target: "_blank", rel: "noopener" }, "View on ", el("span", { translate: "no" }, "Google Maps") , " ↗"))));
    if (stop.order === 1) root.open = true;

    return {
      root,
      update(s, photos, pend) {
        const forTask = (list, t) => list.filter((x) => x.task === t);
        ch.update(s.challenge, forTask(pend, "challenge"), forTask(photos, "challenge"));
        bo?.update(s.bonus, forTask(pend, "bonus"), forTask(photos, "bonus"));
        const total = s.bonus ? 2 : 1, n = (s.challenge.done_by ? 1 : 0) + (s.bonus?.done_by ? 1 : 0);
        prog.textContent = `${n}/${total}`;
        root.classList.toggle("done", n === total);
      },
    };
  }

  /* ---------- map ---------- */
  function setView(v) {
    view = v;
    r.list.hidden = v !== "list"; r.mapWrap.hidden = v !== "map";
    r.listBtn.setAttribute("aria-pressed", String(v === "list")); r.mapBtn.setAttribute("aria-pressed", String(v === "map"));
    if (v === "map") {
      if (!ensureMap()) return setView("list");
      updateMap(); setTimeout(() => map.invalidateSize(), 0);
      startWatch();
    } else stopWatch(); // don't burn battery while the map is hidden
  }

  function ensureMap() {
    if (map) return true;
    if (typeof L === "undefined") { toast("The map couldn't load — check your connection."); return false; }
    map = L.map(r.mapEl);
    map.attributionControl.setPrefix(false); // credits show only Mapbox + OpenStreetMap (the required ones)
    const m = map;
    loadConfig().then(({ mapbox_token }) => {
      if (!mapbox_token) { toast("The map tiles couldn't load."); return; }
      L.tileLayer(`https://api.mapbox.com/styles/v1/mapbox/${MAPBOX_STYLE}/tiles/512/{z}/{x}/{y}@2x?access_token=${mapbox_token}`, {
        tileSize: 512, zoomOffset: -1, maxZoom: 20,
        attribution: '&copy; <a href="https://www.mapbox.com/about/maps/" target="_blank" rel="noopener">Mapbox</a> &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
      }).addTo(m);
    });
    const a = state.hunt.anchor;
    L.marker([a.lat, a.lng], { icon: pinIcon("⚑", "start"), title: "Start" }).addTo(map);
    map.setView([a.lat, a.lng], 15);
    return true;
  }

  const pinIcon = (label, cls = "") =>
    L.divIcon({ className: "", html: `<div class="pin ${cls}">${label}</div>`, iconSize: [30, 30], iconAnchor: [15, 15] });

  function updateMap() {
    if (!map || !state) return;
    let created = false;
    for (const s of state.stops) {
      const done = !!s.challenge.done_by && (!s.bonus || !!s.bonus.done_by);
      let m = markers.get(s.id);
      if (!m) {
        m = { marker: L.marker([s.lat, s.lng], { title: s.name }).addTo(map), done: null };
        const open = el("button", { class: "btn small", type: "button", onclick: () => openCard(s.id) }, "Open card");
        m.marker.bindPopup(el("div", {}, el("strong", {}, `${s.order}. ${s.name}`),
          el("div", { class: "popup-actions" }, open, el("a", { href: directionsUrl(s), target: "_blank", rel: "noopener" }, "Directions ↗"))));
        markers.set(s.id, m); created = true;
      }
      if (m.done !== done) { m.marker.setIcon(pinIcon(String(s.order), done ? "done" : "")); m.done = done; }
    }
    if (created) {
      const pts = [[state.hunt.anchor.lat, state.hunt.anchor.lng], ...state.stops.map((s) => [s.lat, s.lng])];
      map.fitBounds(pts, { padding: [30, 30], maxZoom: 17 });
    }
  }

  function openCard(stopId) {
    setView("list");
    const c = cards.get(stopId)?.root;
    if (c) { c.open = true; c.scrollIntoView({ behavior: "smooth", block: "start" }); }
  }

  // Each phone shows only its own location; nothing is sent to the server (v1 privacy/battery rule).
  function startWatch() {
    if (watchId != null || !navigator.geolocation) return;
    watchId = navigator.geolocation.watchPosition((pos) => {
      if (!map) return;
      const ll = [pos.coords.latitude, pos.coords.longitude];
      if (!meDot) {
        meDot = L.marker(ll, {
          icon: L.divIcon({ className: "", html: '<div class="me-dot"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }),
          interactive: false, keyboard: false, zIndexOffset: 1000,
        }).addTo(map);
      } else meDot.setLatLng(ll);
    }, () => {}, { enableHighAccuracy: true, maximumAge: 10000, timeout: 20000 });
  }
  function stopWatch() {
    if (watchId != null) { navigator.geolocation.clearWatch(watchId); watchId = null; }
  }

  function destroy() {
    clearInterval(tickId); tickId = null; clearTimeout(toastId);
    stopWatch();
    if (map) { map.remove(); map = null; }
    meDot = null; markers = new Map(); cards = new Map(); r = null;
  }

  return { show, update, destroy, setOffline: (v) => { if (r) r.banner.hidden = !v; } };
}
