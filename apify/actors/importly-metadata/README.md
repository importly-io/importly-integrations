# Importly Metadata

Get the details of any video or audio link without downloading it: title, description, channel, duration, upload date, views, likes, comments, tags and thumbnail. Works on YouTube, TikTok, X, Instagram, podcasts and 1,000+ other sites, with one output shape for all of them.

## Why use it

Every platform needs its own scraper, each one breaks when the site changes, and sites block requests from cloud servers, so a scraper that works on your laptop fails on Apify or in production. Importly Metadata gives you one Actor for every site: send links, get clean metadata back.

On a paid Apify plan, just add your links and run: you pay with your Apify account. On Apify's free plan, [get an Importly API key](https://www.importly.io/?utm_source=apify&utm_medium=store&utm_campaign=apify-actors) (free to try, no card required) and paste it into the input.

## What you can do with it

- Show link previews (title, thumbnail, duration) when users paste a video link into your app
- Check a link's length and whether it's live before you download or transcribe it
- Fill in the title, channel and description when someone adds a video to your app or CMS

## Input

| Field | What it does |
| --- | --- |
| **Links** | One or more video or audio page links |
| **Importly API key** | Optional on a paid Apify plan. With a key from [importly.io](https://www.importly.io/?utm_source=apify&utm_medium=store&utm_campaign=apify-actors), the work is billed to your Importly credits instead. Stored as a secret |
| **Detail** | `basic`: title, duration, thumbnail and whether it's live (fastest). `standard` (default): plus description, channel, upload date, views, likes, comments and tags. `full`: everything the source has, which depends on the site |
| **Timeout per link**, **Links at once** | Run settings |

Example input:

```json
{
	"urls": ["https://www.youtube.com/watch?v=jNQXAC9IVRw"],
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
	"platform": "youtube.com",
	"chargedUsd": 0.004
}
```

Which fields exist depends on the site; `platform` is the site's domain, such as `youtube.com` or `tiktok.com`. A link that fails (removed, private, not a media page) gets an item with `"status": "failed"`, an `errorCode`, a plain-English `error` and a `documentationUrl`; the other links still run. A wrong API key or an empty balance stops the run with a message saying what to fix. On Apify's free plan, a run without a key returns one item with `"status": "api_key_required"` and a link to get one.

## Pricing

You pay per result, with your Apify account:

| What | Price |
| --- | --- |
| Each link looked up | $0.004 |

Links that fail are free.

Set a **maximum charge** for the run in Apify and the Actor stays within it: it never starts a link the rest of your limit can't pay for.

With your own Importly API key, Apify charges nothing for results and the work is billed to your Importly credits: $0.003 per lookup. See [Importly pricing](https://www.importly.io/pricing?utm_source=apify&utm_medium=store&utm_campaign=apify-actors).

## Building an app?

The same API key works with the [Importly REST API](https://www.importly.io/docs?utm_source=apify&utm_medium=store&utm_campaign=apify-actors), so your backend can fetch metadata directly. The other Importly Actors: [Importly Download](https://apify.com/importly/importly-download) and [Importly Transcript](https://apify.com/importly/importly-transcript).

Source: [github.com/importly-io/importly-integrations](https://github.com/importly-io/importly-integrations/tree/main/apify). Questions: support@importly.io.
