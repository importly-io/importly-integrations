# Changelog

## 0.3.0

0.2.0 never reached npm (its publish failed), so its changes below ship in this version too.

- Transcript > Get: the **Source** option is replaced by **Mode**: **Auto** (the default: captions, else speech-to-text), **Captions Only** (never pays for speech-to-text) or **Speech-to-Text**. The own-key speech-to-text choices are gone; the API turns them down. Without a Mode, a video with no captions is now transcribed ($0.01 per minute) instead of failing: pick **Captions Only** or set **Max Cost (USD)** to keep the old cost. Workflows saved with the old Source keep their choice.
- Transcript > Get: new **Speaker Labels** and **Max Speakers** options. **Language** is detected when left empty.
- Media > Import: new **Audio Format** option (MP3, M4A, Opus, WAV, FLAC or the original audio) for Audio Only imports.
- Media > Import: new **Transcript Mode**, **Transcript Speaker Labels** and **Transcript Max Speakers** options. The transcript options now need **Include Transcript**, and **Audio Format** needs **Format: Audio Only**; the node says so before starting a job.
- Media > Import: when the file is ready before its transcript, the node keeps waiting for the transcript until the timeout, then outputs the file with `transcript.status` `running` (read it later with Job > Get Status). A skipped transcript comes through with its `reason`.
- A failed job says whether retrying can help, and when.
- The transcripts template asks for captions only, as its notes describe.

## 0.2.0 (not published)

- Transcript > Get: new **Source** option to fall back to speech-to-text when there are no captions (replaced by **Mode** in 0.3.0).
- Media > Import: new **Compatible Codecs (H.264/AAC)** option.
- Failed jobs say which node option fixes them (no captions, over the cost cap); a rejected key says so in the credential test.
- Jobs are checked after 1, 2 and 4 seconds before the poll interval, so quick jobs return sooner.
- Templates: the Sheets workflow keeps going when one link fails; the S3 workflow names videos by ID.
- README links the templates.

## 0.1.0

- First release: Media > Import (optionally as a binary file), Transcript > Get, Metadata > Get and Get Basic, Job > Get Status, Account > Get Balance.
- Wait for completion with a poll interval and timeout, or return the job ID right away and get the result at a webhook URL.
- Three workflow templates in `templates/`.
