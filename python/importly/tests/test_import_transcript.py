"""An import's transcript: completed, still running or skipped (API since 2026-11-30), and the error
codes and statuses the API added in the same rounds."""

import json

import pytest

from fake_api import IMPORT_RESULT, TRANSCRIPT_RESULT, URL, FakeAPI, err, ok
from importly import AsyncImportly, ImportResult, Importly, InternalServerError, InvalidURLError, JobFailedError, parse_webhook

JOB = "95be812f-4a2c-410a-9fcb-3ca5b445cc44"
TJOB = "1b0c6f0e-2f7b-4a54-9b8e-6d3f6c1e7a21"

COMPLETED = {**TRANSCRIPT_RESULT, "transcribeJobId": TJOB}
RUNNING = {"status": "running", "transcribeJobId": TJOB}
SKIPPED = {"status": "skipped", "reason": "Transcription failed: no speech", "costInDollars": 0, "transcribeJobId": TJOB}


def make(api: FakeAPI, **kwargs) -> Importly:
    sleeps = []
    client = Importly("test-key", http_client=api.sync_client(), sleep=sleeps.append, **kwargs)
    client.sleeps = sleeps  # type: ignore[attr-defined]
    return client


def import_status(transcript, **extra):
    return ok({"jobId": JOB, "status": "completed", "result": {**IMPORT_RESULT, "transcript": transcript, **extra}})


# -- parsing -----------------------------------------------------------------


def test_completed_transcript_has_status_and_job_id():
    result = ImportResult.from_dict({**IMPORT_RESULT, "transcript": COMPLETED})
    assert result.transcript_status == "completed"
    assert result.transcript_job_id == TJOB
    assert result.transcript is not None and result.transcript.text.startswith("All right")
    assert result.transcript_skipped_reason is None


def test_completed_transcript_with_an_explicit_status():
    result = ImportResult.from_dict({**IMPORT_RESULT, "transcript": {**COMPLETED, "status": "completed"}})
    assert result.transcript_status == "completed"
    assert result.transcript is not None


def test_running_transcript_says_so_with_its_job_id():
    result = ImportResult.from_dict({**IMPORT_RESULT, "transcript": RUNNING})
    assert result.transcript_status == "running"
    assert result.transcript_job_id == TJOB
    assert result.transcript is None
    assert result.transcript_skipped_reason is None


def test_skipped_transcript_has_reason_and_job_id():
    result = ImportResult.from_dict({**IMPORT_RESULT, "transcript": SKIPPED})
    assert result.transcript_status == "skipped"
    assert result.transcript_skipped_reason == "Transcription failed: no speech"
    assert result.transcript_job_id == TJOB
    assert result.transcript is None


def test_import_without_transcript_has_no_transcript_status():
    result = ImportResult.from_dict(IMPORT_RESULT)
    assert (result.transcript, result.transcript_status, result.transcript_job_id, result.transcript_skipped_reason) == (None, None, None, None)


def test_import_webhook_with_a_running_transcript():
    body = {"success": True, "data": {"jobId": JOB, "type": "import", "status": "completed", **IMPORT_RESULT, "transcript": RUNNING}}
    event = parse_webhook(json.dumps(body).encode())
    assert event.result.transcript_status == "running"
    assert event.result.transcript_job_id == TJOB


# -- waiting for a running transcript ------------------------------------------


def test_import_media_waits_for_a_running_transcript():
    api = (
        FakeAPI()
        .on("POST", "/import", ok({"jobId": JOB, "status": "queued"}))
        .on("GET", "/import/status", import_status(RUNNING), import_status(COMPLETED, totalCostInDollars=0.013))
        .on("GET", "/transcribe/status", ok({"jobId": TJOB, "status": "running"}), ok({"jobId": TJOB, "status": "completed", "result": TRANSCRIPT_RESULT}))
    )
    client = make(api)
    result = client.import_media(URL, include_transcript=True, poll_interval=2)
    assert result.transcript_status == "completed"
    assert result.transcript is not None and result.transcript.text
    assert result.total_cost_in_dollars == 0.013
    assert [r.url.params["id"] for r in api.calls("GET", "/transcribe/status")] == [TJOB, TJOB]
    assert len(api.calls("GET", "/import/status")) == 2
    assert client.sleeps == [2, 2]


