# Changelog

## Unreleased

- Transcript > Get: new **Source** option "Captions, Else Importly Speech-to-Text".
- Media > Import: new **Compatible Codecs (H.264/AAC)** option.
- Failed jobs say which node option fixes them (no captions, over the cost cap); a rejected key says so in the credential test.
- Jobs are checked after 1, 2 and 4 seconds before the poll interval, so quick jobs return sooner.
- Templates: the Sheets workflow keeps going when one link fails; the S3 workflow names videos by ID.
- README links the templates.

## 0.1.0

- First release: Media > Import (optionally as a binary file), Transcript > Get, Metadata > Get and Get Basic, Job > Get Status, Account > Get Balance.
- Wait for completion with a poll interval and timeout, or return the job ID right away and get the result at a webhook URL.
- Three workflow templates in `templates/`.
