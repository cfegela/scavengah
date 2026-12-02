import { el } from "/dom.js";
import { buildRecap, pickPhotos } from "/recap.js";

const pad = (n) => String(n).padStart(2, "0");
const fmt = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
};

/** Per-player contribution: tasks credited, points earned, photos taken. */
export function playerStats(state) {
  const rows = new Map(state.players.map((p) => [p.display_name, { name: p.display_name, tasks: 0, points: 0, photos: 0 }]));
  const row = (n) => rows.get(n) ?? rows.set(n, { name: n, tasks: 0, points: 0, photos: 0 }).get(n);
  for (const s of state.stops) for (const t of [s.challenge, s.bonus]) if (t?.done_by) { const r = row(t.done_by); r.tasks++; r.points += t.points; }
  for (const p of state.photos) row(p.uploaded_by).photos++;
  return [...rows.values()].sort((a, b) => b.points - a.points || b.photos - a.photos);
}

export function createFinish(ctx) {
  let r = null, state = null, recapUrl = null, recapBlob = null;

  function show(s) {
    state = s;
    r = {
      title: el("h1"), score: el("div", { class: "final-score" }), meta: el("p", { class: "hint center" }),
      stats: el("tbody"), stops: el("ul", { class: "recap-stops" }), gallery: el("div", { class: "gallery" }),
      galleryCard: el("section", { class: "card" }), recap: el("div", { class: "recap" }),
      nodes: new Map(),
    };
    r.createBtn = el("button", { class: "btn big", type: "button", onclick: makeRecap }, "🖼️ Create recap image");
    r.recap.append(r.createBtn);
    r.galleryCard.append(el("h2", {}, "Team photos"), r.gallery);
    ctx.mount(
      el("a", { href: "/", "aria-label": "Scavengah home" }, el("img", { class: "mini-logo", src: "/logo-512.png", alt: "Scavengah", width: 208, height: 208 })),
      el("p", { class: "tag center" }, "Hunt complete!"), r.title,
      el("section", { class: "card center" }, r.score, r.meta),
      el("section", { class: "card" }, el("h2", {}, "Who did what"),
        el("table", { class: "stats" }, el("thead", {}, el("tr", {}, ...["Player", "Tasks", "Pts", "Photos"].map((h) => el("th", {}, h)))), r.stats)),
      el("section", { class: "card" }, el("h2", {}, "Stop by stop"), r.stops),
      r.galleryCard,
      el("section", { class: "card" }, el("h2", {}, "Share it"), r.recap),
      el("p", { class: "center" }, el("a", { href: "/" }, "Start a new hunt")),
      el("p", { class: "attrib" }, "Place data from ", el("span", { translate: "no" }, "Google Maps"), "."),
    );
  }

  function update(s) {
    if (!r) return;
    state = s;
    const { hunt, score, tasks_done, tasks_total, stops, photos } = s;
    r.title.textContent = hunt.title;
    r.score.textContent = `${score} pts`;
    const used = Date.parse(hunt.finished_at) - Date.parse(hunt.started_at);
    const left = hunt.duration_minutes * 60000 - used;
    r.meta.textContent = `${tasks_done}/${tasks_total} tasks · ` + (left > 0 ? `finished with ${fmt(left)} to spare` : "used every minute");
    r.stats.replaceChildren(...playerStats(s).map((p) =>
      el("tr", {}, el("td", {}, p.name), el("td", {}, String(p.tasks)), el("td", {}, String(p.points)), el("td", {}, String(p.photos)))));
    r.stops.replaceChildren(...stops.map((st) => {
      const earned = (st.challenge.done_by ? st.challenge.points : 0) + (st.bonus?.done_by ? st.bonus.points : 0);
      const max = st.challenge.points + (st.bonus?.points ?? 0);
      return el("li", {}, el("span", {}, `${st.order}. ${st.name}`), el("span", { class: "pts" }, `${earned}/${max}`));
    }));
    // Keyed gallery so existing <img> nodes survive slow polling (late uploads may still arrive).
    const names = new Map(stops.map((st) => [st.id, st.name]));
    const next = photos.map((p) => {
      let f = r.nodes.get(p.id);
      if (!f) {
        f = el("figure", {}, el("a", { href: p.url, target: "_blank", rel: "noopener" },
          el("img", { src: p.url, alt: `${names.get(p.stop_id) ?? "Stop"} photo by ${p.uploaded_by}`, loading: "lazy" })),
          el("figcaption", {}, `${names.get(p.stop_id) ?? ""} · ${p.uploaded_by}`));
        r.nodes.set(p.id, f);
      }
      const mark = p.ai_verified === 1 ? (p.ai_overruled_by ? "👑 " : "✅ ") : p.ai_verified === 0 ? "🤨 " : "";
      f.querySelector("figcaption").textContent = `${mark}${names.get(p.stop_id) ?? ""} · ${p.uploaded_by}`;
      f.title = p.ai_comment ? `🤖 ${p.ai_comment}` : "";
      return f;
    });
    r.gallery.replaceChildren(...next);
    r.galleryCard.hidden = photos.length === 0;
  }

  async function makeRecap() {
    r.createBtn.disabled = true; r.createBtn.textContent = "Building…";
    try {
      const { hunt, score, tasks_done, tasks_total, players, stops, photos } = state;
      recapBlob = await buildRecap({
        title: hunt.title, location: hunt.anchor.label, score, tasksDone: tasks_done, tasksTotal: tasks_total,
        players: players.map((p) => p.display_name),
        photoUrls: pickPhotos(stops, photos).map((p) => p.url),
      });
      if (recapUrl) URL.revokeObjectURL(recapUrl);
      recapUrl = URL.createObjectURL(recapBlob);
      const file = new File([recapBlob], "scavengah-recap.jpg", { type: "image/jpeg" });
      const buttons = [];
      if (navigator.canShare?.({ files: [file] })) {
        buttons.push(el("button", { class: "btn", type: "button", onclick: async () => {
          try { await navigator.share({ files: [file], title: hunt.title, text: `We scored ${score} pts on "${hunt.title}"! 🦝` }); }
          catch (e) { if (e.name !== "AbortError") download(); }
        } }, "Share"));
      }
      buttons.push(el("a", { class: "btn secondary dl", href: recapUrl, download: "scavengah-recap.jpg" }, "Download"));
      r.recap.replaceChildren(
        el("img", { class: "recap-img", src: recapUrl, alt: "Your hunt recap collage" }),
        el("div", { class: "recap-actions" }, ...buttons),
        el("p", { class: "hint center" }, "Tip: press and hold the image to save it."));
    } catch (e) {
      r.createBtn.disabled = false; r.createBtn.textContent = "🖼️ Create recap image";
      r.recap.append(el("p", { class: "hint" }, e.message || "Couldn't build the recap."));
    }
  }
  const download = () => { const a = el("a", { href: recapUrl, download: "scavengah-recap.jpg" }); a.click(); };

  function destroy() { if (recapUrl) URL.revokeObjectURL(recapUrl); recapUrl = recapBlob = null; r = null; }

  return { show, update, destroy };
}
