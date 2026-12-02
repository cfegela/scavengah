const $ = (id) => document.getElementById(id);
let anchor = null; // { lat, lng, label } — set only by GPS or by picking a search result

/** "Olympic Center, 2634, Main Street, Village of Lake Placid, Town of North Elba, Essex County, New York, 12946, United States"
 *  -> "Olympic Center, 2634 Main Street, Lake Placid, New York" */
function shortLabel(full) {
  const parts = full.split(",").map((p) => p.trim()).filter(Boolean);
  const kept = parts
    .filter((p, i) => i < parts.length - 1)                                   // drop the country
    .filter((p) => !/\b(County|Parish|Borough)$/i.test(p) && !/^\d{5}(-\d{4})?$/.test(p)) // county, US zip
    .filter((p) => !/^(Town|Township|Village|City|Borough) of /i.test(p) || /^(Village|City) of /i.test(p)) // admin noise
    .map((p) => p.replace(/^(Village|City) of /i, ""));
  const merged = [];
  for (let i = 0; i < kept.length; i++) {
    if (/^\d+[A-Za-z]?$/.test(kept[i]) && kept[i + 1]) merged.push(`${kept[i]} ${kept[++i]}`); // "2634" + "Main Street"
    else merged.push(kept[i]);
  }
  return merged.slice(0, 4).join(", ") || full;
}

function setAnchor(lat, lng, label, barText) {
  anchor = { lat, lng, label: label.slice(0, 200) };
  $("q").value = barText ?? label;
  $("results").hidden = true;
  $("anchor").textContent = `✓ Starting at: ${label}`;
  $("msg").textContent = "";
}

// Editing the bar after choosing a place means the old choice no longer matches what's shown.
$("q").addEventListener("input", () => {
  if (!anchor) return;
  anchor = null;
  $("anchor").textContent = "";
});

// GPS only on an explicit tap (never on page load).
$("gps").onclick = () => {
  if (!navigator.geolocation) return ($("msg").textContent = "Geolocation not supported — enter an address instead.");
  $("gps").disabled = true;
  navigator.geolocation.getCurrentPosition(
    (p) => { $("gps").disabled = false; setAnchor(p.coords.latitude, p.coords.longitude, "My current location"); },
    () => { $("gps").disabled = false; $("msg").textContent = "Couldn't get your location — enter an address instead."; },
    { enableHighAccuracy: true, timeout: 15000 },
  );
};

async function search() {
  const q = $("q").value.trim();
  if (q.length < 2) return;
  const ul = $("results");
  ul.hidden = false; ul.innerHTML = "<li>Searching…</li>";
  try {
    const rows = await (await fetch("/api/geocode?q=" + encodeURIComponent(q))).json();
    if (!Array.isArray(rows) || !rows.length) { ul.innerHTML = "<li>No matches. Try adding the city and state.</li>"; return; }
    ul.innerHTML = "";
    for (const r of rows) {
      const li = document.createElement("li");
      li.textContent = r.label;
      // Picking a result fills the search bar with that address and uses it as the start.
      li.onclick = () => setAnchor(r.lat, r.lng, shortLabel(r.label), r.label);
      ul.append(li);
    }
  } catch { ul.innerHTML = "<li>Search failed — check your connection.</li>"; }
}
$("search").onclick = search;
$("q").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); search(); } });

$("setup").onsubmit = async (e) => {
  e.preventDefault();
  if (!anchor) {
    // They typed an address but never picked a result: run the search and ask them to choose.
    if ($("q").value.trim().length >= 2) { await search(); $("msg").textContent = "Choose your address from the list, then tap Generate Hunt."; }
    else $("msg").textContent = "Pick a starting point first (use your location or search for an address).";
    return;
  }
  const body = {
    anchor, name: $("name").value.trim(),
    duration_minutes: +document.querySelector("input[name=duration]:checked").value, mode: $("mode").value,
    max_distance_miles: +$("dist").value,
    vibe: document.querySelector("input[name=vibe]:checked").value,
  };
  $("go").disabled = true;
  $("msg").textContent = "";
  const progress = startProgress();
  try {
    const res = await fetch("/api/hunts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Something went wrong");
    // Per-hunt session so refreshes (and several hunts) keep the player signed in.
    localStorage.setItem("scavengah:session:" + data.code, JSON.stringify({ token: data.player_token, name: body.name }));
    await progress.complete(); // accelerate to 100% before moving on
    location.href = "/h/" + data.code;
  } catch (err) {
    progress.cancel();
    showError(err.message);
    $("go").disabled = false;
  }
};

