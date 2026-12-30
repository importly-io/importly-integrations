import pytest

from fake_api import BASIC_RESULT, IMPORT_RESULT, TRANSCRIPT_RESULT, URL, FakeAPI, err, ok
from importly import (
    APIConnectionError,
    AsyncImportly,
    AuthenticationError,
    Importly,
    InsufficientBalanceError,
    InternalServerError,
    InvalidRequestError,
    InvalidURLError,
    JobFailedError,
    JobTimeoutError,
    MissingAPIKeyError,
    NotFoundError,
    RateLimitError,
    TranscriptionProviderRequiredError,
)

JOB = "95be812f-4a2c-410a-9fcb-3ca5b445cc44"


def make(api: FakeAPI, **kwargs) -> Importly:
    sleeps = []
    client = Importly("test-key", http_client=api.sync_client(), sleep=sleeps.append, **kwargs)
    client.sleeps = sleeps  # type: ignore[attr-defined]
    return client


def test_api_key_from_env(monkeypatch):
    monkeypatch.setenv("IMPORTLY_API_KEY", "env-key")
    api = FakeAPI().on("GET", "/balance", ok({"balance": 2.97, "currency": "USD"}))
    client = Importly(http_client=api.sync_client())
    assert client.balance().balance == 2.97
    assert api.requests[0].headers["Authorization"] == "Bearer env-key"
    assert api.requests[0].headers["User-Agent"].startswith("importly-python/")
    assert str(api.requests[0].url) == "https://api.importly.io/balance"


def test_missing_api_key(monkeypatch):
    monkeypatch.delenv("IMPORTLY_API_KEY", raising=False)
    with pytest.raises(MissingAPIKeyError):
        Importly()


def test_base_url_from_env(monkeypatch):
    monkeypatch.setenv("IMPORTLY_BASE_URL", "http://localhost:8080/")
    api = FakeAPI().on("GET", "/balance", ok({"balance": 1, "currency": "USD"}))
    make(api).balance()
    assert str(api.requests[0].url) == "http://localhost:8080/balance"


def test_transcribe_starts_polls_and_returns_typed_transcript():
    api = (
        FakeAPI()
        .on("POST", "/transcribe", ok({"jobId": JOB, "status": "queued", "message": "queued"}))
        .on(
            "GET",
            "/transcribe/status",
            ok({"jobId": JOB, "status": "queued"}),
            ok({"jobId": JOB, "status": "running"}),
            ok({"jobId": JOB, "status": "completed", "result": TRANSCRIPT_RESULT}),
        )
    )
    client = make(api)
    transcript = client.transcribe(URL, language="en", poll_interval=2)
    assert api.json_body(0) == {"url": URL, "language": "en"}
    assert api.requests[1].url.params["id"] == JOB
    assert transcript.source == "platform_captions"
    assert transcript.duration == 19.0
    assert transcript.segments[0].start == 1.2
    assert transcript.segments[2].text == "really really long trunks"
    assert transcript.cost_in_dollars == 0.003
    assert client.sleeps == [2, 2]


def test_import_body_uses_api_field_names_and_skips_none():
    api = (
        FakeAPI()
        .on("POST", "/import", ok({"jobId": JOB, "status": "queued", "message": "q"}))
        .on("GET", "/import/status", ok({"jobId": JOB, "status": "completed", "result": {**IMPORT_RESULT, "transcript": {"status": "skipped", "reason": "no captions", "costInDollars": 0}}}))
    )
    result = make(api).import_media(
        URL,
        include_video=False,
        audio_quality="high",
        max_cost_dollars=0.05,
        webhook_url=None,
        include_transcript=True,
        store=True,
        storage_path="videos/2026",
    )
    assert api.json_body(0) == {
        "url": URL,
        "includeVideo": False,
        "audioQuality": "high",
        "maxCostDollars": 0.05,
        "includeTranscript": True,
        "store": True,
        "storagePath": "videos/2026",
    }
    assert result.media_url.startswith("https://storage.example/")
    assert result.file_size_bytes == 120621
    assert result.transcript is None
    assert result.transcript_skipped_reason == "no captions"


