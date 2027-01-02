# yt-dlp-importly

A [yt-dlp](https://github.com/yt-dlp/yt-dlp) plugin for servers that YouTube blocks. Install it next to yt-dlp and keep your commands and code. When YouTube answers with this:

```
ERROR: [youtube] UNP03fDSj1U: Sign in to confirm you're not a bot. Use --cookies-from-browser or --cookies for the authentication
```

the same video comes through the [Importly API](https://www.importly.io/?utm_source=pypi&utm_medium=readme&utm_campaign=yt-dlp), and yt-dlp saves it as usual.

This is an unofficial package by Importly, a paid API. It isn't made or endorsed by the yt-dlp project. yt-dlp is free and works well on your own computer, and here it still goes first: a video YouTube lets it have costs you nothing and never reaches Importly.

## Install

```bash
pip install yt-dlp-importly
export IMPORTLY_API_KEY=...
```

[Get an API key](https://www.importly.io/login?mode=signup&utm_source=pypi&utm_medium=readme&utm_campaign=yt-dlp): free to try, no card required.

Install it in the same Python environment as yt-dlp. With pipx that's `pipx inject yt-dlp yt-dlp-importly`. The standalone yt-dlp program can't load it. `yt-dlp -v` shows `Extractor Plugins: importly (YoutubeIE)` when it's there.

In Docker:

```dockerfile
RUN pip install yt-dlp yt-dlp-importly
```

```bash
docker run -e IMPORTLY_API_KEY my-image
```

## Use

Nothing changes on the command line:

```bash
yt-dlp -f "bv*[height<=720]+ba/b[height<=720]" "https://www.youtube.com/watch?v=UNP03fDSj1U"
```

Or in Python:

```python
import yt_dlp

with yt_dlp.YoutubeDL({"format": "b[height<=720]"}) as ydl:
    ydl.download(["https://www.youtube.com/watch?v=UNP03fDSj1U"])
```

It steps in when YouTube refuses yt-dlp with "Sign in to confirm you're not a bot", `HTTP Error 429: Too Many Requests`, `HTTP Error 403: Forbidden` or "This content isn't available, try again later" while it reads the video page. Private, removed and age-restricted videos keep yt-dlp's own error.

If yt-dlp reads the page and then gets `HTTP Error 403: Forbidden` on the file itself, or if your server is always blocked and you don't want to wait for the first refusal, send every YouTube video through Importly:

```bash
yt-dlp --extractor-args "importly:mode=always" URL
```

## Price

| | Price |
| --- | --- |
| A video yt-dlp gets by itself | Free |
| Looking up a blocked video (`-F`, `--simulate`, or before a download) | $0.003 |
| Downloading it | $0.002 per MB, at least $0.01 |

A 10-minute video at 720p is about $0.15. `yt-dlp -F` lists each quality with its estimated price. Retrying or resuming a download within the hour, in the same process, doesn't pay again.

Two limits keep a big file from surprising you. Change them with `--extractor-args "importly:max_cost=5;max_height=2160"`:

| Option | Default | |
| --- | --- | --- |
| `max_cost` | `2` | The most one file may cost, in dollars. Qualities over it are left out, with a warning |
| `max_height` | `1080` | The highest quality offered |
| `mode` | `fallback` | `always` sends every YouTube video through Importly, `off` turns the plugin off |

In Python, each value is a list: `{"extractor_args": {"importly": {"max_cost": ["5"]}}}`.

## What's different for a blocked video

- Video formats come with their audio already in the file. `bv*+ba/b`, `bestvideo+bestaudio/best` and `-x` work. `bestvideo` with no `/best` after it finds nothing.
- Subtitles aren't included. For transcripts use [youtube-transcript-api-importly](https://pypi.org/project/youtube-transcript-api-importly/) or [`POST /transcribe`](https://www.importly.io/docs/features/transcripts?utm_source=pypi&utm_medium=readme&utm_campaign=yt-dlp).
- `extract_info(download=False)` gives you the details and formats, but a format's `url` starts with `importly:` and only yt-dlp can open it. If your code passes that URL to something else, call [the API](https://www.importly.io/docs/features/downloads?utm_source=pypi&utm_medium=readme&utm_campaign=yt-dlp) instead: it returns an ordinary link.
- YouTube only. Live streams aren't supported.

The link of a blocked video is sent to Importly with your API key. Only download videos you have the right to.

## Starting fresh?

If you're adding video links to an app and don't have yt-dlp code to keep, call the [Importly API](https://www.importly.io/docs?utm_source=pypi&utm_medium=readme&utm_campaign=yt-dlp) from your backend. One request returns a link to the file, from YouTube, TikTok, Instagram, X, podcasts and 1,000+ other sites, with webhooks and delivery to your own bucket.

Problems with this plugin go to [our issues](https://github.com/importly-io/importly-integrations/issues) or support@importly.io, not to yt-dlp.
