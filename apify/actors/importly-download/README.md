# Importly Download

Turn video and audio links into files you can use. Paste YouTube, TikTok, X, Instagram or podcast links and get a download link to each MP4, WebM or MP3, plus its title, duration and size.

## Why use it

Downloading media from a server is where most pipelines break. Sites block requests from cloud and datacenter servers, so a script that works on your laptop fails on Apify, in CI or in production, and the fix you find this month stops working next month. Importly Download handles that for you: you send a link and get the file back, from YouTube, TikTok, X, Instagram, podcasts and 1,000+ other sites.

On a paid Apify plan, just add your links and run: you pay with your Apify account. On Apify's free plan, [get an Importly API key](https://www.importly.io/?utm_source=apify&utm_medium=store&utm_campaign=apify-actors) (free to try, no card required) and paste it into the input.

## What you can do with it

- Save videos your users link to into your own storage, a Google Drive or an S3 bucket (chain it to an Apify integration)
- Pull audio-only MP3s from YouTube or podcast links for transcription or editing
- Let people in your app import a TikTok, Instagram or X video by pasting its link
- Get the file and its transcript in one step with **Also get the transcript**

## Input

| Field | What it does |
| --- | --- |
| **Links** | One or more video or audio page links |
| **Importly API key** | Optional on a paid Apify plan. With a key from [importly.io](https://www.importly.io/?utm_source=apify&utm_medium=store&utm_campaign=apify-actors), the work is billed to your Importly credits instead. Stored as a secret |
| **What to download** | Video with audio, audio only, or video without audio |
| **Video quality** | Highest resolution, from `144p` to `2160p`, or `best`. Default `720p` |
| **Audio quality** | `low` (up to 64 kbps) to `best`. Default `medium` (up to 128 kbps) |
| **Audio file type** | For audio only: `mp3` (default), `m4a`, `opus`, `wav`, `flac`, or `original` (the source audio, not converted) |
| **Plays everywhere (H.264 / AAC)** | Prefer files that play in Safari, iOS, QuickTime and video editors |
| **Also get the transcript** | Adds a timestamped transcript to each item. **Transcript source**: captions, or speech-to-text when there are none (default), captions only, or always speech-to-text. **Label speakers in the transcript** marks who is speaking. The item's `transcript.status` is `completed`, `skipped` (with a `reason`, not charged) or `running` |
| **Max cost per link** | Optional cap in dollars, at least `0.0125`. A link that would cost more fails before anything is downloaded, and you're charged only the price check |
| **Timeout per link**, **Links at once** | Run settings |

Example input:

```json
{
	"urls": ["https://www.youtube.com/watch?v=jNQXAC9IVRw"],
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
	"chargedUsd": 0.0125
}
```

`chargedUsd` is what Apify charged you for the link. With your own Importly key you get `costInDollars` and `totalCostInDollars` instead.

A link that can't be downloaded (removed, private, a live stream that hasn't ended) gets an item with `"status": "failed"`, an `errorCode` such as `VIDEO_UNAVAILABLE`, a plain-English `error` and a `documentationUrl`. The other links still run. A wrong API key or an empty balance stops the run with a message saying what to fix. On Apify's free plan, a run without a key returns one item with `"status": "api_key_required"` and a link to get one.

## Pricing

You pay per result, with your Apify account:

| What | Price |
| --- | --- |
| Each MB downloaded | $0.0025 (about $2.50 per GB, at least $0.0125 per file) |
| Transcript from captions | $0.004 |
| Transcript with speech-to-text | $0.0125 per started minute |
| Price check, when a link would cost more than your limit | $0.004 |

Other links that fail are free.

Set a **maximum charge** for the run in Apify and the Actor stays within it: it never starts a link the rest of your limit can't pay for.

With your own Importly API key, Apify charges nothing for results and the work is billed to your Importly credits: $0.002 per MB, at least $0.01 per file. See [Importly pricing](https://www.importly.io/pricing?utm_source=apify&utm_medium=store&utm_campaign=apify-actors).

## Building an app?

The same API key works with the [Importly REST API](https://www.importly.io/docs?utm_source=apify&utm_medium=store&utm_campaign=apify-actors), so your backend can import from a URL directly, with webhooks when each file is ready. The other Importly Actors: [Importly Transcript](https://apify.com/importly/importly-transcript) and [Importly Metadata](https://apify.com/importly/importly-metadata).

Source: [github.com/importly-io/importly-integrations](https://github.com/importly-io/importly-integrations/tree/main/apify). Questions: support@importly.io.
