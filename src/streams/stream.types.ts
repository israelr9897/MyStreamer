export interface StreamCategory {
  id: string;
  label: string;
}

export interface Stream {
  id: string;
  title: string;
  channelName: string;
  channelTagline: string;
  category: string;
  categoryLabel: string;
  isLive: boolean;
  viewerCount: number;
  quality: string;
  playbackUrl: string | null;
  playbackUrls: string[];
  imageUrl: string | null;
  watchUrl: string | null;
  avatar: string;
}

export interface StreamListResponse {
  items: Stream[];
  total: number;
  categories: StreamCategory[];
}
