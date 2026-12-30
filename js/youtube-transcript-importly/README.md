# youtube-transcript-importly

Get YouTube transcripts from Vercel, AWS Lambda or any other server where [`youtube-transcript`](https://www.npmjs.com/package/youtube-transcript) stops working. Change the import and keep your code.

```diff
- import { fetchTranscript } from 'youtube-transcript'
+ import { fetchTranscript } from 'youtube-transcript-importly'

  const lines = await fetchTranscript('jNQXAC9IVRw', { lang: 'en' })
  // [{ text: 'All right, so here we are, in front of the elephants', offset: 1200, duration: 2160, lang: 'en' }, ...]
```

This is an unofficial package by [Importly](https://www.importly.io/?utm_source=npm&utm_medium=readme&utm_campaign=youtube-transcript), a paid API. It isn't made or endorsed by the author of [youtube-transcript](https://github.com/Kakulukian/youtube-transcript). That library is free and works well on your own computer: use it there. Use this one where it gets blocked.

## The errors this is for

```
[YoutubeTranscript] 🚨 Transcript is disabled on this video (jNQXAC9IVRw)
```

```
[YoutubeTranscript] 🚨 YouTube is receiving too many requests from this IP and now requires solving a captcha to continue
```

If the same video works on your laptop, its transcript isn't disabled and your code is fine. YouTube blocks most cloud providers' addresses, so `youtube-transcript` can fail on Vercel, AWS Lambda, Google Cloud, Azure, Render, Railway, Fly.io, GitHub Actions or a VPS, often with the "disabled" error above. With this package, Importly gets the transcript and your server never contacts YouTube.

## Install

```bash
npm install youtube-transcript-importly
```

Set `IMPORTLY_API_KEY` in your server's environment. [Get an API key](https://www.importly.io/login?mode=signup&utm_source=npm&utm_medium=readme&utm_campaign=youtube-transcript): free to try, no card required. You can also pass it in code: `fetchTranscript(id, { apiKey })`.

Call it from server code only (a route handler, server action, API route or job), so the key never reaches the browser.

### In a Next.js route handler

```ts
// app/api/transcript/route.ts
import { fetchTranscript, YoutubeTranscriptError } from 'youtube-transcript-importly'

export const maxDuration = 60

export async function GET(request: Request) {
  const video = new URL(request.url).searchParams.get('v') ?? ''
  try {
    return Response.json(await fetchTranscript(video))
  } catch (error) {
    if (error instanceof YoutubeTranscriptError) return Response.json({ error: error.message }, { status: 422 })
    throw error
  }
}
```

## What works

| youtube-transcript | Here |
| --- | --- |
| `fetchTranscript(videoId, { lang })` and `YoutubeTranscript.fetchTranscript()` | Same |
| A video ID or a YouTube URL | Same, and Shorts and live links too |
| `{ text, offset, duration, lang }` | Same, with times in milliseconds, as in youtube-transcript 1.3 |
| `YoutubeTranscriptDisabledError`, `YoutubeTranscriptVideoUnavailableError`, `YoutubeTranscriptNotAvailableLanguageError`, ... | Same names and messages. Import them from this package |
| `import` and `require`, TypeScript types | Same. No dependencies |

## What's different

- The `fetch` option is accepted and not used. You can remove it.
- `lang: 'en'` also matches `en-GB`, `pt` also matches `pt-BR`, and so on. Each line's `lang` says which one you got.
- When a video has both uploaded and automatic captions in a language, you get the uploaded ones.
- A line of text that YouTube breaks in two comes back on one line.
- In automatic captions, a line's `duration` ends when the next line starts. In youtube-transcript, lines overlap.
- Problems with your Importly account, such as a wrong key or no credit left, throw `ImportlyError` with a `code`, rather than a `YoutubeTranscriptError`, so they don't look like a video without captions.
- Needs Node 20 or later.

## Price

$0.003 for each transcript. A video without captions, or without the language you asked for, costs nothing. This package only reads captions and never runs speech-to-text.

For videos with no captions, other sites (TikTok, X, Instagram, podcasts and 1,000+ more) or the video file itself, use the [Importly API](https://www.importly.io/docs?utm_source=npm&utm_medium=readme&utm_campaign=youtube-transcript) with the same key.

## Links

- [Importly docs](https://www.importly.io/docs?utm_source=npm&utm_medium=readme&utm_campaign=youtube-transcript)
- [Pricing](https://www.importly.io/pricing?utm_source=npm&utm_medium=readme&utm_campaign=youtube-transcript)
- On Python? [`youtube-transcript-api-importly`](https://pypi.org/project/youtube-transcript-api-importly/)
- Support: support@importly.io. Please don't report problems with this package to youtube-transcript.

MIT licensed.
