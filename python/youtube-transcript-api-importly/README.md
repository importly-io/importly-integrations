# youtube-transcript-api-importly

Get YouTube transcripts from a server where `youtube-transcript-api` fails with `RequestBlocked` or `IpBlocked`. Change the import and keep your code.

```diff
- from youtube_transcript_api import YouTubeTranscriptApi
+ from youtube_transcript_api_importly import YouTubeTranscriptApi

  transcript = YouTubeTranscriptApi().fetch("jNQXAC9IVRw", languages=["en"])
  for snippet in transcript:
      print(snippet.start, snippet.text)
```

This is an unofficial package by [Importly](https://www.importly.io/?utm_source=pypi&utm_medium=readme&utm_campaign=youtube-transcript-api), a paid API. It isn't made or endorsed by the author of [youtube-transcript-api](https://github.com/jdepoix/youtube-transcript-api). That library is free and works well on your own computer: use it there. Use this one where it gets blocked.

## The errors this is for

```
youtube_transcript_api._errors.RequestBlocked: Could not retrieve a transcript for the video
YouTube is blocking requests from your IP.
```

```
youtube_transcript_api._errors.IpBlocked
```

Your code is fine. YouTube blocks most cloud providers' addresses, so the same script works on your laptop and fails on AWS, Google Cloud, Azure, Vercel, Render, Railway, Fly.io, GitHub Actions or a VPS. With this package, Importly gets the transcript and your server never contacts YouTube.

## Install

```bash
pip install youtube-transcript-api-importly
export IMPORTLY_API_KEY=...
```

[Get an API key](https://www.importly.io/login?mode=signup&utm_source=pypi&utm_medium=readme&utm_campaign=youtube-transcript-api): free to try, no card required. You can also pass it in code: `YouTubeTranscriptApi(api_key="...")`.

## What works

| youtube-transcript-api | Here |
| --- | --- |
| `fetch(video_id, languages=[...])` | Same, including the order of `languages` |
| `list(video_id)`, `find_transcript()`, `find_manually_created_transcript()`, `find_generated_transcript()` | Same, with the differences below |
| `FetchedTranscript`, `FetchedTranscriptSnippet`, `to_raw_data()` | The original classes |
| Formatters (`SRTFormatter`, `WebVTTFormatter`, ...) | Import them from `youtube_transcript_api.formatters` as before |
| `NoTranscriptFound`, `TranscriptsDisabled`, `VideoUnavailable`, `CouldNotRetrieveTranscript`, ... | Same classes, so your `except` blocks keep working |

## What's different

- `translate()` raises `NotTranslatable`. You can fetch any language the video has captions in.
- `preserve_formatting=True` raises `NotImplementedError`: captions come back as plain text.
- `proxy_config` and `http_client` are accepted and not used. You can remove them.
- When a video has both uploaded and generated captions in a language, you get the uploaded ones, and `list()` shows only those.
- `en` also matches `en-GB`, `pt` also matches `pt-BR`, and so on. `language_code` says which one you got.
- `fetch()` sets `language` to the language's code. Transcripts from `list()` have its name.
- Problems with your Importly account, such as a wrong key or no credit left, raise [`importly`](https://pypi.org/project/importly/) errors rather than `CouldNotRetrieveTranscript`, so they don't look like a problem with the video.

## Price

$0.003 for each transcript and for each `list()`. A video without captions, or without the languages you asked for, costs nothing for `fetch()`. This package only reads captions and never runs speech-to-text.

For videos with no captions, other sites (TikTok, X, Instagram, podcasts and 1,000+ more) or the video file itself, use the [`importly`](https://pypi.org/project/importly/) SDK with the same key.

## Links

- [Importly docs](https://www.importly.io/docs?utm_source=pypi&utm_medium=readme&utm_campaign=youtube-transcript-api)
- [Pricing](https://www.importly.io/pricing?utm_source=pypi&utm_medium=readme&utm_campaign=youtube-transcript-api)
- Support: support@importly.io. Please don't report problems with this package to youtube-transcript-api.

MIT licensed.
