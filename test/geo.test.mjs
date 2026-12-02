import test from "node:test";
import assert from "node:assert/strict";
import { radiusMiles, haversineMiles, filterByRadius } from "../src/lib/geo.ts";
import { roomCode } from "../src/lib/ids.ts";

test("radius: 2h walk, 3mi cap -> distance-limited", () => assert.equal(radiusMiles("walk", 3, 120).toFixed(3), (3 / 2.2).toFixed(3)));
test("radius: 30m walk -> time-limited", () => assert.equal(radiusMiles("walk", 10, 30), 0.6));
test("radius: bike & car use their speed caps", () => {
  assert.equal(radiusMiles("bike", 100, 60), 4.5);
  assert.equal(radiusMiles("car", 100, 60), 12);
});
test("haversine: ~1 degree latitude is ~69 mi", () => assert.ok(Math.abs(haversineMiles(0, 0, 1, 0) - 69.1) < 0.2));
test("filter drops stops beyond radius*1.25", () => {
  const a = { lat: 44, lng: -74 };
  const near = { lat: 44.01, lng: -74 }, far = { lat: 44.2, lng: -74 };
  assert.deepEqual(filterByRadius([near, far], a, 1), [near]);
});
test("room codes avoid ambiguous chars", () => {
  for (let i = 0; i < 500; i++) assert.match(roomCode(), /^[A-HJ-NP-Z2-9]{4}$/);
});
