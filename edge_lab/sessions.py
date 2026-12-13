"""One session per open page. Frames come in, coordinates and counts go out.

Nothing here encodes, stores or returns an image: the browser already has the
picture, so the only thing it needs back is where things are.
"""
from __future__ import annotations

import time

from edge_lab.metrics import PerfMeter
from edge_lab.pipeline import letterbox_params
from edge_lab.shelf_watch import Det, ShelfWatcher
from storesmart.phase1_footfall.counter import EntryExitCounter

DEFAULT_LINE = [[0.5, 0.1], [0.5, 0.9]]
BASELINE_SETTLE_S = 2.0


class EventList:
    """Stands in for StoreSmart's EventBus: in memory, no database."""

    def __init__(self):
        self.pending: list[str] = []

    def emit(self, event: dict) -> None:
        self.pending.append(event["type"])

    def drain(self) -> list[str]:
        out, self.pending = self.pending, []
        return out


def _det_json(d: Det) -> dict:
    return {"cls": d.cls, "box": list(d.box), "conf": round(d.conf, 3)}


class PeopleSession:
    """Counts people across a line. Distances scale with frame width, so the
    same settings behave the same on a 640px webcam and a 960px video."""

    def __init__(self, tracker):
        self.tracker = tracker
        self.meter = PerfMeter()
        self.events = EventList()
        self.line = DEFAULT_LINE
        self.in_from = 1
        self.margin = 0.025
        self.counter: EntryExitCounter | None = None
        self.seen: set[int] = set()
        self.reset()

    def reset(self) -> None:
        self.tracker.reset()
        self.meter = PerfMeter()
        self.counter = None
        self.events.drain()
        self.seen.clear()

    def configure(self, msg: dict) -> None:
        """Changing the line or margin restarts the count: totals gathered
        against a different line would not mean anything."""
        if "conf" in msg:
            self.tracker.set_conf(float(msg["conf"]))
        if "line" in msg:
            self.line = [[float(x), float(y)] for x, y in msg["line"]]
            self.in_from = 1 if int(msg.get("in_from", 1)) >= 0 else -1
            self.counter = None
        if "margin" in msg:
            self.margin = float(msg["margin"])
            self.counter = None
        if msg.get("reset"):
            self.reset()

    def process(self, frame, t: float) -> dict:
        h, w = frame.shape[:2]
        if self.counter is None:
            self.counter = EntryExitCounter(
                [[x * w, y * h] for x, y in self.line], in_from=self.in_from,
                buffer_px=self.margin * w, relink_max_px=w / 12)
        start = time.perf_counter()
        tracks = self.tracker.update(frame)
        self.meter.add((time.perf_counter() - start) * 1000)
        self.meter.tick()
        # `t` is the video's own clock for uploads, so track timeouts follow the
        # footage rather than how fast this machine happens to process it.
        self.counter.update(tracks, t, self.events)
        self.seen.update(tid for tid, _ in tracks)
        return {"type": "people", "t": t, "w": w, "h": h,
                "people": self.tracker.people,
                "tracks": [{"id": tid, "box": list(box)} for tid, box in tracks],
                "entries": self.counter.entries, "exits": self.counter.exits,
                "inside": self.counter.inside, "events": self.events.drain(),
                "tracked": len(self.seen), "perf": perf(self.meter)}


class ShelfSession:
    """Remembers what was on the shelf and reports what has gone."""

    def __init__(self, detector):
        self.detector = detector
        self.meter = PerfMeter()
        self.watcher: ShelfWatcher | None = None
        self.stable_n, self.stable_since = -1, 0.0
        self.want_baseline = False

    def reset(self) -> None:
        self.watcher = None
        self.stable_n = -1

    def configure(self, msg: dict) -> None:
        if "conf" in msg:
            self.detector.kw["conf"] = float(msg["conf"])
        if msg.get("baseline"):
            self.want_baseline = True
        if msg.get("reset"):
            self.reset()

    def process(self, frame, t: float) -> dict:
        h, w = frame.shape[:2]
        start = time.perf_counter()
        dets = self.detector.detect(frame)
        self.meter.add((time.perf_counter() - start) * 1000)
        self.meter.tick()
        if self.watcher is None:
            self.watcher = ShelfWatcher(frame_width=w, log_len=50)
        if len(dets) != self.stable_n:
            self.stable_n, self.stable_since = len(dets), t
        settled = bool(dets) and t - self.stable_since >= BASELINE_SETTLE_S
        if self.want_baseline or (not self.watcher.has_baseline and settled):
            self.watcher.set_baseline(dets)
            self.want_baseline = False
        if self.watcher.has_baseline:
            present, missing, added = self.watcher.update(dets)
        else:
            present, missing, added = dets, [], []
        return {"type": "shelf", "t": t, "w": w, "h": h,
                "people": self.detector.people,
                "present": [_det_json(d) for d in present],
                "missing": [_det_json(d) for d in missing],
                "added": [_det_json(d) for d in added],
                "baseline": self.watcher.baseline_count if self.watcher.has_baseline else None,
                "log": list(self.watcher.log), "perf": perf(self.meter)}


class ExplainSession:
    """A single frame, taken apart.

    Returns minimally filtered candidates: conf 0.01 with NMS at IoU 0.95. That
    is NOT the raw detection-head tensor, and the page says so. Thresholding and
    NMS then run in the browser on these boxes so the sliders are instant.
    """

    CONF, IOU = 0.01, 0.95

    def __init__(self, detector):
        self.model, self.device, self.imgsz = detector.model, detector.device, detector.kw["imgsz"]

    def reset(self) -> None: ...

    def configure(self, msg: dict) -> None: ...

    def process(self, frame, t: float) -> dict:
        h, w = frame.shape[:2]
        start = time.perf_counter()
        r = self.model.predict(frame, conf=self.CONF, iou=self.IOU, imgsz=self.imgsz,
                               device=self.device, verbose=False, classes=None)[0]
        ms = (time.perf_counter() - start) * 1000
        boxes = [_det_json(Det(r.names[int(c)], tuple(int(v) for v in b), float(k)))
                 for b, c, k in zip(r.boxes.xyxy.cpu().numpy(), r.boxes.cls.cpu().tolist(),
                                    r.boxes.conf.cpu().tolist())]
        return {"type": "explain", "w": w, "h": h, "candidates": boxes, "ms": ms,
                "letterbox": letterbox_params(w, h, self.imgsz)}


def perf(m: PerfMeter) -> dict:
    return {"last": round(m.times_ms[-1], 1), "mean": round(m.inference_ms, 1),
            "p95": round(m.p95_ms, 1), "fps": round(m.fps, 1), "frames": m.frames}
