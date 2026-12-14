# importly-ai-sdk

Importly tools for the [Vercel AI SDK](https://ai-sdk.dev): let your model turn any video or audio link into a file, a transcript or metadata.

Works with links from YouTube, TikTok, X, Instagram, Vimeo, podcasts and 1,000+ other sites, including from servers where downloads usually get blocked.

## Install

```bash
npm install importly-ai-sdk ai zod
```

Set `IMPORTLY_API_KEY` in your environment, or pass `apiKey` to `importlyTools()`.

## Example

```ts
import { generateText, isStepCount } from 'ai'
import { importlyTools } from 'importly-ai-sdk'

const { text } = await generateText({
  model: 'openai/gpt-5', // any model with tool calling
  tools: importlyTools(),
  stopWhen: isStepCount(5),
  prompt: 'Summarize https://www.youtube.com/watch?v=UNP03fDSj1U with timestamps for each part.',
})
console.log(text)
```

On AI SDK 5 and 6 the stop condition is `stepCountIs(5)`.

## Tools

| Tool | What the model gets | Price |
| --- | --- | --- |
| `importMedia` | A download URL for the video or audio file (valid for 7 days), with filename, type, size and duration. Options: `videoQuality`, `audioQuality`, `audioFormat`, `includeVideo: false` for audio only, and `clip: { start, end }` for just part of it | $0.002 per MB ($0.01 minimum) |
| `getTranscript` | The full text plus timestamped segments. Uses captions when the media has them, speech-to-text when it doesn't. Options: `language`, `clip`, `speakerLabels` | $0.003 from captions, $0.01 per minute of speech-to-text |
| `getMetadata` | Title, description, duration, uploader, upload date, view and like counts, thumbnail, tags, chapters, caption languages, and the size and price of each download quality | $0.003 |

Use just some of them:

```ts
import { getTranscriptTool, getMetadataTool } from 'importly-ai-sdk'

const tools = { getTranscript: getTranscriptTool(), getMetadata: getMetadataTool() }
```

## Options

`importlyTools(options)` and each tool creator take:

| Option | Default |
| --- | --- |
| `apiKey` | `process.env.IMPORTLY_API_KEY` |
| `baseUrl` | `https://api.importly.io` |
| `timeoutMs`: how long a tool call waits for its job | `600000` (10 minutes) |
| `pollIntervalMs`: how often to check a running job | `3000` (`2000` for metadata) |
| `maxTranscriptChars`: cut long transcripts here to fit the model's context | `40000` |

When a job fails (a private video, a cost cap hit), the tool throws an `ImportlyError` whose message says why, and the AI SDK hands that message to the model.

## Pricing

Free to try, no card required: get an API key at https://www.importly.io/login?mode=signup&utm_source=npm&utm_medium=readme&utm_campaign=ai-sdk

Then pay per use from credits. Docs: https://www.importly.io/docs

## License

MIT
