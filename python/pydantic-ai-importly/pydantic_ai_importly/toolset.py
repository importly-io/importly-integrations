"""Importly tools for Pydantic AI agents, as a ``FunctionToolset``."""

from __future__ import annotations

from typing import Any, Dict, Optional, Union

from pydantic_ai.toolsets import FunctionToolset

from importly import (
    AsyncImportly,
    ImportResult,
    InvalidRequestError,
    JobFailedError,
    JobTimeoutError,
    NotFoundError,
    QueuedJob,
)
from importly._base import ENDPOINTS, build_body

# Errors about the link or the request that the model should hear about (and can
# often work around), returned as {"error": ...}. Everything else (bad API key,
# no balance, rate limits, outages) raises, so the app sees it.
_TOOL_ERRORS = (InvalidRequestError, NotFoundError, JobFailedError, JobTimeoutError)

_DESCRIPTION_LIMIT = 2000
_TAG_LIMIT = 20


def _compact(data: Dict[str, Any]) -> Dict[str, Any]:
    return {k: v for k, v in data.items() if v is not None and v != [] and v != ""}


def _error(error: Exception) -> Dict[str, Any]:
    return {"error": str(error)}


class ImportlyToolset(FunctionToolset[Any]):
    """Importly tools for a Pydantic AI agent: ``import_media``, ``get_transcript`` and ``get_metadata``.

    >>> from pydantic_ai import Agent
    >>> agent = Agent("openai:gpt-5", toolsets=[ImportlyToolset()])

    Args:
        api_key: Importly API key. Defaults to ``IMPORTLY_API_KEY``.
        max_cost_dollars: Cap per tool call, for imports and for speech-to-text
            on links without captions. ``None`` leaves it to the API's defaults.
        transcript_segment_seconds: ``get_transcript`` groups the transcript into
            timestamped lines of about this many seconds. Smaller is finer
            timestamps, larger is fewer tokens.
        wait_timeout: Seconds a tool call waits for its job (a long import can take minutes).
        poll_interval: Seconds between status checks while waiting.
        base_url: API base URL. Defaults to ``IMPORTLY_BASE_URL`` or the public API.
        client: An ``importly.AsyncImportly`` to use instead of making one.
        id: The toolset's id. Pydantic AI uses it for durable execution.
        max_retries: How often the model may retry a tool call with fixed arguments.
            Defaults to Pydantic AI's default.
    """

    def __init__(
        self,
        api_key: Optional[str] = None,
        *,
        max_cost_dollars: Optional[float] = None,
        transcript_segment_seconds: float = 30,
        wait_timeout: float = 600,
        poll_interval: float = 3,
        base_url: Optional[str] = None,
        client: Optional[AsyncImportly] = None,
        id: Optional[str] = "importly",
        max_retries: Optional[int] = None,
    ) -> None:
        if transcript_segment_seconds <= 0:
            raise ValueError("transcript_segment_seconds must be positive")
        self.client = client or AsyncImportly(api_key, base_url=base_url)
        self.max_cost_dollars = max_cost_dollars
        self.transcript_segment_seconds = transcript_segment_seconds
        self.wait_timeout = wait_timeout
        self.poll_interval = poll_interval
        retries: Dict[str, Any] = {} if max_retries is None else {"max_retries": max_retries}
        super().__init__([self.import_media, self.get_transcript, self.get_metadata], id=id, **retries)

    async def import_media(
        self,
        url: str,
        clip_start: Optional[Union[float, str]] = None,
        clip_end: Optional[Union[float, str]] = None,
        audio_only: bool = False,
        video_quality: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Download a video or audio link as a file and return a link to the file.

        Works with YouTube, TikTok, X, Instagram, Vimeo, podcasts and 1,000+ other sites.
        Returns `media_url` (a download link, valid for 7 days), `title`, `duration_seconds`,
        `filename`, `mime_type`, `file_size_bytes` and `cost_in_dollars`, or `error` if the
        link can't be downloaded.

        Args:
            url: The page or media link, e.g. a YouTube watch URL.
            clip_start: Start of the part to keep: seconds from the start (e.g. 75.5) or a
                timestamp like "1:15". Leave out to start at the beginning.
            clip_end: End of the part to keep, in the same form. Leave out to go to the end.
            audio_only: True for an audio file (mp3) instead of the video.
            video_quality: Highest video quality, e.g. "720p" or "1080p". Leave out for the default.
        """
        options: Dict[str, Any] = {"max_cost_dollars": self.max_cost_dollars, "video_quality": video_quality}
        if audio_only:
            options["include_video"] = False
        clip = _compact({"start": clip_start, "end": clip_end})
        try:
            job = await self._start_import(url, options, clip)
            result = await self.client.wait_for_import(job.job_id, timeout=self.wait_timeout, poll_interval=self.poll_interval)
        except _TOOL_ERRORS as error:
            return _error(error)
        return _import_output(result, clip)

    async def _start_import(self, url: str, options: Dict[str, Any], clip: Dict[str, Any]) -> QueuedJob:
        if not clip:
            return await self.client.start_import(url, **options)
        # The importly SDK has no clip option yet, so send the API's `clip` field with the
        # SDK's own request body and transport (same auth, retries and errors).
        body = build_body("import", url, options)
        body["clip"] = clip
        data = await self.client._request("POST", ENDPOINTS["import"][0], json=body)
        return QueuedJob.from_dict(data)

    async def get_transcript(self, url: str, language: Optional[str] = None) -> Dict[str, Any]:
        """Get the transcript of a video or audio link.

        Returns `transcript`: the spoken text as lines that each start with a timestamp
        ("[HH:MM:SS] ..."), plus `language`, `duration_seconds` and `source` ("platform_captions"
        or "importly" for speech-to-text). Timestamps can go straight into
        `import_media`'s `clip_start` and `clip_end`. Returns `error` if there is no transcript.

        Args:
            url: The page or media link, e.g. a YouTube watch URL.
            language: Two-letter language code, e.g. "es". Leave out for the media's own language.
        """
        try:
            transcript = await self.client.transcribe(
                url,
                language=language,
                max_cost_dollars=self.max_cost_dollars,
                timeout=self.wait_timeout,
                poll_interval=self.poll_interval,
            )
        except _TOOL_ERRORS as error:
            return _error(error)
        if transcript.segments:
            text = "\n".join(f"[{c.start_timestamp}] {c.text}" for c in transcript.chunks(self.transcript_segment_seconds))
        else:
            text = transcript.text
        return {
            "transcript": text,
            **_compact(
                {
                    "language": transcript.language,
                    "duration_seconds": transcript.duration,
                    "source": transcript.source,
                }
            ),
        }

    async def get_metadata(self, url: str) -> Dict[str, Any]:
        """Get details about a video or audio link without downloading it.

        Returns `title`, `description`, `uploader`, `upload_date` (YYYYMMDD), `duration_seconds`,
        `view_count`, `like_count`, `tags`, `thumbnail` and `webpage_url` (whichever the site
        provides), or `error` if the link can't be read.

        Args:
            url: The page or media link, e.g. a YouTube watch URL.
        """
        try:
            meta = await self.client.metadata(url, timeout=self.wait_timeout, poll_interval=self.poll_interval)
        except _TOOL_ERRORS as error:
            return _error(error)
        description = meta.description
        if description and len(description) > _DESCRIPTION_LIMIT:
            description = description[:_DESCRIPTION_LIMIT] + "..."
        return _compact(
            {
                "title": meta.title,
                "description": description,
                "uploader": meta.uploader,
                "upload_date": meta.upload_date,
                "duration_seconds": meta.duration,
                "view_count": meta.view_count,
                "like_count": meta.like_count,
                "tags": meta.tags[:_TAG_LIMIT],
                "thumbnail": meta.thumbnail,
                "webpage_url": meta.webpage_url,
            }
        )


def _import_output(result: ImportResult, clip: Dict[str, Any]) -> Dict[str, Any]:
    out = _compact(
        {
            "media_url": result.media_url,
            "title": result.title,
            "duration_seconds": result.duration,
            "filename": result.filename,
            "mime_type": result.mime_type,
            "file_size_bytes": result.file_size_bytes,
            "cost_in_dollars": result.total_cost_in_dollars if result.total_cost_in_dollars is not None else result.cost_in_dollars,
        }
    )
    if clip:
        out["clip"] = clip
    if result.media_url:
        out["media_url_expires"] = "7 days"
    return out


__all__ = ["ImportlyToolset"]
