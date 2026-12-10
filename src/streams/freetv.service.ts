import { randomUUID } from 'node:crypto';
import { BadGatewayException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { config } from '../config/env';

interface CachedMediaAsset {
  channelId: string;
  upstreamUrl: string;
  lookupKey: string;
  expiresAt: number;
}

export interface ProxiedMedia {
  status: number;
  headers: Record<string, string>;
  body?: Buffer;
  stream?: ReadableStream<Uint8Array>;
  cleanup?: () => void;
}

export interface FreeTvChannel {
  id: string;
  title: string;
  category: string;
  channelName: string;
  channelTagline: string;
  imageUrl: string | null;
  watchUrl: string | null;
  playbackUrl: string | null;
  playbackUrls: string[];
}

@Injectable()
export class FreeTvService {
  private readonly logger = new Logger(FreeTvService.name);
  private cachedAt = 0;
  private cachedChannels: FreeTvChannel[] = [];
  private readonly cachedPlaybacks = new Map<string, { expiresAt: number; data: { playbackUrl: string | null; playbackUrls: string[] } }>();
  private readonly mediaAssets = new Map<string, CachedMediaAsset>();
  private readonly mediaAssetKeys = new Map<string, string>();
  private pendingLoad?: Promise<FreeTvChannel[]>;

  async getChannels(): Promise<FreeTvChannel[]> {
    if (Date.now() - this.cachedAt < config.freeTv.cacheTtlMs) return this.cachedChannels;
    if (this.pendingLoad) return this.pendingLoad;

    this.pendingLoad = this.loadChannels();
    try {
      this.cachedChannels = await this.pendingLoad;
      this.cachedAt = Date.now();
      return this.cachedChannels;
    } finally {
      this.pendingLoad = undefined;
    }
  }

  async getPlayback(id: string): Promise<{ playbackUrl: string | null; playbackUrls: string[] }> {
    const cached = this.cachedPlaybacks.get(id);
    if (cached && cached.expiresAt > Date.now()) return cached.data;

    try {
      const channel = (await this.getChannels()).find((item) => item.id === id);
      if (!channel) throw new Error(`Unknown FreeTV channel ${id}`);
      const playlist = await this.getPlaylist(id);
      const upstreamUrl = this.extractPlaybackUrls(playlist)
        .map((url) => this.addStreamToken(url))
        .find((url) => this.isAllowedMediaUrl(url));
      const playbackUrl = upstreamUrl ? this.registerMediaAsset(id, upstreamUrl) : null;
      const data = { playbackUrls: playbackUrl ? [playbackUrl] : [], playbackUrl };
      this.cachedPlaybacks.set(id, { expiresAt: Date.now() + config.freeTv.cacheTtlMs, data });
      this.logger.log(`Loaded playback sources for channel ${id}`);
      return data;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown FreeTV playlist error';
      this.logger.error(`FreeTV playback request failed for channel ${id}: ${message}`);
      throw new ServiceUnavailableException(`Could not load FreeTV playback for channel ${id}`);
    }
  }

  async proxyMedia(channelId: string, assetKey: string, range?: string, clientSignal?: AbortSignal): Promise<ProxiedMedia> {
    const asset = this.mediaAssets.get(assetKey);
    if (!asset || asset.channelId !== channelId || asset.expiresAt <= Date.now()) {
      this.deleteMediaAsset(assetKey);
      throw new NotFoundException('Playback resource expired or not found');
    }
    asset.expiresAt = Date.now() + config.freeTv.cacheTtlMs;

    let cleanup = () => {};
    try {
      const fetched = await this.fetchMedia(asset.upstreamUrl, range, clientSignal);
      const upstream = fetched.response;
      cleanup = fetched.cleanup;
      if (!upstream.ok && upstream.status !== 206) {
        this.logger.warn(`Media request for channel ${channelId} returned HTTP ${upstream.status}`);
        throw new BadGatewayException('The upstream media server rejected the request');
      }

      const contentType = upstream.headers.get('content-type') ?? '';
      const isManifest = /mpegurl|\.m3u8/i.test(contentType) || /\.m3u8(?:[?#]|$)/i.test(asset.upstreamUrl);
      const headers: Record<string, string> = {};
      for (const header of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control']) {
        const value = upstream.headers.get(header);
        if (value) headers[header] = value;
      }

      if (isManifest) {
        const manifest = await upstream.text();
        if (manifest.length > 2_000_000) throw new BadGatewayException('The upstream playlist is too large');
        delete headers['content-length'];
        cleanup();
        cleanup = () => {};
        return {
          status: upstream.status,
          headers: { ...headers, 'content-type': 'application/vnd.apple.mpegurl; charset=utf-8' },
          body: Buffer.from(this.rewriteManifest(channelId, asset.upstreamUrl, manifest), 'utf8'),
        };
      }

      if (!upstream.body) throw new BadGatewayException('The upstream media response was empty');
      const proxied: ProxiedMedia = { status: upstream.status, headers, stream: upstream.body, cleanup };
      cleanup = () => {};
      return proxied;
    } catch (error) {
      cleanup();
      if (error instanceof BadGatewayException) throw error;
      const code = error && typeof error === 'object' && 'cause' in error
        ? String((error as { cause?: { code?: unknown } }).cause?.code ?? 'upstream error')
        : 'upstream error';
      this.logger.error(`Media proxy failed for channel ${channelId}: ${code}`);
      throw new BadGatewayException('Could not load the playback resource');
    }
  }

  private async fetchMedia(
    url: string,
    range?: string,
    clientSignal?: AbortSignal,
  ): Promise<{ response: Response; cleanup: () => void }> {
    const controller = new AbortController();
    const abortWithClient = () => controller.abort(clientSignal?.reason);
    if (clientSignal?.aborted) abortWithClient();
    else clientSignal?.addEventListener('abort', abortWithClient, { once: true });
    const cleanup = () => clientSignal?.removeEventListener('abort', abortWithClient);

    try {
    let currentUrl = url;
    for (let redirects = 0; redirects <= 4; redirects++) {
      this.assertAllowedMediaUrl(currentUrl);
      const timeout = setTimeout(
        () => controller.abort(new DOMException('Upstream response headers timed out', 'TimeoutError')),
        config.freeTv.requestTimeoutMs,
      );
      let upstream: Response;
      try {
        upstream = await fetch(currentUrl, {
          headers: { accept: '*/*', ...(range ? { range } : {}) },
          redirect: 'manual',
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timeout);
      }
      if (![301, 302, 303, 307, 308].includes(upstream.status)) return { response: upstream, cleanup };
      const location = upstream.headers.get('location');
      if (!location || redirects === 4) throw new BadGatewayException('The upstream media redirect was invalid');
      await upstream.body?.cancel();
      currentUrl = new URL(location, currentUrl).toString();
    }
    throw new BadGatewayException('Too many upstream media redirects');
    } catch (error) {
      cleanup();
      throw error;
    }
  }

  private rewriteManifest(channelId: string, manifestUrl: string, manifest: string): string {
    return manifest.split(/\r?\n/).map((line) => {
      if (!line) return line;
      if (line.startsWith('#')) {
        return line.replace(/URI="([^"]+)"/g, (_match, uri: string) => {
          if (uri.startsWith('data:')) return `URI="${uri}"`;
          return `URI="${this.registerMediaReference(channelId, manifestUrl, uri)}"`;
        });
      }
      return this.registerMediaReference(channelId, manifestUrl, line.trim());
    }).join('\n');
  }

  private registerMediaReference(channelId: string, baseUrl: string, reference: string): string {
    const upstreamUrl = this.addStreamToken(new URL(reference, baseUrl).toString());
    this.assertAllowedMediaUrl(upstreamUrl);
    return this.registerMediaAsset(channelId, upstreamUrl);
  }

  private registerMediaAsset(channelId: string, upstreamUrl: string): string {
    this.assertAllowedMediaUrl(upstreamUrl);
    this.pruneMediaAssets();
    const lookupKey = `${channelId}\u0000${upstreamUrl}`;
    const existingKey = this.mediaAssetKeys.get(lookupKey);
    const existing = existingKey ? this.mediaAssets.get(existingKey) : undefined;
    if (existingKey && existing && existing.expiresAt > Date.now()) {
      existing.expiresAt = Date.now() + config.freeTv.cacheTtlMs;
      return `/api/streams/${encodeURIComponent(channelId)}/media/${existingKey}`;
    }
    if (existingKey) this.mediaAssetKeys.delete(lookupKey);

    const key = randomUUID();
    this.mediaAssets.set(key, {
      channelId,
      upstreamUrl,
      lookupKey,
      expiresAt: Date.now() + config.freeTv.cacheTtlMs,
    });
    this.mediaAssetKeys.set(lookupKey, key);
    return `/api/streams/${encodeURIComponent(channelId)}/media/${key}`;
  }

  private deleteMediaAsset(key: string): void {
    const asset = this.mediaAssets.get(key);
    this.mediaAssets.delete(key);
    if (asset && this.mediaAssetKeys.get(asset.lookupKey) === key) {
      this.mediaAssetKeys.delete(asset.lookupKey);
    }
  }

  private pruneMediaAssets(): void {
    const now = Date.now();
    for (const [key, asset] of this.mediaAssets) {
      if (asset.expiresAt <= now) this.deleteMediaAsset(key);
    }
    if (this.mediaAssets.size > 20_000) {
      const oldest = [...this.mediaAssets.keys()].slice(0, this.mediaAssets.size - 15_000);
      for (const key of oldest) this.deleteMediaAsset(key);
    }
  }

  private isAllowedMediaUrl(rawUrl: string): boolean {
    try {
      const url = new URL(rawUrl);
      return url.protocol === 'https:' &&
        !url.username && !url.password &&
        config.freeTv.mediaAllowedHosts.includes(url.hostname.toLowerCase()) &&
        url.pathname.startsWith(config.freeTv.streamTokenPathPrefix);
    } catch {
      return false;
    }
  }

  private assertAllowedMediaUrl(rawUrl: string): void {
    if (!this.isAllowedMediaUrl(rawUrl)) {
      throw new BadGatewayException('The upstream playlist referenced an unsupported media host or path');
    }
  }

  private async loadChannels(): Promise<FreeTvChannel[]> {
    try {
      const sectionResponse = await fetch(config.freeTv.sectionsUrl, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(config.freeTv.requestTimeoutMs),
      });
      if (!sectionResponse.ok) throw new Error(`Sections endpoint returned ${sectionResponse.status}`);
      const sectionData: unknown = await sectionResponse.json();
      const channels = this.findChannelCandidates(sectionData);
      const categories = new Set(channels.map(({ category }) => category));
      this.logger.log(`Loaded ${channels.length} live channels in ${categories.size} categories from FreeTV`);

      return channels;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown FreeTV API error';
      this.logger.error(`FreeTV request failed: ${message}`);
      throw new ServiceUnavailableException(`Could not load live channels from FreeTV: ${message}`);
    }
  }

  private async getPlaylist(id: string): Promise<unknown> {
    const url = config.freeTv.playlistUrl.replace('{id}', encodeURIComponent(id));
    const response = await fetch(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(config.freeTv.requestTimeoutMs),
    });
    if (!response.ok) {
      this.logger.warn(`FreeTV playlist request for channel ${id} returned HTTP ${response.status}`);
      throw new Error(`Playlist endpoint for ${id} returned ${response.status}`);
    }
    return response.json();
  }

  private findChannelCandidates(data: unknown) {
    const found: FreeTvChannel[] = [];
    if (!Array.isArray(data)) return found;

    for (const [sectionIndex, sectionValue] of data.entries()) {
      if (sectionIndex === 0 || !sectionValue || typeof sectionValue !== 'object' || Array.isArray(sectionValue)) continue;
      const section = sectionValue as Record<string, unknown>;
      const category = this.firstString(section, ['title'])?.trim();
      if (!category || !Array.isArray(section.elements)) continue;

      for (const elementValue of section.elements) {
        if (!elementValue || typeof elementValue !== 'object' || Array.isArray(elementValue)) continue;
        const element = elementValue as Record<string, unknown>;
        const productValue = element.item;
        if (!productValue || typeof productValue !== 'object' || Array.isArray(productValue)) continue;
        const product = productValue as Record<string, unknown>;
        const id = product.id;
        const title = this.firstString(product, ['title']);
        const isLiveProduct = String(product.type ?? product.type_ ?? '').toUpperCase() === 'LIVE';
        const isChannel = typeof product.publicUid === 'string' || typeof product.webUrl === 'string';
        if ((typeof id !== 'string' && typeof id !== 'number') || !title || !isLiveProduct || !isChannel) continue;

        found.push({
          id: String(id),
          title,
          category,
          channelName: this.firstString(product, ['channelName', 'channelTitle', 'brandName', 'name']) ?? title,
          channelTagline: this.firstString(product, ['description', 'subtitle', 'tagline']) ?? '',
          imageUrl: this.findImage(product),
          watchUrl: this.firstString(product, ['webUrl']) ?? null,
          playbackUrl: null,
          playbackUrls: [],
        });
      }
    }

    return found;
  }

  private firstString(item: Record<string, unknown>, keys: string[]): string | undefined {
    for (const key of keys) {
      const value = item[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return undefined;
  }

  private findImage(item: Record<string, unknown>): string | null {
    const direct = this.firstString(item, ['imageUrl', 'thumbnailUrl', 'posterUrl', 'logoUrl']);
    if (direct) return direct;
    for (const key of ['image', 'thumbnail', 'poster', 'logo']) {
      const value = item[key];
      if (typeof value === 'string') return value;
      if (value && typeof value === 'object') {
        const nested = this.firstString(value as Record<string, unknown>, ['url', 'src', 'href']);
        if (nested) return nested;
      }
    }
    const images = item.images;
    if (images && typeof images === 'object') {
      const imageSets = images as Record<string, unknown>;
      for (const aspect of ['16x9', '1x1', '3x4']) {
        const entries = imageSets[aspect];
        if (Array.isArray(entries) && entries[0] && typeof entries[0] === 'object') {
          const url = this.firstString(entries[0] as Record<string, unknown>, ['url', 'src']);
          if (url) return this.normalizeUrl(url);
        }
      }
    }
    return null;
  }

  private normalizeUrl(url: string): string {
    return url.startsWith('//') ? `https:${url}` : url;
  }

  private addStreamToken(rawUrl: string): string {
    const token = config.freeTv.streamToken;
    if (!token) return rawUrl;

    const url = new URL(rawUrl);
    if (url.hostname !== config.freeTv.streamTokenHost) return rawUrl;

    const pathPrefix = config.freeTv.streamTokenPathPrefix;
    if (!url.pathname.startsWith(pathPrefix)) return rawUrl;

    const tokenSegment = encodeURIComponent(token);
    const remainingPath = url.pathname.slice(pathPrefix.length);
    if (remainingPath === tokenSegment || remainingPath.startsWith(`${tokenSegment}/`)) return rawUrl;

    url.pathname = `${pathPrefix}${tokenSegment}/${remainingPath}`;
    return url.toString();
  }

  private extractPlaybackUrls(data: unknown): string[] {
    const urls = new Set<string>();
    const visited = new Set<object>();
    const walk = (value: unknown, key = '') => {
      if (typeof value === 'string') {
        const isUrlField = /url|uri|src|manifest|stream|hls|dash/i.test(key);
        const isStreamingUrl = /\.m3u8(?:[?#]|$)|\.mpd(?:[?#]|$)|\.mp4(?:[?#]|$)/i.test(value);
        if ((/^https?:\/\//i.test(value) || value.startsWith('//')) && (isUrlField || isStreamingUrl)) {
          urls.add(this.normalizeUrl(value));
        }
        return;
      }
      if (!value || typeof value !== 'object' || visited.has(value)) return;
      visited.add(value);
      if (Array.isArray(value)) {
        for (const entry of value) walk(entry, key);
      } else {
        for (const [childKey, child] of Object.entries(value)) walk(child, childKey);
      }
    };
    const sources = data && typeof data === 'object'
      ? (data as Record<string, unknown>).sources
      : undefined;
    if (sources) walk(sources);
    return [...urls].sort((left, right) => this.playbackPriority(left) - this.playbackPriority(right));
  }

  private playbackPriority(url: string): number {
    if (/\.m3u8(?:[?#]|$)|\/livehls\//i.test(url)) return 0;
    if (/\.mpd(?:[?#]|$)|dash/i.test(url)) return 1;
    return 2;
  }
}
