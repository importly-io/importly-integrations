from __future__ import annotations

import re
import warnings
from typing import Any, Dict, Iterable, Iterator, List, Mapping, Optional, Tuple, Union

import importly
from importly import Importly, JobFailedError
from youtube_transcript_api import FetchedTranscript, FetchedTranscriptSnippet, InvalidVideoId

from ._errors import NO_CAPTIONS_CODES, from_job_failure, no_transcript_found, not_translatable, transcripts_disabled

Languages = Union[List[str], Tuple[str, ...]]

_WAIT_SECONDS = 30
_HTTP_TIMEOUT = 60.0  # longer than _WAIT_SECONDS, which one request may take
_ORIGINAL_SUFFIX = "-orig"
# YouTube lists a machine translation of its speech captions into ~150 languages.
_MOST_REAL_GENERATED_TRACKS = 20


def _watch_url(video_id: str) -> str:
    if not isinstance(video_id, str) or not re.fullmatch(r"[\w-]{11}", video_id, re.ASCII):
        raise InvalidVideoId(video_id)
    return f"https://www.youtube.com/watch?v={video_id}"


def _base(code: str) -> str:
    return re.split(r"[-_]", code.strip().lower())[0]


def _best_match(code: str, available: Iterable[str]) -> Optional[str]:
    """The exact code, else the same language in another region ("en" and "en-GB"), as the API matches them."""
    available = list(available)
    if code in available:
        return code
    return next((other for other in available if _base(other) == _base(code)), None)


class YouTubeTranscriptApi:
    """Same methods as youtube-transcript-api's class, served by Importly.

    Reads ``IMPORTLY_API_KEY``, or pass ``api_key``. ``proxy_config`` and
    ``http_client`` are accepted so existing code runs, and not used.
    """

    def __init__(
        self,
        proxy_config: Any = None,
        http_client: Any = None,
        *,
        api_key: Optional[str] = None,
        client: Optional[Importly] = None,
    ) -> None:
        if proxy_config is not None or http_client is not None:
            warnings.warn(
                "youtube-transcript-api-importly doesn't use proxy_config or http_client: you can remove them.",
                stacklevel=2,
            )
        self._client = client or Importly(api_key, timeout=_HTTP_TIMEOUT)

    def fetch(self, video_id: str, languages: Languages = ("en",), preserve_formatting: bool = False) -> FetchedTranscript:
        """The video's captions in the first of ``languages`` it has. $0.003, and free when it has none of them."""
        _refuse_formatting(preserve_formatting)
        url = _watch_url(video_id)
        if isinstance(languages, str):
            raise TypeError(f"languages must be a list of language codes, e.g. [{languages!r}]")
        remaining = list(languages)
        available: List[str] = []
        while remaining:
            language = remaining.pop(0)
            try:
                return self._fetch_track(url, video_id, language)
            except JobFailedError as error:
                if error.code not in NO_CAPTIONS_CODES:
                    raise from_job_failure(error, video_id) from error
                available = [str(code) for code in error.raw.get("availableCaptionLanguages") or []]
                if not available:
                    raise transcripts_disabled(video_id) from error
                # A miss names the languages there are, so only ask again for one of those
                remaining = [code for code in remaining if _best_match(code, available)]
        raise no_transcript_found(video_id, languages, available)

    def list(self, video_id: str) -> "TranscriptList":
        """The caption tracks the video has. $0.003, and each ``fetch()`` on one is another $0.003."""
        url = _watch_url(video_id)
        try:
            metadata = self._client.metadata(url).raw
        except JobFailedError as error:
            raise from_job_failure(error, video_id) from error
        transcripts = [Transcript(self, video_id, *track) for track in _tracks(metadata)]
        if not transcripts:
            raise transcripts_disabled(video_id)
        return TranscriptList(video_id, transcripts)

    def _fetch_track(self, url: str, video_id: str, language: str, name: Optional[str] = None) -> FetchedTranscript:
        result: importly.Transcript = self._client.transcribe(url, mode="captions", language=language, wait=_WAIT_SECONDS)
        code = result.language or language
        return FetchedTranscript(
            snippets=[
                FetchedTranscriptSnippet(text=s.text, start=s.start, duration=round(s.end - s.start, 3)) for s in result.segments
            ],
            video_id=video_id,
            language=name or code,
            language_code=code,
            is_generated=result.caption_kind == "auto",
        )


