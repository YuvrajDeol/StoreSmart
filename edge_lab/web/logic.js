// Pure functions: no page, no network. Tested by tests/logic.test.mjs.

export function iou(a, b) {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  if (w <= 0 || h <= 0) return 0;
  const area = (r) => (r[2] - r[0]) * (r[3] - r[1]);
  return (w * h) / (area(a) + area(b) - w * h);
}

/** Non-maximum suppression: keep the most confident box, drop same-class boxes overlapping it. */
export function nms(boxes, maxIou) {
  const kept = [];
  for (const b of [...boxes].sort((p, q) => q.conf - p.conf)) {
    if (!kept.some((k) => k.cls === b.cls && iou(k.box, b.box) > maxIou)) kept.push(b);
  }
  return kept;
}

export const above = (boxes, conf) => boxes.filter((b) => b.conf >= conf);

/** Unit vector pointing the way people walk when they come IN.
    `inFrom` is the side they start on, matching geometry.signed_distance in Python. */
export function inDirection([[ax, ay], [bx, by]], inFrom) {
  const dx = bx - ax, dy = by - ay, n = Math.hypot(dx, dy) || 1;
  return [(dy / n) * inFrom, (-dx / n) * inFrom];
}

/** Four distinct, sorted choices including the truth. `rand` is injectable for tests. */
export function choices(truth, rand = Math.random) {
  const step = Math.max(1, Math.round(truth * 0.35));
  const below = Math.min(Math.floor(rand() * 4), Math.floor(truth / step));
  return [0, 1, 2, 3].map((i) => truth + (i - below) * step);
}

export function clock(s) {
  s = Math.max(0, Math.floor(s || 0));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, "0")}`;
}

export const clamp01 = (v) => Math.min(1, Math.max(0, v));