def test_unknown_option_is_a_type_error():
    with pytest.raises(TypeError, match="videoQuality"):
        make(FakeAPI()).start_import(URL, videoQuality="720p")


def test_basic_metadata_and_metadata():
    api = (
        FakeAPI()
        .on("POST", "/metadata/basic", ok({"jobId": "b1", "status": "queued", "message": "q"}))
        .on("GET", "/metadata/basic/status", ok({"jobId": "b1", "status": "completed", "result": BASIC_RESULT}))
        .on("POST", "/metadata", ok({"jobId": "m1", "status": "queued", "message": "q"}))
        .on("GET", "/metadata/status", ok({"jobId": "m1", "status": "completed", "result": {"id": "jNQXAC9IVRw", "title": "Me at the zoo", "uploader": "jawed", "view_count": 448211510, "formats": [{"format_id": "140"}], "chapters": []}}))
    )
    client = make(api)
    basic = client.basic_metadata(URL)
    assert (basic.title, basic.duration) == ("Me at the zoo", 19.0)
    meta = client.metadata(URL)
    assert meta.uploader == "jawed"
    assert meta.view_count == 448211510
    assert meta.formats[0]["format_id"] == "140"
    assert "chapters" in meta.raw


def test_start_with_webhook_returns_job_id_only():
    api = FakeAPI().on("POST", "/metadata/basic", ok({"jobId": "b1", "status": "queued", "message": "q"}))
    job = make(api).start_basic_metadata(URL, webhook_url="https://app.example/hook?token=t")
    assert job.job_id == "b1"
    assert api.json_body(0)["webhookUrl"] == "https://app.example/hook?token=t"


def test_failed_job_raises_with_code_and_docs_link():
    api = (
        FakeAPI()
        .on("POST", "/import", ok({"jobId": JOB, "status": "queued", "message": "q"}))
        .on("GET", "/import/status", ok({"jobId": JOB, "status": "failed", "message": "Source video is unavailable.", "code": "VIDEO_UNAVAILABLE", "documentationUrl": "https://www.importly.io/docs/errors/media-unavailable"}))
    )
    with pytest.raises(JobFailedError) as info:
        make(api).import_media(URL)
    assert info.value.code == "VIDEO_UNAVAILABLE"
    assert info.value.job_id == JOB
    assert "media-unavailable" in str(info.value)


def test_transcription_provider_required_carries_quote():
    quote = {"provider": "importly", "estimatedMinutes": 12, "estimatedCostDollars": 0.12}
    api = (
        FakeAPI()
        .on("POST", "/transcribe", ok({"jobId": JOB, "status": "queued", "message": "q"}))
        .on("GET", "/transcribe/status", ok({"jobId": JOB, "status": "failed", "message": "This video has no captions.", "code": "TRANSCRIPTION_PROVIDER_REQUIRED", "quote": quote}))
    )
    with pytest.raises(TranscriptionProviderRequiredError) as info:
        make(api).transcribe(URL)
    assert info.value.quote == quote


def test_get_job_returns_status_without_raising_on_failure():
    api = FakeAPI().on("GET", "/metadata/status", ok({"jobId": "m1", "status": "failed", "message": "private", "code": "VIDEO_PRIVATE"}))
    status = make(api).get_metadata("m1")
    assert status.failed and status.is_done and status.code == "VIDEO_PRIVATE"
    assert status.result is None


def test_wait_times_out():
    api = FakeAPI().on("GET", "/transcribe/status", ok({"jobId": JOB, "status": "running"}))
    with pytest.raises(JobTimeoutError) as info:
        make(api).wait_for_transcription(JOB, timeout=1, poll_interval=5)
    assert info.value.job_id == JOB


@pytest.mark.parametrize(
    "status,body,error_type",
    [
        (401, {"success": False, "error": "Invalid API key", "code": "UNAUTHORIZED"}, AuthenticationError),
        (402, {"success": False, "error": "Insufficient balance.", "code": "INSUFFICIENT_BALANCE", "endpoint": "/import", "balanceRequired": 0.01}, InsufficientBalanceError),
        (400, {"success": False, "error": "Invalid URL format", "code": "INVALID_URL"}, InvalidURLError),
        (400, {"success": False, "error": "Webhook URL must use HTTPS", "code": "INVALID_REQUEST"}, InvalidRequestError),
        (400, {"success": False, "error": "maxCostDollars must be a positive number"}, InvalidRequestError),
        (404, {"success": False, "error": "Import job not found", "code": "NOT_FOUND"}, NotFoundError),
    ],
)
def test_request_errors_map_to_types(status, body, error_type):
    api = FakeAPI().on("POST", "/import", (status, body))
    with pytest.raises(error_type) as info:
        make(api).start_import(URL)
    assert info.value.status_code == status
    assert len(api.requests) == 1  # never retried


