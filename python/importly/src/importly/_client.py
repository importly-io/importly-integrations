"""Sync (``Importly``) and async (``AsyncImportly``) clients for the Importly API.

Every job is asynchronous on the server. Each job type has three calls:

- ``start_<job>(url, ...)`` queues it and returns a ``QueuedJob`` (use this with
  ``webhook_url``);
- ``get_<job>(job_id)`` returns one ``JobStatus`` poll;
- ``wait_for_<job>(job_id)`` polls until it finishes and returns the typed
  result, raising ``JobFailedError`` or ``JobTimeoutError``.

The one-call helpers ``import_media``, ``transcribe``, ``metadata``,
``basic_metadata`` and ``collection`` start a job and wait for it.
``collection_items`` goes through every page of a collection.
"""

from __future__ import annotations

import asyncio
import time
from typing import Any, AsyncIterator, Callable, Dict, Iterator, List, Optional

import httpx

from ._base import (
    DEFAULT_POLL_INTERVAL,
    DEFAULT_TIMEOUT,
    DEFAULT_WAIT_TIMEOUT,
    ENDPOINTS,
    MAX_COLLECTION_PAGE,
    ClientConfig,
    build_body,
    parse_response,
    refreshed_import,
    result_or_raise,
    retry_delay,
    status_or_raise,
    transcript_is_running,
)
from ._errors import APIConnectionError, JobTimeoutError
from ._types import (
    FINAL_STATUSES,
    Balance,
    BasicMetadata,
    CollectionItem,
    CollectionPage,
    ImportResult,
    JobStatus,
    Metadata,
    QueuedJob,
    Transcript,
)


