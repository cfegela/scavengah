import test from "node:test";
import assert from "node:assert/strict";
import { parsePlaces, groundStop } from "../src/lib/grounding.ts";

const chunks = [
  { maps: { uri: "https://maps.google.com/?cid=1", title: "Mid's park - Google Maps", text: "**Title:** Mid's park\n* **Location:** 44.290009, -73.984720\n" } },
  { maps: { uri: "https://www.google.com/maps/reviews/x", title: "Review of Mid's park - Google Maps", text: "great" } },
  { maps: { uri: "https://maps.google.com/?cid=2", title: "The Olympic Center - Google Maps", text: "* **Location:** 44.283812, -73.984633" } },
];
test("parsePlaces strips suffix, skips reviews, reads coordinates", () => {
  const p = parsePlaces(chunks);
  assert.deepEqual(p.map((x) => x.title), ["Mid's park", "The Olympic Center"]);
  assert.equal(p[0].lat, 44.290009);
});
test("name match takes Maps coordinates + url", () => {
  const g = groundStop({ name: "Mid's Park", lat: 44.29, lng: -73.98 }, parsePlaces(chunks));
  assert.equal(g.grounded, true); assert.equal(g.lng, -73.98472); assert.equal(g.maps_url, "https://maps.google.com/?cid=1");
});
test("proximity match when names differ", () => {
  const g = groundStop({ name: "Olympic Arena", lat: 44.2838, lng: -73.9846 }, parsePlaces(chunks));
  assert.equal(g.grounded, true); assert.equal(g.maps_url, "https://maps.google.com/?cid=2");
});
test("unmatched invented place stays ungrounded with a search link", () => {
  const g = groundStop({ name: "Main Street Overlook", lat: 44.2795, lng: -73.9799 }, parsePlaces(chunks));
  assert.equal(g.grounded, false); assert.match(g.maps_url, /google\.com\/maps\/search/);
});
