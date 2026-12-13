"""Runs the browser-side logic tests under Node, where it is installed."""
import shutil
import subprocess
from pathlib import Path

import pytest


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_browser_logic():
    run = subprocess.run(["node", "--test", str(Path(__file__).with_name("logic.test.mjs"))],
                         capture_output=True, text=True)
    assert run.returncode == 0, run.stdout + run.stderr