class Importly:
    """Synchronous client.

    >>> client = Importly()  # reads IMPORTLY_API_KEY
    >>> transcript = client.transcribe("https://www.youtube.com/watch?v=jNQXAC9IVRw")
    >>> transcript.text
    """

    def __init__(
        self,
        api_key: Optional[str] = None,
        *,
        base_url: Optional[str] = None,
        timeout: float = DEFAULT_TIMEOUT,
        max_retries: int = 2,
        max_retry_wait: float = 60.0,
        http_client: Optional[httpx.Client] = None,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self._config = ClientConfig(api_key, base_url, timeout, max_retries, max_retry_wait)
        self._owns_client = http_client is None
        self._http = http_client or httpx.Client(timeout=timeout)
        self._sleep = sleep

    def close(self) -> None:
        if self._owns_client:
            self._http.close()

    def __enter__(self) -> "Importly":
        return self

    def __exit__(self, *exc: Any) -> None:
        self.close()

    # -- transport -----------------------------------------------------

    def _request(self, method: str, path: str, *, params: Optional[Dict[str, Any]] = None, json: Any = None) -> Any:
        attempt = 0
        while True:
            try:
                response = self._http.request(
                    method,
                    self._config.base_url + path,
                    params=params,
                    json=json,
                    headers=self._config.headers,
                    timeout=self._config.timeout,
                )
                return parse_response(response)
            except Exception as error:  # noqa: BLE001 - re-raised below
                delay = retry_delay(error, attempt, method, self._config.max_retry_wait) if attempt < self._config.max_retries else None
                if delay is None:
                    if isinstance(error, httpx.TransportError):
                        raise APIConnectionError(f"Could not reach the Importly API: {error}") from error
                    raise
                attempt += 1
                self._sleep(delay)

    def _start(self, job_type: str, url: str, options: Dict[str, Any]) -> QueuedJob:
        data = self._request("POST", ENDPOINTS[job_type][0], json=build_body(job_type, url, options))
        return QueuedJob.from_dict(data)

    def get_job(self, job_type: str, job_id: str) -> JobStatus:
        """Poll any job by type (``import``, ``transcribe``, ``metadata``, ``basic-metadata``, ``collection``)."""
        data = self._request("GET", ENDPOINTS[job_type][1], params={"id": job_id})
        return status_or_raise(job_type, job_id, data)

    def wait_for_job(
        self,
        job_type: str,
        job_id: str,
        *,
        timeout: float = DEFAULT_WAIT_TIMEOUT,
        poll_interval: float = DEFAULT_POLL_INTERVAL,
    ) -> Any:
        """Poll until the job is final. Returns the typed result or raises ``JobFailedError``."""
        deadline = time.monotonic() + timeout
        while True:
            status = self.get_job(job_type, job_id)
            if status.is_done:
                return result_or_raise(status)
            if time.monotonic() + poll_interval > deadline:
                raise JobTimeoutError(
                    f"{job_type} job {job_id} still {status.status} after {timeout:g}s. "
                    "It may still finish: poll get_job() later or use a webhook.",
                    job_id=job_id,
                    job_type=job_type,
                )
            self._sleep(poll_interval)

    # -- import ----------------------------------------------------------

    def start_import(self, url: str, **options: Any) -> QueuedJob:
        """Queue a download. Options: ``include_video``, ``include_audio``, ``video_quality``,
        ``audio_quality``, ``audio_format``, ``compatible_codecs``, ``max_cost_dollars``,
        ``fit_quality_to_balance``, ``webhook_url``, ``include_transcript``, ``transcript_mode``,
        ``transcript_language``, ``transcript_speaker_labels``, ``transcript_speakers_expected``,
        ``store``, ``storage_path``, ``storage_filename``, ``storage_bucket``, ``storage_class``, ``clip``.

        ``clip={"start": 75, "end": "2:30"}`` (seconds or timestamps; either end can be left out) imports
        just that part of the video, cut to the exact frame, and you pay for that part only.

        ``audio_format`` (``original``, ``mp3`` (default), ``m4a``, ``opus``, ``wav``, ``flac``) is for
        audio-only imports (``include_video=False``); ``original`` keeps the source's audio as it is.
        The price is the same whatever the format: $0.002 per MB downloaded from the source.

        With ``include_transcript=True``, ``transcript_mode`` picks the source: ``auto`` (the default)
        uses the captions ($0.003) and falls back to built-in speech-to-text ($0.01 per minute) when
        there are none; ``captions`` never runs speech-to-text (no captions: the import still succeeds
        with ``transcript_skipped_reason`` set, at no charge); ``ai`` always runs it.
        ``max_cost_dollars`` caps the whole job, transcript included."""
        return self._start("import", url, options)

    def get_import(self, job_id: str) -> JobStatus:
        return self.get_job("import", job_id)

    def wait_for_import(
        self,
        job_id: str,
        *,
        timeout: float = DEFAULT_WAIT_TIMEOUT,
        poll_interval: float = DEFAULT_POLL_INTERVAL,
        wait_for_transcript: bool = True,
    ) -> ImportResult:
        """Poll until the import finishes. If its transcript is still running
        (``result.transcript_status == "running"``), keep waiting for it on
        ``/transcribe/status`` within the same ``timeout``, then return the import again
        with the transcript (or ``transcript_skipped_reason`` if it failed). When the
        timeout runs out first, the result comes back with the transcript still
        ``"running"`` rather than raising, since the file is ready. Pass
        ``wait_for_transcript=False`` to return as soon as the file is ready."""
        deadline = time.monotonic() + timeout
        result: ImportResult = self.wait_for_job("import", job_id, timeout=timeout, poll_interval=poll_interval)
        if not wait_for_transcript or not transcript_is_running(result):
            return result
        while time.monotonic() + poll_interval <= deadline:
            self._sleep(poll_interval)
            if self.get_job("transcribe", result.transcript_job_id).is_done:  # type: ignore[arg-type]
                return refreshed_import(self.get_import(job_id), result)
        return result

    def import_media(
        self,
        url: str,
        *,
        timeout: float = DEFAULT_WAIT_TIMEOUT,
        poll_interval: float = DEFAULT_POLL_INTERVAL,
        wait_for_transcript: bool = True,
        **options: Any,
    ) -> ImportResult:
        """Download the media and wait. ``result.media_url`` is a signed link valid for 7 days.
        With ``include_transcript=True`` it also waits for the transcript, as ``wait_for_import`` does."""
        job = self.start_import(url, **options)
        return self.wait_for_import(job.job_id, timeout=timeout, poll_interval=poll_interval, wait_for_transcript=wait_for_transcript)

    # -- transcribe ------------------------------------------------------

    def start_transcription(self, url: str, **options: Any) -> QueuedJob:
        """Queue a transcription. Options: ``mode``, ``language``, ``speaker_labels``,
        ``speakers_expected``, ``max_cost_dollars``, ``wait`` (seconds up to 60, or ``True`` for 30),
        ``webhook_url``.

        ``mode="auto"`` (the default) uses the media's captions ($0.003) and falls back to built-in
        speech-to-text ($0.01 per media minute) when there are none. ``mode="captions"`` never runs
        speech-to-text, so it never costs more than $0.003: media without captions fails with
        ``TranscriptionProviderRequiredError`` and a price ``quote``, at no charge. ``mode="ai"``
        always runs speech-to-text. ``max_cost_dollars`` caps what speech-to-text may cost.

        ``language`` (e.g. ``"es"`` or ``"pt-BR"``) picks the caption track and the speech-to-text
        language; without it you get the captions in the video's own language, and speech-to-text
        detects the spoken language. A code speech-to-text doesn't support is a 400
        (``InvalidRequestError``), except with ``mode="captions"``.

        ``speaker_labels=True`` gives every segment a ``speaker`` (``"A"``, ``"B"``, ...). Captions
        don't say who is speaking, so it always uses speech-to-text (with ``mode="captions"`` the API
        returns a 400); ``speakers_expected`` is the number of speakers, when you know it.

        With ``wait``, a job that finished in time comes back with ``status`` ``completed``
        or ``failed`` and the result in ``raw``."""
        return self._start("transcribe", url, options)

    def get_transcription(self, job_id: str) -> JobStatus:
        return self.get_job("transcribe", job_id)

    def wait_for_transcription(self, job_id: str, **wait: Any) -> Transcript:
        return self.wait_for_job("transcribe", job_id, **wait)

    def transcribe(
        self, url: str, *, timeout: float = DEFAULT_WAIT_TIMEOUT, poll_interval: float = DEFAULT_POLL_INTERVAL, **options: Any
    ) -> Transcript:
        """Transcribe and wait. Takes the options of ``start_transcription``. With
        ``mode="captions"``, raises ``TranscriptionProviderRequiredError`` (with a ``quote``)
        when the media has no captions."""
        job = self.start_transcription(url, **options)
        if job.status in FINAL_STATUSES:
            return result_or_raise(status_or_raise("transcribe", job.job_id, job.raw))
        return self.wait_for_transcription(job.job_id, timeout=timeout, poll_interval=poll_interval)

    # -- metadata --------------------------------------------------------

    def start_metadata(self, url: str, *, webhook_url: Optional[str] = None) -> QueuedJob:
        return self._start("metadata", url, {"webhook_url": webhook_url})

    def get_metadata(self, job_id: str) -> JobStatus:
        return self.get_job("metadata", job_id)

    def wait_for_metadata(self, job_id: str, **wait: Any) -> Metadata:
        return self.wait_for_job("metadata", job_id, **wait)

    def metadata(self, url: str, *, timeout: float = DEFAULT_WAIT_TIMEOUT, poll_interval: float = 2.0) -> Metadata:
        """Full metadata (title, description, uploader, stats, formats, ...) without downloading."""
        job = self.start_metadata(url)
        return self.wait_for_metadata(job.job_id, timeout=timeout, poll_interval=poll_interval)

    def start_basic_metadata(self, url: str, *, webhook_url: Optional[str] = None) -> QueuedJob:
        return self._start("basic-metadata", url, {"webhook_url": webhook_url})

    def get_basic_metadata(self, job_id: str) -> JobStatus:
        return self.get_job("basic-metadata", job_id)

    def wait_for_basic_metadata(self, job_id: str, **wait: Any) -> BasicMetadata:
        return self.wait_for_job("basic-metadata", job_id, **wait)

    def basic_metadata(self, url: str, *, timeout: float = DEFAULT_WAIT_TIMEOUT, poll_interval: float = 1.0) -> BasicMetadata:
        """Title, duration and thumbnail only: faster, for link previews and import forms."""
        job = self.start_basic_metadata(url)
        return self.wait_for_basic_metadata(job.job_id, timeout=timeout, poll_interval=poll_interval)

    # -- collection ------------------------------------------------------

    def start_collection(
        self, url: str, *, limit: Optional[int] = None, cursor: Optional[str] = None, webhook_url: Optional[str] = None
    ) -> QueuedJob:
        return self._start("collection", url, {"limit": limit, "cursor": cursor, "webhook_url": webhook_url})

    def get_collection(self, job_id: str) -> JobStatus:
        return self.get_job("collection", job_id)

    def wait_for_collection(self, job_id: str, **wait: Any) -> CollectionPage:
        return self.wait_for_job("collection", job_id, **wait)

    def collection(
        self,
        url: str,
        *,
        limit: Optional[int] = None,
        cursor: Optional[str] = None,
        timeout: float = DEFAULT_WAIT_TIMEOUT,
        poll_interval: float = 2.0,
    ) -> CollectionPage:
        """One page of a playlist, channel, profile, album or podcast feed. $0.003 per page.

        ``limit`` is the page size, 1 to 200 (the API's default is 50). For the next page,
        send the same ``url`` with ``cursor=page.next_cursor``."""
        job = self.start_collection(url, limit=limit, cursor=cursor)
        return self.wait_for_collection(job.job_id, timeout=timeout, poll_interval=poll_interval)

    def collection_items(
        self, url: str, *, max_items: Optional[int] = None, timeout: float = DEFAULT_WAIT_TIMEOUT, poll_interval: float = 2.0
    ) -> Iterator[CollectionItem]:
        """Every item of a collection, or the first ``max_items``.

        Gets pages of up to 200 items as you go, so stopping early costs less: $0.003
        per page. ``timeout`` is for each page."""
        remaining, cursor = max_items, None
        while remaining is None or remaining > 0:
            limit = MAX_COLLECTION_PAGE if remaining is None else min(remaining, MAX_COLLECTION_PAGE)
            page = self.collection(url, limit=limit, cursor=cursor, timeout=timeout, poll_interval=poll_interval)
            yield from page.items[:remaining]
            if remaining is not None:
                remaining -= len(page.items)
            cursor = page.next_cursor
            if not cursor:
                return

    # -- account ---------------------------------------------------------

    def balance(self) -> Balance:
        return Balance.from_dict(self._request("GET", "/balance"))


class AsyncImportly:
    """Asynchronous client with the same methods as ``Importly``, as coroutines.

    >>> async with AsyncImportly() as client:
    ...     transcripts = await asyncio.gather(*(client.transcribe(u) for u in urls))
    """

    def __init__(
        self,
        api_key: Optional[str] = None,
        *,
        base_url: Optional[str] = None,
        timeout: float = DEFAULT_TIMEOUT,
        max_retries: int = 2,
        max_retry_wait: float = 60.0,
        http_client: Optional[httpx.AsyncClient] = None,
        sleep: Optional[Callable[[float], Any]] = None,
    ) -> None:
        self._config = ClientConfig(api_key, base_url, timeout, max_retries, max_retry_wait)
        self._owns_client = http_client is None
        self._http = http_client or httpx.AsyncClient(timeout=timeout)
        self._sleep = sleep or asyncio.sleep

    async def aclose(self) -> None:
        if self._owns_client:
            await self._http.aclose()

    async def __aenter__(self) -> "AsyncImportly":
        return self

    async def __aexit__(self, *exc: Any) -> None:
        await self.aclose()

    async def _request(self, method: str, path: str, *, params: Optional[Dict[str, Any]] = None, json: Any = None) -> Any:
        attempt = 0
        while True:
            try:
                response = await self._http.request(
                    method,
                    self._config.base_url + path,
                    params=params,
                    json=json,
                    headers=self._config.headers,
                    timeout=self._config.timeout,
                )
                return parse_response(response)
            except Exception as error:  # noqa: BLE001 - re-raised below
                delay = retry_delay(error, attempt, method, self._config.max_retry_wait) if attempt < self._config.max_retries else None
                if delay is None:
                    if isinstance(error, httpx.TransportError):
                        raise APIConnectionError(f"Could not reach the Importly API: {error}") from error
                    raise
                attempt += 1
                await self._sleep(delay)

    async def _start(self, job_type: str, url: str, options: Dict[str, Any]) -> QueuedJob:
        data = await self._request("POST", ENDPOINTS[job_type][0], json=build_body(job_type, url, options))
        return QueuedJob.from_dict(data)

    async def get_job(self, job_type: str, job_id: str) -> JobStatus:
        data = await self._request("GET", ENDPOINTS[job_type][1], params={"id": job_id})
        return status_or_raise(job_type, job_id, data)

    async def wait_for_job(
        self,
        job_type: str,
        job_id: str,
        *,
        timeout: float = DEFAULT_WAIT_TIMEOUT,
        poll_interval: float = DEFAULT_POLL_INTERVAL,
    ) -> Any:
        deadline = time.monotonic() + timeout
        while True:
            status = await self.get_job(job_type, job_id)
            if status.is_done:
                return result_or_raise(status)
            if time.monotonic() + poll_interval > deadline:
                raise JobTimeoutError(
                    f"{job_type} job {job_id} still {status.status} after {timeout:g}s. "
                    "It may still finish: poll get_job() later or use a webhook.",
                    job_id=job_id,
                    job_type=job_type,
                )
            await self._sleep(poll_interval)

    async def start_import(self, url: str, **options: Any) -> QueuedJob:
        return await self._start("import", url, options)

    async def get_import(self, job_id: str) -> JobStatus:
        return await self.get_job("import", job_id)

    async def wait_for_import(
        self,
        job_id: str,
        *,
        timeout: float = DEFAULT_WAIT_TIMEOUT,
        poll_interval: float = DEFAULT_POLL_INTERVAL,
        wait_for_transcript: bool = True,
    ) -> ImportResult:
        deadline = time.monotonic() + timeout
        result: ImportResult = await self.wait_for_job("import", job_id, timeout=timeout, poll_interval=poll_interval)
        if not wait_for_transcript or not transcript_is_running(result):
            return result
        while time.monotonic() + poll_interval <= deadline:
            await self._sleep(poll_interval)
            if (await self.get_job("transcribe", result.transcript_job_id)).is_done:  # type: ignore[arg-type]
                return refreshed_import(await self.get_import(job_id), result)
        return result

    async def import_media(
        self,
        url: str,
        *,
        timeout: float = DEFAULT_WAIT_TIMEOUT,
        poll_interval: float = DEFAULT_POLL_INTERVAL,
        wait_for_transcript: bool = True,
        **options: Any,
    ) -> ImportResult:
        job = await self.start_import(url, **options)
        return await self.wait_for_import(job.job_id, timeout=timeout, poll_interval=poll_interval, wait_for_transcript=wait_for_transcript)

    async def start_transcription(self, url: str, **options: Any) -> QueuedJob:
        return await self._start("transcribe", url, options)

    async def get_transcription(self, job_id: str) -> JobStatus:
        return await self.get_job("transcribe", job_id)

    async def wait_for_transcription(self, job_id: str, **wait: Any) -> Transcript:
        return await self.wait_for_job("transcribe", job_id, **wait)

    async def transcribe(
        self, url: str, *, timeout: float = DEFAULT_WAIT_TIMEOUT, poll_interval: float = DEFAULT_POLL_INTERVAL, **options: Any
    ) -> Transcript:
        job = await self.start_transcription(url, **options)
        if job.status in FINAL_STATUSES:
            return result_or_raise(status_or_raise("transcribe", job.job_id, job.raw))
        return await self.wait_for_transcription(job.job_id, timeout=timeout, poll_interval=poll_interval)

    async def start_metadata(self, url: str, *, webhook_url: Optional[str] = None) -> QueuedJob:
        return await self._start("metadata", url, {"webhook_url": webhook_url})

    async def get_metadata(self, job_id: str) -> JobStatus:
        return await self.get_job("metadata", job_id)

    async def wait_for_metadata(self, job_id: str, **wait: Any) -> Metadata:
        return await self.wait_for_job("metadata", job_id, **wait)

    async def metadata(self, url: str, *, timeout: float = DEFAULT_WAIT_TIMEOUT, poll_interval: float = 2.0) -> Metadata:
        job = await self.start_metadata(url)
        return await self.wait_for_metadata(job.job_id, timeout=timeout, poll_interval=poll_interval)

    async def start_basic_metadata(self, url: str, *, webhook_url: Optional[str] = None) -> QueuedJob:
        return await self._start("basic-metadata", url, {"webhook_url": webhook_url})

    async def get_basic_metadata(self, job_id: str) -> JobStatus:
        return await self.get_job("basic-metadata", job_id)

    async def wait_for_basic_metadata(self, job_id: str, **wait: Any) -> BasicMetadata:
        return await self.wait_for_job("basic-metadata", job_id, **wait)

    async def basic_metadata(self, url: str, *, timeout: float = DEFAULT_WAIT_TIMEOUT, poll_interval: float = 1.0) -> BasicMetadata:
        job = await self.start_basic_metadata(url)
        return await self.wait_for_basic_metadata(job.job_id, timeout=timeout, poll_interval=poll_interval)

    async def start_collection(
        self, url: str, *, limit: Optional[int] = None, cursor: Optional[str] = None, webhook_url: Optional[str] = None
    ) -> QueuedJob:
        return await self._start("collection", url, {"limit": limit, "cursor": cursor, "webhook_url": webhook_url})

    async def get_collection(self, job_id: str) -> JobStatus:
        return await self.get_job("collection", job_id)

    async def wait_for_collection(self, job_id: str, **wait: Any) -> CollectionPage:
        return await self.wait_for_job("collection", job_id, **wait)

    async def collection(
        self,
        url: str,
        *,
        limit: Optional[int] = None,
        cursor: Optional[str] = None,
        timeout: float = DEFAULT_WAIT_TIMEOUT,
        poll_interval: float = 2.0,
    ) -> CollectionPage:
        job = await self.start_collection(url, limit=limit, cursor=cursor)
        return await self.wait_for_collection(job.job_id, timeout=timeout, poll_interval=poll_interval)

    async def collection_items(
        self, url: str, *, max_items: Optional[int] = None, timeout: float = DEFAULT_WAIT_TIMEOUT, poll_interval: float = 2.0
    ) -> AsyncIterator[CollectionItem]:
        remaining, cursor = max_items, None
        while remaining is None or remaining > 0:
            limit = MAX_COLLECTION_PAGE if remaining is None else min(remaining, MAX_COLLECTION_PAGE)
            page = await self.collection(url, limit=limit, cursor=cursor, timeout=timeout, poll_interval=poll_interval)
            for item in page.items[:remaining]:
                yield item
            if remaining is not None:
                remaining -= len(page.items)
            cursor = page.next_cursor
            if not cursor:
                return

    async def balance(self) -> Balance:
        return Balance.from_dict(await self._request("GET", "/balance"))


__all__: List[str] = ["Importly", "AsyncImportly"]
