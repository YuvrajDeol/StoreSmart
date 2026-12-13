"""edge_lab's browser-facing side: frame decoding, sessions, and the rule that
only coordinates ever leave the process."""
import json
import struct

import numpy as np

from edge_lab.pipeline import letterbox_params
from edge_lab.server import decode
from edge_lab.sessions import PeopleSession, ShelfSession
from edge_lab.shelf_watch import Det

W, H = 960, 540
FRAME = np.zeros((H, W, 3), np.uint8)


class FakeTracker:
    """Plays back scripted foot positions."""

    def __init__(self, xs=()):
        self.xs, self.people, self.resets = list(xs), [], 0

    def reset(self):
        self.resets += 1

    def set_conf(self, conf):
        self.conf = conf

    def update(self, _frame):
        if not self.xs:
            return []
        x = self.xs.pop(0)
        self.people = [[x - 40, 100, x + 40, 400]]
        return [(1, (x - 40, 100, x + 40, 400))]


class FakeDetector:
    def __init__(self, script):
        self.script, self.people, self.kw = list(script), [], {"conf": 0.35}

    def detect(self, _frame):
        return self.script.pop(0) if len(self.script) > 1 else self.script[0]


def packet(t, w, h, rgba):
    return struct.pack("<dII", t, w, h) + rgba


def test_decode_reads_pixels_and_converts_to_bgr():
    t, frame = decode(packet(1.5, 2, 1, bytes([255, 0, 0, 255, 0, 0, 255, 255])))
    assert t == 1.5 and frame.shape == (1, 2, 3)
    assert frame[0, 0].tolist() == [0, 0, 255]  # red, in OpenCV's order


def test_decode_rejects_malformed_frames():
    assert decode(b"short")[1] is None
    assert decode(packet(0, 4, 4, b"\x00" * 8))[1] is None
    assert decode(packet(0, 0, 0, b""))[1] is None


def walk(session, t0=0.0):
    out, i = [], 0
    while session.tracker.xs:
        out.append(session.process(FRAME, t0 + i / 25))
        i += 1
    return out


def test_people_counted_both_ways_and_reported_once():
    xs = [*range(200, 800, 20), *range(800, 200, -20)]
    replies = walk(PeopleSession(FakeTracker(xs)))
    assert (replies[-1]["entries"], replies[-1]["exits"]) == (1, 1)
    assert [e for r in replies for e in r["events"]] == ["entry", "exit"]


def test_swapping_direction_swaps_the_result():
    s = PeopleSession(FakeTracker(range(200, 800, 20)))
    s.configure({"line": [[0.5, 0.1], [0.5, 0.9]], "in_from": -1})
    last = walk(s)[-1]
    assert (last["entries"], last["exits"]) == (0, 1)


def test_moving_the_line_restarts_the_count():
    s = PeopleSession(FakeTracker(range(200, 800, 20)))
    assert walk(s)[-1]["entries"] == 1
    s.configure({"line": [[0.2, 0.1], [0.2, 0.9]]})
    assert s.process(FRAME, 9.0)["entries"] == 0


def test_reset_forgets_tracks_so_videos_do_not_mix():
    tracker = FakeTracker(range(200, 800, 20))
    s = PeopleSession(tracker)
    walk(s)
    before = tracker.resets
    s.configure({"reset": True})
    assert tracker.resets == before + 1
    assert s.process(FRAME, 0.0)["entries"] == 0


def test_shelf_remembers_then_reports_taken():
    cup, book = Det("cup", (100, 100, 200, 200), 0.9), Det("book", (500, 100, 600, 200), 0.8)
    s = ShelfSession(FakeDetector([[cup, book]] * 60 + [[book]]))
    replies = [s.process(FRAME, i / 25) for i in range(75)]
    assert replies[10]["baseline"] is None  # still settling
    assert replies[55]["baseline"] == 2
    assert [d["cls"] for d in replies[-1]["missing"]] == ["cup"]


def test_replies_are_small_json_without_pixels():
    for reply in (PeopleSession(FakeTracker([300])).process(FRAME, 0.0),
                  ShelfSession(FakeDetector([[Det("cup", (1, 2, 3, 4), 0.5)]])).process(FRAME, 0.0)):
        assert len(json.dumps(reply)) < 1024


def test_letterbox_landscape_and_portrait():
    p = letterbox_params(1920, 1080, 640)
    assert (p["new_w"], p["new_h"], p["pad_x"], p["pad_y"]) == (640, 360, 0, 140)
    p = letterbox_params(480, 640, 640)
    assert (p["new_w"], p["new_h"], p["pad_x"], p["pad_y"]) == (480, 640, 80, 0)
