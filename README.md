# My Streamer API

NestJS API for the landing page in `../my-streamer`. The backend reads every section returned by FreeTV, skips the first Home section, and groups all live channels by each remaining section's `title`.

## Run locally

Requires Node.js 20 or newer.

```powershell
Copy-Item .env.example .env
# Then set FREETV_STREAM_TOKEN in .env if FreeTV gave you a path token.
npm install
npm run start:dev
```

The API listens on `http://localhost:3001/api` by default. Set `CORS_ORIGINS` to a comma-separated list if the UI runs from a different origin. FreeTV results and playlist URLs are cached in memory for 60 seconds.

## Endpoints

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/streams` | All live channels under the returned categories, plus category labels |
| GET | `/api/streams/categories` | Categories derived from each channel's parent section `title` |
| GET | `/api/streams?category=<category-id>` | Filter by the generated category id or category title |
| GET | `/api/streams?q=<text>` | Search channel, title and category text |
| GET | `/api/streams/:id` | Fetch one stream and lazily load a backend playback URL |
| GET | `/api/streams/:id/media/:assetKey` | Proxy an authorized HLS playlist or media resource |

The list endpoint does not fetch 60+ playlists. The UI requests `/api/streams/:id` only when someone selects a channel to play. Playlist URLs are cached for 60 seconds. Playback manifests and segments are proxied by the backend; manifests are rewritten so the browser receives only same-origin API URLs, never the upstream tokenized URL. Media asset keys are random, channel-bound, short-lived, and stored in memory. Configure `FREETV_MEDIA_ALLOWED_HOSTS` with the exact upstream media hosts if they change. The API returns HTTP 503 if a FreeTV metadata or playlist request fails.

`FREETV_STREAM_TOKEN` is optional. When set, the token is inserted as a URL path segment after `/livehls/oil/` for the configured media host. The tokenized URL is kept server-side and is not returned to the browser or written to logs. The browser can see a short-lived random media asset key in the local proxy URL; that key is restricted to one channel/resource and is not the FreeTV token. Do not commit `.env` or log the token. The in-memory asset map is local to one process; use a shared store or sticky sessions when running multiple backend instances.
