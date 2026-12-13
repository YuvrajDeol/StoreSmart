# Edge Vision Lab

On-device object detection, presented as a small local web app. YOLOv8 nano runs
on this computer; nothing is uploaded.

```bash
cd StoreSmart
.venv/bin/python -m edge_lab
```

Your browser opens at http://localhost:8600. Use Chrome or Safari.

| Section | What it does |
|---|---|
| **Live count** | Counts people crossing a line, from this computer's camera or an iPhone |
| **Analyse a video** | Runs the same tracker over a file you choose, and marks each crossing on a timeline |
| **Shelf watch** | Remembers the items in view and flags any that disappear |
| **How it works** | Takes one picture through the detection pipeline, with three guesses to make |

## Using it

- **Line:** press *Move line*, then drag either end or drag anywhere to draw a new one.
  The blue arrow shows which way counts as in; *Swap in and out* reverses it.
- **Not counting?** Lower *Crossing margin*. Someone has to step clear of the shaded band
  on one side and then the other.
- **Sideways picture?** *Rotate picture*. People need to look upright to be detected well.
- **iPhone:** unlock it near the Mac, start the camera, then pick it from the camera menu.

Options: `--port`, `--model`, `--imgsz`, `--device`, `--no-browser`.

## How it is built

The browser owns the camera and the video file. It sends raw pixels over a loopback
socket; Python runs the model and replies with coordinates and counts only.

| File | Role |
|---|---|
| `server.py` | Local server and model ownership. Listens on 127.0.0.1 only |
| `sessions.py` | What each section does with a frame |
| `shelf_watch.py`, `metrics.py`, `pipeline.py` | Item matching, timing, letterbox geometry |
| `web/core.js` | Shared parts: model link, picture, line editor, controls, camera |
| `web/people.js`, `shelf.js`, `learn.js` | The sections |
| `web/style.css` | Design tokens and every component style |

Uploaded video is stepped through every 1/25 second instead of played, so every step is
analysed however fast the computer is and the same file gives the same count.

## Design rules

1. Colour always means something. Blue is in, present or right. Orange is out, taken or
   wrong. Everything else is neutral.
2. The picture is the interface: the line is edited on it, results are drawn on it.
3. Every section has the same shape: picture on the left; results, settings, activity and
   performance on the right, in that order.
4. One filled button per screen: the next thing to do.

## Privacy

- No image is written to disk, and none is sent back by the server.
- People are blurred by default, including those the tracker has not confirmed yet.
  Someone the detector misses entirely is not blurred.
- Tracking uses motion only: no faces, no appearance matching.

## Limits

- Shelf watch knows 25 everyday object types, not brands.
- Performance figures are measured on the computer running it, not on a dedicated edge chip.
