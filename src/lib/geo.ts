export type Mode = "walk" | "bike" | "car";

/** Search radius for a round-trip loop, accounting for time spent on challenges. */
export function radiusMiles(mode: Mode, maxDistanceMiles: number, durationMinutes: number): number {
  const hours = durationMinutes / 60;
  const speedCap = mode === "walk" ? 1.2 : mode === "bike" ? 4.5 : 12;
  return Math.min(maxDistanceMiles / 2.2, hours * speedCap);
}

export function haversineMiles(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const R = 3958.8;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(bLat - aLat);
  const dLng = rad(bLng - aLng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Drop anything farther than radius * 1.25 from the anchor. */
export function filterByRadius<T extends { lat: number; lng: number }>(
  stops: T[], anchor: { lat: number; lng: number }, radius: number,
): T[] {
  return stops.filter((s) => haversineMiles(anchor.lat, anchor.lng, s.lat, s.lng) <= radius * 1.25);
}
