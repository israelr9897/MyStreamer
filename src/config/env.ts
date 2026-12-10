const DEFAULT_CORS_ORIGINS = [
  'http://localhost:4173',
  'http://localhost:5500',
  'http://127.0.0.1:5500',
  'http://127.0.0.1:4173',
  'null',
];

function positiveInteger(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;

  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

const configuredOrigins = process.env.CORS_ORIGINS;
const defaultOrigins = process.env.NODE_ENV === 'production' ? [] : DEFAULT_CORS_ORIGINS;

const rawTokenPathPrefix = process.env.FREETV_STREAM_TOKEN_PATH_PREFIX ?? '/livehls/oil/';
const normalizedTokenPath = rawTokenPathPrefix.trim().replace(/^\/+|\/+$/g, '');
const tokenPathPrefix = normalizedTokenPath ? `/${normalizedTokenPath}/` : '/livehls/oil/';

export const config = Object.freeze({
  port: positiveInteger('PORT', 3001),
  httpRequestLogging: process.env.HTTP_REQUEST_LOGGING?.toLowerCase() !== 'false',
  corsOrigins: (configuredOrigins === undefined ? defaultOrigins : configuredOrigins.split(','))
    .map((origin) => origin.trim())
    .filter(Boolean),
  freeTv: Object.freeze({
    sectionsUrl: process.env.FREETV_SECTIONS_URL ||
      'https://web.freetv.tv/api/products/sections/main?elementsLimit=70&lang=HEB&maxRating=18&platform=BROWSER&maxResults=5',
    playlistUrl: process.env.FREETV_PLAYLIST_URL ||
      'https://web.freetv.tv/api/products/{id}/videos/playlist?platform=BROWSER&videoType=LIVE',
    streamToken: process.env.FREETV_STREAM_TOKEN?.trim() || undefined,
    streamTokenHost: process.env.FREETV_STREAM_TOKEN_HOST || 'd2cnhvalvet16a.cloudfront.net',
    mediaAllowedHosts: (process.env.FREETV_MEDIA_ALLOWED_HOSTS || process.env.FREETV_STREAM_TOKEN_HOST || 'd2cnhvalvet16a.cloudfront.net')
      .split(',')
      .map((host) => host.trim().toLowerCase())
      .filter(Boolean),
    streamTokenPathPrefix: tokenPathPrefix,
    requestTimeoutMs: positiveInteger('FREETV_REQUEST_TIMEOUT_MS', 12_000),
    cacheTtlMs: positiveInteger('FREETV_CACHE_TTL_SECONDS', 60) * 1_000,
  }),
});
