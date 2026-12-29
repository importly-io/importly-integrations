"""youtube-transcript-api's interface, served by the Importly API.

The result and exception classes are youtube-transcript-api's own, so existing
``except`` blocks, type checks and formatters keep working.
"""

from youtube_transcript_api import (
    AgeRestricted,
    CouldNotRetrieveTranscript,
    FetchedTranscript,
    FetchedTranscriptSnippet,
    InvalidVideoId,
    IpBlocked,
    NoTranscriptFound,
    NotTranslatable,
    RequestBlocked,
    TranscriptsDisabled,
    VideoUnavailable,
    VideoUnplayable,
    YouTubeRequestFailed,
    YouTubeTranscriptApiException,
)

from ._api import Transcript, TranscriptList, YouTubeTranscriptApi

__all__ = [
    "AgeRestricted",
    "CouldNotRetrieveTranscript",
    "FetchedTranscript",
    "FetchedTranscriptSnippet",
    "InvalidVideoId",
    "IpBlocked",
    "NoTranscriptFound",
    "NotTranslatable",
    "RequestBlocked",
    "Transcript",
    "TranscriptList",
    "TranscriptsDisabled",
    "VideoUnavailable",
    "VideoUnplayable",
    "YouTubeRequestFailed",
    "YouTubeTranscriptApi",
    "YouTubeTranscriptApiException",
]
