import pytest
from pydantic_ai import Agent
from pydantic_ai.messages import ModelMessage, ModelResponse, TextPart, ToolCallPart, ToolReturnPart
from pydantic_ai.models.function import AgentInfo, FunctionModel
from pydantic_ai.models.test import TestModel
from pydantic_ai.toolsets import FunctionToolset

from fake_api import IMPORT_RESULT, TRANSCRIPT_RESULT, URL, FakeAPI, err, ok
from importly import AsyncImportly, AuthenticationError, MissingAPIKeyError
from pydantic_ai_importly import ImportlyToolset

METADATA_RESULT = {
    "id": "jNQXAC9IVRw",
    "title": "Me at the zoo",
    "description": "x" * 2500,
    "duration": 19,
    "uploader": "jawed",
    "upload_date": "20050424",
    "view_count": 300000000,
    "tags": [f"t{i}" for i in range(30)],
    "thumbnail": "https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg",
    "webpage_url": URL,
    "formats": [{"format_id": "18"}],
}


def client(api: FakeAPI) -> AsyncImportly:
    async def no_sleep(_):
        return None

    return AsyncImportly("k", http_client=api.async_client(), sleep=no_sleep)


def import_api() -> FakeAPI:
    return (
        FakeAPI()
        .on("POST", "/import", ok({"jobId": "i1", "status": "queued"}))
        .on("GET", "/import/status", ok({"jobId": "i1", "status": "running"}), ok({"jobId": "i1", "status": "completed", "result": IMPORT_RESULT}))
    )


def transcript_api(result=TRANSCRIPT_RESULT) -> FakeAPI:
    return (
        FakeAPI()
        .on("POST", "/transcribe", ok({"jobId": "t1", "status": "queued"}))
        .on("GET", "/transcribe/status", ok({"jobId": "t1", "status": "completed", "result": result}))
    )


def metadata_api() -> FakeAPI:
    return (
        FakeAPI()
        .on("POST", "/metadata", ok({"jobId": "m1", "status": "queued"}))
        .on("GET", "/metadata/status", ok({"jobId": "m1", "status": "completed", "result": METADATA_RESULT}))
    )


def test_is_a_function_toolset_with_three_tools():
    model = TestModel(call_tools=[])
    toolset = ImportlyToolset(client=client(FakeAPI()))
    assert isinstance(toolset, FunctionToolset)
    Agent(model, toolsets=[toolset]).run_sync("hi")
    tools = {t.name: t for t in model.last_model_request_parameters.function_tools}
    assert sorted(tools) == ["get_metadata", "get_transcript", "import_media"]
    assert "download link" in tools["import_media"].description
    assert set(tools["import_media"].parameters_json_schema["properties"]) == {"url", "clip_start", "clip_end", "audio_only", "video_quality"}
    assert tools["import_media"].parameters_json_schema["required"] == ["url"]
    # Args from the docstrings reach the model.
    assert "timestamp" in tools["import_media"].parameters_json_schema["properties"]["clip_start"]["description"]


def test_api_key_defaults_to_env(monkeypatch):
    monkeypatch.delenv("IMPORTLY_API_KEY", raising=False)
    with pytest.raises(MissingAPIKeyError):
        ImportlyToolset()
    monkeypatch.setenv("IMPORTLY_API_KEY", "from-env")
    assert ImportlyToolset().client._config.api_key == "from-env"
    assert ImportlyToolset(api_key="explicit").client._config.api_key == "explicit"


async def test_import_media_returns_link_and_details():
    api = import_api()
    out = await ImportlyToolset(client=client(api)).import_media(URL)
    assert out == {
        "media_url": IMPORT_RESULT["mediaUrl"],
        "title": "Me at the zoo",
        "duration_seconds": 19.0,
        "filename": "Me at the zoo.mp3",
        "file_size_bytes": 120621,
        "cost_in_dollars": 0.01,
        "media_url_expires": "7 days",
    }
    assert api.json_body(0) == {"url": URL}


