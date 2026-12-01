import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { signOut } from 'firebase/auth';
import {
  Link2,
  LogOut,
  MessageSquare,
  Moon,
  Search,
  Sun,
  UserCircle2,
  UserPlus,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { AmbientBackground } from './components/AmbientBackground';
import { AuthScreen } from './components/AuthScreen';
import { Avatar } from './components/Avatar';
import { ChatThread } from './components/ChatThread';
import { FindPeoplePane } from './components/FindPeoplePane';
import { FriendsPane } from './components/FriendsPane';
import { NearlineEmblem } from './components/NearlineEmblem';
import { OfflineSyncPanel } from './components/OfflineSyncPanel';
import { ProfilePane } from './components/ProfilePane';
import { PWAInstallButton } from './components/PWAInstallButton';
import { auth } from './lib/firebase';
import { getPairKey } from './lib/crypto';
import {
  acceptFriendRequest,
  addPostComment,
  clearConversationMessages,
  createUserPost,
  deletePostComment,
  deleteSavedContact,
  deleteUserPost,
  getActiveSessionUserId,
  getAllFriendships,
  getAllMessages,
  getAllPosts,
  getAllPublicUsers,
  getContactsForUser,
  getUserById,
  markConversationDelivered,
  markConversationRead,
  reactToOfflineMessage,
  removeFriendship,
  saveContactsBulk,
  sendChatMessage,
  sendFriendRequest,
  setActiveSessionUserId,
  subscribeToDbChanges,
  togglePostLike,
  toPublicUser,
  updateUserProfile,
} from './lib/offlineDb';
import { sharedPeerLink, type PeerLinkSnapshot } from './lib/p2pSync';
import type {
  ActiveTab,
  ChatMessage,
  Friendship,
  GlobalConnectionState,
  PublicUser,
  SavedContact,
  UserPost,
} from './types';

function formatShortTime(ts: number): string {
  const date = new Date(ts);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export default function App() {
  const [isDark, setIsDark] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('nearline_theme');
      return saved ? saved === 'dark' : true;
    } catch {
      return true;
    }
  });

  const [ready, setReady] = useState(false);
  const [currentUser, setCurrentUser] = useState<PublicUser | null>(null);
  const [allUsers, setAllUsers] = useState<PublicUser[]>([]);
  const [friendships, setFriendships] = useState<Friendship[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [posts, setPosts] = useState<UserPost[]>([]);
  const [contacts, setContacts] = useState<SavedContact[]>([]);
  const [peerSnap, setPeerSnap] = useState<PeerLinkSnapshot>(() => sharedPeerLink.getSnapshot());

  const [activeTab, setActiveTab] = useState<ActiveTab>('chats');
  const [selectedFriendId, setSelectedFriendId] = useState<string | null>(null);
  const [chatSearch, setChatSearch] = useState('');
  const [sidebarFilter, setSidebarFilter] = useState<'all' | 'unread'>('all');

  useEffect(() => {
    const root = document.documentElement;
    if (isDark) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem('nearline_theme', isDark ? 'dark' : 'light');
    } catch {
      // Ignore
    }
  }, [isDark]);

  const reloadOfflineData = useCallback(async () => {
    const activeId = getActiveSessionUserId();
    const [users, fships, msgs, allPosts, userContacts] = await Promise.all([
      getAllPublicUsers(),
      getAllFriendships(),
      getAllMessages(),
      getAllPosts(),
      activeId ? getContactsForUser(activeId) : Promise.resolve([]),
    ]);
    setAllUsers(users);
    setFriendships(fships);
    setMessages(msgs);
    setPosts(allPosts);
    setContacts(userContacts);
    setCurrentUser((prev) => {
      if (!prev) return prev;
      const updatedSelf = users.find((u) => u.id === prev.id);
      return updatedSelf ?? prev;
    });
  }, []);

  // Boot directly from local IndexedDB (100% offline, zero internet required)
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const sessionId = getActiveSessionUserId();
        if (sessionId) {
          const found = await getUserById(sessionId);
          if (active && found) {
            setCurrentUser(toPublicUser(found));
          }
        }
        await reloadOfflineData();
      } finally {
        if (active) setReady(true);
      }
    })();

    const unsubDb = subscribeToDbChanges(() => {
      reloadOfflineData().catch(() => {});
    });
    const unsubPeer = sharedPeerLink.subscribe((snap) => {
      setPeerSnap(snap);
      reloadOfflineData().catch(() => {});
    });

    return () => {
      active = false;
      unsubDb();
      unsubPeer();
    };
  }, [reloadOfflineData]);

  // Keep peer link informed of active local user & stamp incoming deliveredAt
  useEffect(() => {
    sharedPeerLink.setLocalUserId(currentUser?.id ?? null);
    if (!currentUser) return;
    markConversationDelivered(currentUser.id).catch(() => {});
  }, [currentUser, messages.length]);

  const userMap = useMemo(() => new Map(allUsers.map((u) => [u.id, u])), [allUsers]);

  const acceptedFriendPairs = useMemo(() => {
    if (!currentUser) return [];
    return friendships
      .filter(
        (f) =>
          f.status === 'accepted' &&
          (f.requesterId === currentUser.id || f.addresseeId === currentUser.id)
      )
      .map((f) => {
        const friendId = f.requesterId === currentUser.id ? f.addresseeId : f.requesterId;
        const friend = userMap.get(friendId);
        return friend ? { friendship: f, friend } : null;
      })
      .filter((x): x is { friendship: Friendship; friend: PublicUser } => Boolean(x));
  }, [friendships, currentUser, userMap]);

  const selectedFriend = useMemo(() => {
    if (!selectedFriendId) return null;
    return acceptedFriendPairs.find((p) => p.friend.id === selectedFriendId) ?? null;
  }, [acceptedFriendPairs, selectedFriendId]);

  const activeThreadMessages = useMemo(() => {
    if (!currentUser || !selectedFriend) return [];
    const pairKey = getPairKey(currentUser.id, selectedFriend.friend.id);
    return messages.filter((m) => m.pairKey === pairKey);
  }, [currentUser, selectedFriend, messages]);

  // Mark active conversation messages as read
  useEffect(() => {
    if (!currentUser || !selectedFriend || activeTab !== 'chats') return;
    markConversationRead(currentUser.id, selectedFriend.friend.id).catch(() => {});
  }, [currentUser, selectedFriend, activeTab, activeThreadMessages.length]);

  const incomingRequestCount = useMemo(() => {
    if (!currentUser) return 0;
    return friendships.filter(
      (f) => f.status === 'pending' && f.addresseeId === currentUser.id
    ).length;
  }, [friendships, currentUser]);

  const conversationList = useMemo(() => {
    if (!currentUser) return [];
    const q = chatSearch.trim().toLowerCase().replace(/^@/, '');

    return acceptedFriendPairs
      .map(({ friendship, friend }) => {
        const pairKey = getPairKey(currentUser.id, friend.id);
        const threadMsgs = messages.filter((m) => m.pairKey === pairKey);
        const lastMsg = threadMsgs[threadMsgs.length - 1] ?? null;
        const unreadCount = threadMsgs.filter(
          (m) => m.receiverId === currentUser.id && m.readAt === null
        ).length;
        return { friendship, friend, lastMsg, unreadCount };
      })
      .filter(({ friend }) => {
        if (!q) return true;
        return (
          friend.name.toLowerCase().includes(q) ||
          friend.username.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const ta = a.lastMsg?.createdAt ?? a.friendship.updatedAt;
        const tb = b.lastMsg?.createdAt ?? b.friendship.updatedAt;
        return tb - ta;
      });
  }, [acceptedFriendPairs, messages, currentUser, chatSearch]);

  const totalUnreadCount = useMemo(
    () => conversationList.reduce((acc, item) => acc + item.unreadCount, 0),
    [conversationList]
  );

  const visibleConversationList = useMemo(() => {
    if (sidebarFilter === 'unread') {
      return conversationList.filter((item) => item.unreadCount > 0);
    }
    return conversationList;
  }, [conversationList, sidebarFilter]);

  const connectionState: GlobalConnectionState =
    peerSnap.state === 'connected'
      ? 'connected'
      : peerSnap.state === 'connecting'
        ? 'connecting'
        : 'offline';

  const handleSignOut = async () => {
    setActiveSessionUserId(null);
    setCurrentUser(null);
    setContacts([]);
    setSelectedFriendId(null);
    setActiveTab('chats');
    signOut(auth).catch(() => {});
  };

  const handleOpenChat = (friendId: string) => {
    setSelectedFriendId(friendId);
    setActiveTab('chats');
  };

  if (!ready) {
    return (
      <div className="relative min-h-screen flex items-center justify-center text-sm text-slate-600 dark:text-slate-300">
        <AmbientBackground />
        <span className="relative z-10">Loading local storage...</span>
      </div>
    );
  }

  if (!currentUser) {
    return (
      <AuthScreen
        isDark={isDark}
        onToggleTheme={() => setIsDark((d) => !d)}
        onSignedIn={async (user, isNewSignup) => {
          setCurrentUser(user);
          await reloadOfflineData();
          if (isNewSignup) {
            setActiveTab('discover');
          }
        }}
      />
    );
  }

  const isMobileChatOpen = activeTab === 'chats' && Boolean(selectedFriend);

  return (
    <div className="relative h-screen flex flex-col text-slate-900 dark:text-slate-100 overflow-hidden">
      <AmbientBackground />
      {/* Desktop & Mobile Top Header */}
      <header
        className={`relative z-10 h-14 shrink-0 border-b border-slate-200/70 dark:border-white/10 bg-white/75 dark:bg-[#0d0e18]/80 backdrop-blur-2xl px-4 lg:px-6 items-center justify-between gap-8 ${
          isMobileChatOpen ? 'hidden lg:flex' : 'flex'
        }`}
      >
        <button
          type="button"
          onClick={() => {
            setActiveTab('chats');
            setSelectedFriendId(null);
          }}
          className="inline-flex items-center gap-2 font-display text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0 transition-transform duration-200 hover:scale-[1.03] active:scale-[0.98]"
        >
          <NearlineEmblem className="h-5 w-5 text-violet-600 dark:text-violet-400" />
          <span>Nearline</span>
        </button>

        <nav className="hidden lg:flex items-center gap-7 text-sm font-medium">
          <button
            type="button"
            onClick={() => setActiveTab('chats')}
            className={`min-h-[40px] py-1 border-b-2 transition-all duration-200 whitespace-nowrap shrink-0 tabular-nums hover:-translate-y-px ${
              activeTab === 'chats'
                ? 'border-violet-600 text-slate-900 dark:border-violet-400 dark:text-white'
                : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            Chats{totalUnreadCount > 0 ? ` (${totalUnreadCount})` : ''}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('friends')}
            className={`min-h-[40px] py-1 border-b-2 transition-all duration-200 whitespace-nowrap shrink-0 tabular-nums hover:-translate-y-px ${
              activeTab === 'friends'
                ? 'border-violet-600 text-slate-900 dark:border-violet-400 dark:text-white'
                : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            Friends{incomingRequestCount > 0 ? ` (${incomingRequestCount})` : ''}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('discover')}
            className={`min-h-[40px] py-1 border-b-2 transition-all duration-200 whitespace-nowrap shrink-0 hover:-translate-y-px ${
              activeTab === 'discover'
                ? 'border-violet-600 text-slate-900 dark:border-violet-400 dark:text-white'
                : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            Explore
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('profile')}
            className={`min-h-[40px] py-1 border-b-2 transition-all duration-200 whitespace-nowrap shrink-0 hover:-translate-y-px ${
              activeTab === 'profile'
                ? 'border-violet-600 text-slate-900 dark:border-violet-400 dark:text-white'
                : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            Profile
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('sync')}
            className={`min-h-[40px] py-1 border-b-2 transition-all duration-200 whitespace-nowrap shrink-0 hover:-translate-y-px ${
              activeTab === 'sync'
                ? 'border-violet-600 text-slate-900 dark:border-violet-400 dark:text-white'
                : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            Offline Media
          </button>
        </nav>

        <div className="flex items-center gap-2 shrink-0">
          <PWAInstallButton />
          <button
            type="button"
            onClick={() => setActiveTab('profile')}
            aria-label="Open my profile"
            className="hidden sm:inline-flex items-center gap-2 rounded-full px-2 py-1 hover:bg-slate-100/80 dark:hover:bg-white/10 transition-colors"
          >
            <Avatar
              name={currentUser.name}
              color={currentUser.avatarColor}
              imageUrl={currentUser.avatarImageUrl}
              size="sm"
            />
            <span className="font-mono text-xs text-slate-600 dark:text-slate-300 max-w-[120px] truncate">
              @{currentUser.username}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setIsDark((d) => !d)}
            aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
            className="nl-icon-btn group min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-slate-600 dark:text-slate-300 hover:bg-violet-50 hover:text-violet-700 dark:hover:bg-white/10 dark:hover:text-violet-300"
          >
            {isDark ? (
              <Sun className="h-4 w-4 transition-transform duration-300 group-hover:rotate-45" />
            ) : (
              <Moon className="h-4 w-4 transition-transform duration-300 group-hover:-rotate-12" />
            )}
          </button>
          <button
            type="button"
            onClick={handleSignOut}
            aria-label="Sign out"
            className="nl-btn min-h-[40px] inline-flex items-center gap-1.5 rounded-full border border-slate-300/80 dark:border-white/12 bg-white/60 dark:bg-[#171824] px-3.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-[#1f2030] whitespace-nowrap shrink-0"
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Sign Out</span>
          </button>
        </div>
      </header>

      {/* Main Content Area */}
      <div className="relative z-10 flex-1 flex min-h-0 overflow-hidden">
        <aside
          aria-label="Conversations sidebar"
          className={`relative w-full lg:w-80 xl:w-96 shrink-0 lg:my-3 lg:ml-3 lg:rounded-[28px] border-r lg:border border-slate-200/80 dark:border-white/10 bg-white/75 dark:bg-[#0e0f1a]/86 backdrop-blur-2xl shadow-2xl shadow-violet-950/12 dark:shadow-black/55 overflow-hidden flex-col ${
            activeTab === 'chats' && !selectedFriend ? 'flex' : 'hidden lg:flex'
          }`}
        >
          {/* Luminous violet top orb gradient inside sidebar (matches left screenshot) */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -top-24 left-1/2 -translate-x-1/2 h-56 w-[130%] rounded-full opacity-35 dark:opacity-75 blur-xl"
            style={{
              background:
                'radial-gradient(circle at 50% 60%, rgba(139, 92, 246, 0.72), rgba(99, 102, 241, 0.36) 50%, transparent 75%)',
            }}
          />

          <div className="relative z-10 p-4 border-b border-slate-200/60 dark:border-white/10 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-baseline gap-2">
                <h1 className="font-display text-base font-bold tracking-tight text-slate-900 dark:text-white">
                  Messages
                </h1>
                <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  {acceptedFriendPairs.length}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab('discover')}
                className="nl-btn min-h-[34px] rounded-full border border-violet-500/30 bg-violet-500/12 dark:bg-violet-500/20 px-3 py-1 text-xs font-medium text-violet-800 dark:text-violet-200 hover:bg-violet-500/20 dark:hover:bg-violet-500/30 inline-flex items-center gap-1 whitespace-nowrap"
              >
                <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Explore</span>
              </button>
            </div>

            {/* Segmented filter bar matching left screenshot ("Top picks | Writing | Research") */}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setSidebarFilter('all')}
                className={`nl-btn min-h-[32px] rounded-full px-3.5 py-1 text-xs font-semibold transition-colors whitespace-nowrap ${
                  sidebarFilter === 'all'
                    ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-950 shadow-xs'
                    : 'bg-slate-100/80 dark:bg-white/[0.08] text-slate-600 dark:text-slate-300 hover:bg-slate-200/80 dark:hover:bg-white/[0.14]'
                }`}
              >
                All Chats
              </button>
              <button
                type="button"
                onClick={() => setSidebarFilter('unread')}
                className={`nl-btn min-h-[32px] rounded-full px-3.5 py-1 text-xs font-semibold transition-colors whitespace-nowrap tabular-nums ${
                  sidebarFilter === 'unread'
                    ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-950 shadow-xs'
                    : 'bg-slate-100/80 dark:bg-white/[0.08] text-slate-600 dark:text-slate-300 hover:bg-slate-200/80 dark:hover:bg-white/[0.14]'
                }`}
              >
                Unread{totalUnreadCount > 0 ? ` (${totalUnreadCount})` : ''}
              </button>
            </div>

            <div className="relative">
              <Search
                className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                value={chatSearch}
                onChange={(e) => setChatSearch(e.target.value)}
                placeholder="Search friend chats..."
                aria-label="Search friend chats"
                className="w-full min-h-[40px] rounded-full border border-slate-200/80 dark:border-white/12 bg-white/80 dark:bg-[#141522]/90 pl-9 pr-3.5 py-1.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-violet-500 shadow-xs transition-shadow"
              />
            </div>
          </div>

          <div className="relative z-10 flex-1 overflow-y-auto p-3 space-y-2">
            {visibleConversationList.length === 0 ? (
              <div className="p-6 text-center space-y-3">
                <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
                  {acceptedFriendPairs.length === 0
                    ? 'No friend conversations yet'
                    : sidebarFilter === 'unread'
                      ? 'All caught up'
                      : 'No matching chats'}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  {acceptedFriendPairs.length === 0
                    ? 'Find registered users and add them as friends to start chatting offline.'
                    : sidebarFilter === 'unread'
                      ? 'No unread messages right now.'
                      : 'Try another name or @username.'}
                </p>
                {acceptedFriendPairs.length === 0 && (
                  <button
                    type="button"
                    onClick={() => setActiveTab('discover')}
                    className="nl-btn-primary min-h-[44px] inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-violet-500 to-indigo-600 hover:from-violet-400 hover:to-indigo-500 px-4 py-2 text-xs font-semibold text-white"
                  >
                    <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
                    Explore Registered Users
                  </button>
                )}
              </div>
            ) : (
              visibleConversationList.map(({ friend, lastMsg, unreadCount }, index) => {
                const isSelected = activeTab === 'chats' && selectedFriendId === friend.id;
                return (
                  <button
                    key={friend.id}
                    type="button"
                    onClick={() => handleOpenChat(friend.id)}
                    className={`nl-chat-card group w-full min-h-[64px] px-3 py-2.5 rounded-2xl border flex items-center gap-3 text-left ${
                      isSelected
                        ? 'border-violet-500/45 bg-gradient-to-r from-violet-500/20 via-purple-500/12 to-indigo-500/15 shadow-md shadow-violet-950/15'
                        : 'border-slate-200/70 dark:border-white/[0.08] bg-white/75 dark:bg-[#161724]/85 hover:border-violet-400/35 hover:bg-white dark:hover:bg-[#1d1e2f]'
                    }`}
                  >
                    <span className="w-4 text-xs font-mono text-slate-400 dark:text-slate-500 tabular-nums shrink-0 text-center">
                      {index + 1}
                    </span>
                    <div
                      className={`transition-transform duration-200 group-hover:scale-105 rounded-full ${
                        isSelected
                          ? 'ring-2 ring-violet-500/60 dark:ring-violet-400/60 ring-offset-2 ring-offset-white/60 dark:ring-offset-[#0e0f1a]'
                          : ''
                      }`}
                    >
                      <Avatar
                        name={friend.name}
                        color={friend.avatarColor}
                        imageUrl={friend.avatarImageUrl}
                      />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                          {friend.name}
                        </span>
                        {lastMsg && (
                          <span className="text-[11px] text-slate-400 dark:text-slate-500 tabular-nums shrink-0">
                            {formatShortTime(lastMsg.createdAt)}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center justify-between gap-2 mt-0.5">
                        <span className="text-xs text-slate-500 dark:text-slate-400 truncate">
                          {lastMsg
                            ? `${lastMsg.senderId === currentUser.id ? 'You: ' : ''}${
                                lastMsg.text || (lastMsg.imageUrl ? 'Photo' : '')
                              }`
                            : `@${friend.username} · Say hello`}
                        </span>
                        {unreadCount > 0 && (
                          <span className="text-xs font-semibold text-violet-600 dark:text-violet-300 tabular-nums shrink-0">
                            {unreadCount} new
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          <div className="relative z-10 px-4 py-3 border-t border-slate-200/60 dark:border-white/10 bg-white/45 dark:bg-[#0a0b12]/70 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span className="inline-flex items-center gap-1.5">
              {peerSnap.state === 'connected' ? (
                <>
                  <Wifi className="h-3.5 w-3.5 text-violet-600 dark:text-violet-400" aria-hidden="true" />
                  <span>Local P2P live · No data</span>
                </>
              ) : (
                <>
                  <WifiOff className="h-3.5 w-3.5 text-violet-600 dark:text-violet-400" aria-hidden="true" />
                  <span>Offline-first · No data</span>
                </>
              )}
            </span>
            <span className="font-mono tabular-nums">{allUsers.length} users</span>
          </div>
        </aside>

        <section
          className={`flex-1 flex flex-col min-w-0 overflow-hidden ${
            activeTab === 'chats' && !selectedFriend ? 'hidden lg:flex' : 'flex'
          }`}
        >
          {activeTab === 'discover' ? (
            <FindPeoplePane
              currentUser={currentUser}
              allUsers={allUsers}
              friendships={friendships}
              contacts={contacts}
              onSendRequest={async (targetId) => {
                await sendFriendRequest(currentUser.id, targetId);
                await reloadOfflineData();
              }}
              onAcceptRequest={async (friendshipId) => {
                await acceptFriendRequest(friendshipId);
                await reloadOfflineData();
              }}
              onCancelOrRemove={async (friendshipId) => {
                await removeFriendship(friendshipId);
                await reloadOfflineData();
              }}
              onSaveContacts={async (entries) => {
                const added = await saveContactsBulk(currentUser.id, entries);
                await reloadOfflineData();
                return added;
              }}
              onDeleteContact={async (contactId) => {
                await deleteSavedContact(contactId);
                await reloadOfflineData();
              }}
              onOpenChat={handleOpenChat}
              onGoToSync={() => setActiveTab('sync')}
            />
          ) : activeTab === 'friends' ? (
            <FriendsPane
              currentUser={currentUser}
              allUsers={allUsers}
              friendships={friendships}
              onAcceptRequest={async (friendshipId) => {
                await acceptFriendRequest(friendshipId);
                await reloadOfflineData();
              }}
              onRemoveFriendship={async (friendshipId) => {
                await removeFriendship(friendshipId);
                await reloadOfflineData();
              }}
              onOpenChat={handleOpenChat}
              onGoToDiscover={() => setActiveTab('discover')}
            />
          ) : activeTab === 'profile' ? (
            <ProfilePane
              currentUser={currentUser}
              allUsers={allUsers}
              friendships={friendships}
              posts={posts}
              onUpdateProfile={async (updates) => {
                const updated = await updateUserProfile(currentUser.id, updates);
                setCurrentUser(updated);
                await reloadOfflineData();
              }}
              onCreatePost={async (params) => {
                await createUserPost({
                  authorId: currentUser.id,
                  ...params,
                });
                await reloadOfflineData();
              }}
              onDeletePost={async (postId) => {
                await deleteUserPost(postId);
                await reloadOfflineData();
              }}
              onToggleLike={async (postId) => {
                await togglePostLike(postId, currentUser.id);
                await reloadOfflineData();
              }}
              onAddComment={async (postId, text) => {
                await addPostComment(postId, currentUser.id, text);
                await reloadOfflineData();
              }}
              onDeleteComment={async (postId, commentId) => {
                await deletePostComment(postId, commentId, currentUser.id);
                await reloadOfflineData();
              }}
              onShareToFriendChat={async (friendId, text, imageUrl) => {
                await sendChatMessage(currentUser.id, friendId, text, {
                  imageUrl: imageUrl ?? null,
                });
                await reloadOfflineData();
              }}
              onOpenChat={handleOpenChat}
            />
          ) : activeTab === 'sync' ? (
            <OfflineSyncPanel
              currentUserId={currentUser.id}
              onSynced={reloadOfflineData}
            />
          ) : selectedFriend ? (
            <ChatThread
              currentUser={currentUser}
              friend={selectedFriend.friend}
              messages={activeThreadMessages}
              connectionState={connectionState}
              onSendMessage={async (text, imageDataUrl) => {
                await sendChatMessage(currentUser.id, selectedFriend.friend.id, text, {
                  imageUrl: imageDataUrl ?? null,
                });
                await reloadOfflineData();
              }}
              onReactMessage={async (messageId, emoji) => {
                await reactToOfflineMessage(messageId, currentUser.id, emoji);
                await reloadOfflineData();
              }}
              onClearHistory={async () => {
                await clearConversationMessages(currentUser.id, selectedFriend.friend.id);
                await reloadOfflineData();
              }}
              onRemoveFriend={async () => {
                await removeFriendship(selectedFriend.friendship.id);
                setSelectedFriendId(null);
                await reloadOfflineData();
              }}
              onBackMobile={() => setSelectedFriendId(null)}
            />
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center bg-transparent">
              <div className="max-w-md space-y-5 rounded-[28px] bg-white/80 dark:bg-[#0e0f1a]/88 backdrop-blur-2xl border border-slate-200/80 dark:border-white/12 p-8 shadow-2xl shadow-violet-950/15 dark:shadow-black/50">
                <div className="mx-auto h-14 w-14 rounded-2xl bg-gradient-to-br from-violet-500/20 to-indigo-500/20 border border-violet-500/25 flex items-center justify-center text-violet-600 dark:text-violet-300 shadow-inner">
                  <NearlineEmblem className="h-7 w-7" />
                </div>
                <div className="space-y-1.5">
                  <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white">
                    Select a friend to start chatting
                  </h2>
                  <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                    Signed in as <span className="font-semibold text-slate-900 dark:text-white">{currentUser.name}</span> (<span className="font-mono">@{currentUser.username}</span>). Nearline runs 100% offline with zero data—open another tab or pair nearby devices in Offline Sync.
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                  <button
                    type="button"
                    onClick={() => setActiveTab('discover')}
                    className="nl-btn-primary min-h-[44px] inline-flex items-center gap-2 rounded-full bg-gradient-to-r from-violet-500 to-indigo-600 hover:from-violet-400 hover:to-indigo-500 px-5 py-2 text-sm font-semibold text-white"
                  >
                    <UserPlus className="h-4 w-4" aria-hidden="true" />
                    Explore Users
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('sync')}
                    className="nl-btn min-h-[44px] inline-flex items-center gap-2 rounded-full border border-slate-300/80 dark:border-white/12 bg-white/80 dark:bg-[#171824] px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-[#1f2030]"
                  >
                    <Link2 className="h-4 w-4" aria-hidden="true" />
                    Offline Sync
                  </button>
                </div>
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Mobile Bottom Tab Bar with centered glowing violet action button */}
      {!isMobileChatOpen && (
        <nav
          aria-label="Primary navigation"
          className="relative z-10 lg:hidden shrink-0 grid grid-cols-5 items-center h-16 pb-safe bg-white/85 dark:bg-[#0d0e18]/90 backdrop-blur-2xl border-t border-slate-200/70 dark:border-white/10"
        >
          <button
            type="button"
            onClick={() => {
              setActiveTab('chats');
              setSelectedFriendId(null);
            }}
            className={`nl-icon-btn min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
              activeTab === 'chats'
                ? 'text-violet-600 dark:text-violet-300'
                : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <MessageSquare className="h-5 w-5" aria-hidden="true" />
            <span className="tabular-nums">
              Chats{totalUnreadCount > 0 ? ` (${totalUnreadCount})` : ''}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('friends')}
            className={`nl-icon-btn min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
              activeTab === 'friends'
                ? 'text-violet-600 dark:text-violet-300'
                : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <Users className="h-5 w-5" aria-hidden="true" />
            <span className="tabular-nums">
              Friends{incomingRequestCount > 0 ? ` (${incomingRequestCount})` : ''}
            </span>
          </button>
          <div className="flex items-center justify-center">
            <button
              type="button"
              onClick={() => setActiveTab('profile')}
              aria-label="My profile and posts"
              className={`nl-btn-primary h-12 w-12 -mt-4 rounded-full bg-gradient-to-br from-violet-400 via-purple-600 to-indigo-600 text-white flex items-center justify-center shadow-lg shadow-violet-600/45 ring-4 ring-white/80 dark:ring-[#0d0e18] ${
                activeTab === 'profile' ? 'scale-105' : ''
              }`}
            >
              <UserCircle2 className="h-6 w-6" aria-hidden="true" />
            </button>
          </div>
          <button
            type="button"
            onClick={() => setActiveTab('discover')}
            className={`nl-icon-btn min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
              activeTab === 'discover'
                ? 'text-violet-600 dark:text-violet-300'
                : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <UserPlus className="h-5 w-5" aria-hidden="true" />
            <span>Explore</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('sync')}
            className={`nl-icon-btn min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
              activeTab === 'sync'
                ? 'text-violet-600 dark:text-violet-300'
                : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <Link2 className="h-5 w-5" aria-hidden="true" />
            <span>Media</span>
          </button>
        </nav>
      )}
    </div>
  );
}
