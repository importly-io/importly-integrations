"""Pieces shared by the sync and async clients: config, request bodies, retries."""

from __future__ import annotations

import os
import warnings
from typing import Any, Dict, Mapping, Optional, Tuple

import httpx

from ._errors import (
    MissingAPIKeyError,
    RateLimitError,
    error_from_response,
    job_failed_error,
)
from ._types import ImportResult, JobStatus, parse_job_status
from ._version import __version__

DEFAULT_BASE_URL = "https://api.importly.io"
DEFAULT_TIMEOUT = 30.0
DEFAULT_WAIT_TIMEOUT = 600.0
DEFAULT_POLL_INTERVAL = 3.0

# job type -> (start path, status path)
ENDPOINTS: Dict[str, Tuple[str, str]] = {
    "import": ("/import", "/import/status"),
    "transcribe": ("/transcribe", "/transcribe/status"),
    "metadata": ("/metadata", "/metadata/status"),
    "basic-metadata": ("/metadata/basic", "/metadata/basic/status"),
    "collection": ("/collection", "/collection/status"),
}

_IMPORT_FIELDS = {
    "include_video": "includeVideo",
    "include_audio": "includeAudio",
    "video_quality": "videoQuality",
    "audio_quality": "audioQuality",
    "audio_format": "audioFormat",
    "compatible_codecs": "compatibleCodecs",
    "max_cost_dollars": "maxCostDollars",
    "fit_quality_to_balance": "fitQualityToBalance",
    "webhook_url": "webhookUrl",
    "include_transcript": "includeTranscript",
    "transcript_mode": "transcriptMode",
    "transcript_language": "transcriptLanguage",
    "transcript_speaker_labels": "transcriptSpeakerLabels",
    "transcript_speakers_expected": "transcriptSpeakersExpected",
    "transcript_provider": "transcriptProvider",  # deprecated alias, "importly" only
    "store": "store",
    "storage_path": "storagePath",
    "storage_filename": "storageFilename",
    "storage_bucket": "storageBucket",
    "storage_class": "storageClass",
    "clip": "clip",  # {"start": ..., "end": ...}: just that part of the video
}

_TRANSCRIBE_FIELDS = {
    "mode": "mode",
    "wait": "wait",
    "language": "language",
    "speaker_labels": "speakerLabels",
    "speakers_expected": "speakersExpected",
    "provider": "provider",  # deprecated alias, "importly" only
    "max_cost_dollars": "maxCostDollars",
    "webhook_url": "webhookUrl",
}

_METADATA_FIELDS = {"webhook_url": "webhookUrl"}

_COLLECTION_FIELDS = {"limit": "limit", "cursor": "cursor", "webhook_url": "webhookUrl"}

MAX_COLLECTION_PAGE = 200

FIELDS_BY_TYPE = {
    "import": _IMPORT_FIELDS,
    "transcribe": _TRANSCRIBE_FIELDS,
    "metadata": _METADATA_FIELDS,
    "basic-metadata": _METADATA_FIELDS,
    "collection": _COLLECTION_FIELDS,
}


# Options for speech-to-text with your own provider key, removed in 0.2.0 (the API turns them down with a 400).
_REMOVED_OPTIONS = {
    "import": ("transcript_api_key", "transcript_options"),
    "transcribe": ("api_key", "provider_options"),
}

# Deprecated: the only value left is "importly", which means mode "ai".
_DEPRECATED_PROVIDER = {"import": ("transcript_provider", "transcript_mode"), "transcribe": ("provider", "mode")}


def _removed_option_message(name: str, mode_option: str) -> str:
    return (
        f"{name} was removed in importly 0.2.0: speech-to-text with your own provider key is no longer supported. "
        f"Remove it. Built-in speech-to-text needs no key: it runs when the media has no captions "
        f"({mode_option}=\"auto\", the default), or always with {mode_option}=\"ai\"."
    )