async def test_import_media_sends_clip_and_options():
    api = import_api()
    toolset = ImportlyToolset(client=client(api), max_cost_dollars=0.25)
    out = await toolset.import_media(URL, clip_start=3.5, clip_end="0:12", audio_only=True)
    assert api.json_body(0) == {
        "url": URL,
        "clip": {"start": 3.5, "end": "0:12"},
        "includeVideo": False,
        "maxCostDollars": 0.25,
    }
    assert api.requests[0].headers["Authorization"] == "Bearer k"
    assert out["clip"] == {"start": 3.5, "end": "0:12"}
    assert out["media_url"] == IMPORT_RESULT["mediaUrl"]


async def test_import_media_clip_end_only():
    api = import_api()
    await ImportlyToolset(client=client(api)).import_media(URL, clip_end=10, video_quality="720p")
    assert api.json_body(0) == {"url": URL, "clip": {"end": 10}, "videoQuality": "720p"}


async def test_get_transcript_is_timestamped_lines():
    api = transcript_api()
    out = await ImportlyToolset(client=client(api), transcript_segment_seconds=5).get_transcript(URL, language="en")
    assert out == {
        "transcript": "[00:00:01] All right, so here we are, in front of the elephants the cool thing about these guys is that they have really...\n"
        "[00:00:07] really really long trunks and that's cool",
        "language": "en",
        "duration_seconds": 19.0,
        "source": "platform_captions",
    }
    assert api.json_body(0) == {"url": URL, "language": "en"}


async def test_get_transcript_without_segments_gives_text():
    result = {"text": "Hello there", "language": "en", "duration": 2}
    out = await ImportlyToolset(client=client(transcript_api(result))).get_transcript(URL)
    assert out == {"transcript": "Hello there", "language": "en", "duration_seconds": 2.0}


async def test_get_metadata_is_compact():
    out = await ImportlyToolset(client=client(metadata_api())).get_metadata(URL)
    assert out["title"] == "Me at the zoo"
    assert out["upload_date"] == "20050424"
    assert out["duration_seconds"] == 19.0
    assert len(out["description"]) == 2003
    assert len(out["tags"]) == 20
    assert "formats" not in out
    assert "like_count" not in out


async def test_link_errors_go_back_to_the_model():
    api = FakeAPI().on("POST", "/transcribe", err(400, "That URL is not supported", "INVALID_URL"))
    out = await ImportlyToolset(client=client(api)).get_transcript("https://example.com/nope")
    assert "not supported" in out["error"]

    failed = (
        FakeAPI()
        .on("POST", "/import", ok({"jobId": "i1", "status": "queued"}))
        .on("GET", "/import/status", ok({"jobId": "i1", "status": "failed", "message": "This video is private.", "code": "VIDEO_PRIVATE"}))
    )
    out = await ImportlyToolset(client=client(failed)).import_media(URL)
    assert out == {"error": "This video is private. [VIDEO_PRIVATE]"}


async def test_account_errors_raise():
    api = FakeAPI().on("POST", "/metadata", err(401, "Invalid API key", "UNAUTHORIZED"))
    with pytest.raises(AuthenticationError):
        await ImportlyToolset(client=client(api)).get_metadata(URL)


def test_agent_run_calls_the_tool():
    def model(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        returns = [p for m in messages for p in m.parts if isinstance(p, ToolReturnPart)]
        if not returns:
            return ModelResponse(parts=[ToolCallPart("get_transcript", {"url": URL})])
        return ModelResponse(parts=[TextPart(returns[0].content["transcript"].splitlines()[0])])

    agent = Agent(FunctionModel(model), toolsets=[ImportlyToolset(client=client(transcript_api()))])
    result = agent.run_sync("What is said first?")
    assert result.output.startswith("[00:00:01] All right")
