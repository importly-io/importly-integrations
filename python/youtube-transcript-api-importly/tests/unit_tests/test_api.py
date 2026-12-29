import pytest
import youtube_transcript_api as upstream
from fake_api import TRANSCRIPT_RESULT, FakeAPI, err, ok
from importly import Importly, InsufficientBalanceError, JobFailedError
from youtube_transcript_api.formatters import SRTFormatter

from youtube_transcript_api_importly import (
    AgeRestricted,
    CouldNotRetrieveTranscript,
    InvalidVideoId,
    NoTranscriptFound,
    NotTranslatable,
    TranscriptsDisabled,
    VideoUnavailable,
    VideoUnplayable,
    YouTubeRequestFailed,
    YouTubeTranscriptApi,
)

VIDEO = "jNQXAC9IVRw"
AUTO = {**TRANSCRIPT_RESULT, "captionKind": "auto"}


def make(fake: FakeAPI) -> YouTubeTranscriptApi:
    return YouTubeTranscriptApi(client=Importly("k", http_client=fake.sync_client(), sleep=lambda _: None))


def done(result=TRANSCRIPT_RESULT):
    return ok({"jobId": "j", "status": "completed", "result": result})


def failed(code, message="Nope.", **extra):
    return ok({"jobId": "j", "status": "failed", "code": code, "message": message, **extra})


def missing(*available):
    return failed("CAPTIONS_NOT_AVAILABLE", availableCaptionLanguages=list(available))


def with_metadata(fake: FakeAPI, metadata) -> FakeAPI:
    fake.on("POST", "/metadata", ok({"jobId": "m", "status": "queued"}))
    return fake.on("GET", "/metadata/status", ok({"jobId": "m", "status": "completed", "result": metadata}))


def track(name):
    return [{"ext": "json3", "name": name}]


def test_fetch_returns_upstream_types():
    fake = FakeAPI().on("POST", "/transcribe", done())
    result = make(fake).fetch(VIDEO)
    assert isinstance(result, upstream.FetchedTranscript)
    assert (result.video_id, result.language_code, result.is_generated, len(result)) == (VIDEO, "en", False, 4)
    assert result.to_raw_data()[0] == {"text": "All right, so here we are, in front of the elephants", "start": 1.2, "duration": 2.16}
    assert "00:00:01,200 -->" in SRTFormatter().format_transcript(result)
    body = fake.json_body(0)
    assert body["mode"] == "captions" and body["language"] == "en"
    assert body["url"] == f"https://www.youtube.com/watch?v={VIDEO}"


def test_fetch_waits_for_a_queued_job():
    fake = FakeAPI().on("POST", "/transcribe", ok({"jobId": "j", "status": "queued"}))
    fake.on("GET", "/transcribe/status", ok({"jobId": "j", "status": "running"}), done(AUTO))
    assert make(fake).fetch(VIDEO).is_generated is True


def test_fetch_skips_languages_the_video_does_not_have():
    fake = FakeAPI().on("POST", "/transcribe", missing("de", "en"), done())
    make(fake).fetch(VIDEO, languages=["fr", "it", "en-US"])
    assert [fake.json_body(i)["language"] for i in range(len(fake.requests))] == ["fr", "en-US"]


def test_fetch_with_no_matching_language():
    fake = FakeAPI().on("POST", "/transcribe", missing("de", "en"))
    with pytest.raises(NoTranscriptFound) as caught:
        make(fake).fetch(VIDEO, languages=["fr", "it"])
    assert "de, en" in str(caught.value)
    assert len(fake.requests) == 1


@pytest.mark.parametrize("code", ["CAPTIONS_NOT_AVAILABLE", "TRANSCRIPTION_PROVIDER_REQUIRED"])
def test_no_captions_at_all(code):
    with pytest.raises(TranscriptsDisabled):
        make(FakeAPI().on("POST", "/transcribe", failed(code))).fetch(VIDEO)


