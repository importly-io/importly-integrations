import functools
import http.server
import threading

import pytest
import yt_dlp
from fake_api import FakeAPI, err, ok
from importly import Importly
from yt_dlp.utils import DownloadError, ExtractorError

from yt_dlp_plugins.extractor import importly as plugin

URL = "https://www.youtube.com/watch?v=UNP03fDSj1U"
BOT_CHECK = "Sign in to confirm you’re not a bot. Use --cookies-from-browser or --cookies for the authentication"
FILE = b"0123456789" * 1000

METADATA = {
    "id": "UNP03fDSj1U",
    "title": "Try something new",
    "duration": 207,
    "uploader": "TED-Ed",
    "ext": "webm",
    "format_id": "399+251",
    "downloadOptions": {
        "video": [
            {"videoQuality": "360p", "width": 640, "height": 360, "fps": 24, "ext": "mp4", "h264": True, "estimatedBytes": 5614956, "estimatedCost": 0.012},
            {"videoQuality": "1080p", "width": 1920, "height": 1080, "fps": 24, "ext": "mp4", "h264": False, "estimatedBytes": 18293706, "estimatedCost": 0.036},
            {"videoQuality": "2160p", "alsoMatches": ["best"], "width": 3840, "height": 2160, "fps": 24, "ext": "mp4", "h264": False, "estimatedBytes": 90000000, "estimatedCost": 0.18},
        ],
        "audio": [{"audioQuality": "medium", "bitrateKbps": 110, "estimatedBytes": 2852487, "estimatedCost": 0.01}],
    },
}


@pytest.fixture
def server(tmp_path):
    (tmp_path / "file.mp4").write_bytes(FILE)
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(tmp_path))
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler) as httpd:
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        yield f"http://127.0.0.1:{httpd.server_port}/file.mp4"
        httpd.shutdown()


@pytest.fixture
def api(monkeypatch, server):
    fake = FakeAPI()
    fake.on("POST", "/metadata", ok({"jobId": "m1", "status": "queued"}))
    fake.on("GET", "/metadata/status", ok({"jobId": "m1", "status": "completed", "result": METADATA}))
    fake.on("POST", "/import", ok({"jobId": "i1", "status": "queued"}))
    fake.on("GET", "/import/status", ok({"jobId": "i1", "status": "completed", "result": {"mediaUrl": server}}))
    monkeypatch.setattr(plugin, "_client", lambda: Importly("key", http_client=fake.sync_client(), sleep=lambda _: None))
    monkeypatch.setattr(plugin, "_imports", plugin._Imports())
    return fake


@pytest.fixture
def youtube(monkeypatch):
    """What yt-dlp's own YouTube extractor does: set ``youtube.error`` or ``youtube.result``."""

    class YouTube:
        error = ExtractorError(BOT_CHECK, expected=True)
        result = None

    def real_extract(self, url):
        if YouTube.result:
            return YouTube.result
        raise YouTube.error

    monkeypatch.setattr(plugin._ImportlyYoutubeIE.__wrapped__, "_real_extract", real_extract)
    return YouTube


def run(tmp_path, download=True, **params):
    args = {"quiet": True, "outtmpl": str(tmp_path / "out.%(ext)s"), "cachedir": False, **params}
    with yt_dlp.YoutubeDL(args) as ydl:
        return ydl.extract_info(URL, download=download)


def importly_args(**args):
    return {"extractor_args": {"importly": {key: [value] for key, value in args.items()}}}


def test_a_bot_check_gets_the_file_through_importly(api, youtube, tmp_path):
    info = run(tmp_path)
    assert (tmp_path / "out.mp4").read_bytes() == FILE
    assert info["title"] == "Try something new"
    assert info["uploader"] == "TED-Ed"
    assert info["extractor_key"] == "Youtube"  # download archives keep matching
    body = api.json_body(2)
    assert body["url"] == URL
    assert body["videoQuality"] == "1080p"
    assert body["maxCostDollars"] == 2


@pytest.mark.parametrize("message", [
    "Sign in to confirm you're not a bot",
    "Unable to download API page: HTTP Error 403: Forbidden (caused by <HTTPError 403: Forbidden>)",
    "Unable to download webpage: HTTP Error 429: Too Many Requests",
    "Video unavailable. This content isn’t available, try again later. The current session has been rate-limited by YouTube",
])
def test_other_refusals(api, youtube, tmp_path, message):
    youtube.error = ExtractorError(message, expected=True)
    assert run(tmp_path, download=False)["formats"]


