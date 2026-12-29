from __future__ import annotations

import re
import time
from datetime import datetime
from typing import Any, AsyncIterator, Dict, List, Mapping, Optional, Union

import httpx
from importly import AsyncImportly, JobFailedError, JobTimeoutError

from .exceptions import InvalidResponseException, NotFoundException, NotSupportedException

_MAX_PAGE = 200
_POLL_SECONDS = 2.0
_WAIT_SECONDS = 600.0
_DOWNLOAD_TIMEOUT = httpx.Timeout(30.0, read=120.0)

# About the link. Any other failed job (balance, billing, our own errors) is raised as it is.
_NOT_FOUND_CODES = {"VIDEO_UNAVAILABLE", "VIDEO_PRIVATE"}
_INVALID_RESPONSE_CODES = {
    "AGE_RESTRICTED",
    "AUTH_REQUIRED",
    "COLLECTION_NOT_SUPPORTED",
    "EXTRACTION_FAILED",
    "GEO_BLOCKED",
    "JOB_TIMEOUT",
    "LIVE_NOT_SUPPORTED",
    "NOT_A_COLLECTION",
    "SOURCE_ERROR",
    "SOURCE_RESPONSE_TOO_LARGE",
    "SOURCE_THROTTLED",
    "SOURCE_UNAUTHORIZED",
    "SOURCE_UNREACHABLE",
    "UNKNOWN_ERROR",
}


def _translate(error: JobFailedError) -> Exception:
    if error.code in _NOT_FOUND_CODES:
        return NotFoundException(error.raw, error.message, error.code)
    if error.code in _INVALID_RESPONSE_CODES:
        return InvalidResponseException(error.raw, error.message, error.code)
    return error


class TikTokApi:
    """TikTokApi's entry point, served by Importly.

    Reads ``IMPORTLY_API_KEY``, or pass ``api_key``. There is no browser and no
    session, so ``create_sessions()`` takes its usual arguments and does nothing.
    """

    def __init__(
        self,
        logging_level: Optional[int] = None,
        logger_name: Optional[str] = None,
        *,
        api_key: Optional[str] = None,
        client: Optional[AsyncImportly] = None,
        download_client: Optional[httpx.AsyncClient] = None,
    ) -> None:
        self._client = client or AsyncImportly(api_key)
        self._owns_client = client is None
        self._download_client = download_client

    async def __aenter__(self) -> "TikTokApi":
        return self

    async def __aexit__(self, *exc: Any) -> None:
        await self.close_sessions()

    async def create_sessions(self, *args: Any, **kwargs: Any) -> None:
        """Nothing to do. Here so existing code runs unchanged."""

    async def close_sessions(self) -> None:
        if self._owns_client:
            await self._client.aclose()

    async def stop_playwright(self) -> None:
        """Nothing to do. Here so existing code runs unchanged."""

    def video(self, id: Optional[str] = None, url: Optional[str] = None, **kwargs: Any) -> "Video":
        return Video(self, id=id, url=url)

    def user(self, username: Optional[str] = None, user_id: Optional[str] = None, sec_uid: Optional[str] = None, **kwargs: Any) -> "User":
        return User(self, username=username, user_id=user_id, sec_uid=sec_uid)

    def hashtag(self, *args: Any, **kwargs: Any) -> Any:
        raise NotSupportedException("api.hashtag()")

    def sound(self, *args: Any, **kwargs: Any) -> Any:
        raise NotSupportedException("api.sound()")

    def comment(self, *args: Any, **kwargs: Any) -> Any:
        raise NotSupportedException("api.comment()")

    def playlist(self, *args: Any, **kwargs: Any) -> Any:
        raise NotSupportedException("api.playlist()")

    @property
    def search(self) -> Any:
        raise NotSupportedException("api.search")

    @property
    def trending(self) -> Any:
        raise NotSupportedException("api.trending")

    async def make_request(self, *args: Any, **kwargs: Any) -> Any:
        raise NotSupportedException("api.make_request()")

    async def _list_page(self, url: str, limit: int, cursor: Optional[str]) -> Dict[str, Any]:
        # The importly SDK has no method for POST /collection yet
        body = {"url": url, "limit": limit, **({"cursor": cursor} if cursor else {})}
        job_id = (await self._client._request("POST", "/collection", json=body))["jobId"]
        deadline = time.monotonic() + _WAIT_SECONDS
        while True:
            job = await self._client._request("GET", "/collection/status", params={"id": job_id})
            if job.get("status") == "completed":
                return job["result"]
            if job.get("status") == "failed":
                raise _translate(
                    JobFailedError(
                        str(job.get("message") or "The listing failed."),
                        job_id=job_id,
                        job_type="collection",
                        code=job.get("code"),
                        documentation_url=job.get("documentationUrl"),
                        raw=job,
                    )
                )
            if time.monotonic() > deadline:
                raise JobTimeoutError(f"collection job {job_id} is still running.", job_id=job_id, job_type="collection")
            await self._client._sleep(_POLL_SECONDS)


