# tiktokapi-importly

Download TikTok videos, read their details and list a profile's videos in Python, from a server where `TikTokApi` fails with `EmptyResponseException`. It keeps TikTokApi's names, with no browser to install and no `ms_token`.

```python
import asyncio
from tiktokapi_importly import TikTokApi

async def main():
    async with TikTokApi() as api:
        video = api.video(url="https://www.tiktok.com/@nasa/video/7720719284049022221")

        info = await video.info()
        print(info["desc"], video.stats["playCount"])

        with open("video.mp4", "wb") as file:
            file.write(await video.bytes())

        async for video in api.user("nasa").videos(count=30):
            print(video.id, video.create_time, video.url)

asyncio.run(main())
```

This is an unofficial package by [Importly](https://www.importly.io/?utm_source=pypi&utm_medium=readme&utm_campaign=tiktokapi), a paid API. It isn't made or endorsed by the author of [TikTokApi](https://github.com/davidteather/TikTok-Api), and it covers only part of that library. TikTokApi is free and does much more: search, hashtags, trending, comments and sounds. Use it where it works for you.

## The error this is for

```
TikTokApi.exceptions.EmptyResponseException: None -> TikTok returned an empty response.
They are detecting you're a bot, try some of these: headless=False, browser='webkit', consider using a proxy
```

It often shows up once the same script moves from your computer to a server. With this package, Importly gets the video and your server never contacts TikTok.

## Install

```bash
pip install tiktokapi-importly
export IMPORTLY_API_KEY=...
```

[Get an API key](https://www.importly.io/login?mode=signup&utm_source=pypi&utm_medium=readme&utm_campaign=tiktokapi): free to try, no card required. You can also pass it in code: `TikTokApi(api_key="...")`.

## Coming from TikTokApi

```diff
- from TikTokApi import TikTokApi
+ from tiktokapi_importly import TikTokApi
```

You can leave `create_sessions(...)` in: it accepts the same arguments and does nothing.

| TikTokApi | Here | Price |
| --- | --- | --- |
| `api.video(url=...)`, `api.video(id=...)` | Same | Free |
| `await video.info()` | The main fields, under TikTok's names: `id`, `desc`, `createTime`, `author`, `stats`, `video`, `music`, `challenges`. Also sets `video.stats`, `video.author`, `video.create_time` and `video.hashtags` | $0.003 |
| `await video.bytes()`, `bytes(stream=True)` | The MP4 file. 720p unless you pass `video_quality="best"` or another quality | $0.002 per MB, at least $0.01, each call |
| `api.user(username).videos(count=...)` | The newest videos, with id, link, date, duration and a shortened caption. Call `info()` on one for its full caption and stats | $0.003 per 200 videos |
| Search, trending, hashtags, sounds, comments, playlists, related videos, `user.info()`, `user.liked()`, `videos(cursor=...)` | Not available: raises `NotSupportedException` | |

`tiktokapi_importly.exceptions` has `TikTokException`, `NotFoundException` (private, deleted or never existed) and `InvalidResponseException`. Problems with your Importly account, such as a wrong key or no credit left, raise [`importly`](https://pypi.org/project/importly/) errors instead.

For transcripts, audio files or other sites (YouTube, X, Instagram, podcasts and 1,000+ more), use the [`importly`](https://pypi.org/project/importly/) SDK with the same key.

## Links

- [Importly docs](https://www.importly.io/docs?utm_source=pypi&utm_medium=readme&utm_campaign=tiktokapi)
- [Pricing](https://www.importly.io/pricing?utm_source=pypi&utm_medium=readme&utm_campaign=tiktokapi)
- Support: support@importly.io. Please don't report problems with this package to TikTokApi.

MIT licensed.
