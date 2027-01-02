"""One real video through the API: about $0.015."""
import os

import pytest
import yt_dlp

pytestmark = [pytest.mark.live, pytest.mark.skipif(os.environ.get("IMPORTLY_LIVE_TEST") != "1", reason="set IMPORTLY_LIVE_TEST=1")]


def test_download(tmp_path):
    options = {
        "quiet": True, "outtmpl": str(tmp_path / "v.%(ext)s"), "format": "b[height<=360]",
        "extractor_args": {"importly": {"mode": ["always"]}},
    }
    with yt_dlp.YoutubeDL(options) as ydl:
        info = ydl.extract_info("https://www.youtube.com/watch?v=jNQXAC9IVRw")
    assert info["title"] == "Me at the zoo"
    assert (tmp_path / "v.mp4").stat().st_size > 100_000