class Transcript:
    """One caption track of a video, from ``YouTubeTranscriptApi.list()``."""

    is_translatable = False

    def __init__(self, api: YouTubeTranscriptApi, video_id: str, language: str, language_code: str, is_generated: bool) -> None:
        self._api = api
        self.video_id = video_id
        self.language = language
        self.language_code = language_code
        self.is_generated = is_generated
        self.translation_languages: List[Any] = []

    def fetch(self, preserve_formatting: bool = False) -> FetchedTranscript:
        _refuse_formatting(preserve_formatting)
        try:
            return self._api._fetch_track(_watch_url(self.video_id), self.video_id, self.language_code, self.language)
        except JobFailedError as error:
            if error.code in NO_CAPTIONS_CODES:
                raise no_transcript_found(
                    self.video_id, [self.language_code], error.raw.get("availableCaptionLanguages") or []
                ) from error
            raise from_job_failure(error, self.video_id) from error

    def translate(self, language_code: str) -> "Transcript":
        raise not_translatable(self.video_id)

    def __str__(self) -> str:
        return f'{self.language_code} ("{self.language}")'


class TranscriptList:
    """The caption tracks a video has: uploaded ones first, then generated ones."""

    def __init__(self, video_id: str, transcripts: List[Transcript]) -> None:
        self.video_id = video_id
        self._transcripts = transcripts

    def __iter__(self) -> Iterator[Transcript]:
        return iter(self._transcripts)

    def find_transcript(self, language_codes: Languages) -> Transcript:
        return self._find(language_codes, self._transcripts)

    def find_manually_created_transcript(self, language_codes: Languages) -> Transcript:
        return self._find(language_codes, [t for t in self._transcripts if not t.is_generated])

    def find_generated_transcript(self, language_codes: Languages) -> Transcript:
        return self._find(language_codes, [t for t in self._transcripts if t.is_generated])

    def _find(self, language_codes: Languages, transcripts: List[Transcript]) -> Transcript:
        by_code = {t.language_code: t for t in reversed(transcripts)}
        codes = [t.language_code for t in transcripts]
        for code in language_codes:
            match = _best_match(code, codes)
            if match:
                return by_code[match]
        raise no_transcript_found(self.video_id, language_codes, codes, self)

    def __str__(self) -> str:
        lines = [f" - {t}{' [GENERATED]' if t.is_generated else ''}" for t in self._transcripts]
        return "\n".join([f"For this video ({self.video_id}) transcripts are available in the following languages:", *lines])


def _refuse_formatting(preserve_formatting: bool) -> None:
    if preserve_formatting:
        raise NotImplementedError("preserve_formatting isn't supported: Importly returns captions as plain text.")


def _tracks(metadata: Mapping[str, Any]) -> List[Tuple[str, str, bool]]:
    """(name, code, is_generated) of each track ``fetch()`` can return.

    A generated track in a language that also has uploaded captions is left out:
    the API returns the uploaded ones for that language.
    """

    def name(formats: List[Dict[str, Any]], code: str) -> str:
        return next((str(f["name"]) for f in formats if f.get("name")), code)

    uploaded = [
        (name(formats, code), code, False)
        for code, formats in (metadata.get("subtitles") or {}).items()
        if formats and code != "live_chat"
    ]
    automatic = {code: formats for code, formats in (metadata.get("automatic_captions") or {}).items() if formats}
    originals = {code: formats for code, formats in automatic.items() if code.endswith(_ORIGINAL_SUFFIX)}
    if originals:
        automatic = {code[: -len(_ORIGINAL_SUFFIX)]: formats for code, formats in originals.items()}
    elif len(automatic) > _MOST_REAL_GENERATED_TRACKS:
        spoken = metadata.get("language")
        automatic = {code: formats for code, formats in automatic.items() if code == spoken}
    uploaded_languages = {_base(code) for _, code, _ in uploaded}
    generated = [
        (_generated_name(name(formats, code)), code, True)
        for code, formats in automatic.items()
        if _base(code) not in uploaded_languages
    ]
    return uploaded + generated


def _generated_name(name: str) -> str:
    return f"{re.sub(r' [(]Original[)]$', '', name)} (auto-generated)"
