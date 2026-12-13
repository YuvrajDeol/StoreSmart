"""Letterbox geometry: how a camera frame is fitted into the model's square input."""
from __future__ import annotations


def letterbox_params(w: int, h: int, size: int) -> dict:
    """Scale to fit, then pad the short side equally so the aspect ratio survives."""
    scale = min(size / w, size / h)
    new_w, new_h = round(w * scale), round(h * scale)
    pad_x, pad_y = (size - new_w) // 2, (size - new_h) // 2
    return {"scale": scale, "new_w": new_w, "new_h": new_h, "pad_x": pad_x, "pad_y": pad_y, "size": size}