/**
 * Hunt generation is one opaque model call (typically 4-7s), so there is no real progress to report.
 * The bar eases toward ~92% on a time curve (never reaching 100 by itself), then accelerates to the
 * end once the hunt arrives.
 */
function startProgress() {
  const fill = $("genFill"), bar = fill.parentElement;
  const t0 = performance.now();
  let pct = 0, finishing = false, raf = 0, resolveDone = null;
  document.documentElement.classList.add("is-generating");
  window.scrollTo(0, 0);
  const paint = () => { fill.style.width = pct.toFixed(1) + "%"; bar.setAttribute("aria-valuenow", String(Math.round(pct))); };
  paint();
  const tick = (now) => {
    if (finishing) pct = Math.min(100, pct + Math.max(1.5, (100 - pct) * 0.2)); // sprint to the end
    else pct = Math.max(pct, 92 * (1 - Math.exp(-(now - t0) / 3500)));          // ease toward ~92%
    paint();
    if (finishing && pct >= 100) { setTimeout(resolveDone, 250); return; }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return {
    complete: () => new Promise((res) => { resolveDone = res; finishing = true; }),
    cancel: () => { cancelAnimationFrame(raf); document.documentElement.classList.remove("is-generating"); },
  };
}

// Back button can restore this page from the bfcache mid-"generating": reset it.
window.addEventListener("pageshow", (e) => {
  if (!e.persisted) return;
  document.documentElement.classList.remove("is-generating");
  $("go").disabled = false;
});

/**
 * Error overlay pinned to the *visual* viewport. On phones the keyboard (still up from typing the
 * name) or a zoom makes the visual viewport smaller than / offset from the layout viewport, and a
 * plain position:fixed overlay (or <dialog>) then lands lower-right, half off screen.
 */
function showError(text) {
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); // drop the keyboard
  const wrap = document.createElement("div");
  wrap.setAttribute("role", "alertdialog");
  wrap.setAttribute("aria-modal", "true");
  wrap.style.cssText = "position:absolute;z-index:1000;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(11,18,48,.55)";
  const vv = window.visualViewport;
  const place = () => {
    const x = vv ? vv.pageLeft : scrollX, y = vv ? vv.pageTop : scrollY;
    const w = vv ? vv.width : innerWidth, ht = vv ? vv.height : innerHeight;
    Object.assign(wrap.style, { left: x + "px", top: y + "px", width: w + "px", height: ht + "px" });
  };
  place();
  if (vv) { vv.addEventListener("resize", place); vv.addEventListener("scroll", place); }
  const box = document.createElement("div");
  box.style.cssText = "background:#fff;color:#0b1230;border-radius:14px;padding:22px;width:100%;max-width:380px;box-shadow:0 12px 40px rgba(11,18,48,.35)";
  const h = document.createElement("h2"); h.textContent = "Hunt not created"; h.style.cssText = "margin:0 0 8px;font-size:1.2rem";
  const p = document.createElement("p"); p.textContent = text; p.style.cssText = "margin:0 0 16px;color:#5b6485";
  const ok = document.createElement("button"); ok.className = "btn big"; ok.type = "button"; ok.textContent = "OK";
  ok.onclick = () => {
    wrap.remove();
    if (vv) { vv.removeEventListener("resize", place); vv.removeEventListener("scroll", place); }
  };
  box.append(h, p, ok); wrap.append(box); document.body.append(wrap);
  ok.focus({ preventScroll: true });
}
