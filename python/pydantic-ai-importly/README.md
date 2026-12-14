# pydantic-ai-importly

Importly tools for [Pydantic AI](https://ai.pydantic.dev) agents: turn any video or audio link into files, transcripts and metadata.

Free to try, no card required: get an API key at https://www.importly.io/login?mode=signup&utm_source=pypi&utm_medium=readme&utm_campaign=pydantic-ai

## Install

```bash
pip install pydantic-ai-importly
export IMPORTLY_API_KEY=...
```

## Use

```python
from pydantic_ai import Agent
from pydantic_ai_importly import ImportlyToolset

agent = Agent("openai:gpt-5", toolsets=[ImportlyToolset()])

result = agent.run_sync(
    "Summarize https://www.youtube.com/watch?v=jNQXAC9IVRw "
    "and give me an audio file of its first 10 seconds."
)
print(result.output)
```

`ImportlyToolset()` reads `IMPORTLY_API_KEY`; pass `api_key=...` to set it in code. `max_cost_dollars=` caps what one tool call may cost.

## Tools

| Tool | What the model gets |
| --- | --- |
| `import_media(url, clip_start=None, clip_end=None, audio_only=False, video_quality=None)` | A download link to the file (valid 7 days), with title, duration, file name, type, size and cost. `clip_start` / `clip_end` (seconds or `"1:15"`) keep just that part |
| `get_transcript(url, language=None)` | The transcript as timestamped lines (`[00:01:15] ...`), plus language, duration and source (captions or speech-to-text) |
| `get_metadata(url)` | Title, description, uploader, upload date, duration, views, likes, tags, thumbnail |

Links that can't be read (private, removed, no speech) come back to the model as `{"error": "..."}`. A missing API key or an empty balance raises, so your app sees it.

Works with YouTube, TikTok, X, Instagram, Vimeo, podcasts and 1,000+ other sites, including from servers where downloads usually get blocked.

## Links

- [Importly docs](https://www.importly.io/docs?utm_source=pypi&utm_medium=readme&utm_campaign=pydantic-ai)
- [Pricing](https://www.importly.io/pricing?utm_source=pypi&utm_medium=readme&utm_campaign=pydantic-ai)
- Support: support@importly.io

MIT licensed.
