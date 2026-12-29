"""Calls the real API: about $0.02 per run."""

import os

import pytest

from tiktokapi_importly import TikTokApi
from tiktokapi_importly.exceptions import NotFoundException

pytestmark = [
    pytest.mark.live,
    pytest.mark.skipif(
        not (os.environ.get("IMPORTLY_LIVE_TEST") and os.environ.get("IMPORTLY_API_KEY")),
        reason="set IMPORTLY_LIVE_TEST=1 and IMPORTLY_API_KEY",
    ),
]


async def test_list_a_profile_then_read_and_download_a_video():
    async with TikTokApi() as api:
        videos = [v async for v in api.user("nasa").videos(count=3)]
        assert len(videos) == 3 and all(v.id and v.create_time for v in videos)
        video = api.video(id="7720719284049022221")
        info = await video.info()
        assert info["author"]["uniqueId"] == "nasa" and video.stats["playCount"] > 0
        data = await video.bytes(video_quality="lowest")
        assert data[4:8] == b"ftyp"


async def test_missing_post():
    async with TikTokApi() as api:
        with pytest.raises(NotFoundException):
            await api.video(id="7000000000000000001").info()
