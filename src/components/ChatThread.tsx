import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Camera,
  Check,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  Clock,
  Images,
  PanelRightClose,
  PanelRightOpen,
  Search,
  Send,
  Trash2,
  UserMinus,
  X,
} from 'lucide-react';
import type { ChatMessage, PublicUser } from '../types';
import { Avatar } from './Avatar';
import { CameraCaptureModal, type CapturedPhoto } from './CameraCaptureModal';
import { REACTION_EMOJIS } from '../lib/firebaseService';
import { getPairKey } from '../lib/crypto';

interface ChatThreadProps {
  currentUser: PublicUser;
  friend: PublicUser;
  messages: ChatMessage[];
  connectionState: 'connected' | 'connecting' | 'offline';
  onSendMessage: (
    text: string,
    imageDataUrl?: string | null,
    imageBlob?: Blob | null
  ) => Promise<void>;
  onReactMessage: (messageId: string, emoji: string | null) => Promise<void>;
  onClearHistory: () => Promise<void>;
  onRemoveFriend: () => Promise<void>;
  onBackMobile: () => void;
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatDateLabel(ts: number): string {
  const date = new Date(ts);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const msgDay = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  if (msgDay === today) return 'Today';
  if (msgDay === today - 86400000) return 'Yesterday';
  return date.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
}

function renderHighlightedText(text: string, query: string, isMine: boolean): React.ReactNode {
  const trimmed = query.trim();
  if (!trimmed) return text;

  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`(${escaped})`, 'gi');
  const parts = text.split(regex);
  if (parts.length <= 1) return text;

  return parts.map((part, idx) =>
    part.toLowerCase() === trimmed.toLowerCase() ? (
      <mark
        key={idx}
        className={`rounded-xs px-0.5 ${
          isMine
            ? 'bg-amber-300 text-slate-950'
            : 'bg-violet-100 text-violet-950 dark:bg-violet-500/40 dark:text-white'
        }`}
      >
        {part}
      </mark>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    )
  );
}

