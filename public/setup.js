const $ = (id) => document.getElementById(id);
let anchor = null; // { lat, lng, label }

const map = L.map("map", { zoomControl: true }).setView([39.83, -98.58], 4);
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19, attribution: "&copy; OpenStreetMap contributors",
}).addTo(map);
let pin = null;

function setAnchor(lat, lng, label, zoom = 16) {
  anchor = { lat, lng, label: label || `${lat.toFixed(4)}, ${lng.toFixed(4)}` };
  if (!pin) {
    pin = L.marker([lat, lng], { draggable: true }).addTo(map);
    pin.on("dragend", () => {
      const p = pin.getLatLng();
      setAnchor(p.lat, p.lng, anchor.label.split(" (")[0] + " (pin)", map.getZoom());
    });
  } else pin.setLatLng([lat, lng]);
  map.setView([lat, lng], zoom);
  $("anchor").textContent = `Start: ${anchor.label}`;
}

// Tier 3: silent IP hint — only frames the map, never sets the anchor.
fetch("/api/geo-hint").then((r) => r.json()).then((h) => {
  if (!anchor) map.setView([h.lat, h.lng], h.approximate ? 4 : 11);
}).catch(() => {});

// Tier 1: GPS only on explicit tap.
$("gps").onclick = () => {
  if (!navigator.geolocation) return ($("msg").textContent = "Geolocation not supported — use search.");
  $("gps").disabled = true;
  navigator.geolocation.getCurrentPosition(
    (p) => { $("gps").disabled = false; setAnchor(p.coords.latitude, p.coords.longitude, "My location"); },
    () => { $("gps").disabled = false; $("msg").textContent = "Couldn't get location — try searching instead."; },
    { enableHighAccuracy: true, timeout: 15000 },
  );
};

// Tier 2: search + pin drop.
async function search() {
  const q = $("q").value.trim();
  if (q.length < 2) return;
  const ul = $("results");
  ul.hidden = false; ul.innerHTML = "<li>Searching…</li>";
  try {
    const rows = await (await fetch("/api/geocode?q=" + encodeURIComponent(q))).json();
    if (!Array.isArray(rows) || !rows.length) { ul.innerHTML = "<li>No matches.</li>"; return; }
    ul.innerHTML = "";
    for (const r of rows) {
      const li = document.createElement("li");
      li.textContent = r.label;
      li.onclick = () => { ul.hidden = true; setAnchor(r.lat, r.lng, r.label.split(",").slice(0, 2).join(",").trim()); };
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
  if (!anchor) return ($("msg").textContent = "Pick a starting point first (GPS or search).");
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
