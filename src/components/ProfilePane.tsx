import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Check,
  Download,
  Film,
  Heart,
  ImagePlus,
  MessageCircle,
  Palette,
  Pencil,
  Send,
  Share2,
  Sparkles,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import type { AvatarColor, BannerTheme, Friendship, PublicUser, UserPost } from '../types';
import { AVATAR_COLORS, Avatar } from './Avatar';

interface ProfilePaneProps {
  currentUser: PublicUser;
  allUsers: PublicUser[];
  friendships: Friendship[];
  posts: UserPost[];
  onUpdateProfile: (updates: {
    name: string;
    bio: string;
    avatarColor: AvatarColor;
    avatarImageUrl?: string | null;
    bannerTheme?: BannerTheme;
  }) => Promise<void>;
  onCreatePost: (params: {
    caption: string;
    mediaType: 'image' | 'video';
    mediaUrl: string;
    mediaBlob?: Blob | null;
    fileName?: string;
  }) => Promise<void>;
  onDeletePost: (postId: string) => Promise<void>;
  onToggleLike: (postId: string) => Promise<void>;
  onAddComment: (postId: string, text: string) => Promise<void>;
  onDeleteComment: (postId: string, commentId: string) => Promise<void>;
  onShareToFriendChat: (
    friendId: string,
    text: string,
    imageUrl?: string | null
  ) => Promise<void>;
  onOpenChat: (friendId: string) => void;
}

const BANNER_THEMES: { value: BannerTheme; label: string; gradient: string; swatch: string }[] = [
  {
    value: 'violet',
    label: 'Cosmic Violet',
    gradient: 'from-violet-600/80 via-purple-600/65 to-indigo-700/80',
    swatch: 'from-violet-500 to-indigo-600',
  },
  {
    value: 'aurora',
    label: 'Aurora Glow',
    gradient: 'from-fuchsia-600/70 via-violet-600/65 to-cyan-500/70',
    swatch: 'from-fuchsia-500 to-cyan-500',
  },
  {
    value: 'midnight',
    label: 'Deep Obsidian',
    gradient: 'from-slate-800 via-indigo-950 to-violet-950',
    swatch: 'from-slate-700 to-indigo-900',
  },
  {
    value: 'rose',
    label: 'Solar Rose',
    gradient: 'from-rose-600/75 via-fuchsia-600/65 to-purple-700/75',
    swatch: 'from-rose-500 to-purple-600',
  },
  {
    value: 'emerald',
    label: 'Emerald Mist',
    gradient: 'from-emerald-600/75 via-teal-600/65 to-indigo-700/75',
    swatch: 'from-emerald-500 to-teal-600',
  },
  {
    value: 'amber',
    label: 'Sunset Amber',
    gradient: 'from-amber-500/75 via-orange-600/65 to-rose-700/75',
    swatch: 'from-amber-500 to-rose-600',
  },
];

const MAX_IMAGE_DIM = 1280;
const MAX_AVATAR_DIM = 360;
const MAX_VIDEO_DATAURL_BYTES = 10 * 1024 * 1024; // 10 MB syncable dataUrl
const MAX_VIDEO_BYTES = 45 * 1024 * 1024; // 45 MB local IndexedDB Blob

function formatPostTime(ts: number): string {
  const date = new Date(ts);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

async function compressImageToDataUrl(
  file: File,
  maxDim = MAX_IMAGE_DIM,
  quality = 0.82
): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to load selected image.'));
      el.src = objectUrl;
    });
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const width = Math.max(1, Math.round(img.naturalWidth * scale));
    const height = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable.');
    ctx.drawImage(img, 0, 0, width, height);
    return canvas.toDataURL('image/jpeg', quality);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Could not read file.'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read file.'));
    reader.readAsDataURL(file);
  });
}

function resolvePostMediaSrc(
  post: UserPost,
  blobUrlCache: Map<string, string>
): string {
  if (post.mediaUrl) return post.mediaUrl;
  if (post.mediaBlob) {
    const cached = blobUrlCache.get(post.id);
    if (cached) return cached;
    const url = URL.createObjectURL(post.mediaBlob);
    blobUrlCache.set(post.id, url);
    return url;
  }
  return '';
}

