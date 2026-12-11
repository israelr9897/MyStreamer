# My Streamer — project guide

## What this project does

This workspace contains a NestJS API for a Hebrew live-stream landing page. The API retrieves FreeTV's sections, skips the first (home) section, and maps live channels from the remaining sections into categories using each section's `title`. It returns metadata for all channels and fetches a channel's playlist only when the player asks for it.

The browser frontend is the sibling project `../my-streamer`. Its own `AGENTS.md` contains frontend-specific guidance.

## Backend structure

- `src/main.ts` — creates the NestJS app, enables CORS, optionally logs HTTP method/path/status/duration, and starts the server.
- `src/app.module.ts` — root NestJS module.
- `src/config/env.ts` — reads and validates environment configuration, applies development defaults, and centralizes FreeTV URLs, cache, timeout, CORS, and token path settings.
- `src/streams/streams.controller.ts` — HTTP routes under `/api/streams`.
- `src/streams/streams.service.ts` — channel filtering, categories, and API response mapping.
- `src/streams/freetv.service.ts` — FreeTV requests, response parsing, playlist extraction, caching, token path insertion, HLS manifest rewriting, and the restricted media proxy.
- `src/streams/stream.types.ts` — shared stream and category response types.
- `.env.example` — safe configuration template. Copy to `.env` and add local values there.

## API routes

- `GET /api/isAlive` — lightweight component liveness probe.

- `GET /api/streams` — all live channels and categories.
- `GET /api/streams?category=<id-or-title>` — channels in one category.
- `GET /api/streams?q=<text>` — search by channel, title, tagline, or category.
- `GET /api/streams/categories` — categories represented by live channels.
- `GET /api/streams/:id` — channel details and lazily fetched playback URLs.
- `GET /api/streams/:id/media/:assetKey` — short-lived proxy route for that channel's playlist and media resources.

The list route does not request a playlist for every channel. Metadata and playback results are held in an in-memory cache. The playlist and section requests use a configurable timeout.

## Configuration

Copy `.env.example` to `.env`. The backend reads these settings:

- `PORT` — HTTP port (default `3001`).
- `HTTP_REQUEST_LOGGING` — request log switch (`true` unless set to `false`).
- `CORS_ORIGINS` — comma-separated browser origins. Development defaults allow common local Vite/preview origins; production defaults to no cross-origin origins.
- `FREETV_SECTIONS_URL` — sections endpoint.
- `FREETV_PLAYLIST_URL` — playlist endpoint template containing `{id}`.
- `FREETV_STREAM_TOKEN` — optional token inserted into matching playback URL paths.
- `FREETV_STREAM_TOKEN_HOST` — host whose URLs may receive the token.
- `FREETV_STREAM_TOKEN_PATH_PREFIX` — path prefix after which the token is inserted.
- `FREETV_MEDIA_ALLOWED_HOSTS` — comma-separated exact host allowlist for upstream HLS media.
- `FREETV_REQUEST_TIMEOUT_MS` — positive request timeout in milliseconds.
- `FREETV_CACHE_TTL_SECONDS` — positive in-memory cache lifetime in seconds.

The frontend uses `VITE_API_BASE_URL` in its own `.env` for the API origin. All `VITE_` values are public in the built browser app and must not contain secrets.

## Local development

Requires Node.js 20 or later.

```powershell
npm install
npm run start:dev
```

Other backend commands: `npm run build`, `npm run typecheck`, and `npm run start:prod`.

Frontend commands, run from `../my-streamer`: `npm.cmd run dev` and `npm.cmd run build`.

## Security and repository hygiene

- `.env` is ignored by Git; only commit `.env.example` with empty or non-sensitive placeholders.
- Never print or log `FREETV_STREAM_TOKEN`. Playback manifests and media segments pass through the backend; manifests are rewritten to local API URLs so the tokenized upstream URL stays server-side. Browser-visible proxy keys are random, channel-bound, short-lived resource references, not the FreeTV token.
- The proxy accepts only HTTPS media URLs on `FREETV_MEDIA_ALLOWED_HOSTS` and within the configured token path prefix. Do not make it accept arbitrary client-provided URLs.
- Proxy resource mappings are held in process memory. Multiple backend instances need sticky routing or a shared mapping store.
- The FreeTV media host may enforce its own authorization/CORS policy; API CORS does not change media-server authorization.
- Do not commit credentials, private keys, personal data, local logs, `node_modules`, or build output.
- Treat provider text as untrusted input; render it as text in the frontend and allow only HTTP(S) URLs for playback/images/outbound links.

## Notes for changes

When changing API response shapes, update the frontend consumer and both project guides. When changing environment variables, update `src/config/env.ts` and `.env.example`. Keep request logs free of query secrets and never include token values in errors.

