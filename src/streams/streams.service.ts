import { Injectable, NotFoundException } from '@nestjs/common';
import { FreeTvService } from './freetv.service';
import { Stream, StreamCategory } from './stream.types';

@Injectable()
export class StreamsService {
  constructor(private readonly freeTv: FreeTvService) {}

  async findCategories(): Promise<StreamCategory[]> {
    const channels = await this.freeTv.getChannels();
    const categories = new Map<string, StreamCategory>();
    for (const channel of channels) {
      const id = this.categoryId(channel.category);
      if (!categories.has(id)) categories.set(id, { id, label: channel.category });
    }
    return [...categories.values()];
  }

  async findAll(category?: string, query?: string) {
    const [channels, categories] = await Promise.all([this.freeTv.getChannels(), this.findCategories()]);
    const normalizedCategory = category?.trim().toLocaleLowerCase('he');
    const normalizedQuery = query?.trim().toLocaleLowerCase('he');
    const items = channels.map((channel) => this.toStream(channel)).filter((stream) => {
      const categoryMatches = !normalizedCategory || normalizedCategory === 'all' ||
        stream.category === normalizedCategory || stream.categoryLabel.toLocaleLowerCase('he') === normalizedCategory;
      const searchText = `${stream.title} ${stream.channelName} ${stream.channelTagline} ${stream.categoryLabel}`.toLocaleLowerCase('he');
      const queryMatches = !normalizedQuery || searchText.includes(normalizedQuery);
      return categoryMatches && queryMatches;
    });

    return { items, total: items.length, categories };
  }

  async findOne(id: string): Promise<Stream> {
    const channel = (await this.freeTv.getChannels()).find((item) => item.id === id);
    if (!channel) throw new NotFoundException(`Stream "${id}" was not found`);
    return { ...this.toStream(channel), ...(await this.freeTv.getPlayback(id)) };
  }

  private toStream(channel: Awaited<ReturnType<FreeTvService['getChannels']>>[number]): Stream {
    const categoryLabel = channel.category;
    const channelName = channel.channelName;
    return {
      id: channel.id,
      title: channel.title,
      channelName,
      channelTagline: channel.channelTagline,
      category: this.categoryId(categoryLabel),
      categoryLabel,
      isLive: true,
      viewerCount: 0,
      quality: 'LIVE',
      playbackUrl: channel.playbackUrl,
      playbackUrls: channel.playbackUrls,
      imageUrl: channel.imageUrl,
      watchUrl: channel.watchUrl,
      avatar: [...channelName][0] ?? '?',
    };
  }

  private categoryId(label: string): string {
    return label.toLocaleLowerCase('he').trim().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'other';
  }
}
