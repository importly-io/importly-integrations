"""yt-dlp plugin: when YouTube refuses this machine, get the same video through the Importly API.

yt-dlp always goes first. Importly is asked only when YouTube answers with a bot check, a 403 or
a 429 (or on every video with ``mode=always``). Looking a video up costs $0.003. The file is
imported, and paid for, only when yt-dlp starts to download it: formats carry an ``importly:``
URL that ``ImportlyRH`` turns into the finished file.
"""

from __future__ import annotations

import io
import re
import threading
import time
import urllib.parse
from typing import Any, Callable, Dict, List, Optional, Tuple

from importly import Importly, ImportlyError, InsufficientBalanceError, MissingAPIKeyError
from yt_dlp.extractor.youtube import YoutubeIE
from yt_dlp.networking import Response
from yt_dlp.networking._urllib import UrllibRH
from yt_dlp.networking.common import register_rh
from yt_dlp.networking.exceptions import HTTPError
from yt_dlp.utils import ExtractorError, float_or_none, int_or_none

SCHEME = "importly"
SIGNUP_URL = "https://www.importly.io/login?mode=signup&utm_source=pypi&utm_medium=plugin&utm_campaign=yt-dlp"
BILLING_URL = "https://www.importly.io/dashboard/billing"

DEFAULT_MAX_COST = 2.0
DEFAULT_MAX_HEIGHT = 1080
_METADATA_TIMEOUT = 180
_IMPORT_TIMEOUT = 45 * 60
_KEEP_SECONDS = 60 * 60  # a retry or resume within the hour gets the file already paid for

BLOCKED = re.compile(
    r"confirm you[’']?re not a bot|HTTP Error (?:403|429)\b|rate-limited by YouTube|content isn[’']t available, try again later",
    re.IGNORECASE,
)

_INFO_FIELDS = (
    "title", "description", "duration", "timestamp", "upload_date", "thumbnails", "thumbnail",
    "uploader", "uploader_id", "uploader_url", "channel", "channel_id", "channel_url",
    "channel_follower_count", "channel_is_verified", "view_count", "like_count", "comment_count",
    "average_rating", "tags", "categories", "chapters", "heatmap", "age_limit", "live_status",
    "availability", "media_type", "playable_in_embed",
)


def _client() -> Importly:
    return Importly()


def _explain(error: ImportlyError) -> str:
    if isinstance(error, MissingAPIKeyError):
        return f"Set IMPORTLY_API_KEY to get this video through Importly. Get a key (free to try, no card required): {SIGNUP_URL}"
    if isinstance(error, InsufficientBalanceError):
        return f"Importly: {error.message} Add credit: {BILLING_URL}"
    return f"Importly: {error}"


class _ImportlyYoutubeIE(YoutubeIE, plugin_name=SCHEME):
    """YouTube as yt-dlp does it, with Importly behind it. Options go in ``--extractor-args "importly:..."``."""

    def _importly_arg(self, name: str, default: Any) -> str:
        return (self._configuration_arg(name, [str(default)], ie_key=SCHEME) or [str(default)])[0]

    def _importly_number(self, name: str, default: float) -> float:
        value = float_or_none(self._importly_arg(name, default))
        if value is None or value <= 0:
            raise ExtractorError(f'importly:{name} must be a number above 0, like "importly:{name}={default:g}"', expected=True)
        return value

    def _real_extract(self, url: str) -> Dict[str, Any]:
        mode = self._importly_arg("mode", "fallback")
        if mode not in ("fallback", "always", "off"):
            raise ExtractorError(f'importly:mode is "fallback", "always" or "off", not "{mode}"', expected=True)
        if mode == "always":
            return self._importly_extract(self._match_id(url), None)
        try:
            return super()._real_extract(url)
        except ExtractorError as error:
            if mode == "off" or not BLOCKED.search(error.orig_msg):
                raise
            return self._importly_extract(self._match_id(url), error)

    def _importly_extract(self, video_id: str, refused: Optional[ExtractorError]) -> Dict[str, Any]:
        max_cost = self._importly_number("max_cost", DEFAULT_MAX_COST)
        max_height = self._importly_number("max_height", DEFAULT_MAX_HEIGHT)
        watch_url = f"https://www.youtube.com/watch?v={video_id}"
        try:
            with _client() as client:
                if refused:
                    self.to_screen(f"{video_id}: YouTube refused this machine. Looking the video up through Importly ($0.003)")
                raw = client.metadata(watch_url, timeout=_METADATA_TIMEOUT).raw
        except ImportlyError as error:
            reason = f"{refused.orig_msg.rstrip('. ')}. " if refused else ""
            raise ExtractorError(f"{reason}{_explain(error)}", expected=True, video_id=video_id) from error

        formats, too_expensive = _formats(watch_url, raw.get("downloadOptions") or {}, max_cost, max_height)
        if too_expensive:
            self.report_warning(
                f'Left out {", ".join(too_expensive)}: over the ${max_cost:g} limit for one file. '
                'Raise it with --extractor-args "importly:max_cost=..."', video_id)
        if not formats:
            self.raise_no_formats("Importly has no file for this video within your limits", expected=True, video_id=video_id)
        return {
            **{key: raw[key] for key in _INFO_FIELDS if raw.get(key) is not None},
            "id": video_id,
            "title": raw.get("title") or video_id,
            "webpage_url": watch_url,
            "formats": formats,
        }