def build_body(job_type: str, url: str, options: Mapping[str, Any]) -> Dict[str, Any]:
    """Turn snake_case keyword options into the API's camelCase JSON body.

    ``None`` values are left out so the API's defaults apply. Unknown options
    raise ``TypeError``, like a wrong keyword argument would, and so do the
    own-key options removed in 0.2.0, with a message that says what to send instead.
    """
    fields = FIELDS_BY_TYPE[job_type]
    provider_option, mode_option = _DEPRECATED_PROVIDER.get(job_type, ("", ""))
    for name in _REMOVED_OPTIONS.get(job_type, ()):
        if name in options:
            raise TypeError(_removed_option_message(name, mode_option))
    unknown = set(options) - set(fields)
    if unknown:
        raise TypeError(f"Unknown option(s) for {job_type}: {', '.join(sorted(unknown))}")
    provider = options.get(provider_option) if provider_option else None
    if provider is not None:
        if provider != "importly":
            raise ValueError(
                f"{provider_option}={provider!r} is not supported: speech-to-text with your own provider key was removed "
                f"in importly 0.2.0. Remove {provider_option}; use {mode_option}=\"auto\" (the default) or {mode_option}=\"ai\"."
            )
        warnings.warn(
            f"{provider_option}=\"importly\" is deprecated: use {mode_option}=\"ai\" instead.",
            DeprecationWarning,
            stacklevel=4,
        )
    body: Dict[str, Any] = {"url": url}
    for name, value in options.items():
        if value is not None:
            body[fields[name]] = value
    return body


class ClientConfig:
    def __init__(
        self,
        api_key: Optional[str],
        base_url: Optional[str],
        timeout: float,
        max_retries: int,
        max_retry_wait: float,
    ) -> None:
        key = api_key or os.environ.get("IMPORTLY_API_KEY")
        if not key:
            raise MissingAPIKeyError(
                "No API key. Pass api_key=... or set IMPORTLY_API_KEY. "
                "Get one at https://www.importly.io/dashboard/api-key (free to try, no card required).",
                code="UNAUTHORIZED",
            )
        self.api_key = key
        self.base_url = (base_url or os.environ.get("IMPORTLY_BASE_URL") or DEFAULT_BASE_URL).rstrip("/")
        self.timeout = timeout
        self.max_retries = max(0, max_retries)
        self.max_retry_wait = max_retry_wait

    @property
    def headers(self) -> Dict[str, str]:
        return {
            "Authorization": f"Bearer {self.api_key}",
            "Accept": "application/json",
            "User-Agent": f"importly-python/{__version__}",
        }


def parse_response(response: httpx.Response) -> Any:
    """Return ``data`` from a success envelope, or raise the matching error."""
    try:
        body = response.json()
    except ValueError:
        body = {"error": response.text[:500] or f"HTTP {response.status_code}"}
    if response.status_code >= 400 or (isinstance(body, dict) and body.get("success") is False):
        raise error_from_response(response.status_code if response.status_code >= 400 else 500, body)
    if isinstance(body, dict) and "data" in body:
        return body["data"]
    return body


def retry_delay(error: Exception, attempt: int, method: str, max_retry_wait: float) -> Optional[float]:
    """Seconds to wait before retrying, or ``None`` to give up.

    - 429 is retried for any method (the request was refused before a job
      existed), if the wait is no longer than ``max_retry_wait``.
    - 5xx and dropped connections are retried for GET only: a POST that
      reached the server may already have started a (billed) job.
    - Connection failures before anything was sent are safe for any method.
    """
    from ._errors import InternalServerError

    if isinstance(error, RateLimitError):
        wait = error.retry_after if error.retry_after is not None else 2.0 ** attempt
        return wait if wait <= max_retry_wait else None
    backoff = min(0.5 * 2 ** attempt, 8.0)
    if isinstance(error, (httpx.ConnectError, httpx.ConnectTimeout)):
        return backoff
    if method == "GET" and isinstance(error, (InternalServerError, httpx.TransportError)):
        return backoff
    return None


def status_or_raise(job_type: str, job_id: str, data: Mapping[str, Any]) -> JobStatus:
    return parse_job_status(job_type, {"jobId": job_id, **data})


def result_or_raise(status: JobStatus) -> Any:
    if status.failed:
        raise job_failed_error(status.job_type, status.job_id, status.raw)
    return status.result


def transcript_is_running(result: ImportResult) -> bool:
    return result.transcript_status == "running" and bool(result.transcript_job_id)


def refreshed_import(status: JobStatus, previous: ImportResult) -> ImportResult:
    """The import polled again once its transcript finished; ``previous`` if it can't be read."""
    return status.result if isinstance(status.result, ImportResult) else previous
