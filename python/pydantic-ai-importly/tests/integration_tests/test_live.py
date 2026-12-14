"""Calls the real API. Opt in with IMPORTLY_LIVE_TEST=1 and IMPORTLY_API_KEY (about $0.006 a run)."""

import os

import pytest

from pydantic_ai_importly import ImportlyToolset

URL = os.environ.get("IMPORTLY_LIVE_TEST_URL", "https://www.youtube.com/watch?v=jNQXAC9IVRw")

pytestmark = [
    pytest.mark.live,
    pytest.mark.skipif(
        os.environ.get("IMPORTLY_LIVE_TEST") != "1" or not os.environ.get("IMPORTLY_API_KEY"),
        reason="live test: set IMPORTLY_LIVE_TEST=1 and IMPORTLY_API_KEY",
    ),
]


async def test_live_transcript_and_metadata():
    toolset = ImportlyToolset(wait_timeout=300)
    transcript = await toolset.get_transcript(URL)
    assert transcript["transcript"].startswith("[00:00:")
    metadata = await toolset.get_metadata(URL)
    assert metadata.get("title")