@pytest.mark.parametrize(
    "code, expected",
    [
        ("VIDEO_UNAVAILABLE", VideoUnavailable),
        ("VIDEO_PRIVATE", VideoUnavailable),
        ("AGE_RESTRICTED", AgeRestricted),
        ("GEO_BLOCKED", VideoUnplayable),
        ("SOURCE_THROTTLED", YouTubeRequestFailed),
    ],
)
def test_video_failures_are_upstream_exceptions(code, expected):
    with pytest.raises(expected) as caught:
        make(FakeAPI().on("POST", "/transcribe", failed(code, "Why it failed."))).fetch(VIDEO)
    assert isinstance(caught.value, upstream.CouldNotRetrieveTranscript)
    assert "Why it failed." in str(caught.value)
    assert "jdepoix" not in str(caught.value)


def test_account_failures_are_not_disguised_as_video_failures():
    with pytest.raises(InsufficientBalanceError):
        make(FakeAPI().on("POST", "/transcribe", err(402, "Add credits", "INSUFFICIENT_BALANCE"))).fetch(VIDEO)
    with pytest.raises(JobFailedError) as caught:
        make(FakeAPI().on("POST", "/transcribe", failed("INSUFFICIENT_BALANCE"))).fetch(VIDEO)
    assert not isinstance(caught.value, CouldNotRetrieveTranscript)


@pytest.mark.parametrize("video_id", ["https://www.youtube.com/watch?v=jNQXAC9IVRw", "short", ""])
def test_invalid_ids_never_reach_the_api(video_id):
    fake = FakeAPI()
    with pytest.raises(InvalidVideoId):
        make(fake).fetch(video_id)
    assert fake.requests == []


def test_unsupported_options_say_so():
    api = make(FakeAPI())
    with pytest.raises(NotImplementedError):
        api.fetch(VIDEO, preserve_formatting=True)
    with pytest.raises(TypeError):
        api.fetch(VIDEO, languages="en")
    with pytest.warns(UserWarning, match="proxy_config"):
        YouTubeTranscriptApi(proxy_config=object(), api_key="k")


def test_list_leaves_out_machine_translations():
    automatic = {code: track(code) for code in ("aa", "ab", "en", "fr")}
    automatic["en-orig"] = track("English (Original)")
    transcripts = make(with_metadata(FakeAPI(), {"subtitles": {}, "automatic_captions": automatic})).list(VIDEO)
    assert [(t.language, t.language_code, t.is_generated) for t in transcripts] == [("English (auto-generated)", "en", True)]


def test_list_without_an_original_marker_uses_the_spoken_language():
    automatic = {f"x{i}": track("X") for i in range(150)}
    automatic["es"] = track("Spanish")
    metadata = {"language": "es", "automatic_captions": automatic}
    assert [t.language_code for t in make(with_metadata(FakeAPI(), metadata)).list(VIDEO)] == ["es"]


def test_list_finds_and_fetches():
    metadata = {
        "subtitles": {"de": track("German"), "en-GB": track("English (United Kingdom)"), "live_chat": track("x")},
        "automatic_captions": {"en": track("English"), "ja": track("Japanese")},
    }
    fake = with_metadata(FakeAPI(), metadata).on("POST", "/transcribe", done())
    transcripts = make(fake).list(VIDEO)
    assert [t.language_code for t in transcripts] == ["de", "en-GB", "ja"]
    assert transcripts.find_transcript(["fr", "en"]).language_code == "en-GB"
    assert transcripts.find_generated_transcript(["ja"]).is_generated
    with pytest.raises(NoTranscriptFound):
        transcripts.find_manually_created_transcript(["ja"])
    german = transcripts.find_transcript(["de"])
    assert german.fetch().language == "German"
    with pytest.raises(NotTranslatable):
        german.translate("en")


def test_list_with_no_tracks():
    with pytest.raises(TranscriptsDisabled):
        make(with_metadata(FakeAPI(), {"subtitles": {}, "automatic_captions": {}})).list(VIDEO)