export const ProfilePane: React.FC<ProfilePaneProps> = ({
  currentUser,
  allUsers,
  friendships,
  posts,
  onUpdateProfile,
  onCreatePost,
  onDeletePost,
  onToggleLike,
  onAddComment,
  onDeleteComment,
  onShareToFriendChat,
  onOpenChat,
}) => {
  const [viewFilter, setViewFilter] = useState<'mine' | 'all'>('mine');
  const [editingProfile, setEditingProfile] = useState(false);

  // Profile customization state
  const [editName, setEditName] = useState(currentUser.name);
  const [editBio, setEditBio] = useState(currentUser.bio);
  const [editAvatarColor, setEditAvatarColor] = useState<AvatarColor>(currentUser.avatarColor);
  const [editAvatarImageUrl, setEditAvatarImageUrl] = useState<string | null>(
    currentUser.avatarImageUrl ?? null
  );
  const [editBannerTheme, setEditBannerTheme] = useState<BannerTheme>(
    currentUser.bannerTheme ?? 'violet'
  );
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const avatarFileRef = useRef<HTMLInputElement>(null);

  // Post composer state
  const [caption, setCaption] = useState('');
  const [pendingMedia, setPendingMedia] = useState<{
    mediaType: 'image' | 'video';
    mediaUrl: string;
    mediaBlob?: Blob | null;
    previewUrl: string;
    fileName: string;
  } | null>(null);
  const [posting, setPosting] = useState(false);
  const [postError, setPostError] = useState<string | null>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);

  // Comment, share, and lightbox state
  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({});
  const [openComments, setOpenComments] = useState<Record<string, boolean>>({});
  const [sharePost, setSharePost] = useState<UserPost | null>(null);
  const [shareNotice, setShareNotice] = useState<string | null>(null);
  const [lightboxPost, setLightboxPost] = useState<UserPost | null>(null);

  // Cache object URLs for large video blobs stored in IndexedDB
  const blobUrlCacheRef = useRef<Map<string, string>>(new Map());
  useEffect(() => {
    const cache = blobUrlCacheRef.current;
    return () => {
      cache.forEach((url) => URL.revokeObjectURL(url));
      cache.clear();
    };
  }, []);

  useEffect(() => {
    setEditName(currentUser.name);
    setEditBio(currentUser.bio);
    setEditAvatarColor(currentUser.avatarColor);
    setEditAvatarImageUrl(currentUser.avatarImageUrl ?? null);
    setEditBannerTheme(currentUser.bannerTheme ?? 'violet');
  }, [currentUser]);

  const userMap = useMemo(() => new Map(allUsers.map((u) => [u.id, u])), [allUsers]);

  const acceptedFriends = useMemo(() => {
    return friendships
      .filter(
        (f) =>
          f.status === 'accepted' &&
          (f.requesterId === currentUser.id || f.addresseeId === currentUser.id)
      )
      .map((f) => {
        const peerId = f.requesterId === currentUser.id ? f.addresseeId : f.requesterId;
        return userMap.get(peerId) ?? null;
      })
      .filter((u): u is PublicUser => Boolean(u));
  }, [friendships, currentUser.id, userMap]);

  const myPosts = useMemo(
    () => posts.filter((p) => p.authorId === currentUser.id),
    [posts, currentUser.id]
  );

  const visiblePosts = useMemo(() => {
    if (viewFilter === 'mine') return myPosts;
    return posts;
  }, [viewFilter, myPosts, posts]);

  const totalLikesReceived = useMemo(
    () => myPosts.reduce((sum, p) => sum + (p.likedBy?.length ?? 0), 0),
    [myPosts]
  );

  const activeBanner = useMemo(() => {
    const targetTheme = editingProfile ? editBannerTheme : (currentUser.bannerTheme ?? 'violet');
    return BANNER_THEMES.find((t) => t.value === targetTheme) ?? BANNER_THEMES[0];
  }, [editingProfile, editBannerTheme, currentUser.bannerTheme]);

  const handleAvatarFilePicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setProfileError(null);
    try {
      const dataUrl = await compressImageToDataUrl(file, MAX_AVATAR_DIM, 0.85);
      setEditAvatarImageUrl(dataUrl);
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : 'Could not load profile picture.');
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingProfile) return;
    setSavingProfile(true);
    setProfileError(null);
    try {
      await onUpdateProfile({
        name: editName,
        bio: editBio,
        avatarColor: editAvatarColor,
        avatarImageUrl: editAvatarImageUrl,
        bannerTheme: editBannerTheme,
      });
      setEditingProfile(false);
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : 'Could not update profile.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handlePickMedia = async (
    e: React.ChangeEvent<HTMLInputElement>,
    mediaType: 'image' | 'video'
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setPostError(null);

    try {
      if (pendingMedia?.previewUrl && pendingMedia.previewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(pendingMedia.previewUrl);
      }

      if (mediaType === 'image') {
        const dataUrl = await compressImageToDataUrl(file, MAX_IMAGE_DIM, 0.82);
        setPendingMedia({
          mediaType: 'image',
          mediaUrl: dataUrl,
          previewUrl: dataUrl,
          fileName: file.name || `nearline-photo-${Date.now()}.jpg`,
        });
      } else {
        if (file.size > MAX_VIDEO_BYTES) {
          setPostError('Please choose a video under 45 MB for offline storage.');
          return;
        }
        const previewUrl = URL.createObjectURL(file);
        const mediaUrl =
          file.size <= MAX_VIDEO_DATAURL_BYTES ? await readFileAsDataUrl(file) : '';
        setPendingMedia({
          mediaType: 'video',
          mediaUrl,
          mediaBlob: file,
          previewUrl,
          fileName: file.name || `nearline-video-${Date.now()}.mp4`,
        });
      }
    } catch (err) {
      setPostError(err instanceof Error ? err.message : 'Failed to prepare media file.');
    }
  };

  const clearPendingMedia = () => {
    if (pendingMedia?.previewUrl && pendingMedia.previewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(pendingMedia.previewUrl);
    }
    setPendingMedia(null);
  };

  const handleCreatePost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingMedia || posting) return;
    setPosting(true);
    setPostError(null);
    try {
      await onCreatePost({
        caption,
        mediaType: pendingMedia.mediaType,
        mediaUrl: pendingMedia.mediaUrl,
        mediaBlob: pendingMedia.mediaBlob ?? null,
        fileName: pendingMedia.fileName,
      });
      setCaption('');
      clearPendingMedia();
    } catch (err) {
      setPostError(err instanceof Error ? err.message : 'Could not publish post.');
    } finally {
      setPosting(false);
    }
  };

  const handleDownloadPost = (post: UserPost) => {
    const src = resolvePostMediaSrc(post, blobUrlCacheRef.current);
    if (!src) return;
    const ext = post.mediaType === 'video' ? 'mp4' : 'jpg';
    const a = document.createElement('a');
    a.href = src;
    a.download = post.fileName || `nearline-${post.mediaType}-${post.createdAt}.${ext}`;
    a.click();
  };

  const handleNativeShare = async (post: UserPost) => {
    setShareNotice(null);
    const author = userMap.get(post.authorId);
    const shareText = post.caption
      ? `${author?.name ?? 'Nearline user'}: ${post.caption}`
      : `Shared from ${author?.name ?? 'Nearline'} offline`;

    try {
      if (typeof navigator.share === 'function') {
        const src = resolvePostMediaSrc(post, blobUrlCacheRef.current);
        if (src) {
          const resp = await fetch(src);
          const blob = await resp.blob();
          const ext = post.mediaType === 'video' ? 'mp4' : 'jpg';
          const mime =
            blob.type || (post.mediaType === 'video' ? 'video/mp4' : 'image/jpeg');
          const file = new File(
            [blob],
            post.fileName || `nearline-post.${ext}`,
            { type: mime }
          );
          if (navigator.canShare && navigator.canShare({ files: [file] })) {
            await navigator.share({
              title: 'Nearline Post',
              text: shareText,
              files: [file],
            });
            setShareNotice('Shared via device share sheet.');
            return;
          }
        }
        await navigator.share({ title: 'Nearline Post', text: shareText });
        setShareNotice('Shared post details.');
        return;
      }
    } catch {
      // Fall back to clipboard if user cancels or share fails
    }

    try {
      await navigator.clipboard.writeText(shareText);
      setShareNotice('Post caption copied. You can also send directly to a friend below or download the file.');
    } catch {
      setShareNotice('Use "Send to Friend" below or Download to save and share offline.');
    }
  };

  const handleSubmitComment = async (postId: string, e: React.FormEvent) => {
    e.preventDefault();
    const text = (commentDrafts[postId] ?? '').trim();
    if (!text) return;
    await onAddComment(postId, text);
    setCommentDrafts((prev) => ({ ...prev, [postId]: '' }));
    setOpenComments((prev) => ({ ...prev, [postId]: true }));
  };

  return (
    <div className="flex-1 overflow-y-auto bg-white/70 dark:bg-[#0d0e18]/78 backdrop-blur-2xl">
      <div className="max-w-3xl mx-auto p-4 sm:p-6 space-y-6 pb-16">
        {/* Profile Hero & Customization Card */}
        <section className="rounded-[28px] border border-slate-200/80 dark:border-white/10 bg-white/85 dark:bg-[#131422]/90 shadow-xl shadow-violet-950/10 dark:shadow-black/50 overflow-hidden">
          {/* Customizable Cover Banner */}
          <div className={`relative h-32 sm:h-40 bg-gradient-to-r ${activeBanner.gradient}`}>
            <div
              aria-hidden="true"
              className="absolute inset-0 opacity-35"
              style={{
                backgroundImage:
                  'radial-gradient(circle at 20% 25%, rgba(255,255,255,0.45) 0 1.5px, transparent 2px), radial-gradient(circle at 75% 40%, rgba(255,255,255,0.35) 0 1px, transparent 1.5px), radial-gradient(circle at 45% 75%, rgba(255,255,255,0.3) 0 1.5px, transparent 2px)',
              }}
            />
            <div className="absolute top-3 right-3 flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setEditingProfile((v) => !v);
                  setProfileError(null);
                }}
                className="nl-btn min-h-[38px] inline-flex items-center gap-1.5 rounded-full bg-slate-950/55 hover:bg-slate-950/75 backdrop-blur-md border border-white/20 px-3.5 py-1.5 text-xs font-semibold text-white"
              >
                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{editingProfile ? 'Close Editor' : 'Customize Profile'}</span>
              </button>
            </div>
          </div>

          {/* Identity & Stats Row */}
          <div className="px-5 pb-5">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 -mt-10 sm:-mt-11">
              <div className="flex items-end gap-4 min-w-0">
                <div className="relative rounded-full ring-4 ring-white dark:ring-[#131422] shadow-lg shrink-0">
                  <Avatar
                    name={editingProfile ? editName || currentUser.name : currentUser.name}
                    color={editingProfile ? editAvatarColor : currentUser.avatarColor}
                    imageUrl={
                      editingProfile ? editAvatarImageUrl : currentUser.avatarImageUrl
                    }
                    size="xl"
                  />
                  {editingProfile && (
                    <button
                      type="button"
                      onClick={() => avatarFileRef.current?.click()}
                      aria-label="Upload custom profile picture"
                      className="nl-icon-btn absolute bottom-0 right-0 h-8 w-8 rounded-full bg-violet-600 hover:bg-violet-500 text-white flex items-center justify-center ring-2 ring-white dark:ring-[#131422] shadow-md"
                    >
                      <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
                <div className="pt-12 sm:pt-0 pb-0.5 min-w-0">
                  <h2 className="font-display text-xl font-bold text-slate-900 dark:text-white truncate">
                    {currentUser.name}
                  </h2>
                  <p className="font-mono text-xs text-violet-600 dark:text-violet-300 truncate">
                    @{currentUser.username}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-4 text-xs">
                <div className="rounded-2xl bg-slate-100/80 dark:bg-white/[0.06] px-3.5 py-2 text-center">
                  <div className="font-display text-sm font-bold text-slate-900 dark:text-white tabular-nums">
                    {myPosts.length}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Posts</div>
                </div>
                <div className="rounded-2xl bg-slate-100/80 dark:bg-white/[0.06] px-3.5 py-2 text-center">
                  <div className="font-display text-sm font-bold text-slate-900 dark:text-white tabular-nums">
                    {acceptedFriends.length}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Friends</div>
                </div>
                <div className="rounded-2xl bg-slate-100/80 dark:bg-white/[0.06] px-3.5 py-2 text-center">
                  <div className="font-display text-sm font-bold text-slate-900 dark:text-white tabular-nums">
                    {totalLikesReceived}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Likes</div>
                </div>
              </div>
            </div>

            {!editingProfile && (
              <p className="mt-3.5 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                {currentUser.bio || 'No bio added yet. Tap Customize Profile to personalize your look.'}
              </p>
            )}

            {/* Inline Profile Customization Panel */}
            {editingProfile && (
              <form
                onSubmit={handleSaveProfile}
                className="mt-5 pt-5 border-t border-slate-200/70 dark:border-white/10 space-y-4"
              >
                <input
                  ref={avatarFileRef}
                  type="file"
                  accept="image/*"
                  onChange={handleAvatarFilePicked}
                  className="hidden"
                />

                {profileError && (
                  <div className="rounded-2xl border border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-950/50 px-3.5 py-2 text-xs text-rose-700 dark:text-rose-300">
                    {profileError}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="profile-name"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                    >
                      Display Name
                    </label>
                    <input
                      id="profile-name"
                      type="text"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      maxLength={40}
                      className="w-full min-h-[42px] rounded-full border border-slate-300/80 dark:border-white/12 bg-white dark:bg-[#181929] px-4 py-2 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-violet-500"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Profile Picture
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => avatarFileRef.current?.click()}
                        className="nl-btn min-h-[42px] inline-flex items-center gap-1.5 rounded-full border border-slate-300/80 dark:border-white/12 bg-white dark:bg-[#181929] px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#212236]"
                      >
                        <Camera className="h-3.5 w-3.5 text-violet-500" aria-hidden="true" />
                        <span>Upload Photo</span>
                      </button>
                      {editAvatarImageUrl && (
                        <button
                          type="button"
                          onClick={() => setEditAvatarImageUrl(null)}
                          className="nl-btn min-h-[42px] inline-flex items-center gap-1 rounded-full border border-rose-200 dark:border-rose-500/30 bg-rose-50/70 dark:bg-rose-950/30 px-3 py-2 text-xs font-medium text-rose-600 dark:text-rose-300"
                        >
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Remove</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="profile-bio"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                  >
                    Bio ({editBio.length}/160)
                  </label>
                  <textarea
                    id="profile-bio"
                    rows={2}
                    maxLength={160}
                    value={editBio}
                    onChange={(e) => setEditBio(e.target.value)}
                    placeholder="Write something about yourself..."
                    className="w-full rounded-2xl border border-slate-300/80 dark:border-white/12 bg-white dark:bg-[#181929] px-4 py-2.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-violet-500"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300">
                      <Palette className="h-3.5 w-3.5 text-violet-500" aria-hidden="true" />
                      Banner Theme
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      {BANNER_THEMES.map((theme) => (
                        <button
                          key={theme.value}
                          type="button"
                          onClick={() => setEditBannerTheme(theme.value)}
                          title={theme.label}
                          aria-label={theme.label}
                          className={`h-8 w-8 rounded-full bg-gradient-to-br ${theme.swatch} transition-transform ${
                            editBannerTheme === theme.value
                              ? 'scale-110 ring-2 ring-violet-500 ring-offset-2 ring-offset-white dark:ring-offset-[#131422]'
                              : 'opacity-80 hover:opacity-100 hover:scale-105'
                          }`}
                        />
                      ))}
                    </div>
                  </div>

                  <div className="space-y-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300">
                      <Sparkles className="h-3.5 w-3.5 text-violet-500" aria-hidden="true" />
                      Avatar Badge Color
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      {AVATAR_COLORS.map((c) => (
                        <button
                          key={c.value}
                          type="button"
                          onClick={() => setEditAvatarColor(c.value)}
                          title={c.label}
                          aria-label={`Avatar color ${c.label}`}
                          className={`h-8 w-8 rounded-full ${c.swatch} transition-transform ${
                            editAvatarColor === c.value
                              ? 'scale-110 ring-2 ring-violet-500 ring-offset-2 ring-offset-white dark:ring-offset-[#131422]'
                              : 'opacity-80 hover:opacity-100 hover:scale-105'
                          }`}
                        />
                      ))}
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setEditingProfile(false)}
                    className="nl-btn min-h-[42px] rounded-full border border-slate-300 dark:border-white/12 px-4 py-2 text-xs font-medium text-slate-600 dark:text-slate-300"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingProfile}
                    className="nl-btn-primary min-h-[42px] inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-violet-500 to-indigo-600 hover:from-violet-400 hover:to-indigo-500 px-5 py-2 text-xs font-semibold text-white"
                  >
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{savingProfile ? 'Saving...' : 'Save Profile'}</span>
                  </button>
                </div>
              </form>
            )}
          </div>
        </section>

        {/* Post Picture / Video Composer */}
        <section className="rounded-[26px] border border-slate-200/80 dark:border-white/10 bg-white/85 dark:bg-[#131422]/90 p-4 sm:p-5 space-y-4 shadow-lg shadow-violet-950/5 dark:shadow-black/40">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white">
              Post Picture or Video (Offline)
            </h3>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              Saved locally & synced offline
            </span>
          </div>

          <form onSubmit={handleCreatePost} className="space-y-3">
            <input
              ref={photoInputRef}
              type="file"
              accept="image/*"
              onChange={(e) => handlePickMedia(e, 'image')}
              className="hidden"
            />
            <input
              ref={videoInputRef}
              type="file"
              accept="video/*"
              onChange={(e) => handlePickMedia(e, 'video')}
              className="hidden"
            />

            <textarea
              rows={2}
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              maxLength={500}
              placeholder="Write a caption for your photo or video..."
              className="w-full rounded-2xl border border-slate-200/80 dark:border-white/12 bg-slate-50/70 dark:bg-[#191a2a] px-4 py-2.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-violet-500"
            />

            {pendingMedia && (
              <div className="relative rounded-2xl overflow-hidden border border-slate-200 dark:border-white/12 bg-slate-950">
                {pendingMedia.mediaType === 'image' ? (
                  <img
                    src={pendingMedia.previewUrl}
                    alt="Selected upload preview"
                    className="w-full max-h-80 object-contain mx-auto"
                  />
                ) : (
                  <video
                    src={pendingMedia.previewUrl}
                    controls
                    playsInline
                    className="w-full max-h-80 mx-auto"
                  />
                )}
                <button
                  type="button"
                  onClick={clearPendingMedia}
                  aria-label="Remove selected media"
                  className="nl-icon-btn absolute top-2.5 right-2.5 h-8 w-8 rounded-full bg-slate-950/75 text-white flex items-center justify-center border border-white/20"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}

            {postError && (
              <div className="rounded-2xl border border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-950/50 px-3.5 py-2 text-xs text-rose-700 dark:text-rose-300">
                {postError}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => photoInputRef.current?.click()}
                  className="nl-btn min-h-[40px] inline-flex items-center gap-1.5 rounded-full border border-slate-300/80 dark:border-white/12 bg-white dark:bg-[#191a2a] px-3.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#222338]"
                >
                  <ImagePlus className="h-4 w-4 text-violet-500" aria-hidden="true" />
                  <span>Add Picture</span>
                </button>
                <button
                  type="button"
                  onClick={() => videoInputRef.current?.click()}
                  className="nl-btn min-h-[40px] inline-flex items-center gap-1.5 rounded-full border border-slate-300/80 dark:border-white/12 bg-white dark:bg-[#191a2a] px-3.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#222338]"
                >
                  <Film className="h-4 w-4 text-indigo-500" aria-hidden="true" />
                  <span>Add Video</span>
                </button>
              </div>

              <button
                type="submit"
                disabled={!pendingMedia || posting}
                className="nl-btn-primary min-h-[40px] inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-violet-500 via-purple-600 to-indigo-600 hover:from-violet-400 hover:to-indigo-500 disabled:opacity-40 px-5 py-1.5 text-xs font-semibold text-white"
              >
                <Send className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{posting ? 'Posting...' : 'Publish Post'}</span>
              </button>
            </div>
          </form>
        </section>

        {/* Feed Filter Pills */}
        <div className="flex items-center justify-between gap-3">
          <div className="inline-flex items-center gap-1.5 rounded-full bg-white/75 dark:bg-[#141522]/90 p-1 border border-slate-200/80 dark:border-white/10">
            <button
              type="button"
              onClick={() => setViewFilter('mine')}
              className={`min-h-[34px] rounded-full px-4 py-1 text-xs font-semibold transition-colors ${
                viewFilter === 'mine'
                  ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-950'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              My Posts ({myPosts.length})
            </button>
            <button
              type="button"
              onClick={() => setViewFilter('all')}
              className={`min-h-[34px] rounded-full px-4 py-1 text-xs font-semibold transition-colors ${
                viewFilter === 'all'
                  ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-950'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              All Offline Feed ({posts.length})
            </button>
          </div>
        </div>

        {/* Posts List */}
        {visiblePosts.length === 0 ? (
          <div className="rounded-[26px] border border-slate-200/80 dark:border-white/10 bg-white/75 dark:bg-[#131422]/85 p-10 text-center space-y-2">
            <p className="text-sm font-semibold text-slate-900 dark:text-white">
              No pictures or videos posted yet
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
              Tap Add Picture or Add Video above to publish media offline. Friends you sync with can like, comment, share, and download your posts.
            </p>
          </div>
        ) : (
          <div className="space-y-5">
            {visiblePosts.map((post) => {
              const author = userMap.get(post.authorId) ?? currentUser;
              const isLiked = (post.likedBy ?? []).includes(currentUser.id);
              const likeCount = post.likedBy?.length ?? 0;
              const comments = post.comments ?? [];
              const commentsExpanded = openComments[post.id] ?? comments.length > 0;
              const mediaSrc = resolvePostMediaSrc(post, blobUrlCacheRef.current);

              return (
                <article
                  key={post.id}
                  className="rounded-[26px] border border-slate-200/80 dark:border-white/10 bg-white/85 dark:bg-[#131422]/90 overflow-hidden shadow-lg shadow-violet-950/5 dark:shadow-black/40"
                >
                  {/* Post Author Header */}
                  <div className="px-4 sm:px-5 pt-4 pb-3 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <Avatar
                        name={author.name}
                        color={author.avatarColor}
                        imageUrl={author.avatarImageUrl}
                        size="md"
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                            {author.name}
                          </span>
                          <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            @{author.username}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400 dark:text-slate-500">
                          {formatPostTime(post.createdAt)} ·{' '}
                          {post.mediaType === 'video' ? 'Video' : 'Photo'}
                        </div>
                      </div>
                    </div>

                    {post.authorId === currentUser.id && (
                      <button
                        type="button"
                        onClick={() => onDeletePost(post.id)}
                        aria-label="Delete post"
                        className="nl-icon-btn min-h-[36px] min-w-[36px] rounded-full text-slate-400 hover:text-rose-500 hover:bg-rose-500/10 flex items-center justify-center"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    )}
                  </div>

                  {post.caption && (
                    <p className="px-4 sm:px-5 pb-3 text-sm text-slate-700 dark:text-slate-200 whitespace-pre-wrap break-words">
                      {post.caption}
                    </p>
                  )}

                  {/* Media Display */}
                  {mediaSrc && (
                    <div className="bg-slate-950/95 border-y border-slate-200/50 dark:border-white/[0.06]">
                      {post.mediaType === 'image' ? (
                        <button
                          type="button"
                          onClick={() => setLightboxPost(post)}
                          className="block w-full focus:outline-none"
                        >
                          <img
                            src={mediaSrc}
                            alt={post.caption || 'Posted picture'}
                            className="w-full max-h-[460px] object-contain mx-auto"
                          />
                        </button>
                      ) : (
                        <video
                          src={mediaSrc}
                          controls
                          playsInline
                          preload="metadata"
                          className="w-full max-h-[460px] mx-auto"
                        />
                      )}
                    </div>
                  )}

                  {/* Like, Comment, Share, Download Bar */}
                  <div className="px-4 sm:px-5 py-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/60 dark:border-white/[0.08]">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onToggleLike(post.id)}
                        className={`nl-btn min-h-[36px] inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold ${
                          isLiked
                            ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400 border border-rose-500/30'
                            : 'bg-slate-100/80 dark:bg-white/[0.06] text-slate-600 dark:text-slate-300 hover:bg-slate-200/80 dark:hover:bg-white/[0.12]'
                        }`}
                      >
                        <Heart
                          className={`h-3.5 w-3.5 ${isLiked ? 'fill-current' : ''}`}
                          aria-hidden="true"
                        />
                        <span className="tabular-nums">
                          Like{likeCount > 0 ? ` (${likeCount})` : ''}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          setOpenComments((prev) => ({
                            ...prev,
                            [post.id]: !commentsExpanded,
                          }))
                        }
                        className="nl-btn min-h-[36px] inline-flex items-center gap-1.5 rounded-full bg-slate-100/80 dark:bg-white/[0.06] px-3.5 py-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-200/80 dark:hover:bg-white/[0.12]"
                      >
                        <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
                        <span className="tabular-nums">
                          Comment{comments.length > 0 ? ` (${comments.length})` : ''}
                        </span>
                      </button>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setSharePost(post);
                          setShareNotice(null);
                        }}
                        className="nl-btn min-h-[36px] inline-flex items-center gap-1.5 rounded-full bg-slate-100/80 dark:bg-white/[0.06] px-3.5 py-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-violet-500/15 hover:text-violet-700 dark:hover:text-violet-300"
                      >
                        <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Share</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDownloadPost(post)}
                        className="nl-btn min-h-[36px] inline-flex items-center gap-1.5 rounded-full bg-violet-500/12 dark:bg-violet-500/20 border border-violet-500/25 px-3.5 py-1.5 text-xs font-semibold text-violet-700 dark:text-violet-300 hover:bg-violet-500/22"
                      >
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Download</span>
                      </button>
                    </div>
                  </div>

                  {/* Comment Section */}
                  {commentsExpanded && (
                    <div className="px-4 sm:px-5 py-3.5 space-y-3 bg-slate-50/50 dark:bg-[#0e0f1a]/60">
                      {comments.length > 0 && (
                        <ul className="space-y-2.5">
                          {comments.map((comment) => {
                            const cAuthor = userMap.get(comment.authorId);
                            const canDelete =
                              comment.authorId === currentUser.id ||
                              post.authorId === currentUser.id;
                            return (
                              <li key={comment.id} className="flex items-start gap-2.5">
                                <Avatar
                                  name={cAuthor?.name ?? 'User'}
                                  color={cAuthor?.avatarColor ?? 'teal'}
                                  imageUrl={cAuthor?.avatarImageUrl}
                                  size="sm"
                                />
                                <div className="flex-1 min-w-0 rounded-2xl bg-white/85 dark:bg-[#171828] border border-slate-200/70 dark:border-white/[0.08] px-3 py-2">
                                  <div className="flex items-center justify-between gap-2">
                                    <div className="flex items-center gap-1.5 min-w-0">
                                      <span className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                                        {cAuthor?.name ?? 'Nearline User'}
                                      </span>
                                      <span className="text-[10px] text-slate-400 dark:text-slate-500 shrink-0">
                                        {formatPostTime(comment.createdAt)}
                                      </span>
                                    </div>
                                    {canDelete && (
                                      <button
                                        type="button"
                                        onClick={() => onDeleteComment(post.id, comment.id)}
                                        aria-label="Delete comment"
                                        className="text-slate-400 hover:text-rose-500 p-0.5"
                                      >
                                        <X className="h-3 w-3" />
                                      </button>
                                    )}
                                  </div>
                                  <p className="text-xs text-slate-700 dark:text-slate-200 mt-0.5 break-words">
                                    {comment.text}
                                  </p>
                                </div>
                              </li>
                            );
                          })}
                        </ul>
                      )}

                      <form
                        onSubmit={(e) => handleSubmitComment(post.id, e)}
                        className="flex items-center gap-2 rounded-full border border-slate-200/80 dark:border-white/12 bg-white dark:bg-[#161726] p-1 pl-4"
                      >
                        <input
                          type="text"
                          value={commentDrafts[post.id] ?? ''}
                          onChange={(e) =>
                            setCommentDrafts((prev) => ({
                              ...prev,
                              [post.id]: e.target.value,
                            }))
                          }
                          placeholder="Write a comment..."
                          maxLength={300}
                          className="flex-1 bg-transparent text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
                        />
                        <button
                          type="submit"
                          disabled={!(commentDrafts[post.id] ?? '').trim()}
                          aria-label="Post comment"
                          className="nl-btn-primary h-8 w-8 rounded-full bg-gradient-to-r from-violet-500 to-indigo-600 disabled:opacity-40 text-white flex items-center justify-center shrink-0"
                        >
                          <Send className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </form>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>

      {/* Share Post Sheet */}
      {sharePost && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Share post offline"
          onClick={() => setSharePost(null)}
          className="nl-backdrop-enter fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-md p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-[28px] border border-slate-200/80 dark:border-white/12 bg-white dark:bg-[#111220] p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
                Share Offline
              </h3>
              <button
                type="button"
                onClick={() => setSharePost(null)}
                aria-label="Close share dialog"
                className="nl-icon-btn h-9 w-9 rounded-full flex items-center justify-center text-slate-500 hover:bg-slate-100 dark:hover:bg-white/10"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {shareNotice && (
              <div className="rounded-2xl border border-violet-200 dark:border-violet-500/30 bg-violet-50 dark:bg-violet-500/15 px-3.5 py-2.5 text-xs text-violet-800 dark:text-violet-200">
                {shareNotice}
              </div>
            )}

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => handleNativeShare(sharePost)}
                className="nl-btn-primary min-h-[42px] inline-flex items-center justify-center gap-1.5 rounded-full bg-gradient-to-r from-violet-500 to-indigo-600 text-white text-xs font-semibold px-4 py-2"
              >
                <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Bluetooth / Device</span>
              </button>
              <button
                type="button"
                onClick={() => handleDownloadPost(sharePost)}
                className="nl-btn min-h-[42px] inline-flex items-center justify-center gap-1.5 rounded-full border border-slate-300 dark:border-white/12 bg-white dark:bg-[#191a2a] text-slate-700 dark:text-slate-200 text-xs font-medium px-4 py-2"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Download File</span>
              </button>
            </div>

            <div className="space-y-2 pt-1">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Send directly to a Friend in Offline Chat
              </div>
              {acceptedFriends.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  No friends added yet. Add friends in Explore to forward posts directly to their chat.
                </p>
              ) : (
                <ul className="max-h-52 overflow-y-auto space-y-1.5">
                  {acceptedFriends.map((friend) => (
                    <li
                      key={friend.id}
                      className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200/70 dark:border-white/10 bg-slate-50/70 dark:bg-[#171828] px-3 py-2"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Avatar
                          name={friend.name}
                          color={friend.avatarColor}
                          imageUrl={friend.avatarImageUrl}
                          size="sm"
                        />
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                            {friend.name}
                          </div>
                          <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            @{friend.username}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          const shareCaption =
                            sharePost.caption ||
                            (sharePost.mediaType === 'video'
                              ? `Shared a video (${sharePost.fileName || 'clip'})`
                              : 'Shared a photo from Profile');
                          await onShareToFriendChat(
                            friend.id,
                            shareCaption,
                            sharePost.mediaType === 'image' ? sharePost.mediaUrl : null
                          );
                          setSharePost(null);
                          onOpenChat(friend.id);
                        }}
                        className="nl-btn min-h-[34px] inline-flex items-center gap-1 rounded-full bg-violet-500/15 hover:bg-violet-500/25 px-3 py-1 text-xs font-semibold text-violet-700 dark:text-violet-300 shrink-0"
                      >
                        <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Send</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Fullscreen Image Lightbox */}
      {lightboxPost && lightboxPost.mediaType === 'image' && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setLightboxPost(null)}
          className="nl-backdrop-enter fixed inset-0 z-50 bg-slate-950/90 backdrop-blur-md flex flex-col items-center justify-center p-4"
        >
          <button
            type="button"
            onClick={() => setLightboxPost(null)}
            aria-label="Close image preview"
            className="nl-icon-btn absolute top-4 right-4 h-10 w-10 rounded-full bg-white/10 text-white flex items-center justify-center"
          >
            <X className="h-5 w-5" />
          </button>
          <img
            src={resolvePostMediaSrc(lightboxPost, blobUrlCacheRef.current)}
            alt={lightboxPost.caption || 'Full post image'}
            onClick={(e) => e.stopPropagation()}
            className="max-h-[85vh] max-w-full rounded-2xl object-contain"
          />
          {lightboxPost.caption && (
            <p className="mt-3 text-xs text-slate-200 text-center max-w-lg">
              {lightboxPost.caption}
            </p>
          )}
        </div>
      )}
    </div>
  );
};
