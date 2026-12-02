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
  $("anchor").textContent = "Search for the address you want to start from.";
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

const fmtDur = (m) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? " " + (m % 60) + " min" : ""}`);
$("dur").oninput = () => ($("durLabel").textContent = fmtDur(+$("dur").value));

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
    duration_minutes: +$("dur").value, mode: $("mode").value,
    max_distance_miles: +$("dist").value,
    vibe: document.querySelector("input[name=vibe]:checked").value,
  };
  $("go").disabled = true;
  $("msg").textContent = "Scouting real places… this takes 10–30 seconds.";
  try {
    const res = await fetch("/api/hunts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Something went wrong");
    // Per-hunt session so refreshes (and several hunts) keep the player signed in.
    localStorage.setItem("scavengah:session:" + data.code, JSON.stringify({ token: data.player_token, name: body.name }));
    location.href = "/h/" + data.code;
  } catch (err) {
    $("msg").textContent = err.message;
  } finally {
    $("go").disabled = false;
  }
};