class Hashtag:
    """A hashtag in a video's caption. Listing a hashtag's videos isn't available."""

    def __init__(self, name: str) -> None:
        self.name = name

    async def info(self, **kwargs: Any) -> Dict[str, Any]:
        raise NotSupportedException("hashtag.info()")

    def videos(self, *args: Any, **kwargs: Any) -> AsyncIterator["Video"]:
        raise NotSupportedException("hashtag.videos()")

    def __repr__(self) -> str:
        return f"Hashtag(name={self.name!r})"


class User:
    def __init__(
        self, api: TikTokApi, username: Optional[str] = None, user_id: Optional[str] = None, sec_uid: Optional[str] = None
    ) -> None:
        self._api = api
        self.username = username.lstrip("@") if username else None
        self.user_id = user_id
        self.sec_uid = sec_uid
        self.as_dict: Dict[str, Any] = {}

    async def videos(self, count: int = 30, cursor: int = 0, **kwargs: Any) -> AsyncIterator["Video"]:
        """The profile's newest videos, up to ``count``. $0.003 per 200 videos.

        A listed video has its ``id``, ``url``, ``create_time``, duration and shortened caption;
        ``await video.info()`` fills in the rest."""
        if cursor:
            raise NotSupportedException("user.videos(cursor=...)")
        handle = self.username or self.sec_uid
        if not handle:
            raise TypeError("You must provide the username or sec_uid to list a user's videos.")
        url = f"https://www.tiktok.com/@{handle}"
        found, page_cursor = 0, None
        while found < count:
            page = await self._api._list_page(url, min(count - found, _MAX_PAGE), page_cursor)
            for item in page.get("items") or []:
                if found >= count:
                    return
                found += 1
                yield Video(self._api, url=item["url"], _data=_listed_video(item, self))
            page_cursor = page.get("nextCursor")
            if not page_cursor:
                return

    async def info(self, **kwargs: Any) -> Dict[str, Any]:
        raise NotSupportedException("user.info()")

    def liked(self, *args: Any, **kwargs: Any) -> AsyncIterator["Video"]:
        raise NotSupportedException("user.liked()")

    def playlists(self, *args: Any, **kwargs: Any) -> AsyncIterator[Any]:
        raise NotSupportedException("user.playlists()")

    def __repr__(self) -> str:
        return f"User(username={self.username!r}, user_id={self.user_id!r}, sec_uid={self.sec_uid!r})"


