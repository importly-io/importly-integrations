"""Importly failures as youtube-transcript-api's exceptions.

Each class below is a subclass of the original, so ``except`` blocks match. Only
the message differs: the originals ask people to open an issue with
youtube-transcript-api, which has nothing to do with a failure here.
"""

from __future__ import annotations

from typing import Iterable

import youtube_transcript_api as upstream
from importly import JobFailedError

NO_CAPTIONS_CODES = {"CAPTIONS_NOT_AVAILABLE", "TRANSCRIPTION_PROVIDER_REQUIRED"}
_UNPLAYABLE_CODES = {"AUTH_REQUIRED", "GEO_BLOCKED", "LIVE_NOT_SUPPORTED", "DRM_PROTECTED"}
_REQUEST_FAILED_CODES = {
    "SOURCE_THROTTLED",
    "SOURCE_UNREACHABLE",
    "SOURCE_UNAUTHORIZED",
    "SOURCE_ERROR",
    "SOURCE_RESPONSE_TOO_LARGE",
    "EXTRACTION_FAILED",
    "JOB_TIMEOUT",
    "UNKNOWN_ERROR",
}


class _ImportlyMessage:
    detail = ""

    def __str__(self) -> str:
        return f"Could not retrieve a transcript for the video {self.video_id}: {self.detail}"  # type: ignore[attr-defined]


class _VideoUnavailable(_ImportlyMessage, upstream.VideoUnavailable):
    pass


class _VideoUnplayable(_ImportlyMessage, upstream.VideoUnplayable):
    pass


class _AgeRestricted(_ImportlyMessage, upstream.AgeRestricted):
    pass


class _YouTubeRequestFailed(_ImportlyMessage, upstream.YouTubeRequestFailed):
    pass


class _TranscriptsDisabled(_ImportlyMessage, upstream.TranscriptsDisabled):
    pass


class _NoTranscriptFound(_ImportlyMessage, upstream.NoTranscriptFound):
    pass


class _NotTranslatable(_ImportlyMessage, upstream.NotTranslatable):
    pass


def _with_detail(error, detail: str):
    error.detail = detail
    return error


def transcripts_disabled(video_id: str) -> Exception:
    return _with_detail(_TranscriptsDisabled(video_id), "it has no captions.")


def no_transcript_found(video_id: str, languages: Iterable[str], available: Iterable[str], transcripts=None) -> Exception:
    languages, available = list(languages), list(available)
    return _with_detail(
        _NoTranscriptFound(video_id, languages, transcripts),
        f"no captions match {languages}. It has captions in: {', '.join(available) or 'no language'}.",
    )


def not_translatable(video_id: str) -> Exception:
    return _with_detail(_NotTranslatable(video_id), "Importly doesn't translate captions. Fetch a language the video has.")


def from_job_failure(error: JobFailedError, video_id: str) -> Exception:
    """The matching youtube-transcript-api exception. Failures that aren't about
    the video (balance, billing, our own errors) come back unchanged."""
    message = error.message
    if error.code in ("VIDEO_UNAVAILABLE", "VIDEO_PRIVATE"):
        return _with_detail(_VideoUnavailable(video_id), message)
    if error.code == "AGE_RESTRICTED":
        return _with_detail(_AgeRestricted(video_id), message)
    if error.code in _UNPLAYABLE_CODES:
        return _with_detail(_VideoUnplayable(video_id, message, []), message)
    if error.code in _REQUEST_FAILED_CODES:
        return _with_detail(_YouTubeRequestFailed(video_id, message), message)  # type: ignore[arg-type]
    return error