def test_insufficient_balance_details():
    api = FakeAPI().on("POST", "/transcribe", err(402, "Insufficient balance.", "INSUFFICIENT_BALANCE", endpoint="/transcribe", balanceRequired=0.01))
    with pytest.raises(InsufficientBalanceError) as info:
        make(api).start_transcription(URL)
    assert info.value.balance_required == 0.01
    assert info.value.endpoint == "/transcribe"


def test_rate_limit_is_retried_after_retry_after():
    api = (
        FakeAPI()
        .on("POST", "/metadata/basic", err(429, "Rate limit exceeded", "RATE_LIMITED", retryAfter=3, limit=1000, remaining=0), ok({"jobId": "b1", "status": "queued", "message": "q"}))
    )
    client = make(api)
    assert client.start_basic_metadata(URL).job_id == "b1"
    assert client.sleeps == [3.0]


def test_rate_limit_with_long_wait_raises():
    api = FakeAPI().on("POST", "/import", err(429, "Rate limit exceeded", "RATE_LIMITED", retryAfter=1800, limit=240))
    with pytest.raises(RateLimitError) as info:
        make(api).start_import(URL)
    assert info.value.retry_after == 1800
    assert info.value.limit == 240
    assert len(api.requests) == 1


def test_server_error_retried_for_get_not_post():
    api = (
        FakeAPI()
        .on("GET", "/balance", err(500, "Internal server error", "INTERNAL_ERROR"), ok({"balance": 1.5, "currency": "USD"}))
        .on("POST", "/import", err(500, "Internal server error", "INTERNAL_ERROR"))
    )
    client = make(api)
    assert client.balance().balance == 1.5
    with pytest.raises(InternalServerError):
        client.start_import(URL)
    assert len(api.calls("POST", "/import")) == 1


def test_connection_error_becomes_api_connection_error():
    import httpx

    api = FakeAPI().on("GET", "/balance", (0, httpx.ReadError("reset")))
    client = make(api, max_retries=1)
    with pytest.raises(APIConnectionError):
        client.balance()
    assert len(api.requests) == 2


async def test_async_client_transcribe():
    api = (
        FakeAPI()
        .on("POST", "/transcribe", ok({"jobId": JOB, "status": "queued", "message": "q"}))
        .on("GET", "/transcribe/status", ok({"jobId": JOB, "status": "running"}), ok({"jobId": JOB, "status": "completed", "result": TRANSCRIPT_RESULT}))
    )
    sleeps = []

    async def fake_sleep(seconds):
        sleeps.append(seconds)

    async with AsyncImportly("k", http_client=api.async_client(), sleep=fake_sleep) as client:
        transcript = await client.transcribe(URL, mode="ai", max_cost_dollars=0.5)
    assert api.json_body(0) == {"url": URL, "mode": "ai", "maxCostDollars": 0.5}
    assert transcript.language == "en"
    assert sleeps == [3.0]


async def test_async_errors():
    api = FakeAPI().on("POST", "/import", err(401, "Invalid API key", "UNAUTHORIZED"))
    client = AsyncImportly("k", http_client=api.async_client())
    with pytest.raises(AuthenticationError):
        await client.start_import(URL)


def test_transcribe_mode_and_wait_use_the_inline_result_without_polling():
    api = FakeAPI().on("POST", "/transcribe", ok({"jobId": JOB, "status": "completed", "result": TRANSCRIPT_RESULT}))
    transcript = make(api).transcribe(URL, mode="auto", wait=25, max_cost_dollars=0.5)
    assert api.json_body(0) == {"url": URL, "mode": "auto", "wait": 25, "maxCostDollars": 0.5}
    assert len(api.requests) == 1  # finished inside wait: no status poll
    assert transcript.segments[0].text.startswith("All right")


