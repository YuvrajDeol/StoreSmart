// Run by tests/test_edge_logic.py, or directly: node --test tests/logic.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { iou, nms, above, inDirection, choices, clock } from "../edge_lab/web/logic.js";

const box = (cls, conf, x) => ({ cls, conf, box: [x, 0, x + 100, 100] });

test("iou", () => {
  assert.equal(iou([0, 0, 10, 10], [0, 0, 10, 10]), 1);
  assert.equal(iou([0, 0, 10, 10], [20, 0, 30, 10]), 0);
  assert.ok(Math.abs(iou([0, 0, 10, 10], [5, 0, 15, 10]) - 1 / 3) < 1e-9);
});
test("nms keeps the most confident, per class", () => {
  const kept = nms([box("cup", 0.6, 5), box("cup", 0.9, 0), box("book", 0.5, 2), box("cup", 0.4, 300)], 0.45);
  assert.deepEqual(kept.map((b) => b.conf), [0.9, 0.5, 0.4]);
});
test("confidence filter is inclusive", () => assert.equal(above([box("cup", 0.5, 0), box("cup", 0.49, 0)], 0.5).length, 1));
test("the In arrow matches the Python counter", () => {
  // Downward line, in_from 1: test_edge_server counts left-to-right as an entry.
  const [x, y] = inDirection([[480, 54], [480, 486]], 1);
  assert.ok(x > 0.99 && Math.abs(y) < 1e-9);
  assert.ok(inDirection([[480, 54], [480, 486]], -1)[0] < -0.99);
});
test("choices are four distinct values including the truth", () => {
  for (const truth of [0, 1, 4, 80]) for (const r of [0, 0.3, 0.6, 0.99]) {
    const c = choices(truth, () => r);
    assert.equal(new Set(c).size, 4);
    assert.ok(c.includes(truth) && c.every((n) => n >= 0), `${truth}: ${c}`);
  }
});
test("clock", () => { assert.equal(clock(0), "0:00"); assert.equal(clock(75.9), "1:15"); });
