# LlamaIndex Readers Integration: Importly

```bash
pip install llama-index-readers-importly
export IMPORTLY_API_KEY=...   # https://www.importly.io/login?mode=signup&utm_source=llamaindex&utm_medium=package&utm_campaign=guerrilla-2026-11
```

`ImportlyReader` turns video and audio links into transcript `Document`s: YouTube, TikTok, X, Instagram, podcasts and 1,000+ other sites. Each Document carries the title, duration, URL and, when chunked, the start and end time of its part of the video.

It runs on the [Importly API](https://www.importly.io/?utm_source=llamaindex&utm_medium=package&utm_campaign=guerrilla-2026-11), so it keeps working once your app is deployed: from servers, serverless functions and agent sandboxes, where video sites usually block downloads. Free to try, no card required.

## Usage

```python
from llama_index.core import VectorStoreIndex
from llama_index.readers.importly import ImportlyReader

reader = ImportlyReader(
    transcript_format="chunks",
    chunk_size_seconds=60,
    max_cost_dollars=0.10,  # captions when the video has them, speech-to-text (capped) when it doesn't
)
documents = reader.load_data(
    [
        "https://www.youtube.com/watch?v=jNQXAC9IVRw",
        "https://www.tiktok.com/@scout2015/video/6718335390845095173",
    ]
)
# async: documents = await reader.aload_data([...])
# streaming: for doc in reader.lazy_load_data([...]): ...

# Uses the LLM and embedding model in your Settings (OpenAI by default).
index = VectorStoreIndex.from_documents(documents)
response = index.as_query_engine().query("What does he say about the elephants?")
for node in response.source_nodes:
    print(node.metadata["title"], node.metadata["start_timestamp"])
```

Document metadata: `url`, `title`, `duration`, `language`, `thumbnail`, `transcript_source`, `job_id`, and for `"chunks"` / `"segments"` also `chunk_index`, `start_seconds`, `end_seconds`, `start_timestamp`, `end_timestamp` (plus `speakers` / `speaker` with `speaker_labels`). Ids are stable (`<url>#t=<start>`), so re-loading a link updates the same nodes. Bookkeeping keys are excluded from what the LLM and the embedding model see.

## Options

| Option | Default | What it does |
| --- | --- | --- |
| `transcript_format` | `"text"` | `"text"` (one Document per link), `"chunks"` (~`chunk_size_seconds` windows) or `"segments"` |
| `chunk_size_seconds` | `120` | Window length for `"chunks"`; segments are never split |
| `language` | captions' default | Two-letter code, e.g. `"es"` |
| `mode` | `None` (the API's `"auto"`) | `"auto"`: captions, and speech-to-text (billed per minute) only for media without them. `"captions"`: never speech-to-text. `"ai"`: always speech-to-text |
| `speaker_labels` | `False` | Who said what: `"segments"` Documents get a `speaker` (`"A"`, `"B"`, ...), `"chunks"` Documents a `speakers` string (`"A, B"`). Always uses speech-to-text |
| `speakers_expected` | `None` | With `speaker_labels`, how many people speak, when you know it |
| `max_cost_dollars` | `None` | Cap per link; a link that would cost more fails with its price instead of running |
| `include_metadata` | `True` | Adds `title` and `thumbnail` (one extra $0.003 call per link) |
| `continue_on_failure` | `False` | Log and skip failing links instead of raising |
| `max_concurrency` | `4` | Links processed at once in `aload_data` |
| `api_key` | `IMPORTLY_API_KEY` | Never serialized with the reader |

Transcripts from captions cost $0.003 per link, speech-to-text $0.01 a minute. By default, media without captions is transcribed with speech-to-text. To never pay for it, set `mode="captions"`: media without captions then raises `importly.TranscriptionProviderRequiredError` with a price quote. A link with no speech at all returns no Document and logs a warning.

Need the file or full metadata too? The same key works with the [`importly`](https://pypi.org/project/importly/) SDK.

[Importly docs](https://www.importly.io/docs?utm_source=llamaindex&utm_medium=package&utm_campaign=guerrilla-2026-11) · [Pricing](https://www.importly.io/pricing?utm_source=llamaindex&utm_medium=package&utm_campaign=guerrilla-2026-11) · support@importly.io

MIT licensed.