def test_transcribe_wait_inline_failure_raises():
    api = FakeAPI().on("POST", "/transcribe", ok({"jobId": JOB, "status": "failed", "code": "VIDEO_PRIVATE", "message": "private"}))
    with pytest.raises(JobFailedError) as info:
        make(api).transcribe(URL, mode="captions", wait=True)
    assert info.value.code == "VIDEO_PRIVATE"
    assert len(api.requests) == 1


def test_transcribe_wait_still_running_falls_back_to_polling():
    api = (
        FakeAPI()
        .on("POST", "/transcribe", ok({"jobId": JOB, "status": "running", "message": "still running"}))
        .on("GET", "/transcribe/status", ok({"jobId": JOB, "status": "completed", "result": TRANSCRIPT_RESULT}))
    )
    transcript = make(api).transcribe(URL, mode="ai", wait=True)
    assert transcript.text
    assert len(api.calls("GET", "/transcribe/status")) == 1


async def test_async_transcribe_wait_inline():
    api = FakeAPI().on("POST", "/transcribe", ok({"jobId": JOB, "status": "completed", "result": TRANSCRIPT_RESULT}))
    async with AsyncImportly("k", http_client=api.async_client()) as client:
        transcript = await client.transcribe(URL, mode="auto", wait=True)
    assert transcript.source == "platform_captions"
    assert len(api.requests) == 1


def test_import_accepts_compatible_codecs_and_fit_quality_to_balance():
    api = FakeAPI().on("POST", "/import", ok({"jobId": JOB, "status": "queued", "message": "q"}))
    make(api).start_import(URL, video_quality="1080p", compatible_codecs=True, fit_quality_to_balance=True)
    assert api.json_body(0) == {"url": URL, "videoQuality": "1080p", "compatibleCodecs": True, "fitQualityToBalance": True}


def test_import_sends_clip():
    api = FakeAPI().on("POST", "/import", ok({"jobId": JOB, "status": "queued", "message": "q"}))
    make(api).start_import(URL, clip={"start": 75, "end": "2:30"})
    assert api.json_body(0) == {"url": URL, "clip": {"start": 75, "end": "2:30"}}


def test_job_failed_error_exposes_retryable_and_retry_after():
    api = (
        FakeAPI()
        .on("POST", "/metadata/basic", ok({"jobId": "b1", "status": "queued"}))
        .on("GET", "/metadata/basic/status", ok({"jobId": "b1", "status": "failed", "code": "SOURCE_RATE_LIMITED", "message": "try later", "retryable": True, "retryAfterSeconds": 600}))
    )
    with pytest.raises(JobFailedError) as info:
        make(api).basic_metadata(URL)
    assert info.value.retryable is True
    assert info.value.retry_after_seconds == 600.0


def test_timeout_message_shows_fractional_timeout():
    api = FakeAPI().on("GET", "/transcribe/status", ok({"jobId": JOB, "status": "running"}))
    with pytest.raises(JobTimeoutError, match=r"after 0\.5s"):
        make(api).wait_for_transcription(JOB, timeout=0.5, poll_interval=1)


def test_transcribe_sends_speaker_labels_and_parses_speakers():
    result = {
        **TRANSCRIPT_RESULT,
        "source": "importly",
        "data": {
            "segments": [
                {"start": 0.5, "end": 2.14, "text": "Thanks for coming on the show.", "speaker": "A"},
                {"start": 2.6, "end": 3.68, "text": "Happy to be here.", "speaker": "B"},
                {"start": 4, "end": 5.64, "text": "So how did you get started?", "speaker": "A"},
            ]
        },
    }
    api = FakeAPI().on("POST", "/transcribe", ok({"jobId": JOB, "status": "completed", "result": result}))
    transcript = make(api).transcribe(URL, speaker_labels=True, speakers_expected=2, language="en", wait=True)
    assert api.json_body(0) == {"url": URL, "speakerLabels": True, "speakersExpected": 2, "language": "en", "wait": True}
    assert [s.speaker for s in transcript.segments] == ["A", "B", "A"]
    assert transcript.speakers == ["A", "B"]
    assert transcript.chunks(60)[0].speakers == ["A", "B"]


