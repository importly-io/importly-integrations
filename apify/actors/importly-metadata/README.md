# Importly Metadata

Get the details of any video or audio link without downloading it: title, description, channel, duration, upload date, views, likes, comments, tags and thumbnail. Works on YouTube, TikTok, X, Instagram, podcasts and 1,000+ other sites, with one output shape for all of them.

## Why use it

Every platform needs its own scraper, each one breaks when the site changes, and sites block requests from cloud servers, so a scraper that works on your laptop fails on Apify or in production. Importly Metadata gives you one Actor for every site: send links, get clean metadata back.

[Importly](https://www.importly.io) is free to try, no card required. [Get your API key](https://www.importly.io/?utm_source=apify&utm_medium=store&utm_campaign=apify-actors), paste it into the input, and run.

## What you can do with it

- Show link previews (title, thumbnail, duration) when users paste a video link into your app
- Track views, likes and comments on YouTube, TikTok or Instagram videos over time with a scheduled run
- Check a link's length and whether it's live before you download or transcribe it
- Build a dataset of a channel's or a campaign's videos for analysis

## Input

| Field | What it does |
| --- | --- |
| **Links** | One or more video or audio page links |
| **Importly API key** | Your key from [importly.io](https://www.importly.io/?utm_source=apify&utm_medium=store&utm_campaign=apify-actors). Stored as a secret |
| **Detail** | `basic`: title, duration, thumbnail and whether it's live (fastest). `standard` (default): plus description, channel, upload date, views, likes, comments and tags. `full`: everything the source has, including every available format |
| **Timeout per link**, **Links at once** | Run settings |

Example input:

```json
{
	"urls": ["https://www.youtube.com/watch?v=jNQXAC9IVRw"],
	"apiKey": "imp_live_...",
	"detail": "standard"
}
```

## Output

One dataset item per link (`standard` detail):

```json
{
	"url": "https://www.youtube.com/watch?v=jNQXAC9IVRw",
	"status": "completed",
	"jobId": "bb431f5b-fff9-48cb-9252-a760200c0c84",
	"id": "jNQXAC9IVRw",
	"title": "Me at the zoo",
	"description": "...",
	"uploader": "jawed",
	"uploader_id": "@jawed",
	"channel": "jawed",
	"channel_url": "https://www.youtube.com/channel/UC4QobU6STFB0P71PMvOGN5A",
	"upload_date": "20050424",
	"timestamp": 1114313512,
	"duration": 19,
	"view_count": 449505594,
	"like_count": 20153186,
	"comment_count": 10000000,
	"thumbnail": "https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg",
	"tags": ["me at the zoo", "jawed karim", "first youtube video"],
	"categories": ["Film & Animation"],
	"webpage_url": "https://www.youtube.com/watch?v=jNQXAC9IVRw",
	"is_live": false,
	"platform": "youtube.com"
}
```

Which fields exist depends on the site; `platform` is the site's domain, such as `youtube.com` or `tiktok.com`. A link that fails (removed, private, not a media page) gets an item with `"status": "failed"`, an `errorCode`, a plain-English `error` and a `documentationUrl`; the other links still run. A wrong API key or an empty balance stops the run with a message saying what to fix. Run it without a key and you get one item with `"status": "api_key_required"` and a link to get one.

## Pricing

The Actor is free. Each lookup is billed to your Importly credits at $0.003. Apify bills only the small platform usage of the run. See [Importly pricing](https://www.importly.io/pricing?utm_source=apify&utm_medium=store&utm_campaign=apify-actors).

## Building an app?

The same API key works with the [Importly REST API](https://www.importly.io/docs?utm_source=apify&utm_medium=store&utm_campaign=apify-actors), so your backend can fetch metadata directly. The other Importly Actors: [Importly Download](https://apify.com/importly/importly-download) and [Importly Transcript](https://apify.com/importly/importly-transcript).

Source: [github.com/importly-io/importly-integrations](https://github.com/importly-io/importly-integrations/tree/main/apify). Questions: support@importly.io.
