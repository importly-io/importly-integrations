# importly-sdk

The official JavaScript and TypeScript client for the [Importly API](https://www.importly.io/?utm_source=npm&utm_medium=readme&utm_campaign=importly-sdk). Turn any video or audio link (YouTube, TikTok, X, Instagram, podcasts and 1,000+ other sites) into files, clips, transcripts and metadata.

```ts
import { Importly } from 'importly-sdk'

const importly = new Importly() // reads IMPORTLY_API_KEY

const { text } = await importly.transcribe(videoUrl)
const { mediaUrl } = await importly.clip(videoUrl, { start: '38:26', end: '38:50' })
```

Each call resolves to the finished result. The client waits for the job, retries safely and throws typed errors.

## Install

```bash
npm install importly-sdk
```

Set `IMPORTLY_API_KEY` in your server's environment. [Get an API key](https://www.importly.io/login?mode=signup&utm_source=npm&utm_medium=readme&utm_campaign=importly-sdk): free to try, no card required.

> **Use it on your server only.** Anyone who has your API key can spend your credit. Never put it in browser code, a mobile app, or an environment variable your framework sends to the browser (`NEXT_PUBLIC_`, `VITE_`). Call the client from a route handler, server action or background job, and have your frontend call that.

It has no dependencies, works with `import` and `require`, and runs on Node.js 20 or later, Bun, Deno, Cloudflare Workers and other edge runtimes. Where there's no `process.env`, pass the key: `new Importly({ apiKey: env.IMPORTLY_API_KEY })`.

## What it does

| Call | Resolves to | Price |
| --- | --- | --- |
| `transcribe(url, options)` | `text`, and every line with its time in `data.segments` | $0.003 from captions, $0.01 a minute for speech-to-text |
| `import(url, options)` | The video or audio file: `mediaUrl`, a link valid for 7 days | $0.002 per MB, at least $0.01 |
| `clip(url, { start, end })` | The same, for just that part | The same, for the part |
| `metadata(url)` | Title, uploader, stats, and the cost of each download quality | $0.003 |
| `basicMetadata(url)` | Title, duration, thumbnail and `isLive`, faster | $0.003 |
| `collection(url, options)` | The items of a playlist, channel, profile or podcast feed, page by page | $0.003 a page |
| `balance()` | Your remaining credit | Free |

Options and results have the same names as in the [API reference](https://www.importly.io/docs/api-reference?utm_source=npm&utm_medium=readme&utm_campaign=importly-sdk), and your editor completes them. Every result also has its `jobId`.

```ts
// Audio only, with a transcript
const episode = await importly.import(url, { includeVideo: false, includeTranscript: true })

// Who said what
const interview = await importly.transcribe(url, { speakerLabels: true })

// Several parts of one video, each as its own file
const { clips } = await importly.import(url, {
  clips: [{ start: 60, end: 85.5 }, { start: 300, end: 330 }],
  videoQuality: '1080p',
})
for (const clip of clips) {
  if (clip.status === 'completed') console.log(clip.result.mediaUrl)
  if (clip.status === 'failed') console.log(clip.code, clip.message) // one failed clip doesn't stop the others
}
```

### Playlists and channels

```ts
// Every page. Each is charged when it's fetched, so stopping early costs less
for await (const page of importly.collection(channelUrl, { limit: 200 })) {
  for (const item of page.items) console.log(item.title, item.url)
}

// Or item by item
for await (const item of importly.collection(channelUrl, { limit: 200 }).items()) { ... }

// Or one page, with nextCursor for the next
const page = await importly.collection(channelUrl)
```

## Cap what a link can cost

When your users choose the links, one of them will paste a ten-hour video. Set `maxCostDollars` on every call that takes a user's link:

```ts
await importly.transcribe(userUrl, { maxCostDollars: 0.5 })
await importly.import(userUrl, { maxCostDollars: 0.1 })
```

The price is checked before the work starts. Over your cap, the call throws a `JobFailedError` with the code `MAX_COST_EXCEEDED`, and `error.details` has the estimate when there is one. A transcript turned down this way is free, and an import costs $0.003 for the price check. The client also refuses a cap that isn't a number, such as `Number(process.env.MISSING)`, rather than run without one.

## Errors

Everything thrown is an `ImportlyError`:

```ts
import { ImportlyError } from 'importly-sdk'

try {
  await importly.import(url)
} catch (error) {
  if (!(error instanceof ImportlyError)) throw error
  error.code             // 'VIDEO_PRIVATE', 'INSUFFICIENT_BALANCE', ...
  error.message          // what went wrong, in plain English
  error.retryable        // can the same request succeed later?
  error.retryAfterSeconds // how long to wait first, when known
  error.documentationUrl // the page that explains it
  error.jobId            // when a job was started
  error.details          // everything else the API said
}
```

| Class | When |
| --- | --- |
| `JobFailedError` | The job ran and failed: a private video, a cost over your cap |
| `InsufficientBalanceError` | Your balance is too low to start |
| `RateLimitError` | Too many requests or jobs at once, for longer than the client waits by itself |
| `AuthenticationError` | The API key is missing or wrong |
| `APIError` | Any other refusal, such as an invalid link. The three above are kinds of `APIError` too |
| `APIConnectionError` | The API couldn't be reached |
| `WaitTimeoutError` | The job is still running after `timeoutMs` |
| `WebhookVerificationError` | A webhook's signature is wrong |

## Retries, timeouts and cancelling

- **Retries.** A dropped connection, a server error or a short rate limit is retried twice (`new Importly({ maxRetries })`). Every submit carries an idempotency key, so a retry never starts or charges a second job. To cover retries of your own code too, such as a queue running a task again, pass your own `idempotencyKey` (one per job, for example your row's id). A job that failed isn't run again for you: check `error.retryable`.
- **Timeouts.** A call waits up to 10 minutes. Change it with `timeoutMs`, on the client or on a call. The job keeps running after a `WaitTimeoutError`: pass `error.jobId` to `wait()`.
- **Cancelling.** Pass a `signal`. It stops the waiting, not the job, which still finishes and is charged.

## Long jobs and webhooks

On a serverless function that ends after a few seconds, start the job and get the result later:

```ts
const { jobId } = await importly.start('import', url, {
  maxCostDollars: 0.1,
  webhookUrl: 'https://example.com/webhooks/importly',
})

await importly.get('import', jobId)  // its status now: queued, running, completed or failed
await importly.wait('import', jobId) // the finished result
```

The job types are `import`, `transcribe`, `metadata`, `basic-metadata` and `collection`. A clip is an `import` with `clip: { start, end }`.

Check each webhook's signature with the signing secret from your [API key page](https://www.importly.io/dashboard/api-key):

```ts
import { verifyWebhook } from 'importly-sdk'

export async function POST(request: Request) {
  const { data } = await verifyWebhook({
    payload: await request.text(), // the raw body, not parsed JSON
    signature: request.headers.get('importly-signature'),
    secret: process.env.IMPORTLY_WEBHOOK_SECRET!,
  }) // throws WebhookVerificationError when it isn't from Importly

  if (data.status === 'failed') await markFailed(data.jobId, data.code)
  else if (data.type === 'transcribe') await saveTranscript(data.jobId, data.text)
  return new Response()
}
```

In Express, use `express.raw({ type: 'application/json' })` on that route and pass `req.body`. A delivery can arrive more than once, so skip an `Importly-Webhook-Id` you've already handled.

## Links

- [Docs for this package](https://www.importly.io/docs/integrations/javascript-sdk?utm_source=npm&utm_medium=readme&utm_campaign=importly-sdk)
- [Error codes](https://www.importly.io/docs/error-handling?utm_source=npm&utm_medium=readme&utm_campaign=importly-sdk) and [pricing](https://www.importly.io/pricing?utm_source=npm&utm_medium=readme&utm_campaign=importly-sdk)
- On Python? [`importly`](https://pypi.org/project/importly/). With the Vercel AI SDK? [`importly-ai-sdk`](https://www.npmjs.com/package/importly-ai-sdk)
- Support: support@importly.io

MIT licensed.