def test_segments_without_speaker_labels_have_no_speaker():
    api = FakeAPI().on("POST", "/transcribe", ok({"jobId": JOB, "status": "completed", "result": {**TRANSCRIPT_RESULT, "captionKind": "manual"}}))
    transcript = make(api).transcribe(URL, mode="captions", wait=True)
    assert transcript.segments[0].speaker is None
    assert transcript.speakers == []
    assert transcript.chunks(60)[0].speakers == []
    assert transcript.caption_kind == "manual"


def test_import_sends_audio_format_and_transcript_options():
    api = FakeAPI().on("POST", "/import", ok({"jobId": JOB, "status": "queued", "message": "q"}))
    make(api).start_import(
        URL,
        include_video=False,
        audio_format="original",
        include_transcript=True,
        transcript_mode="captions",
        transcript_language="es",
        transcript_speaker_labels=False,
        transcript_speakers_expected=None,
    )
    assert api.json_body(0) == {
        "url": URL,
        "includeVideo": False,
        "audioFormat": "original",
        "includeTranscript": True,
        "transcriptMode": "captions",
        "transcriptLanguage": "es",
        "transcriptSpeakerLabels": False,
    }


def test_import_speaker_labels():
    api = FakeAPI().on("POST", "/import", ok({"jobId": JOB, "status": "queued", "message": "q"}))
    make(api).start_import(URL, include_transcript=True, transcript_speaker_labels=True, transcript_speakers_expected=3)
    assert api.json_body(0) == {"url": URL, "includeTranscript": True, "transcriptSpeakerLabels": True, "transcriptSpeakersExpected": 3}


def test_import_result_has_mime_type_codecs_and_total_cost():
    result = {**IMPORT_RESULT, "filename": "Me at the zoo.m4a", "mimeType": "audio/mp4", "audioCodec": "aac", "totalCostInDollars": 0.013, "videoQuality": "480p", "requestedVideoQuality": "720p"}
    api = (
        FakeAPI()
        .on("POST", "/import", ok({"jobId": JOB, "status": "queued"}))
        .on("GET", "/import/status", ok({"jobId": JOB, "status": "completed", "result": result}))
    )
    imported = make(api).import_media(URL, include_video=False, audio_format="original")
    assert imported.mime_type == "audio/mp4"
    assert imported.audio_codec == "aac"
    assert imported.video_codec is None
    assert imported.total_cost_in_dollars == 0.013
    assert (imported.video_quality, imported.requested_video_quality) == ("480p", "720p")


@pytest.mark.parametrize(
    "method,option",
    [
        ("start_transcription", "api_key"),
        ("start_transcription", "provider_options"),
        ("transcribe", "api_key"),
        ("start_import", "transcript_api_key"),
        ("start_import", "transcript_options"),
        ("import_media", "transcript_options"),
    ],
)
def test_removed_own_key_options_raise_before_any_request(method, option):
    api = FakeAPI()
    with pytest.raises(TypeError, match=rf"{option} was removed in importly 0\.2\.0"):
        getattr(make(api), method)(URL, **{option: "x"})
    assert api.requests == []


@pytest.mark.parametrize("provider", ["deepgram", "assemblyai", "openai", "whisper"])
def test_own_key_providers_raise_before_any_request(provider):
    api = FakeAPI()
    with pytest.raises(ValueError, match="provider="):
        make(api).start_transcription(URL, provider=provider)
    with pytest.raises(ValueError, match="transcript_provider="):
        make(api).start_import(URL, include_transcript=True, transcript_provider=provider)
    assert api.requests == []


def test_provider_importly_still_works_with_a_deprecation_warning():
    api = (
        FakeAPI()
        .on("POST", "/transcribe", ok({"jobId": JOB, "status": "queued"}))
        .on("POST", "/import", ok({"jobId": JOB, "status": "queued"}))
    )
    client = make(api)
    with pytest.warns(DeprecationWarning, match='mode="ai"'):
        client.start_transcription(URL, provider="importly")
    with pytest.warns(DeprecationWarning, match='transcript_mode="ai"'):
        client.start_import(URL, include_transcript=True, transcript_provider="importly")
    assert api.json_body(0) == {"url": URL, "provider": "importly"}
    assert api.json_body(1) == {"url": URL, "includeTranscript": True, "transcriptProvider": "importly"}


