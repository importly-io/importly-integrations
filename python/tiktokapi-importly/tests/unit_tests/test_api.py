import httpx
import pytest
from fake_api import IMPORT_RESULT, FakeAPI, err, ok
from importly import AsyncImportly, InsufficientBalanceError, JobFailedError

from tiktokapi_importly import TikTokApi
from tiktokapi_importly.exceptions import InvalidResponseException, NotFoundException, NotSupportedException, TikTokException

ID = "7720719284049022221"
URL = f"https://www.tiktok.com/@nasa/video/{ID}"
METADATA = {
    "id": ID,
    "title": "Your NASA Min...",
    "description": "Your NASA Minute #space #Artemis",
    "timestamp": 1797620067,
    "uploader": "nasa",
    "uploader_id": "7664638705177150477",
    "channel": "NASA",
    "channel_id": "MS4wLjAB",
    "view_count": 586800,
    "like_count": 22400,
    "comment_count": 4543,
    "repost_count": 953,
    "save_count": 1776,
    "duration": 112,
    "width": 1080,
    "height": 1920,
    "thumbnail": "https://cdn.example/cover.jpg",
    "track": "original sound - NASA",
    "artist": "NASA",
}


async def no_sleep(_):
    return None


def make(fake: FakeAPI, **kwargs) -> TikTokApi:
    return TikTokApi(client=AsyncImportly("k", http_client=fake.async_client(), sleep=no_sleep), **kwargs)


def job(path, *states):
    fake = FakeAPI().on("POST", path, ok({"jobId": "j", "status": "queued"}))
    return fake.on("GET", f"{path}/status", *[ok({"jobId": "j", **state}) for state in states])


def completed(result):
    return {"status": "completed", "result": result}


def failed(code):
    return {"status": "failed", "code": code, "message": "Why it failed."}


def item(number):
    return {"id": str(int(ID) + number), "url": f"https://www.tiktok.com/@nasa/video/{int(ID) + number}", "title": f"v{number}", "duration": 9}


def page(numbers, cursor):
    return completed({"items": [item(n) for n in numbers], "nextCursor": cursor})


async def test_existing_code_shape_runs():
    async with make(job("/metadata", completed(METADATA))) as api:
        await api.create_sessions(ms_tokens=["x"], num_sessions=1, sleep_after=3, headless=False)
        video = api.video(url=URL)
        assert video.id == ID
        info = await video.info()
    assert info["author"]["uniqueId"] == "nasa" and info["desc"] == METADATA["description"]
    assert info["stats"] == {"playCount": 586800, "diggCount": 22400, "commentCount": 4543, "shareCount": 953, "collectCount": 1776}
    assert video.as_dict is info and video.stats == info["stats"]
    assert video.create_time.timestamp() == 1797620067
    assert video.author.username == "nasa" and video.author.sec_uid == "MS4wLjAB"
    assert [tag.name for tag in video.hashtags] == ["space", "Artemis"]


async def test_video_by_id():
    fake = job("/metadata", completed(METADATA))
    await make(fake).video(id=ID).info()
    assert fake.json_body(0)["url"] == f"https://www.tiktok.com/@_/video/{ID}"
    with pytest.raises(TypeError):
        make(fake).video()


@pytest.mark.parametrize("stream", [False, True])
async def test_bytes(stream):
    seen = []

    def serve(request):
        seen.append(request)
        return httpx.Response(200, content=b"mp4-bytes")

    fake = job("/import", completed(IMPORT_RESULT))
    async with httpx.AsyncClient(transport=httpx.MockTransport(serve)) as downloads:
        data = await make(fake, download_client=downloads).video(url=URL).bytes(stream=stream, video_quality="best")
        if stream:
            data = b"".join([chunk async for chunk in data])
    assert data == b"mp4-bytes"
    assert fake.json_body(0) == {"url": URL, "videoQuality": "best"}
    assert str(seen[0].url) == IMPORT_RESULT["mediaUrl"]
    assert "authorization" not in seen[0].headers


async def test_user_videos_follow_pages_up_to_count():
    fake = job("/collection", {"status": "running"}, page(range(200), "next"), page(range(200, 250), None))
    videos = [v async for v in make(fake).user("@nasa").videos(count=210)]
    assert len(videos) == 210
    posts = [fake.json_body(i) for i, r in enumerate(fake.requests) if r.method == "POST"]
    assert posts == [
        {"url": "https://www.tiktok.com/@nasa", "limit": 200},
        {"url": "https://www.tiktok.com/@nasa", "limit": 10, "cursor": "next"},
    ]
    first = videos[0]
    assert (first.id, first.author.username, first.stats) == (ID, "nasa", None)
    assert abs(first.create_time.timestamp() - METADATA["timestamp"]) < 60


async def test_user_videos_stop_at_the_last_page():
    fake = job("/collection", page(range(3), None))
    assert len([v async for v in make(fake).user(sec_uid="MS4w").videos(count=50)]) == 3
    assert fake.json_body(0)["url"] == "https://www.tiktok.com/@MS4w"


@pytest.mark.parametrize("code, expected", [("VIDEO_UNAVAILABLE", NotFoundException), ("SOURCE_THROTTLED", InvalidResponseException)])
async def test_link_failures(code, expected):
    with pytest.raises(expected) as caught:
        await make(job("/metadata", failed(code))).video(url=URL).info()
    assert isinstance(caught.value, TikTokException) and caught.value.error_code == code
    with pytest.raises(expected):
        await make(job("/import", failed(code))).video(url=URL).bytes()
    with pytest.raises(expected):
        [v async for v in make(job("/collection", failed(code))).user("nasa").videos()]


async def test_account_failures_are_not_disguised():
    with pytest.raises(InsufficientBalanceError):
        await make(FakeAPI().on("POST", "/metadata", err(402, "Add credits", "INSUFFICIENT_BALANCE"))).video(url=URL).info()
    with pytest.raises(JobFailedError):
        [v async for v in make(job("/collection", failed("BILLING_UNAVAILABLE"))).user("nasa").videos()]


@pytest.mark.parametrize(
    "use",
    [
        lambda api: api.search.users("x"),
        lambda api: api.trending.videos(),
        lambda api: api.hashtag(name="x"),
        lambda api: api.sound(id="1"),
        lambda api: api.playlist(id="1"),
        lambda api: api.video(id=ID).comments(),
        lambda api: api.video(id=ID).related_videos(),
        lambda api: api.video(id=ID).sound,
        lambda api: api.user("nasa").liked(),
        lambda api: api.user("nasa").playlists(),
    ],
)
def test_uncovered_parts_say_so(use):
    fake = FakeAPI()
    with pytest.raises(NotSupportedException, match="isn't available through Importly"):
        use(make(fake))
    assert fake.requests == []


async def test_uncovered_coroutines_say_so():
    api = make(FakeAPI())
    with pytest.raises(NotSupportedException):
        await api.user("nasa").info()
    with pytest.raises(NotSupportedException):
        [v async for v in api.user("nasa").videos(cursor=5)]