@pytest.mark.parametrize("message", ["Private video. Sign in if you've been granted access to this video", "Sign in to confirm your age", "Video unavailable"])
def test_a_video_nobody_can_get_never_reaches_importly(api, youtube, tmp_path, message):
    youtube.error = ExtractorError(message, expected=True)
    with pytest.raises(DownloadError, match=message.split(".")[0]):
        run(tmp_path)
    assert api.requests == []


def test_importly_is_not_asked_when_youtube_answers(api, youtube, tmp_path, server):
    youtube.result = {"id": "UNP03fDSj1U", "title": "From YouTube", "url": server, "ext": "mp4"}
    assert run(tmp_path)["title"] == "From YouTube"
    assert api.requests == []


def test_looking_up_a_video_does_not_import_it(api, youtube, tmp_path):
    run(tmp_path, download=False)
    run(tmp_path, simulate=True)
    assert api.calls("POST", "/import") == []


def test_downloading_twice_pays_for_one_file(api, youtube, tmp_path):
    run(tmp_path)
    (tmp_path / "out.mp4").unlink()
    run(tmp_path)
    assert len(api.calls("POST", "/import")) == 1


def test_resuming_asks_for_the_rest_of_the_file(api, youtube, tmp_path):
    (tmp_path / "out.mp4.part").write_bytes(FILE[:4000])
    run(tmp_path)
    assert (tmp_path / "out.mp4").read_bytes() == FILE
    assert len(api.calls("POST", "/import")) == 1


@pytest.mark.parametrize("selector", ["bv*+ba/b", "bestvideo+bestaudio/best", "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]"])
def test_common_selectors_import_one_file(api, youtube, tmp_path, selector):
    run(tmp_path, format=selector)
    assert len(api.calls("POST", "/import")) == 1
    assert api.json_body(2)["videoQuality"] == "1080p"


def test_audio_only(api, youtube, tmp_path):
    run(tmp_path, format="bestaudio")
    assert (tmp_path / "out.m4a").exists()
    body = api.json_body(2)
    assert (body["includeVideo"], body["audioFormat"], body["audioQuality"]) == (False, "m4a", "medium")


def heights(info):
    return [f.get("height") for f in info["formats"] if f.get("height")]


def test_quality_stops_at_1080p_unless_asked(api, youtube, tmp_path):
    assert heights(run(tmp_path, download=False)) == [360, 1080]
    assert heights(run(tmp_path, download=False, **importly_args(max_height="2160"))) == [360, 1080, 2160]


def test_files_over_the_price_limit_are_left_out(api, youtube, tmp_path, capsys):
    assert heights(run(tmp_path, download=False, quiet=False, **importly_args(max_cost="0.02"))) == [360]
    assert "Left out 1080p ($0.04)" in capsys.readouterr().err


def test_modes(api, youtube, tmp_path, server):
    with pytest.raises(DownloadError, match="not a bot"):
        run(tmp_path, **importly_args(mode="off"))
    assert api.requests == []
    youtube.result = {"id": "UNP03fDSj1U", "title": "From YouTube", "url": server, "ext": "mp4"}
    assert run(tmp_path, download=False, **importly_args(mode="always"))["title"] == "Try something new"
    with pytest.raises(DownloadError, match="importly:mode"):
        run(tmp_path, **importly_args(mode="sometimes"))


def test_no_key_keeps_youtubes_error_and_says_what_to_set(monkeypatch, youtube, tmp_path):
    monkeypatch.delenv("IMPORTLY_API_KEY", raising=False)
    with pytest.raises(DownloadError, match="not a bot.*Set IMPORTLY_API_KEY"):
        run(tmp_path)


def test_a_failed_import_stops_at_once_with_the_reason(api, youtube, tmp_path):
    api.routes[("POST", "/import")] = [err(402, "Insufficient balance.", "INSUFFICIENT_BALANCE")]
    with pytest.raises(DownloadError, match="Insufficient balance"):
        run(tmp_path)
    assert len(api.calls("POST", "/import")) == 1