async def test_async_client_rejects_removed_options():
    api = FakeAPI()
    async with AsyncImportly("k", http_client=api.async_client()) as client:
        with pytest.raises(TypeError, match="api_key was removed"):
            await client.transcribe(URL, api_key="dg_x")
    assert api.requests == []


def test_api_400_for_a_misplaced_field_is_an_invalid_request_error():
    api = FakeAPI().on("POST", "/import", err(400, "audioFormat is only for audio-only imports", "INVALID_REQUEST"))
    with pytest.raises(InvalidRequestError, match="audioFormat"):
        make(api).start_import(URL, audio_format="mp3")


def collection_page(numbers, cursor=None):
    items = [{"id": str(n), "url": f"https://x.example/{n}", "title": f"v{n}", "duration": 9, "isLive": None, "isCollection": False} for n in numbers]
    about = {"id": "PL1", "url": "https://x.example/list", "title": "List", "uploader": "Me", "itemCount": 250}
    return {"collection": about, "items": items, "nextCursor": cursor, "truncated": False, "costInDollars": 0.003}


def collection_api(*pages) -> FakeAPI:
    api = FakeAPI().on("POST", "/collection", ok({"jobId": JOB, "status": "queued"}))
    return api.on("GET", "/collection/status", *[ok({"jobId": JOB, "status": "completed", "result": p}) for p in pages])


def posted(api: FakeAPI):
    return [api.json_body(i) for i, r in enumerate(api.requests) if r.method == "POST"]


def test_collection_returns_a_typed_page():
    api = collection_api(collection_page([1, 2], "next"))
    page = make(api).collection(URL, limit=2, cursor="abc")
    assert posted(api) == [{"url": URL, "limit": 2, "cursor": "abc"}]
    assert (page.title, page.uploader, page.item_count, page.next_cursor, page.truncated) == ("List", "Me", 250, "next", False)
    assert (page.items[0].id, page.items[0].url, page.items[0].duration, page.items[0].is_live) == ("1", "https://x.example/1", 9.0, None)


def test_collection_items_reads_every_page():
    api = collection_api(collection_page(range(200), "c1"), collection_page(range(200, 250)))
    assert [i.id for i in make(api).collection_items(URL)] == [str(n) for n in range(250)]
    assert posted(api) == [{"url": URL, "limit": 200}, {"url": URL, "limit": 200, "cursor": "c1"}]


def test_collection_items_asks_only_for_what_it_needs():
    api = collection_api(collection_page(range(200), "c1"), collection_page(range(200, 210), "c2"))
    assert len(list(make(api).collection_items(URL, max_items=210))) == 210
    assert [b["limit"] for b in posted(api)] == [200, 10]
    assert list(make(FakeAPI()).collection_items(URL, max_items=0)) == []


def test_collection_items_never_returns_more_than_max_items():
    assert len(list(make(collection_api(collection_page(range(5), "c1"))).collection_items(URL, max_items=3))) == 3


def test_collection_items_fetches_the_next_page_only_when_reached():
    api = collection_api(collection_page([1, 2], "c1"), collection_page([3]))
    items = make(api).collection_items(URL)
    next(items), next(items)
    assert len(posted(api)) == 1


async def test_async_collection_items():
    api = collection_api(collection_page(range(200), "c1"), collection_page(range(200, 205), "c2"))
    async with AsyncImportly("k", http_client=api.async_client()) as client:
        assert len([i async for i in client.collection_items(URL, max_items=205)]) == 205
        assert [b["limit"] for b in posted(api)] == [200, 5]
        assert (await client.collection(URL)).title == "List"


@pytest.mark.parametrize("code", ["NOT_A_COLLECTION", "COLLECTION_NOT_SUPPORTED"])
def test_collection_link_refusals_are_invalid_url_errors(code):
    with pytest.raises(InvalidURLError):
        make(FakeAPI().on("POST", "/collection", err(400, "no", code))).collection(URL)
