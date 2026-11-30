# Importly Download

Turn video and audio links into files you can use. Paste YouTube, TikTok, X, Instagram or podcast links and get a download link to each MP4, WebM or MP3, plus its title, duration and size.

## Why use it

Downloading media from a server is where most pipelines break. Sites block requests from cloud and datacenter servers, so a script that works on your laptop fails on Apify, in CI or in production, and the fix you find this month stops working next month. Importly Download handles that for you: you send a link and get the file back, from YouTube, TikTok, X, Instagram, podcasts and 1,000+ other sites.

[Importly](https://www.importly.io) is free to try, no card required. [Get your API key](https://www.importly.io/?utm_source=apify&utm_medium=store&utm_campaign=apify-actors), paste it into the input, and run.

## What you can do with it

- Save videos your users link to into your own storage, a Google Drive or an S3 bucket (chain it to an Apify integration)
- Pull audio-only MP3s from YouTube or podcast links for transcription, clipping or analysis
- Archive TikTok, Instagram and X videos for a research or monitoring dataset
- Get the file and its transcript in one step with **Also get the transcript**

## Input

| Field | What it does |
| --- | --- |
| **Links** | One or more video or audio page links |
| **Importly API key** | Your key from [importly.io](https://www.importly.io/?utm_source=apify&utm_medium=store&utm_campaign=apify-actors). Stored as a secret |
| **What to download** | Video with audio, audio only, or video without audio |
| **Video quality** | Highest resolution, from `144p` to `2160p`, or `best`. Default `720p` |
| **Audio quality** | `low` (up to 64 kbps) to `best`. Default `medium` (up to 128 kbps) |
| **Audio file type** | For audio only: `mp3` (default), `m4a`, `opus`, `wav`, `flac`, or `original` (the source audio, not converted) |
| **Plays everywhere (H.264 / AAC)** | Prefer files that play in Safari, iOS, QuickTime and video editors |
| **Also get the transcript** | Adds a timestamped transcript to each item. **Transcript source**: captions, or speech-to-text when there are none (default), captions only, or always speech-to-text. **Label speakers in the transcript** marks who is speaking. The item's `transcript.status` is `completed`, `skipped` (with a `reason`, not charged) or `running` |
| **Max cost per link** | Optional cap in dollars, at least `0.01`. A link that would cost more fails before anything is downloaded, and you're charged only the $0.003 price check |
| **Timeout per link**, **Links at once** | Run settings |

Example input:

```json
{
	"urls": ["https://www.youtube.com/watch?v=jNQXAC9IVRw"],
	"apiKey": "imp_live_...",
	"mediaType": "audio",
	"audioQuality": "medium"
}
```

## Output

One dataset item per link. `mediaUrl` is a direct download link that stays valid for 7 days (`mediaUrlExpiresAt`), so copy the file somewhere permanent if you need it longer.

```json
{
	"url": "https://www.youtube.com/watch?v=jNQXAC9IVRw",
	"status": "completed",
	"jobId": "a824760e-ece1-4415-8838-ce2a7785ea6b",
	"title": "Me at the zoo",
	"mediaUrl": "https://...Me%20at%20the%20zoo.mp3?X-Amz-Expires=604800&...",
	"mediaUrlExpiresAt": "2026-12-04T10:00:00.000Z",
	"filename": "Me at the zoo.mp3",
	"fileSizeBytes": 120621,
	"duration": 19,
	"audioCodec": "mp3",
	"thumbnailUrl": "https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg",
	"costInDollars": 0.01,
	"totalCostInDollars": 0.01
}
```

A link that can't be downloaded (removed, private, a live stream that hasn't ended) gets an item with `"status": "failed"`, an `errorCode` such as `VIDEO_UNAVAILABLE`, a plain-English `error` and a `documentationUrl`. The other links still run. A wrong API key or an empty balance stops the run with a message saying what to fix. Run it without a key and you get one item with `"status": "api_key_required"` and a link to get one.

## Pricing

The Actor is free. Downloads are billed to your Importly credits at $0.002 per MB (about $2 per GB, $0.01 minimum per file). Apify bills only the small platform usage of the run. See [Importly pricing](https://www.importly.io/pricing?utm_source=apify&utm_medium=store&utm_campaign=apify-actors).

## Building an app?

The same API key works with the [Importly REST API](https://www.importly.io/docs?utm_source=apify&utm_medium=store&utm_campaign=apify-actors), so your backend can import from a URL directly, with webhooks when each file is ready. The other Importly Actors: [Importly Transcript](https://apify.com/importly/importly-transcript) and [Importly Metadata](https://apify.com/importly/importly-metadata).

Source: [github.com/importly-io/importly-integrations](https://github.com/importly-io/importly-integrations/tree/main/apify). Questions: support@importly.io.
