# Importly plugin for Claude

Add video and audio link support to your app: files, transcripts and metadata from YouTube, TikTok, X, podcasts and 1,000+ other sites, through the [Importly API](https://www.importly.io/docs).

## What's inside

- **Skills**
  - `add-video-transcripts-downloads`: builds Importly into your app (backend route, webhook, polling fallback, one test call).
  - `video-transcript-to-markdown`: turns a media link into clean, timestamped Markdown for RAG, search or an LLM prompt.
- **MCP server** `importly` at `https://mcp.importly.io/mcp`, signed in with your Importly account (OAuth). No API key is stored in the plugin.

## Services the plugin talks to

- `https://mcp.importly.io/mcp`: the Importly MCP server (the declared connector).
- `https://api.importly.io`: the Importly REST API. The skills write server code that calls it and run one test request with your API key, which you put in your app's server environment yourself. The skills never ask for the key in chat.
- `https://www.importly.io`: the Importly docs and setup guide, read for reference.

All three are run by Importly. Data handling is described in the [privacy policy](https://www.importly.io/privacy): downloaded files are deleted after 7 days; job history, transcripts and metadata are kept while your account is open.

## Get started

Sign up free at [importly.io](https://www.importly.io) (no card required), then ask Claude to add video links to your app.

Support: [importly.io/docs](https://www.importly.io/docs) · support@importly.io
