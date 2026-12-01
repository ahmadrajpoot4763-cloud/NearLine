export type AvatarColor =
  | 'teal'
  | 'slate'
  | 'amber'
  | 'sky'
  | 'rose'
  | 'emerald';

export type BannerTheme =
  | 'violet'
  | 'aurora'
  | 'midnight'
  | 'rose'
  | 'emerald'
  | 'amber';

export interface UserProfile {
  id: string;
  name: string;
  username: string;
  phone?: string;
  bio: string;
  avatarColor: AvatarColor;
  avatarImageUrl?: string | null;
  bannerTheme?: BannerTheme;
  quickLogin?: boolean;
  pinHash: string;
  salt: string;
  createdAt: number;
  updatedAt: number;
}

export type PublicUser = Omit<UserProfile, 'pinHash' | 'salt'>;

export interface SavedContact {
  id: string;
  ownerId: string;
  name: string;
  phone?: string;
  username?: string;
  createdAt: number;
}

export type FriendshipStatus = 'pending' | 'accepted';

export interface Friendship {
  id: string;
  requesterId: string;
  addresseeId: string;
  status: FriendshipStatus;
  createdAt: number;
  updatedAt: number;
}

export interface ChatMessage {
  id: string;
  pairKey: string;
  senderId: string;
  receiverId: string;
  text: string;
  imageUrl?: string | null;
  imagePath?: string | null;
  reactions?: Record<string, string>;
  createdAt: number;
  deliveredAt?: number | null;
  readAt: number | null;
  synced?: boolean;
}

export interface PostComment {
  id: string;
  authorId: string;
  text: string;
  createdAt: number;
}

export interface UserPost {
  id: string;
  authorId: string;
  caption: string;
  mediaType: 'image' | 'video';
  mediaUrl: string;
  mediaBlob?: Blob | null;
  fileName?: string;
  likedBy: string[];
  comments: PostComment[];
  createdAt: number;
  updatedAt: number;
}

export interface SyncPayload {
  version: 1;
  exportedAt: number;
  users: PublicUser[];
  friendships: Friendship[];
  messages: ChatMessage[];
  posts?: UserPost[];
}

export type ActiveTab = 'chats' | 'friends' | 'discover' | 'profile' | 'sync';

export type GlobalConnectionState = 'connected' | 'connecting' | 'offline';