export const ChatThread: React.FC<ChatThreadProps> = ({
  currentUser,
  friend,
  messages,
  connectionState,
  onSendMessage,
  onReactMessage,
  onClearHistory,
  onRemoveFriend,
  onBackMobile,
}) => {
  const [draft, setDraft] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [pendingPhoto, setPendingPhoto] = useState<CapturedPhoto | null>(null);
  const [lightboxMessageId, setLightboxMessageId] = useState<string | null>(null);
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [reactionTargetId, setReactionTargetId] = useState<string | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const longPressOriginRef = useRef<{ x: number; y: number } | null>(null);
  const suppressNextClickRef = useRef(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  const activePairKey = useMemo(
    () => getPairKey(currentUser.id, friend.id),
    [currentUser.id, friend.id]
  );

  const conversationMessages = useMemo(
    () => messages.filter((msg) => msg.pairKey === activePairKey),
    [messages, activePairKey]
  );

  const sharedMediaMessages = useMemo(
    () =>
      conversationMessages
        .filter((msg) => Boolean(msg.imageUrl))
        .sort((a, b) => b.createdAt - a.createdAt),
    [conversationMessages]
  );

  useEffect(() => {
    if (!searchQuery.trim()) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [conversationMessages.length, friend.id, searchQuery]);

  useEffect(() => {
    setConfirmClear(false);
    setSearchQuery('');
    setSendError(null);
    setLightboxMessageId(null);
    setMobileSidebarOpen(false);
    setReactionTargetId(null);
    setPendingPhoto((prev) => {
      if (prev) URL.revokeObjectURL(prev.previewUrl);
      return null;
    });
  }, [friend.id]);

  useEffect(() => {
    if (!reactionTargetId) return;
    const handleDismiss = (e: KeyboardEvent | PointerEvent) => {
      if (e instanceof KeyboardEvent) {
        if (e.key === 'Escape') setReactionTargetId(null);
        return;
      }
      const target = e.target as HTMLElement | null;
      if (target && target.closest('[data-reaction-picker]')) return;
      setReactionTargetId(null);
    };
    window.addEventListener('keydown', handleDismiss);
    window.addEventListener('pointerdown', handleDismiss);
    return () => {
      window.removeEventListener('keydown', handleDismiss);
      window.removeEventListener('pointerdown', handleDismiss);
    };
  }, [reactionTargetId]);

  const cancelLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressOriginRef.current = null;
  };

  useEffect(() => {
    return () => {
      cancelLongPress();
      setPendingPhoto((prev) => {
        if (prev) URL.revokeObjectURL(prev.previewUrl);
        return null;
      });
    };
  }, []);

  const activeLightboxIndex = useMemo(() => {
    if (!lightboxMessageId) return -1;
    return sharedMediaMessages.findIndex((msg) => msg.id === lightboxMessageId);
  }, [lightboxMessageId, sharedMediaMessages]);

  const activeLightboxMessage =
    activeLightboxIndex >= 0 ? sharedMediaMessages[activeLightboxIndex] : null;

  useEffect(() => {
    if (!activeLightboxMessage) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLightboxMessageId(null);
      } else if (e.key === 'ArrowLeft' && activeLightboxIndex > 0) {
        setLightboxMessageId(sharedMediaMessages[activeLightboxIndex - 1].id);
      } else if (
        e.key === 'ArrowRight' &&
        activeLightboxIndex >= 0 &&
        activeLightboxIndex < sharedMediaMessages.length - 1
      ) {
        setLightboxMessageId(sharedMediaMessages[activeLightboxIndex + 1].id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeLightboxMessage, activeLightboxIndex, sharedMediaMessages]);

  const filteredMessages = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return conversationMessages;
    return conversationMessages.filter((msg) =>
      (msg.text || '').toLowerCase().includes(q)
    );
  }, [conversationMessages, searchQuery]);

  const groupedMessages = useMemo(() => {
    const groups: { label: string; items: ChatMessage[] }[] = [];
    for (const msg of filteredMessages) {
      const label = formatDateLabel(msg.createdAt);
      const last = groups[groups.length - 1];
      if (!last || last.label !== label) {
        groups.push({ label, items: [msg] });
      } else {
        last.items.push(msg);
      }
    }
    return groups;
  }, [filteredMessages]);

  const clearPendingPhoto = () => {
    setPendingPhoto((prev) => {
      if (prev) URL.revokeObjectURL(prev.previewUrl);
      return null;
    });
  };

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = draft.trim();
    if ((!trimmed && !pendingPhoto) || sending) return;

    setSending(true);
    setSendError(null);
    try {
      await onSendMessage(
        trimmed,
        pendingPhoto?.dataUrl ?? null,
        pendingPhoto?.blob ?? null
      );
      setDraft('');
      clearPendingPhoto();
    } catch (err) {
      setSendError(err instanceof Error ? err.message : 'Failed to send message.');
    } finally {
      setSending(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const hasSearch = searchQuery.trim().length > 0;

  const renderSharedMediaSidebarContent = (isMobileDrawer: boolean) => (
    <>
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-16 -right-14 h-44 w-44 rounded-full bg-violet-500/25 dark:bg-violet-500/20 blur-3xl"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-20 -left-14 h-44 w-44 rounded-full bg-indigo-500/20 dark:bg-indigo-500/15 blur-3xl"
      />

      <div className="relative z-10 h-14 shrink-0 px-4 border-b border-slate-200/60 dark:border-white/10 bg-gradient-to-b from-violet-500/18 to-transparent flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <Images className="h-4 w-4 text-violet-600 dark:text-violet-300 shrink-0" aria-hidden="true" />
          <h3 className="font-display text-sm font-bold tracking-tight text-slate-900 dark:text-white truncate">
            Shared Media
          </h3>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
            {sharedMediaMessages.length}{' '}
            {sharedMediaMessages.length === 1 ? 'photo' : 'photos'}
          </span>
          <button
            type="button"
            onClick={() =>
              isMobileDrawer ? setMobileSidebarOpen(false) : setDesktopSidebarOpen(false)
            }
            aria-label="Close shared media sidebar"
            className="nl-icon-btn min-h-[36px] min-w-[36px] flex items-center justify-center rounded-full text-slate-500 hover:text-slate-900 hover:bg-white/80 dark:text-slate-400 dark:hover:text-white dark:hover:bg-white/10"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Active Conversation Profile Summary */}
      <div className="relative z-10 mx-3 mt-3 rounded-2xl border border-slate-200/80 dark:border-white/10 bg-gradient-to-br from-violet-500/12 via-white/70 to-indigo-500/10 dark:from-violet-500/16 dark:via-[#151624]/85 dark:to-indigo-500/14 p-3.5 flex items-center gap-3 shadow-xs">
        <Avatar name={friend.name} color={friend.avatarColor} imageUrl={friend.avatarImageUrl} size="md" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
            {friend.name}
          </p>
          <p className="font-mono text-xs text-slate-500 dark:text-slate-400 truncate">
            @{friend.username}
          </p>
          {friend.bio && (
            <p className="text-xs text-slate-600 dark:text-slate-300 mt-1 line-clamp-2">
              {friend.bio}
            </p>
          )}
        </div>
      </div>

      {/* Media Gallery Grid */}
      <div className="relative z-10 flex-1 overflow-y-auto p-3.5">
        {sharedMediaMessages.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center px-3 py-8 space-y-3">
            <div className="h-12 w-12 rounded-2xl bg-gradient-to-br from-violet-500/20 to-indigo-500/20 border border-violet-500/25 flex items-center justify-center text-violet-600 dark:text-violet-300 shadow-xs">
              <Images className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                No shared media yet
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                Photos exchanged with {friend.name} in this conversation will appear here.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setSendError(null);
                if (isMobileDrawer) setMobileSidebarOpen(false);
                setCameraOpen(true);
              }}
              className="nl-btn min-h-[40px] rounded-full border border-slate-300/80 dark:border-white/12 bg-white/85 dark:bg-[#171824] px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-[#1f2030] inline-flex items-center gap-2 whitespace-nowrap"
            >
              <Camera className="h-3.5 w-3.5 text-violet-600 dark:text-violet-400" aria-hidden="true" />
              <span>Share a Photo</span>
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-3 gap-2">
            {sharedMediaMessages.map((mediaMsg) => {
              const isMine = mediaMsg.senderId === currentUser.id;
              return (
                <button
                  key={mediaMsg.id}
                  type="button"
                  onClick={() => setLightboxMessageId(mediaMsg.id)}
                  aria-label={`View photo sent by ${isMine ? 'you' : friend.name} on ${formatDateLabel(mediaMsg.createdAt)}`}
                  className="nl-media-tile group relative aspect-square w-full overflow-hidden rounded-2xl border border-slate-200/80 dark:border-white/12 bg-slate-100 dark:bg-[#151624] focus:outline-none focus:ring-2 focus:ring-violet-500"
                >
                  <img
                    src={mediaMsg.imageUrl ?? ''}
                    alt={mediaMsg.text || `Photo shared by ${isMine ? 'you' : friend.name}`}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-110"
                  />
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/35 to-transparent px-2 py-1.5 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity duration-200 text-left">
                    <span className="block text-[10px] font-medium text-white truncate">
                      {isMine ? 'You' : friend.name}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </>
  );

  return (
    <div className="flex-1 flex h-full min-w-0 bg-transparent relative">
      <div className="flex-1 flex flex-col min-w-0 h-full bg-transparent">
      {/* Chat Header with cosmic top wash matching right screenshot */}
      <div className="h-14 shrink-0 px-3 sm:px-5 bg-gradient-to-b from-violet-500/20 via-white/80 to-white/75 dark:from-violet-600/28 dark:via-[#111220]/85 dark:to-[#0d0e18]/85 backdrop-blur-2xl border-b border-slate-200/70 dark:border-white/10 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onBackMobile}
            aria-label="Back to chats"
            className="nl-icon-btn lg:hidden min-h-[44px] min-w-[44px] -ml-1.5 flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-300 hover:bg-white/80 dark:hover:bg-slate-800/80"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
          <Avatar name={friend.name} color={friend.avatarColor} imageUrl={friend.avatarImageUrl} size="sm" />
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white truncate">
              {friend.name}
            </h2>
            <p className="font-mono text-xs text-slate-500 dark:text-slate-400 truncate">
              @{friend.username} ·{' '}
              {connectionState === 'connected'
                ? 'Local peer live'
                : connectionState === 'connecting'
                  ? 'Pairing peer...'
                  : 'Offline · No data'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {confirmClear ? (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={async () => {
                  await onClearHistory();
                  setConfirmClear(false);
                }}
                className="nl-btn min-h-[36px] rounded-lg bg-rose-600 hover:bg-rose-700 px-2.5 py-1 text-xs font-medium text-white whitespace-nowrap"
              >
                Clear Chat
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="nl-btn min-h-[36px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white/80 dark:bg-slate-900/80 px-2.5 py-1 text-xs font-medium text-slate-600 dark:text-slate-300 whitespace-nowrap"
              >
                Cancel
              </button>
            </div>
          ) : (
            <>
              <button
                type="button"
                onClick={() => setDesktopSidebarOpen((v) => !v)}
                title={desktopSidebarOpen ? 'Hide shared media' : 'Show shared media'}
                aria-label={desktopSidebarOpen ? 'Hide shared media sidebar' : 'Show shared media sidebar'}
                aria-pressed={desktopSidebarOpen}
                className={`nl-icon-btn hidden lg:flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full transition-colors ${
                  desktopSidebarOpen
                    ? 'text-violet-700 bg-violet-500/15 dark:text-violet-300 dark:bg-violet-500/20'
                    : 'text-slate-500 hover:text-slate-900 hover:bg-white/80 dark:text-slate-400 dark:hover:text-white dark:hover:bg-white/10'
                }`}
              >
                {desktopSidebarOpen ? (
                  <PanelRightClose className="h-4 w-4" />
                ) : (
                  <PanelRightOpen className="h-4 w-4" />
                )}
              </button>
              <button
                type="button"
                onClick={() => setMobileSidebarOpen(true)}
                title="Shared media"
                aria-label={`Open shared media (${sharedMediaMessages.length})`}
                className="nl-icon-btn lg:hidden min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-slate-500 hover:text-violet-700 hover:bg-white/80 dark:text-slate-400 dark:hover:text-violet-300 dark:hover:bg-white/10"
              >
                <Images className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(true)}
                title="Clear chat history"
                aria-label="Clear chat history"
                className="nl-icon-btn min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-slate-500 hover:text-slate-900 hover:bg-white/80 dark:text-slate-400 dark:hover:text-white dark:hover:bg-white/10"
              >
                <Trash2 className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={onRemoveFriend}
                title="Remove friend"
                aria-label="Remove friend"
                className="nl-icon-btn min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-slate-500 hover:text-rose-600 hover:bg-rose-50/90 dark:text-slate-400 dark:hover:text-rose-400 dark:hover:bg-rose-950/40"
              >
                <UserMinus className="h-4 w-4" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Conversation Search Bar */}
      <div className="shrink-0 px-3 sm:px-5 py-2.5 bg-white/65 dark:bg-[#0d0e18]/75 backdrop-blur-xl border-b border-slate-200/70 dark:border-white/10">
        <div className="relative flex items-center max-w-4xl mx-auto">
          <Search
            className="h-4 w-4 text-slate-400 absolute left-3.5 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && searchQuery) {
                e.preventDefault();
                setSearchQuery('');
              }
            }}
            placeholder="Search messages in this conversation..."
            aria-label="Search messages in this conversation"
            className="w-full min-h-[40px] rounded-full border border-slate-200/80 dark:border-white/12 bg-white/75 dark:bg-[#141522]/90 pl-10 pr-28 py-1.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-violet-500 transition-shadow [&::-webkit-search-cancel-button]:hidden"
          />
          {hasSearch && (
            <div className="absolute right-1.5 flex items-center gap-1.5">
              <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                {filteredMessages.length}{' '}
                {filteredMessages.length === 1 ? 'match' : 'matches'}
              </span>
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear message search"
                className="nl-icon-btn min-h-[32px] min-w-[32px] flex items-center justify-center rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 dark:text-slate-400 dark:hover:text-white dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Messages Timeline */}
      <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 space-y-6">
        {conversationMessages.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center max-w-sm mx-auto space-y-2 py-12">
            <div className="rounded-2xl bg-white/75 dark:bg-slate-900/75 backdrop-blur-xl border border-white/60 dark:border-slate-800/70 p-7 shadow-lg shadow-teal-950/5 dark:shadow-black/25 space-y-2">
              <div className="mx-auto flex justify-center">
                <Avatar name={friend.name} color={friend.avatarColor} imageUrl={friend.avatarImageUrl} size="lg" />
              </div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white pt-2">
                Start chatting with {friend.name}
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                Messages, camera photos, and emoji reactions save right on your device with zero mobile data. Pair devices in Offline Sync over local Wi-Fi or sync tabs directly.
              </p>
            </div>
          </div>
        ) : filteredMessages.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center max-w-sm mx-auto space-y-3 py-12">
            <div className="h-11 w-11 rounded-full bg-white/85 dark:bg-slate-900/85 backdrop-blur-md border border-slate-200 dark:border-slate-800 flex items-center justify-center text-slate-400">
              <Search className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                No matching messages
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Nothing in this conversation matches &ldquo;{searchQuery.trim()}&rdquo;.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="nl-btn min-h-[40px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white/85 dark:bg-slate-900/85 px-3.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-800"
            >
              Clear Search
            </button>
          </div>
        ) : (
          groupedMessages.map((group) => (
            <div key={group.label} className="space-y-3">
              <div className="flex items-center justify-center">
                <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  {group.label}
                </span>
              </div>
              <div className="space-y-2">
                {group.items.map((msg) => {
                  const isMine = msg.senderId === currentUser.id;
                  const reactionsMap = msg.reactions ?? {};
                  const myReaction = reactionsMap[currentUser.id] ?? null;
                  const reactionEntries = Object.entries(reactionsMap);
                  const reactionCounts = reactionEntries.reduce<Record<string, number>>(
                    (acc, [, emoji]) => {
                      acc[emoji] = (acc[emoji] || 0) + 1;
                      return acc;
                    },
                    {}
                  );
                  const isPickerOpen = reactionTargetId === msg.id;

                  const handleSelectReaction = async (emoji: string) => {
                    setReactionTargetId(null);
                    try {
                      await onReactMessage(msg.id, myReaction === emoji ? null : emoji);
                    } catch (err) {
                      setSendError(
                        err instanceof Error ? err.message : 'Could not update reaction.'
                      );
                    }
                  };

                  return (
                    <div
                      key={msg.id}
                      className={`relative flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
                    >
                      {isPickerOpen && (
                        <div
                          data-reaction-picker
                          role="toolbar"
                          aria-label="Choose reaction emoji"
                          className={`mb-1.5 z-20 inline-flex items-center gap-1 rounded-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 shadow-lg ${
                            isMine ? 'self-end' : 'self-start'
                          }`}
                        >
                          {REACTION_EMOJIS.map((emoji) => {
                            const selected = myReaction === emoji;
                            return (
                              <button
                                key={emoji}
                                type="button"
                                onClick={() => handleSelectReaction(emoji)}
                                aria-label={`React with ${emoji}`}
                                aria-pressed={selected}
                                className={`h-9 w-9 rounded-full flex items-center justify-center text-lg transition-transform hover:scale-115 active:scale-95 ${
                                  selected
                                    ? 'bg-violet-100 dark:bg-violet-500/30 ring-1 ring-violet-600 dark:ring-violet-400'
                                    : 'hover:bg-slate-100 dark:hover:bg-slate-800'
                                }`}
                              >
                                {emoji}
                              </button>
                            );
                          })}
                        </div>
                      )}

                      <div
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setReactionTargetId((curr) => (curr === msg.id ? null : msg.id));
                        }}
                        onPointerDown={(e) => {
                          if (e.button === 2) return;
                          cancelLongPress();
                          suppressNextClickRef.current = false;
                          longPressOriginRef.current = { x: e.clientX, y: e.clientY };
                          longPressTimerRef.current = window.setTimeout(() => {
                            suppressNextClickRef.current = true;
                            setReactionTargetId(msg.id);
                            longPressTimerRef.current = null;
                          }, 450);
                        }}
                        onPointerMove={(e) => {
                          const origin = longPressOriginRef.current;
                          if (!origin) return;
                          if (
                            Math.abs(e.clientX - origin.x) > 10 ||
                            Math.abs(e.clientY - origin.y) > 10
                          ) {
                            cancelLongPress();
                          }
                        }}
                        onPointerUp={cancelLongPress}
                        onPointerCancel={cancelLongPress}
                        className={`select-none sm:select-text max-w-[82%] sm:max-w-[68%] rounded-2xl text-sm leading-relaxed whitespace-pre-wrap break-words overflow-hidden transition-shadow duration-200 ${
                          msg.imageUrl ? 'p-1.5' : 'px-4 py-2.5'
                        } ${
                          isMine
                            ? 'bg-gradient-to-br from-violet-600 to-indigo-600 dark:from-[#211f38] dark:to-[#181927] dark:border dark:border-white/12 text-white rounded-br-sm shadow-md shadow-violet-950/20'
                            : 'bg-white/90 dark:bg-[#131420]/90 backdrop-blur-md text-slate-900 dark:text-slate-100 border border-slate-200/80 dark:border-white/10 rounded-bl-sm shadow-xs'
                        }`}
                      >
                        {msg.imageUrl && (
                          <button
                            type="button"
                            onClick={() => {
                              if (suppressNextClickRef.current) {
                                suppressNextClickRef.current = false;
                                return;
                              }
                              setLightboxMessageId(msg.id);
                            }}
                            className="block w-full overflow-hidden rounded-xl focus:outline-none focus:ring-2 focus:ring-white/80"
                            aria-label="Open photo attachment"
                          >
                            <img
                              src={msg.imageUrl}
                              alt={msg.text ? msg.text : 'Camera photo attachment'}
                              loading="lazy"
                              referrerPolicy="no-referrer"
                              className="max-h-72 w-full object-cover rounded-xl bg-slate-950/10"
                            />
                          </button>
                        )}
                        {msg.text && (
                          <div className={msg.imageUrl ? 'px-2.5 pt-2 pb-1' : ''}>
                            {renderHighlightedText(msg.text, searchQuery, isMine)}
                          </div>
                        )}
                      </div>

                      {Object.keys(reactionCounts).length > 0 && (
                        <div
                          className={`mt-1 flex flex-wrap items-center gap-1 ${
                            isMine ? 'justify-end' : 'justify-start'
                          }`}
                        >
                          {Object.entries(reactionCounts).map(([emoji, count]) => {
                            const isMineReaction = myReaction === emoji;
                            return (
                              <button
                                key={emoji}
                                type="button"
                                onClick={() => handleSelectReaction(emoji)}
                                aria-label={`${emoji} reaction (${count})${
                                  isMineReaction ? ', click to remove' : ', click to add'
                                }`}
                                aria-pressed={isMineReaction}
                                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition-all duration-150 hover:scale-108 active:scale-95 ${
                                  isMineReaction
                                    ? 'border-violet-500/50 bg-violet-50/90 text-violet-900 dark:border-violet-400/50 dark:bg-violet-500/20 dark:text-violet-200'
                                    : 'border-slate-200/90 bg-white/85 text-slate-700 hover:bg-white dark:border-white/12 dark:bg-[#171824] dark:text-slate-200 dark:hover:bg-[#1f2030]'
                                }`}
                              >
                                <span>{emoji}</span>
                                {count > 1 && (
                                  <span className="text-[11px] font-medium tabular-nums">
                                    {count}
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      )}
                      <div className="mt-1 px-1 flex items-center gap-1.5 text-[11px] text-slate-400 dark:text-slate-500 tabular-nums">
                        <span>{formatTime(msg.createdAt)}</span>
                        {isMine && (
                          <>
                            <span aria-hidden="true">·</span>
                            {msg.synced === false ? (
                              <span
                                className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400"
                                aria-label="Queued offline"
                              >
                                <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
                                <span>Queued</span>
                              </span>
                            ) : msg.readAt ? (
                              <span
                                className="inline-flex items-center gap-1 text-violet-600 dark:text-violet-400 font-medium"
                                aria-label="Read"
                              >
                                <CheckCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                <span>Read</span>
                              </span>
                            ) : msg.deliveredAt ? (
                              <span
                                className="inline-flex items-center gap-1 text-slate-500 dark:text-slate-400"
                                aria-label="Delivered"
                              >
                                <CheckCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                <span>Delivered</span>
                              </span>
                            ) : (
                              <span
                                className="inline-flex items-center gap-1 text-slate-400 dark:text-slate-500"
                                aria-label="Sent"
                              >
                                <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                <span>Sent</span>
                              </span>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))
        )}
        <div ref={bottomRef} />
      </div>

      {/* Capsule Composer matching reference right screen */}
      <form
        onSubmit={handleSend}
        className="shrink-0 bg-white/75 dark:bg-[#0b0c15]/85 backdrop-blur-2xl border-t border-slate-200/70 dark:border-white/10 p-3 sm:p-4 pb-safe space-y-2.5"
      >
        {sendError && (
          <div
            role="alert"
            className="max-w-4xl mx-auto rounded-2xl border border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-950/40 px-3.5 py-2 text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between gap-2"
          >
            <span>{sendError}</span>
            <button
              type="button"
              onClick={() => setSendError(null)}
              aria-label="Dismiss error"
              className="nl-icon-btn shrink-0 text-rose-600 dark:text-rose-300 hover:opacity-75"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {pendingPhoto && (
          <div className="max-w-4xl mx-auto flex items-center gap-3 rounded-2xl border border-slate-200/80 dark:border-white/12 bg-white/80 dark:bg-[#151624] p-2">
            <img
              src={pendingPhoto.previewUrl}
              alt="Pending camera attachment"
              className="h-14 w-14 rounded-xl object-cover shrink-0 border border-slate-200 dark:border-white/10"
            />
            <div className="flex-1 min-w-0">
              <p className="text-xs font-medium text-slate-800 dark:text-slate-200">
                Camera photo attached (ready offline)
              </p>
              <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                {pendingPhoto.width}×{pendingPhoto.height} ·{' '}
                {Math.max(1, Math.round(pendingPhoto.blob.size / 1024))} KB
              </p>
            </div>
            <button
              type="button"
              onClick={clearPendingPhoto}
              aria-label="Remove attached photo"
              className="nl-icon-btn min-h-[36px] min-w-[36px] flex items-center justify-center rounded-full text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 dark:text-slate-400 dark:hover:text-white dark:hover:bg-white/10"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        <div className="flex items-center gap-2 max-w-4xl mx-auto">
          <button
            type="button"
            onClick={() => {
              setSendError(null);
              setCameraOpen(true);
            }}
            disabled={sending}
            aria-label="Take photo with camera"
            title="Take photo with camera"
            className="nl-icon-btn min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full border border-slate-300/80 dark:border-white/12 bg-white/80 dark:bg-[#151624] text-slate-600 dark:text-slate-300 hover:text-violet-600 dark:hover:text-violet-300 hover:border-violet-500/40 disabled:opacity-40 shrink-0"
          >
            <Camera className="h-4 w-4" aria-hidden="true" />
          </button>

          <div className="flex-1 flex items-center gap-2 rounded-full border border-slate-300/80 dark:border-white/14 bg-white/85 dark:bg-[#151624] pl-4 pr-1.5 py-1 focus-within:ring-2 focus-within:ring-violet-500 transition-shadow">
            <textarea
              rows={1}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={
                pendingPhoto ? 'Add a caption (optional)...' : 'Type here...'
              }
              aria-label={`Message ${friend.name}`}
              className="flex-1 min-h-[36px] max-h-28 resize-none bg-transparent py-2 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={sending || (!draft.trim() && !pendingPhoto)}
              aria-label="Send message"
              className="nl-btn-primary group h-9 w-9 rounded-full bg-gradient-to-br from-violet-400 via-purple-600 to-indigo-600 hover:from-violet-300 hover:to-indigo-500 disabled:opacity-35 text-white flex items-center justify-center shrink-0 shadow-md shadow-violet-600/35"
            >
              <Send className="h-4 w-4 transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </form>

      <CameraCaptureModal
        isOpen={cameraOpen}
        onClose={() => setCameraOpen(false)}
        onConfirm={(photo) => {
          setPendingPhoto((prev) => {
            if (prev) URL.revokeObjectURL(prev.previewUrl);
            return photo;
          });
          setCameraOpen(false);
        }}
      />
      </div>

      {/* Desktop Shared Media Sidebar */}
      {desktopSidebarOpen && (
        <aside
          aria-label="Conversation shared media"
          className="nl-sidebar-enter relative hidden lg:flex w-72 xl:w-80 shrink-0 lg:my-3 lg:mr-3 lg:rounded-[28px] flex-col border border-slate-200/80 dark:border-white/10 bg-white/75 dark:bg-[#0e0f1a]/86 backdrop-blur-2xl shadow-2xl shadow-violet-950/12 dark:shadow-black/55 overflow-hidden"
        >
          {renderSharedMediaSidebarContent(false)}
        </aside>
      )}

      {/* Mobile / Tablet Shared Media Drawer */}
      {mobileSidebarOpen && (
        <div className="lg:hidden fixed inset-0 z-40 flex justify-end">
          <div
            aria-hidden="true"
            onClick={() => setMobileSidebarOpen(false)}
            className="nl-backdrop-enter fixed inset-0 bg-slate-950/55 backdrop-blur-xs"
          />
          <aside
            aria-label="Conversation shared media"
            className="nl-drawer-enter relative z-10 w-80 max-w-[88vw] h-full rounded-l-[28px] flex flex-col border-l border-slate-200/80 dark:border-white/12 bg-white/92 dark:bg-[#0e0f1a]/95 backdrop-blur-2xl shadow-2xl overflow-hidden"
          >
            {renderSharedMediaSidebarContent(true)}
          </aside>
        </div>
      )}

      {activeLightboxMessage?.imageUrl && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Photo attachment preview"
          onClick={() => setLightboxMessageId(null)}
          className="fixed inset-0 z-50 bg-slate-950/90 backdrop-blur-sm flex flex-col items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-4xl flex items-center justify-between gap-4 text-white mb-3"
          >
            <div className="min-w-0">
              <p className="text-sm font-medium truncate">
                {activeLightboxMessage.senderId === currentUser.id ? 'You' : friend.name}
              </p>
              <p className="text-xs text-slate-300 tabular-nums">
                {formatDateLabel(activeLightboxMessage.createdAt)} ·{' '}
                {formatTime(activeLightboxMessage.createdAt)}
                {sharedMediaMessages.length > 1 && (
                  <>
                    {' · '}
                    {activeLightboxIndex + 1} / {sharedMediaMessages.length}
                  </>
                )}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setLightboxMessageId(null)}
              aria-label="Close photo preview"
              className="nl-icon-btn min-h-[44px] min-w-[44px] rounded-full bg-slate-900/80 text-white hover:bg-slate-800 flex items-center justify-center shrink-0"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="relative flex items-center justify-center w-full max-w-4xl">
            {activeLightboxIndex > 0 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setLightboxMessageId(sharedMediaMessages[activeLightboxIndex - 1].id);
                }}
                aria-label="Previous photo"
                className="nl-icon-btn absolute left-2 sm:left-4 z-10 min-h-[44px] min-w-[44px] rounded-full bg-slate-900/80 text-white hover:bg-slate-800 flex items-center justify-center"
              >
                <ChevronLeft className="h-5 w-5" />
              </button>
            )}

            <img
              src={activeLightboxMessage.imageUrl}
              alt={activeLightboxMessage.text || 'Full size attachment'}
              referrerPolicy="no-referrer"
              onClick={(e) => e.stopPropagation()}
              className="max-h-[78vh] max-w-[92vw] rounded-xl object-contain"
            />

            {activeLightboxIndex >= 0 &&
              activeLightboxIndex < sharedMediaMessages.length - 1 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setLightboxMessageId(sharedMediaMessages[activeLightboxIndex + 1].id);
                  }}
                  aria-label="Next photo"
                  className="nl-icon-btn absolute right-2 sm:right-4 z-10 min-h-[44px] min-w-[44px] rounded-full bg-slate-900/80 text-white hover:bg-slate-800 flex items-center justify-center"
                >
                  <ChevronRight className="h-5 w-5" />
                </button>
              )}
          </div>

          {activeLightboxMessage.text && (
            <p
              onClick={(e) => e.stopPropagation()}
              className="mt-3 max-w-2xl text-center text-sm text-slate-200 px-4"
            >
              {activeLightboxMessage.text}
            </p>
          )}
        </div>
      )}
    </div>
  );
};
