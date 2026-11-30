# Importly API in short

Base URL `https://api.importly.io`. Every request sends `Authorization: Bearer $IMPORTLY_API_KEY` from server code. The full reference is https://www.importly.io/docs/api-reference.md; when this file and the docs differ, the docs win.

## Start a job

Each call returns at once with `{ "success": true, "data": { "jobId": "…", "status": "queued" } }`. Store `data.jobId`.

| Use case | Request | Main body fields |
| --- | --- | --- |
| Download the file | `POST /import` | `url`, `webhookUrl`, `includeVideo` / `includeAudio`, `videoQuality`, `audioQuality`, `audioFormat` (audio only: `mp3` default, `m4a`, `opus`, `original`, `wav`, `flac`), `includeTranscript` with `transcriptMode`, `transcriptLanguage`, `transcriptSpeakerLabels`, `store` (copy to the user's S3-compatible bucket), `maxCostDollars` |
| Transcript | `POST /transcribe` | `url`, `webhookUrl`, `mode` (`auto` default: captions, else speech-to-text; `captions`: captions only, never speech-to-text; `ai`: always speech-to-text), `language` (detected when left out), `speakerLabels`, `speakersExpected` (the most speakers), `maxCostDollars` |
| Full metadata | `POST /metadata` | `url`, `webhookUrl` |
| Title, duration, thumbnail | `POST /metadata/basic` | `url`, `webhookUrl` |

## Get the result

- Webhook: one `POST` to `webhookUrl` when the job finishes. Envelope `{ success, data: { jobId, type, status, …result fields } }`. `data.type` is `import`, `transcribe`, `metadata` or `basic-metadata`. Result fields sit directly on `data`.
- Polling: `GET /import/status?id=<jobId>` (likewise `/transcribe/status`, `/metadata/status`, `/metadata/basic/status`) until `data.status` is `completed` or `failed`. Result fields sit under `data.result`. Failed jobs carry `data.message` and usually `data.code`.

## Result fields

- Import: `mediaUrl` (signed link, valid 7 days), `title`, `duration`, `thumbnailUrl`, `filename`, `mimeType`, `fileSizeBytes`, `costInDollars`, `totalCostInDollars` (download plus transcript); `s3Storage: { url, bucket, key }` with `store: true`; `transcript` with `includeTranscript`, whose `status` is `completed` (the transcript), `skipped` (with `reason`, not charged) or `running` (with `transcribeJobId`: poll `/import/status` again until it's done).
- Transcribe: `text`, `language`, `duration`, `source`, and timestamped segments at `data.segments` inside the result (`{ start, end, text }`, seconds, plus `speaker` with `speakerLabels`).
- Basic metadata: `title`, `duration`, `thumbnail`.
- Metadata: the platform's own fields in snake_case (`title`, `uploader`, `upload_date`, `view_count`, `formats`, …). They vary by site.

## Errors

`400` bad input, `401` bad key, `402` balance too low, `429` rate limited (wait and retry). A failed job carries `code`, `retryable` and, when known, `retryAfterSeconds`: send it again only when `retryable` is true. A transcript job with `mode: "captions"` on media with no captions fails with `TRANSCRIPTION_PROVIDER_REQUIRED` and a price quote, at no charge; run it again with `mode: "auto"` if the user agrees to the cost. An unsupported `language` for speech-to-text is a `400`.

Pages: https://www.importly.io/docs/webhooks.md, https://www.importly.io/docs/error-handling.md, https://www.importly.io/docs/billing.md.