def _formats(url: str, options: Dict[str, Any], max_cost: float, max_height: float) -> Tuple[List[Dict[str, Any]], List[str]]:
    """Importly's ``downloadOptions`` as yt-dlp formats, worst first, and the ones over ``max_cost``."""
    formats: List[Dict[str, Any]] = []
    too_expensive: List[str] = []

    def add(name: str, row: Dict[str, Any], query: Dict[str, str], **fields: Any) -> None:
        cost = float_or_none(row.get("estimatedCost"))
        if cost is not None and cost > max_cost:
            too_expensive.append(f"{name} (${cost:.2f})")
            return
        query = {"url": url, **query, "maxCost": f"{max_cost:g}"}
        formats.append({
            "format_id": f"importly-{name}",
            "url": f"{SCHEME}://import/?{urllib.parse.urlencode(query)}",
            "protocol": SCHEME,
            "filesize_approx": int_or_none(row.get("estimatedBytes")),
            "format_note": "price unknown" if cost is None else f"about ${cost:.3f}",
            **fields,
        })

    for row in options.get("audio") or []:
        add(f"audio-{row['audioQuality']}", row, {"audioQuality": row["audioQuality"]},
            ext="m4a", vcodec="none", acodec="aac", abr=float_or_none(row.get("bitrateKbps")))
    for row in options.get("video") or []:
        width, height = int_or_none(row.get("width")), int_or_none(row.get("height"))
        if min(width or 0, height or 0) > max_height:
            continue
        add(row["videoQuality"], row, {"videoQuality": row["videoQuality"]},
            ext=row.get("ext") or "mp4", width=width, height=height, fps=float_or_none(row.get("fps")),
            **({"vcodec": "h264"} if row.get("h264") else {}))
    return formats, too_expensive


class _Imports:
    """Finished imports of this process, so a retry or a resumed download doesn't pay twice."""

    def __init__(self) -> None:
        self._done: Dict[str, Tuple[float, str]] = {}
        self._locks: Dict[str, threading.Lock] = {}
        self._guard = threading.Lock()

    def media_url(self, url: str, on_start: Callable[[], None] = lambda: None) -> str:
        with self._guard:
            for old in [key for key, (at, _) in self._done.items() if time.monotonic() - at > _KEEP_SECONDS]:
                self._done.pop(old)
                self._locks.pop(old, None)
            lock = self._locks.setdefault(url, threading.Lock())
        with lock:
            if url not in self._done:
                on_start()
                self._done[url] = (time.monotonic(), self._import(url))
            return self._done[url][1]

    @staticmethod
    def _import(url: str) -> str:
        query = dict(urllib.parse.parse_qsl(urllib.parse.urlparse(url).query))
        options: Dict[str, Any] = {"max_cost_dollars": float(query["maxCost"])}
        if "videoQuality" in query:
            options["video_quality"] = query["videoQuality"]
        else:
            options.update(include_video=False, audio_quality=query["audioQuality"], audio_format="m4a")
        with _client() as client:
            result = client.import_media(query["url"], timeout=_IMPORT_TIMEOUT, **options)
        if not result.media_url:
            raise ImportlyError("The import finished without a file")
        return result.media_url


_imports = _Imports()


@register_rh
class ImportlyRH(UrllibRH):
    """Answers ``importly:`` URLs with the imported file, byte ranges included."""

    RH_NAME = SCHEME
    _SUPPORTED_URL_SCHEMES = (SCHEME,)

    def _send(self, request):
        try:
            media_url = _imports.media_url(request.url, lambda: self._logger.info("[importly] Importing the file, this can take a minute"))
        except ImportlyError as error:
            # A 4xx stops yt-dlp at once, where a transport error would be retried
            response = Response(io.BytesIO(), request.url, {}, status=424, reason=_explain(error))
            raise HTTPError(response) from error
        file_request = request.copy()
        file_request.url = media_url
        return super()._send(file_request)
