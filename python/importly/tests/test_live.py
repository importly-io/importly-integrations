"""Calls the real API. Opt in with IMPORTLY_LIVE_TEST=1 and IMPORTLY_API_KEY.

Costs about $0.012 per run (a caption transcript, a basic metadata job and two collection pages).
"""

import os

import pytest

from importly import Importly

URL = os.environ.get("IMPORTLY_LIVE_TEST_URL", "https://www.youtube.com/watch?v=jNQXAC9IVRw")

pytestmark = [
    pytest.mark.live,
    pytest.mark.skipif(
        os.environ.get("IMPORTLY_LIVE_TEST") != "1" or not os.environ.get("IMPORTLY_API_KEY"),
        reason="live test: set IMPORTLY_LIVE_TEST=1 and IMPORTLY_API_KEY",
    ),
]


def test_live_basic_metadata_and_transcript():
    with Importly() as client:
        basic = client.basic_metadata(URL, timeout=120)
        assert basic.title
        transcript = client.transcribe(URL, mode="captions", timeout=300)
        assert transcript.text
        assert transcript.segments


def test_live_collection():
    with Importly() as client:
        first = client.collection("https://www.tiktok.com/@nasa", limit=2)
        second = client.collection("https://www.tiktok.com/@nasa", limit=2, cursor=first.next_cursor)
        ids = [item.id for item in first.items + second.items]
        assert len(set(ids)) == 4
