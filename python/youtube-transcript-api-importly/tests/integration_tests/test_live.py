"""Calls the real API: about $0.012 per run."""

import os

import pytest

from youtube_transcript_api_importly import NoTranscriptFound, VideoUnavailable, YouTubeTranscriptApi

pytestmark = [
    pytest.mark.live,
    pytest.mark.skipif(
        not (os.environ.get("IMPORTLY_LIVE_TEST") and os.environ.get("IMPORTLY_API_KEY")),
        reason="set IMPORTLY_LIVE_TEST=1 and IMPORTLY_API_KEY",
    ),
]


def test_fetch_falls_back_to_a_language_it_has():
    result = YouTubeTranscriptApi().fetch("jNQXAC9IVRw", languages=["fr", "en"])
    assert result.language_code == "en" and "elephants" in result[0].text


def test_list_shows_only_real_tracks_and_fetches_one():
    transcripts = list(YouTubeTranscriptApi().list("aqz-KE-bpKQ"))
    assert [(t.language_code, t.is_generated) for t in transcripts] == [("en", True)]
    assert transcripts[0].fetch().is_generated


def test_failures():
    with pytest.raises(NoTranscriptFound):
        YouTubeTranscriptApi().fetch("jNQXAC9IVRw", languages=["fr"])
    with pytest.raises(VideoUnavailable):
        YouTubeTranscriptApi().fetch("aaaaaaaaaaa")
