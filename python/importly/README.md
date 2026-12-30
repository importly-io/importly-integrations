# importly

Turn any video or audio link into files, transcripts and metadata from your Python app.

Send a link from YouTube, TikTok, X, Instagram, a podcast or 1,000+ other sites, and get back the file, a timestamped transcript or the metadata. It works from servers and agent sandboxes, where downloads usually get blocked. Free to try, no card required: [get an API key](https://www.importly.io/login?mode=signup&utm_source=pypi&utm_medium=package&utm_campaign=guerrilla-2026-11).

```bash
pip install importly
export IMPORTLY_API_KEY=...
```

## Coming from youtube-transcript-api or yt-dlp?

If your code works on your laptop but fails once it runs on a server, a cloud function, a CI job or an agent sandbox - `RequestBlocked`, `HTTP Error 403: Sign in to confirm you're not a bot`, `HTTP 429`, or an empty transcript - that's the datacenter IP being blocked, not a bug in your code. Importly runs the request and returns the file, transcript or metadata from any server:

```python
from importly import Importly

client = Importly()  # reads IMPORTLY_API_KEY
transcript = client.transcribe("https://www.youtube.com/watch?v=jNQXAC9IVRw")
print(transcript.text)
```

The same key and the same call work from AWS Lambda, GitHub Actions, a VPS or a Docker container.

## Transcript

```python
from importly import Importly

client = Importly()  # reads IMPORTLY_API_KEY

transcript = client.transcribe("https://www.youtube.com/watch?v=jNQXAC9IVRw")
print(transcript.text)
for segment in transcript.segments:
    print(segment.start, segment.end, segment.text)

# Group segments into ~2-minute chunks for RAG, each with start/end times
for chunk in transcript.chunks(120):
    print(chunk.start_timestamp, chunk.text[:80])
```

By default (`mode="auto"`) the transcript comes from the media's captions ($0.003), and when there are none, from built-in speech-to-text ($0.01 per media minute), so one call gets a transcript for any video. Cap what speech-to-text may cost with `max_cost_dollars`:

```python
transcript = client.transcribe(url, max_cost_dollars=0.50)
print(transcript.source)  # "platform_captions" or "importly" (speech-to-text)
```

To never pay for speech-to-text, pass `mode="captions"`: media without captions then raises `TranscriptionProviderRequiredError` with a price `quote`, and nothing is charged. `mode="ai"` always uses speech-to-text.

### Who said what

`speaker_labels=True` labels every segment with a speaker (`"A"`, `"B"`, ...). Captions don't say who is speaking, so this always uses speech-to-text, at the same $0.01 per minute. Pass `speakers_expected` when you know how many people speak:

```python
transcript = client.transcribe(podcast_url, speaker_labels=True, speakers_expected=2, max_cost_dollars=1)
for segment in transcript.segments:
    print(segment.speaker, segment.text)
```

`language="es"` (regional codes such as `"pt-BR"` work too) picks the caption track and the speech-to-text language. Leave it out to get the captions in the video's own language, and speech-to-text detects the spoken language; `transcript.language` says which it was. A code speech-to-text doesn't support raises `InvalidRequestError` ([supported languages](https://www.importly.io/docs/features/transcripts?utm_source=pypi&utm_medium=package&utm_campaign=guerrilla-2026-11#supported-languages)).

## File

```python
result = client.import_media(
    "https://www.tiktok.com/@scout2015/video/6718335390845095173",
    video_quality="720p",
    max_cost_dollars=0.10,
)
print(result.media_url)  # signed download link, valid for 7 days
```

`result.mime_type`, `result.filename`, `result.video_codec` and `result.audio_codec` describe the file you got.

Audio only: `include_video=False`. You get an mp3 by default; `audio_format` picks another: `"original"` (the source's own audio, not re-encoded: fastest, usually the smallest), `"m4a"`, `"opus"`, `"wav"` or `"flac"`. The price is the same whatever the format.

```python
audio = client.import_media(url, include_video=False, audio_format="original")
print(audio.mime_type, audio.filename)  # e.g. audio/webm Me at the zoo.webm
```

The file and its transcript in one job: `include_transcript=True`, with `transcript_mode`, `transcript_language`, `transcript_speaker_labels` and `transcript_speakers_expected` working like the `transcribe` options above. `max_cost_dollars` caps the download and the transcript together; `result.total_cost_in_dollars` is what the job cost.

`result.transcript_status` says where the transcript is:

- `"completed"`: it's in `result.transcript`.
- `"skipped"`: there's no transcript, and you aren't charged for one; `result.transcript_skipped_reason` says why (for example `transcript_mode="captions"` on media without captions).
- `"running"`: the file is ready and the transcript isn't yet, which can happen with long media. `import_media` and `wait_for_import` keep waiting for it within their `timeout` (pass `wait_for_transcript=False` to get the file as soon as it's ready). If the timeout runs out first, you still get the result, with the transcript `"running"`: call `client.wait_for_import(job_id)` again later, or `client.wait_for_transcription(result.transcript_job_id)` for just the transcript.

```python
result = client.import_media(url, include_transcript=True, timeout=1800)
if result.transcript_status == "completed":
    print(result.transcript.text[:200])
elif result.transcript_status == "skipped":
    print("No transcript:", result.transcript_skipped_reason)
else:  # "running"
    save_for_later(result.transcript_job_id)
```

`result.transcript_job_id` is the transcription job behind the transcript. An import webhook can arrive while the transcript is still running; `wait_for_import(event.job_id)` then waits for it.

Copy straight to your own S3-compatible bucket: `store=True` (set up your bucket in the dashboard first).

## Metadata

```python
preview = client.basic_metadata(url)  # title, duration, thumbnail
meta = client.metadata(url)           # description, uploader, stats, formats, ...
print(meta.title, meta.uploader, meta.view_count)
print(meta.raw)                       # every field the source returned
```

## Playlists, channels and feeds

List a YouTube playlist or channel, a TikTok profile, an album or a podcast feed. Each item's `url` is ready for the calls above:

```python
for item in client.collection_items("https://www.tiktok.com/@nasa", max_items=20):
    print(item.title, item.duration, item.url)
```

It gets up to 200 items at a time and costs $0.003 each time. Leave `max_items` out for the whole list, up to 5,000 items. To page yourself, for example behind a "Load more" button:

```python
page = client.collection(url, limit=50)
print(page.title, page.item_count, len(page.items))
if page.next_cursor:
    more = client.collection(url, limit=50, cursor=page.next_cursor)
```

Skip items with `is_live` set until the stream ends, and list items with `is_collection` set (an album on an artist's page) with `collection_items` again. [Which links work](https://www.importly.io/docs/features/collections?utm_source=pypi&utm_medium=package&utm_campaign=guerrilla-2026-11).

## Async

```python
import asyncio
from importly import AsyncImportly

async def main(urls):
    async with AsyncImportly() as client:
        return await asyncio.gather(*(client.transcribe(u) for u in urls))
```

## Webhooks instead of waiting

Every job runs in the background. The one-call helpers above poll until it's done. In a web app, start the job with a `webhook_url` and handle the result when it arrives:

```python
job = client.start_transcription(url, webhook_url="https://your-app.com/webhooks/importly")
save(job.job_id)
```

Every delivery is signed. Copy your webhook signing secret (`whsec_...`) from the [API key page](https://www.importly.io/dashboard/api-key?utm_source=pypi&utm_medium=package&utm_campaign=guerrilla-2026-11) into `IMPORTLY_WEBHOOK_SECRET`, and pass the **raw** body and the `Importly-Signature` header to `parse_webhook`:

```python
import os
from flask import abort, request
from importly.webhooks import InvalidSignatureError, parse_webhook

@app.post("/webhooks/importly")  # Flask
def importly_webhook():
    try:
        event = parse_webhook(
            request.get_data(),
            signature=request.headers.get("Importly-Signature"),
            secret=os.environ["IMPORTLY_WEBHOOK_SECRET"],
        )
    except InvalidSignatureError:
        abort(401)
    if event.succeeded and event.job_type == "transcribe":
        store_transcript(event.job_id, event.result.text)
    elif event.failed:
        mark_failed(event.job_id, event.code, event.message)
    return "", 204
```

`verify_signature(body, header, secret)` does just the check and returns a bool. A delivery that doesn't get a 2xx within 10 seconds is retried for about 21 hours with the same `Importly-Webhook-Id` header, so skip ids you've already handled. `client.get_job(job_type, job_id)` returns a job's current state if you need to check one yourself. Webhook URLs must be public `https://`, so in local development, poll instead.

You can also do it in steps yourself: `start_import` / `get_import` / `wait_for_import`, and the same for `transcription`, `metadata`, `basic_metadata` and `collection`.

## Errors

| Exception | When | What to do |
| --- | --- | --- |
| `MissingAPIKeyError` | No `api_key` and no `IMPORTLY_API_KEY` | Set the variable |
| `AuthenticationError` (401) | Wrong API key | Check `IMPORTLY_API_KEY` |
| `InsufficientBalanceError` (402) | Balance too low to start the job (`balance_required`) | Add credits |
| `InvalidURLError` (400, `INVALID_URL`, `PLAYLIST_NOT_SUPPORTED`, `NOT_A_COLLECTION`, `COLLECTION_NOT_SUPPORTED`) | The link isn't a valid URL, it's a playlist where one video is needed, or it isn't a list `collection` can read | Fix the URL |
| `NotFoundError` (404) | No job with that id on this account | Check the job id |
| `InvalidRequestError` (400) | Another bad parameter | Fix the request |
| `RateLimitError` (429) | Over the hourly limit (`retry_after` seconds) | Retried automatically when the wait is under a minute |
| `InternalServerError` (5xx) | Something broke on Importly's side, or (503, `BILLING_UNAVAILABLE`) the balance couldn't be read just now | Status and balance calls are retried; job starts are not, so they can't start twice |
| `JobFailedError` | The job ran and failed, e.g. `INVALID_URL` for a site that isn't supported, `VIDEO_UNAVAILABLE`, `MAX_COST_EXCEEDED`, `NO_AUDIO` (no speech to transcribe), `TRANSCRIPTION_FAILED` (`.code`, `.documentation_url`, `.retryable`, `.retry_after_seconds`) | If `.retryable` is true (e.g. `BILLING_UNAVAILABLE`), send it again; otherwise see the linked page |
| `TranscriptionProviderRequiredError` | `mode="captions"` and the media has no captions (`.quote`) | Retry with `mode="auto"` or `"ai"` |
| `JobTimeoutError` | Still running when `timeout` ran out | Poll later or use a webhook |
| `APIConnectionError` | No response from the API (DNS, TLS, network) | Retry later |

All of them inherit from `ImportlyError`. A wrong or removed keyword option raises `TypeError` before anything is sent.

## Changes

0.2.5: `collection` and `collection_items` list playlists, channels, profiles, albums and podcast feeds. `parse_webhook` reads collection webhooks.

0.2.4: README only, no code changes.

0.2.3: `start_import` / `import_media` take `clip={"start": ..., "end": ...}` to import just part of a video, charged for that part only.

0.2.2: an import's transcript can still be running when the file is ready. `result.transcript_status` (`"completed"`, `"running"` or `"skipped"`) and `result.transcript_job_id` say so, and `import_media` / `wait_for_import` wait for a running transcript (`wait_for_transcript=False` to skip that). In 0.2.1 a running transcript showed up as `result.transcript = None` with no reason.

## Upgrading from 0.1

0.2.0 follows the API's changes:

- Speech-to-text with your own provider key is gone. `api_key`, `provider_options`, `transcript_api_key` and `transcript_options` raise `TypeError`, and `provider` / `transcript_provider` other than `"importly"` raise `ValueError`. Remove them: built-in speech-to-text needs no key.
- `provider="importly"` and `transcript_provider="importly"` still work but are deprecated: use `mode="ai"` / `transcript_mode="ai"`.
- The default is now `mode="auto"`: media without captions is transcribed with speech-to-text ($0.01 per minute) instead of raising `TranscriptionProviderRequiredError`. Pass `mode="captions"` to keep the old behaviour.
- New: `speaker_labels`, `speakers_expected`, `transcript_mode`, `transcript_speaker_labels`, `transcript_speakers_expected`, `audio_format`; `segment.speaker`, `transcript.speakers`, `transcript.caption_kind`, `result.mime_type`, `result.video_codec`, `result.audio_codec`, `result.total_cost_in_dollars`.

## Pricing

Pay as you go from a credit balance: transcripts from captions and metadata are $0.003 per link, collection listings $0.003 per page of up to 200 items, speech-to-text $0.01 per minute, downloads $0.002 per MB (min $0.01). See [pricing](https://www.importly.io/pricing?utm_source=pypi&utm_medium=package&utm_campaign=guerrilla-2026-11).

## Links

- [Docs](https://www.importly.io/docs?utm_source=pypi&utm_medium=package&utm_campaign=guerrilla-2026-11) and [API reference](https://www.importly.io/docs/api-reference?utm_source=pypi&utm_medium=package&utm_campaign=guerrilla-2026-11)
- LangChain: [`langchain-importly`](https://pypi.org/project/langchain-importly/). LlamaIndex: [`llama-index-readers-importly`](https://pypi.org/project/llama-index-readers-importly/)
- Support: support@importly.io

MIT licensed.