def test_wait_for_import_returns_the_skip_reason_when_the_transcription_fails():
    api = (
        FakeAPI()
        .on("GET", "/import/status", import_status(RUNNING), import_status(SKIPPED))
        .on("GET", "/transcribe/status", ok({"jobId": TJOB, "status": "failed", "code": "NO_AUDIO", "message": "no speech"}))
    )
    result = make(api).wait_for_import(JOB)
    assert result.transcript_status == "skipped"
    assert result.transcript_skipped_reason == "Transcription failed: no speech"


def test_wait_for_transcript_false_returns_the_running_transcript():
    api = FakeAPI().on("GET", "/import/status", import_status(RUNNING))
    result = make(api).wait_for_import(JOB, wait_for_transcript=False)
    assert result.transcript_status == "running"
    assert api.calls("GET", "/transcribe/status") == []


def test_transcript_still_running_at_the_timeout_returns_the_file():
    api = (
        FakeAPI()
        .on("GET", "/import/status", import_status(RUNNING))
        .on("GET", "/transcribe/status", ok({"jobId": TJOB, "status": "running"}))
    )
    result = make(api).wait_for_import(JOB, timeout=1, poll_interval=5)
    assert result.media_url
    assert result.transcript_status == "running"
    assert result.transcript_job_id == TJOB


def test_completed_or_skipped_transcript_is_not_polled():
    for transcript in (COMPLETED, SKIPPED):
        api = FakeAPI().on("GET", "/import/status", import_status(transcript))
        make(api).wait_for_import(JOB)
        assert api.calls("GET", "/transcribe/status") == []


async def test_async_import_media_waits_for_a_running_transcript():
    sleeps = []

    async def sleep(seconds):
        sleeps.append(seconds)

    api = (
        FakeAPI()
        .on("POST", "/import", ok({"jobId": JOB, "status": "queued"}))
        .on("GET", "/import/status", import_status(RUNNING), import_status(COMPLETED))
        .on("GET", "/transcribe/status", ok({"jobId": TJOB, "status": "completed", "result": TRANSCRIPT_RESULT}))
    )
    async with AsyncImportly("k", http_client=api.async_client(), sleep=sleep) as client:
        result = await client.import_media(URL, include_transcript=True, poll_interval=2)
        assert result.transcript_status == "completed"
        running = FakeAPI().on("GET", "/import/status", import_status(RUNNING))
    async with AsyncImportly("k", http_client=running.async_client(), sleep=sleep) as client:
        assert (await client.wait_for_import(JOB, wait_for_transcript=False)).transcript_status == "running"
    assert sleeps == [2]


# -- error codes and statuses from the same API changes -------------------------


@pytest.mark.parametrize(
    "code,retryable",
    [("NO_AUDIO", False), ("TRANSCRIPTION_FAILED", False), ("INVALID_URL", False), ("BILLING_UNAVAILABLE", True)],
)
def test_failed_jobs_keep_their_code_and_retryable(code, retryable):
    api = FakeAPI().on("GET", "/transcribe/status", ok({"jobId": TJOB, "status": "failed", "code": code, "message": "m", "retryable": retryable}))
    with pytest.raises(JobFailedError) as info:
        make(api).wait_for_transcription(TJOB)
    assert info.value.code == code
    assert info.value.retryable is retryable


def test_balance_503_billing_unavailable_is_retried_then_raised():
    api = FakeAPI().on("GET", "/balance", err(503, "Billing is temporarily unavailable", "BILLING_UNAVAILABLE"))
    client = make(api, max_retries=2)
    with pytest.raises(InternalServerError) as info:
        client.balance()
    assert info.value.status_code == 503
    assert info.value.code == "BILLING_UNAVAILABLE"
    assert len(api.requests) == 3


def test_balance_503_recovers_on_retry():
    api = FakeAPI().on("GET", "/balance", err(503, "Billing is temporarily unavailable", "BILLING_UNAVAILABLE"), ok({"balance": 2.5, "currency": "USD"}))
    assert make(api).balance().balance == 2.5


def test_invalid_url_400_is_an_invalid_url_error():
    api = FakeAPI().on("POST", "/import", err(400, "That link points to a private address", "INVALID_URL"))
    with pytest.raises(InvalidURLError) as info:
        make(api).start_import("http://127.0.0.1/a.mp4")
    assert info.value.code == "INVALID_URL"
