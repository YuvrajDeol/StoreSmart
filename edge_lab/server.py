"""Edge Vision Lab: the local web app.

    .venv/bin/python -m edge_lab

The browser owns the camera and any video file. It sends frames here over a
loopback socket; this process runs the model and sends back coordinates and
counts. Frames are held in memory, used once and dropped. Nothing is
written to disk and no image is ever sent back.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import logging
import struct
import webbrowser
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import cv2
import numpy as np
import tornado.web
import tornado.websocket

from edge_lab.sessions import ExplainSession, PeopleSession, ShelfSession
from edge_lab.shelf_watch import SHELF_CLASSES, ObjectDetector
from storesmart.common.detector import PersonTracker

WEB = Path(__file__).with_name("web")
REPO_ROOT = Path(__file__).resolve().parents[1]
HEADER = struct.Struct("<dII")
log = logging.getLogger("edge_lab")


class ResettableTracker(PersonTracker):
    """PersonTracker that can start afresh, and that also reports people it has
    not confirmed yet. ByteTrack waits a frame or two before giving someone an
    ID; the page still has to blur them during that time."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.people: list[list[int]] = []
        # Registered before the first track() call, so it runs before
        # ByteTrack's own hook drops the unconfirmed boxes.
        self.model.add_callback("on_predict_postprocess_end", self._remember)

    def _remember(self, predictor) -> None:
        self.people = predictor.results[0].boxes.xyxy.int().cpu().tolist()

    def reset(self) -> None:
        """Forget every track, so a new video never inherits the last one's IDs."""
        predictor = getattr(self.model, "predictor", None)
        for t in getattr(predictor, "trackers", None) or []:
            t.reset()

    def set_conf(self, conf: float) -> None:
        self.track_kwargs["conf"] = conf


class Engine:
    """Owns the models. One worker thread, because they share one GPU."""

    def __init__(self, model: str, imgsz: int, device: str | None):
        self.name, self.imgsz = Path(model).stem, imgsz
        self.pool = ThreadPoolExecutor(max_workers=1)
        self.tracker = ResettableTracker(model, imgsz=imgsz, device=device,
                                         tracker=str(REPO_ROOT / "config/bytetrack.yaml"))
        self.detector = ObjectDetector(model, imgsz=imgsz, device=device)
        # A separate detector: predict() settings stick to a model's predictor.
        self.explainer = ObjectDetector(model, imgsz=imgsz, device=device)
        blank = np.zeros((540, 960, 3), np.uint8)
        self.tracker.update(blank)
        self.detector.detect(blank)
        self.tracker.reset()

    def session(self, kind: str):
        return {"people": lambda: PeopleSession(self.tracker),
                "shelf": lambda: ShelfSession(self.detector),
                "explain": lambda: ExplainSession(self.explainer)}[kind]()

    def info(self) -> dict:
        return {"model": self.name, "device": self.tracker.device, "imgsz": self.imgsz,
                "shelf_classes": sorted(SHELF_CLASSES.values())}


def decode(message: bytes) -> tuple[float, np.ndarray | None]:
    """Timestamp in seconds, width, height, then raw RGBA pixels."""
    if len(message) < HEADER.size:
        return 0.0, None
    t, w, h = HEADER.unpack_from(message)
    if not w or not h or len(message) != HEADER.size + w * h * 4:
        return t, None
    rgba = np.frombuffer(message, np.uint8, offset=HEADER.size).reshape(h, w, 4)
    return t, cv2.cvtColor(rgba, cv2.COLOR_RGBA2BGR)


class Socket(tornado.websocket.WebSocketHandler):
    #: kind -> the socket using it. Tracker state is shared, so the newest page wins.
    active: dict[str, "Socket"] = {}

    def initialize(self, engine: Engine):
        self.engine = engine
        self.session = None
        self.kind = ""

    async def open(self, kind: str):
        self.kind = kind
        previous = Socket.active.get(kind)
        if previous is not None:
            previous.close(4001, "opened in another tab")
        Socket.active[kind] = self
        self.session = await self._run(self.engine.session, kind)

    def on_close(self):
        if Socket.active.get(self.kind) is self:
            del Socket.active[self.kind]

    def _run(self, fn, *args):
        return asyncio.get_running_loop().run_in_executor(self.engine.pool, fn, *args)

    async def on_message(self, message):
        if self.session is None or Socket.active.get(self.kind) is not self:
            return
        try:
            if isinstance(message, str):
                await self._run(self.session.configure, json.loads(message))
                return
            reply = await self._run(self._frame, message)
        except Exception as exc:
            log.exception("%s session failed", self.kind)
            reply = {"type": "error", "message": f"{type(exc).__name__}: {exc}"}
        try:
            await self.write_message(reply)
        except tornado.websocket.WebSocketClosedError:
            pass

    def _frame(self, message: bytes) -> dict:
        t, frame = decode(message)
        if frame is None:
            return {"type": "error", "message": "That frame could not be decoded."}
        return self.session.process(frame, t)


class Info(tornado.web.RequestHandler):
    def initialize(self, engine: Engine):
        self.engine = engine

    def get(self):
        self.write(self.engine.info())


class Static(tornado.web.StaticFileHandler):
    def set_extra_headers(self, path):
        self.set_header("Cache-Control", "no-cache")
        self.set_header("Content-Security-Policy",
                        "default-src 'self'; media-src 'self' blob:; img-src 'self' blob: data:; "
                        "connect-src 'self' ws:; style-src 'self' 'unsafe-inline'")


def make_app(engine) -> tornado.web.Application:
    return tornado.web.Application([
        (r"/ws/(people|shelf|explain)", Socket, {"engine": engine}),
        (r"/api/info", Info, {"engine": engine}),
        (r"/(.*)", Static, {"path": str(WEB), "default_filename": "index.html"}),
    ], websocket_max_message_size=16 * 1024 * 1024)


async def serve(args) -> None:
    print("Loading the model...")
    engine = Engine(args.model, args.imgsz, args.device)
    # Loopback only: camera frames must not be reachable from the network.
    make_app(engine).listen(args.port, address="127.0.0.1")
    url = f"http://localhost:{args.port}"
    print(f"Edge Vision Lab is running on {engine.tracker.device}:  {url}\nPress Ctrl+C to stop.")
    if not args.no_browser:
        webbrowser.open(url)
    await asyncio.Event().wait()


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Edge Vision Lab: on-device people counting and shelf watching")
    ap.add_argument("--port", type=int, default=8600)
    ap.add_argument("--model", default=str(REPO_ROOT / "yolov8n.pt"))
    ap.add_argument("--imgsz", type=int, default=640)
    ap.add_argument("--device", default=None, help="mps, cpu or a CUDA index (default: automatic)")
    ap.add_argument("--no-browser", action="store_true", help="do not open a browser window")
    args = ap.parse_args(argv)
    try:
        asyncio.run(serve(args))
    except KeyboardInterrupt:
        print("\nStopped.")
    except OSError as exc:
        print(f"Could not start on port {args.port}: {exc}. Try --port {args.port + 1}.")
        return 1
    return 0