class Video:
    def __init__(
        self, api: TikTokApi, id: Optional[str] = None, url: Optional[str] = None, *, _data: Optional[Dict[str, Any]] = None
    ) -> None:
        if not id and not url:
            raise TypeError("You must provide id or url parameter.")
        self._api = api
        self.id: Optional[str] = str(id) if id else _id_in(str(url))
        self.url: str = url or f"https://www.tiktok.com/@_/video/{id}"
        self.create_time: Optional[datetime] = None
        self.stats: Optional[Dict[str, Any]] = None
        self.author: Optional[User] = None
        self.hashtags: List[Hashtag] = []
        self.as_dict: Dict[str, Any] = {}
        if _data is not None:
            self._load(_data)

    async def info(self, **kwargs: Any) -> Dict[str, Any]:
        """The video's details, in the shape of TikTok's own data. $0.003."""
        try:
            metadata = await self._api._client.metadata(self.url)
        except JobFailedError as error:
            raise _translate(error) from error
        self._load(_video_data(metadata.raw))
        return self.as_dict

    async def bytes(self, stream: bool = False, *, video_quality: Optional[str] = None, **kwargs: Any) -> Union[bytes, AsyncIterator[bytes]]:
        """The MP4 file, or an async iterator of its chunks with ``stream=True``.

        $0.002 per MB, at least $0.01, each time you call it. ``video_quality`` is
        ``"720p"`` by default; ``"best"`` gets the largest file TikTok has."""
        try:
            result = await self._api._client.import_media(self.url, video_quality=video_quality)
        except JobFailedError as error:
            raise _translate(error) from error
        chunks = self._download(str(result.media_url))
        if stream:
            return chunks
        return b"".join([chunk async for chunk in chunks])

    async def _download(self, media_url: str) -> AsyncIterator[bytes]:
        # Not the API's client: this link needs no key, so the key isn't sent to it
        client = self._api._download_client or httpx.AsyncClient(timeout=_DOWNLOAD_TIMEOUT, follow_redirects=True)
        try:
            async with client.stream("GET", media_url) as response:
                response.raise_for_status()
                async for chunk in response.aiter_bytes():
                    yield chunk
        finally:
            if client is not self._api._download_client:
                await client.aclose()

    def comments(self, *args: Any, **kwargs: Any) -> AsyncIterator[Any]:
        raise NotSupportedException("video.comments()")

    def related_videos(self, *args: Any, **kwargs: Any) -> AsyncIterator["Video"]:
        raise NotSupportedException("video.related_videos()")

    @property
    def sound(self) -> Any:
        raise NotSupportedException("video.sound")

    def _load(self, data: Dict[str, Any]) -> None:
        self.as_dict = data
        self.id = data.get("id") or self.id
        self.create_time = datetime.fromtimestamp(data["createTime"]) if data.get("createTime") else None
        self.stats = data.get("stats")
        author = data.get("author") or {}
        self.author = User(self._api, username=author.get("uniqueId"), user_id=author.get("id"), sec_uid=author.get("secUid"))
        self.hashtags = [Hashtag(challenge["title"]) for challenge in data.get("challenges") or []]

    def __repr__(self) -> str:
        return f"Video(id={self.id!r})"


def _id_in(url: str) -> Optional[str]:
    match = re.search(r"/(?:video|photo)/(\d+)", url)
    return match.group(1) if match else None


def _created_at(video_id: Any) -> Optional[int]:
    """A TikTok video id starts with the Unix time it was posted, in its upper 32 bits."""
    return int(video_id) >> 32 if str(video_id).isdigit() else None


def _present(data: Mapping[str, Any]) -> Dict[str, Any]:
    return {key: value for key, value in data.items() if value is not None}


def _video_data(metadata: Mapping[str, Any]) -> Dict[str, Any]:
    description = metadata.get("description") or metadata.get("title") or ""
    return _present(
        {
            "id": metadata.get("id"),
            "desc": description,
            "createTime": metadata.get("timestamp") or _created_at(metadata.get("id")),
            "author": _present(
                {
                    "id": metadata.get("uploader_id"),
                    "uniqueId": metadata.get("uploader"),
                    "nickname": metadata.get("channel"),
                    "secUid": metadata.get("channel_id"),
                }
            ),
            "stats": _present(
                {
                    "playCount": metadata.get("view_count"),
                    "diggCount": metadata.get("like_count"),
                    "commentCount": metadata.get("comment_count"),
                    "shareCount": metadata.get("repost_count"),
                    "collectCount": metadata.get("save_count"),
                }
            ),
            "video": _present(
                {
                    "duration": metadata.get("duration"),
                    "width": metadata.get("width"),
                    "height": metadata.get("height"),
                    "cover": metadata.get("thumbnail"),
                }
            ),
            "music": _present({"title": metadata.get("track"), "authorName": metadata.get("artist")}),
            "challenges": [{"title": name} for name in re.findall(r"#(\w+)", description)],
        }
    )


def _listed_video(item: Mapping[str, Any], user: User) -> Dict[str, Any]:
    return _present(
        {
            "id": item.get("id"),
            "desc": item.get("title") or "",
            "createTime": _created_at(item.get("id")),
            "author": _present({"uniqueId": user.username, "id": user.user_id, "secUid": user.sec_uid}),
            "video": _present({"duration": item.get("duration")}),
        }
    )
