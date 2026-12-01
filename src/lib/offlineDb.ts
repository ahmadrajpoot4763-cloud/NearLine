import type {
  AvatarColor,
  BannerTheme,
  ChatMessage,
  Friendship,
  PostComment,
  PublicUser,
  SavedContact,
  SyncPayload,
  UserPost,
  UserProfile,
} from '../types';
import { generateId, generateSalt, getPairKey, hashPin, normalizeUsername } from './crypto';

const DB_NAME = 'nearline_offline_db';
const DB_VERSION = 3;
const CHANNEL_NAME = 'nearline_offline_sync_v1';
const STORAGE_PING_KEY = 'nearline_sync_ping';
const SESSION_USER_KEY = 'nearline_tab_user_id';

type StoreName = 'users' | 'friendships' | 'messages' | 'posts' | 'contacts';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('users')) {
        const userStore = db.createObjectStore('users', { keyPath: 'id' });
        userStore.createIndex('username', 'username', { unique: true });
      }
      if (!db.objectStoreNames.contains('friendships')) {
        const friendStore = db.createObjectStore('friendships', { keyPath: 'id' });
        friendStore.createIndex('requesterId', 'requesterId', { unique: false });
        friendStore.createIndex('addresseeId', 'addresseeId', { unique: false });
      }
      if (!db.objectStoreNames.contains('messages')) {
        const msgStore = db.createObjectStore('messages', { keyPath: 'id' });
        msgStore.createIndex('pairKey', 'pairKey', { unique: false });
        msgStore.createIndex('createdAt', 'createdAt', { unique: false });
      }
      if (!db.objectStoreNames.contains('posts')) {
        const postStore = db.createObjectStore('posts', { keyPath: 'id' });
        postStore.createIndex('authorId', 'authorId', { unique: false });
        postStore.createIndex('createdAt', 'createdAt', { unique: false });
      }
      if (!db.objectStoreNames.contains('contacts')) {
        const contactStore = db.createObjectStore('contacts', { keyPath: 'id' });
        contactStore.createIndex('ownerId', 'ownerId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function getAllFromStore<T>(storeName: StoreName): Promise<T[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.getAll();
    req.onsuccess = () => resolve(req.result as T[]);
    req.onerror = () => reject(req.error);
  });
}

export async function putInStore<T>(storeName: StoreName, value: T): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const req = store.put(value);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

async function deleteFromStore(storeName: StoreName, key: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const req = store.delete(key);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

let channel: BroadcastChannel | null = null;
function getChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  if (!channel) {
    channel = new BroadcastChannel(CHANNEL_NAME);
  }
  return channel;
}

export function broadcastDbChange(reason: string, options?: { fromPeer?: boolean }): void {
  const ch = getChannel();
  if (ch) {
    ch.postMessage({ type: 'db_updated', reason, ts: Date.now() });
  }
  try {
    localStorage.setItem(STORAGE_PING_KEY, `${reason}:${Date.now()}`);
  } catch {
    // Ignore storage quota errors
  }
  if (!options?.fromPeer) {
    window.dispatchEvent(new CustomEvent('nearline:local-db-change', { detail: { reason } }));
  }
}

export function subscribeToDbChanges(callback: (reason: string) => void): () => void {
  const ch = getChannel();
  const handleChannel = (ev: MessageEvent) => {
    if (ev.data?.type === 'db_updated') {
      callback(ev.data.reason || 'sync');
    }
  };
  const handleStorage = (ev: StorageEvent) => {
    if (ev.key === STORAGE_PING_KEY && ev.newValue) {
      callback(ev.newValue.split(':')[0] || 'sync');
    }
  };
  if (ch) ch.addEventListener('message', handleChannel);
  window.addEventListener('storage', handleStorage);
  return () => {
    if (ch) ch.removeEventListener('message', handleChannel);
    window.removeEventListener('storage', handleStorage);
  };
}

export function getActiveSessionUserId(): string | null {
  try {
    return sessionStorage.getItem(SESSION_USER_KEY);
  } catch {
    return null;
  }
}

export function setActiveSessionUserId(userId: string | null): void {
  try {
    if (userId) {
      sessionStorage.setItem(SESSION_USER_KEY, userId);
    } else {
      sessionStorage.removeItem(SESSION_USER_KEY);
    }
  } catch {
    // Ignore
  }
}

export function normalizePhone(raw?: string): string {
  if (!raw) return '';
  return raw.replace(/\D/g, '');
}

export function phonesMatch(a?: string, b?: string): boolean {
  const da = normalizePhone(a);
  const db = normalizePhone(b);
  if (da.length < 7 || db.length < 7) return false;
  if (da === db) return true;
  const tailLen = Math.min(10, da.length, db.length);
  return da.slice(-tailLen) === db.slice(-tailLen);
}

export function toPublicUser(user: UserProfile): PublicUser {
  return {
    id: user.id,
    name: user.name,
    username: user.username,
    phone: user.phone || undefined,
    bio: user.bio,
    avatarColor: user.avatarColor,
    avatarImageUrl: user.avatarImageUrl ?? null,
    bannerTheme: user.bannerTheme ?? 'violet',
    quickLogin: Boolean(user.quickLogin),
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

export async function updateUserProfile(
  userId: string,
  updates: {
    name: string;
    bio: string;
    avatarColor: AvatarColor;
    avatarImageUrl?: string | null;
    bannerTheme?: BannerTheme;
  }
): Promise<PublicUser> {
  const existing = await getUserById(userId);
  if (!existing) {
    throw new Error('User profile not found on this device.');
  }
  const cleanName = updates.name.trim();
  if (cleanName.length < 2) {
    throw new Error('Display name must be at least 2 characters.');
  }
  const updated: UserProfile = {
    ...existing,
    name: cleanName,
    bio: updates.bio.trim().slice(0, 160),
    avatarColor: updates.avatarColor,
    avatarImageUrl:
      updates.avatarImageUrl !== undefined
        ? updates.avatarImageUrl
        : (existing.avatarImageUrl ?? null),
    bannerTheme: updates.bannerTheme ?? existing.bannerTheme ?? 'violet',
    updatedAt: Date.now(),
  };
  await putInStore('users', updated);
  broadcastDbChange('profile_updated');
  return toPublicUser(updated);
}

export async function getAllUsers(): Promise<UserProfile[]> {
  const users = await getAllFromStore<UserProfile>('users');
  return users.sort((a, b) => a.name.localeCompare(b.name));
}

export async function getLocalCredentialedUsers(): Promise<PublicUser[]> {
  const users = await getAllUsers();
  return users.filter((u) => Boolean(u.pinHash)).map(toPublicUser);
}

export async function getAllPublicUsers(): Promise<PublicUser[]> {
  const users = await getAllUsers();
  return users.map(toPublicUser);
}

export async function getUserById(id: string): Promise<UserProfile | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('users', 'readonly');
    const req = tx.objectStore('users').get(id);
    req.onsuccess = () => resolve((req.result as UserProfile) ?? null);
    req.onerror = () => reject(req.error);
  });
}

export async function cacheCredentialedUser(
  user: PublicUser,
  pin: string
): Promise<void> {
  const existing = await getUserById(user.id);
  const salt = existing?.salt || generateSalt();
  const pinHash = await hashPin(pin, salt);
  await putInStore('users', {
    ...user,
    pinHash,
    salt,
  });
}

export async function signUpUser(params: {
  id?: string;
  name: string;
  username?: string;
  phone?: string;
  pin?: string;
  quickLogin?: boolean;
  bio?: string;
  avatarColor: AvatarColor;
}): Promise<PublicUser> {
  const cleanName = params.name.trim();
  if (cleanName.length < 2) {
    throw new Error('Display name must be at least 2 characters.');
  }

  const existing = await getAllUsers();
  let cleanUsername = normalizeUsername(params.username || cleanName);
  if (cleanUsername.length < 3) {
    cleanUsername = `${cleanUsername || 'user'}_${Math.floor(100 + Math.random() * 900)}`;
  }

  // If username was auto-derived and collides, auto-append a short suffix for effortless signup
  if (!params.username?.trim()) {
    const base = cleanUsername.slice(0, 24);
    let suffix = 1;
    while (existing.some((u) => u.username === cleanUsername)) {
      cleanUsername = `${base}${suffix++}`;
    }
  } else if (existing.some((u) => u.username === cleanUsername)) {
    throw new Error(`@${cleanUsername} is already registered in this app.`);
  }

  const isQuick = Boolean(params.quickLogin || !params.pin?.trim());
  const cleanPin = params.pin?.trim() || '0000';
  if (!isQuick && cleanPin.length < 4) {
    throw new Error('Passcode must be at least 4 characters (or leave blank for 1-tap offline login).');
  }

  const cleanPhone = normalizePhone(params.phone);
  const cleanBio = (params.bio ?? '').trim().slice(0, 120);
  const salt = generateSalt();
  const pinHash = await hashPin(cleanPin, salt);
  const now = Date.now();

  const user: UserProfile = {
    id: params.id || generateId(),
    name: cleanName,
    username: cleanUsername,
    phone: cleanPhone || undefined,
    bio: cleanBio,
    avatarColor: params.avatarColor,
    quickLogin: isQuick,
    pinHash,
    salt,
    createdAt: now,
    updatedAt: now,
  };

  await putInStore('users', user);
  setActiveSessionUserId(user.id);
  broadcastDbChange('user_signup');
  return toPublicUser(user);
}

export async function signInUser(usernameInput: string, pinInput: string): Promise<PublicUser> {
  const cleanUsername = normalizeUsername(usernameInput);
  const cleanPin = pinInput.trim();
  if (!cleanUsername || !cleanPin) {
    throw new Error('Enter both your username and passcode.');
  }
  const users = await getAllUsers();
  const found = users.find((u) => u.username === cleanUsername);
  if (!found) {
    throw new Error(`No registered account found for @${cleanUsername}.`);
  }
  if (!found.pinHash) {
    throw new Error('Sign in online to verify your account on this device.');
  }
  const candidateHash = await hashPin(cleanPin, found.salt);
  if (candidateHash !== found.pinHash) {
    throw new Error('Incorrect passcode.');
  }
  setActiveSessionUserId(found.id);
  return toPublicUser(found);
}

export async function quickSignInUser(userId: string): Promise<PublicUser> {
  const found = await getUserById(userId);
  if (!found) {
    throw new Error('Account not found on this device.');
  }
  if (!found.quickLogin) {
    throw new Error('Enter your passcode to sign in to this account.');
  }
  setActiveSessionUserId(found.id);
  return toPublicUser(found);
}

export async function getContactsForUser(ownerId: string): Promise<SavedContact[]> {
  const all = await getAllFromStore<SavedContact>('contacts');
  return all
    .filter((c) => c.ownerId === ownerId)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function saveContactsBulk(
  ownerId: string,
  entries: { name: string; phone?: string; username?: string }[]
): Promise<number> {
  const existing = await getContactsForUser(ownerId);
  let added = 0;

  for (const entry of entries) {
    const cleanName = entry.name.trim();
    const cleanPhone = normalizePhone(entry.phone);
    const cleanUsername = entry.username ? normalizeUsername(entry.username) : '';
    if (!cleanName || (!cleanPhone && !cleanUsername)) continue;

    const duplicate = existing.some(
      (c) =>
        (cleanPhone && phonesMatch(c.phone, cleanPhone)) ||
        (cleanUsername && c.username && c.username === cleanUsername)
    );
    if (duplicate) continue;

    const contact: SavedContact = {
      id: generateId(),
      ownerId,
      name: cleanName.slice(0, 60),
      phone: cleanPhone || undefined,
      username: cleanUsername || undefined,
      createdAt: Date.now(),
    };
    await putInStore('contacts', contact);
    existing.push(contact);
    added++;
  }

  if (added > 0) {
    broadcastDbChange('contacts_updated');
  }
  return added;
}

export async function deleteSavedContact(contactId: string): Promise<void> {
  await deleteFromStore('contacts', contactId);
  broadcastDbChange('contacts_updated');
}

export async function getAllFriendships(): Promise<Friendship[]> {
  return getAllFromStore<Friendship>('friendships');
}

export async function sendFriendRequest(requesterId: string, addresseeId: string): Promise<Friendship> {
  if (requesterId === addresseeId) {
    throw new Error('You cannot add yourself as a friend.');
  }
  const all = await getAllFriendships();
  const existing = all.find(
    (f) =>
      (f.requesterId === requesterId && f.addresseeId === addresseeId) ||
      (f.requesterId === addresseeId && f.addresseeId === requesterId)
  );
  if (existing) {
    if (existing.status === 'accepted') {
      return existing;
    }
    if (existing.requesterId === addresseeId && existing.addresseeId === requesterId) {
      const accepted: Friendship = {
        ...existing,
        status: 'accepted',
        updatedAt: Date.now(),
      };
      await putInStore('friendships', accepted);
      broadcastDbChange('friendship_accepted');
      return accepted;
    }
    return existing;
  }

  const now = Date.now();
  const friendship: Friendship = {
    id: getPairKey(requesterId, addresseeId),
    requesterId,
    addresseeId,
    status: 'pending',
    createdAt: now,
    updatedAt: now,
  };
  await putInStore('friendships', friendship);
  broadcastDbChange('friendship_requested');
  return friendship;
}

export async function acceptFriendRequest(friendshipId: string): Promise<void> {
  const all = await getAllFriendships();
  const found = all.find((f) => f.id === friendshipId);
  if (!found) return;
  await putInStore('friendships', {
    ...found,
    status: 'accepted',
    updatedAt: Date.now(),
  });
  broadcastDbChange('friendship_accepted');
}

export async function removeFriendship(friendshipId: string): Promise<void> {
  await deleteFromStore('friendships', friendshipId);
  broadcastDbChange('friendship_removed');
}

export async function getAllPosts(): Promise<UserPost[]> {
  const posts = await getAllFromStore<UserPost>('posts');
  return posts.sort((a, b) => b.createdAt - a.createdAt);
}

export async function createUserPost(params: {
  authorId: string;
  caption: string;
  mediaType: 'image' | 'video';
  mediaUrl: string;
  mediaBlob?: Blob | null;
  fileName?: string;
}): Promise<UserPost> {
  const now = Date.now();
  const post: UserPost = {
    id: generateId(),
    authorId: params.authorId,
    caption: params.caption.trim().slice(0, 500),
    mediaType: params.mediaType,
    mediaUrl: params.mediaUrl,
    mediaBlob: params.mediaBlob ?? null,
    fileName: params.fileName,
    likedBy: [],
    comments: [],
    createdAt: now,
    updatedAt: now,
  };
  await putInStore('posts', post);
  broadcastDbChange('post_created');
  return post;
}

export async function deleteUserPost(postId: string): Promise<void> {
  await deleteFromStore('posts', postId);
  broadcastDbChange('post_deleted');
}

export async function togglePostLike(postId: string, userId: string): Promise<void> {
  const posts = await getAllPosts();
  const target = posts.find((p) => p.id === postId);
  if (!target) return;
  const likedSet = new Set(target.likedBy ?? []);
  if (likedSet.has(userId)) {
    likedSet.delete(userId);
  } else {
    likedSet.add(userId);
  }
  await putInStore('posts', {
    ...target,
    likedBy: Array.from(likedSet),
    updatedAt: Date.now(),
  });
  broadcastDbChange('post_liked');
}

export async function addPostComment(
  postId: string,
  authorId: string,
  text: string
): Promise<void> {
  const cleanText = text.trim();
  if (!cleanText) {
    throw new Error('Comment cannot be empty.');
  }
  const posts = await getAllPosts();
  const target = posts.find((p) => p.id === postId);
  if (!target) return;
  const newComment: PostComment = {
    id: generateId(),
    authorId,
    text: cleanText.slice(0, 300),
    createdAt: Date.now(),
  };
  await putInStore('posts', {
    ...target,
    comments: [...(target.comments ?? []), newComment],
    updatedAt: Date.now(),
  });
  broadcastDbChange('post_commented');
}

export async function deletePostComment(
  postId: string,
  commentId: string,
  requesterId: string
): Promise<void> {
  const posts = await getAllPosts();
  const target = posts.find((p) => p.id === postId);
  if (!target) return;
  const nextComments = (target.comments ?? []).filter(
    (c) => !(c.id === commentId && (c.authorId === requesterId || target.authorId === requesterId))
  );
  await putInStore('posts', {
    ...target,
    comments: nextComments,
    updatedAt: Date.now(),
  });
  broadcastDbChange('post_comment_deleted');
}

export async function getAllMessages(): Promise<ChatMessage[]> {
  const msgs = await getAllFromStore<ChatMessage>('messages');
  return msgs.sort((a, b) => a.createdAt - b.createdAt);
}

export async function getUnsyncedMessages(senderId: string): Promise<ChatMessage[]> {
  const all = await getAllMessages();
  return all.filter((m) => m.senderId === senderId && m.synced === false);
}

export async function sendChatMessage(
  senderId: string,
  receiverId: string,
  text: string,
  options?: { id?: string; createdAt?: number; synced?: boolean; imageUrl?: string | null }
): Promise<ChatMessage> {
  const cleanText = text.trim();
  const imageUrl = options?.imageUrl ?? null;
  if (!cleanText && !imageUrl) {
    throw new Error('Message cannot be empty.');
  }
  const message: ChatMessage = {
    id: options?.id || generateId(),
    pairKey: getPairKey(senderId, receiverId),
    senderId,
    receiverId,
    text: cleanText,
    imageUrl,
    reactions: {},
    createdAt: options?.createdAt ?? Date.now(),
    deliveredAt: null,
    readAt: null,
    synced: options?.synced ?? true,
  };
  await putInStore('messages', message);
  broadcastDbChange('message_sent');
  return message;
}

export async function reactToOfflineMessage(
  messageId: string,
  userId: string,
  emoji: string | null
): Promise<void> {
  const all = await getAllMessages();
  const target = all.find((m) => m.id === messageId);
  if (!target) return;
  const nextReactions: Record<string, string> = { ...(target.reactions ?? {}) };
  if (emoji) {
    nextReactions[userId] = emoji;
  } else {
    delete nextReactions[userId];
  }
  await putInStore('messages', { ...target, reactions: nextReactions });
  broadcastDbChange('message_reaction');
}

export async function markMessageSynced(message: ChatMessage): Promise<void> {
  await putInStore('messages', { ...message, synced: true });
  broadcastDbChange('message_synced');
}

export async function markConversationDelivered(viewerId: string): Promise<boolean> {
  const all = await getAllMessages();
  const pending = all.filter((m) => m.receiverId === viewerId && !m.deliveredAt);
  if (pending.length === 0) return false;
  const now = Date.now();
  await Promise.all(
    pending.map((m) => putInStore('messages', { ...m, deliveredAt: now, synced: true }))
  );
  broadcastDbChange('messages_delivered');
  return true;
}

export async function markConversationRead(viewerId: string, peerId: string): Promise<boolean> {
  const pairKey = getPairKey(viewerId, peerId);
  const all = await getAllMessages();
  const unread = all.filter(
    (m) => m.pairKey === pairKey && m.receiverId === viewerId && m.readAt === null
  );
  if (unread.length === 0) return false;
  const now = Date.now();
  await Promise.all(
    unread.map((m) =>
      putInStore('messages', {
        ...m,
        deliveredAt: m.deliveredAt ?? now,
        readAt: now,
        synced: true,
      })
    )
  );
  broadcastDbChange('messages_read');
  return true;
}

export async function clearConversationMessages(userA: string, userB: string): Promise<void> {
  const pairKey = getPairKey(userA, userB);
  const all = await getAllMessages();
  const targets = all.filter((m) => m.pairKey === pairKey);
  await Promise.all(targets.map((m) => deleteFromStore('messages', m.id)));
  broadcastDbChange('messages_cleared');
}

export async function applyServerSnapshot(
  currentUserId: string,
  snapshot: {
    users: PublicUser[];
    friendships: Friendship[];
    messages: ChatMessage[];
  }
): Promise<void> {
  const [existingUsers, existingFriendships, existingMessages] = await Promise.all([
    getAllUsers(),
    getAllFriendships(),
    getAllMessages(),
  ]);

  const localUserById = new Map(existingUsers.map((u) => [u.id, u]));
  for (const remoteUser of snapshot.users) {
    const local = localUserById.get(remoteUser.id);
    if (!local) {
      await putInStore('users', {
        ...remoteUser,
        pinHash: '',
        salt: '',
      });
    } else if (
      remoteUser.updatedAt >= local.updatedAt &&
      (local.name !== remoteUser.name ||
        local.bio !== remoteUser.bio ||
        local.avatarColor !== remoteUser.avatarColor)
    ) {
      await putInStore('users', {
        ...local,
        name: remoteUser.name,
        bio: remoteUser.bio,
        avatarColor: remoteUser.avatarColor,
        updatedAt: remoteUser.updatedAt,
      });
    }
  }

  // Reconcile friendships involving currentUserId with authoritative server state
  const serverFriendshipIds = new Set(snapshot.friendships.map((f) => f.id));
  for (const localF of existingFriendships) {
    const involvesMe =
      localF.requesterId === currentUserId || localF.addresseeId === currentUserId;
    if (involvesMe && !serverFriendshipIds.has(localF.id)) {
      await deleteFromStore('friendships', localF.id);
    }
  }
  for (const remoteF of snapshot.friendships) {
    await putInStore('friendships', remoteF);
  }

  // Reconcile messages involving currentUserId (preserve unsynced local outbox messages)
  const serverMsgIds = new Set(snapshot.messages.map((m) => m.id));
  for (const localM of existingMessages) {
    const involvesMe =
      localM.senderId === currentUserId || localM.receiverId === currentUserId;
    if (involvesMe && !serverMsgIds.has(localM.id) && localM.synced !== false) {
      await deleteFromStore('messages', localM.id);
    }
  }
  for (const remoteM of snapshot.messages) {
    await putInStore('messages', { ...remoteM, synced: true });
  }
}

export async function exportSyncPayload(): Promise<SyncPayload> {
  const [users, friendships, messages, posts] = await Promise.all([
    getAllPublicUsers(),
    getAllFriendships(),
    getAllMessages(),
    getAllPosts(),
  ]);
  const serializablePosts: UserPost[] = posts
    .filter((p) => Boolean(p.mediaUrl))
    .map((p) => ({
      ...p,
      mediaBlob: null,
    }));
  return {
    version: 1,
    exportedAt: Date.now(),
    users,
    friendships,
    messages,
    posts: serializablePosts,
  };
}

export async function mergeSyncPayload(
  payload: SyncPayload,
  localUserId?: string | null
): Promise<{
  addedUsers: number;
  updatedFriendships: number;
  addedMessages: number;
}> {
  if (!payload || payload.version !== 1 || !Array.isArray(payload.users)) {
    throw new Error('Invalid Nearline sync bundle format.');
  }

  const [existingUsers, existingFriendships, existingMessages, existingPosts] = await Promise.all([
    getAllUsers(),
    getAllFriendships(),
    getAllMessages(),
    getAllPosts(),
  ]);

  const userById = new Map(existingUsers.map((u) => [u.id, u]));
  const userByName = new Map(existingUsers.map((u) => [u.username, u]));
  let addedUsers = 0;

  for (const incoming of payload.users) {
    if (!incoming.id || !incoming.username || !incoming.name) continue;
    const localMatch = userById.get(incoming.id);
    if (!localMatch) {
      if (userByName.has(incoming.username)) continue;
      const syncedProfile: UserProfile = {
        ...incoming,
        avatarImageUrl: incoming.avatarImageUrl ?? null,
        bannerTheme: incoming.bannerTheme ?? 'violet',
        pinHash: '',
        salt: '',
      };
      await putInStore('users', syncedProfile);
      userById.set(syncedProfile.id, syncedProfile);
      userByName.set(syncedProfile.username, syncedProfile);
      addedUsers++;
    } else if (incoming.updatedAt > localMatch.updatedAt) {
      await putInStore('users', {
        ...localMatch,
        name: incoming.name,
        phone: incoming.phone || localMatch.phone,
        bio: incoming.bio,
        avatarColor: incoming.avatarColor,
        avatarImageUrl:
          incoming.avatarImageUrl !== undefined
            ? incoming.avatarImageUrl
            : (localMatch.avatarImageUrl ?? null),
        bannerTheme: incoming.bannerTheme ?? localMatch.bannerTheme ?? 'violet',
        updatedAt: incoming.updatedAt,
      });
    }
  }

  const friendById = new Map(existingFriendships.map((f) => [f.id, f]));
  let updatedFriendships = 0;

  for (const incomingF of payload.friendships ?? []) {
    if (!incomingF.id || !incomingF.requesterId || !incomingF.addresseeId) continue;
    const localF = friendById.get(incomingF.id);
    if (!localF || incomingF.updatedAt > localF.updatedAt) {
      await putInStore('friendships', incomingF);
      updatedFriendships++;
    }
  }

  const msgById = new Map(existingMessages.map((m) => [m.id, m]));
  let addedMessages = 0;
  let updatedMessages = 0;
  const now = Date.now();

  for (const incomingM of payload.messages ?? []) {
    if (!incomingM.id || !incomingM.senderId || !incomingM.receiverId) continue;
    const localM = msgById.get(incomingM.id);
    if (!localM) {
      const deliveredAt =
        localUserId && incomingM.receiverId === localUserId && !incomingM.deliveredAt
          ? now
          : (incomingM.deliveredAt ?? null);
      await putInStore('messages', { ...incomingM, deliveredAt, synced: true });
      addedMessages++;
    } else {
      const mergedReactions: Record<string, string> = {};
      const incomingReactions = incomingM.reactions ?? {};
      const localReactions = localM.reactions ?? {};
      for (const participantId of [localM.senderId, localM.receiverId]) {
        if (localUserId && participantId === localUserId) {
          if (localReactions[participantId]) {
            mergedReactions[participantId] = localReactions[participantId];
          }
        } else if (incomingReactions[participantId]) {
          mergedReactions[participantId] = incomingReactions[participantId];
        } else if (!localUserId && localReactions[participantId]) {
          mergedReactions[participantId] = localReactions[participantId];
        }
      }

      const reactionsChanged =
        JSON.stringify(mergedReactions) !== JSON.stringify(localReactions);
      const receiptChanged =
        (localM.readAt === null && incomingM.readAt !== null) ||
        (!localM.deliveredAt && incomingM.deliveredAt) ||
        (localUserId && incomingM.receiverId === localUserId && !localM.deliveredAt);

      if (reactionsChanged || receiptChanged) {
        const deliveredAt =
          localUserId && incomingM.receiverId === localUserId
            ? (localM.deliveredAt ?? incomingM.deliveredAt ?? now)
            : (localM.deliveredAt ?? incomingM.deliveredAt ?? null);
        await putInStore('messages', {
          ...localM,
          deliveredAt,
          readAt: localM.readAt ?? incomingM.readAt,
          reactions: mergedReactions,
          synced: true,
        });
        updatedMessages++;
      }
    }
  }

  // Merge offline profile posts (media, likes, comments)
  const postById = new Map(existingPosts.map((p) => [p.id, p]));
  let postsChanged = 0;
  for (const incomingP of payload.posts ?? []) {
    if (!incomingP.id || !incomingP.authorId || !incomingP.mediaUrl) continue;
    const localP = postById.get(incomingP.id);
    if (!localP) {
      await putInStore('posts', incomingP);
      postsChanged++;
    } else {
      const mergedLikes = Array.from(
        new Set([...(localP.likedBy ?? []), ...(incomingP.likedBy ?? [])])
      );
      const commentMap = new Map<string, PostComment>();
      for (const c of localP.comments ?? []) commentMap.set(c.id, c);
      for (const c of incomingP.comments ?? []) {
        if (!commentMap.has(c.id)) commentMap.set(c.id, c);
      }
      const mergedComments = Array.from(commentMap.values()).sort(
        (a, b) => a.createdAt - b.createdAt
      );
      if (
        mergedLikes.length !== (localP.likedBy ?? []).length ||
        mergedComments.length !== (localP.comments ?? []).length
      ) {
        await putInStore('posts', {
          ...localP,
          likedBy: mergedLikes,
          comments: mergedComments,
          updatedAt: Math.max(localP.updatedAt, incomingP.updatedAt),
        });
        postsChanged++;
      }
    }
  }

  if (
    addedUsers > 0 ||
    updatedFriendships > 0 ||
    addedMessages > 0 ||
    updatedMessages > 0 ||
    postsChanged > 0
  ) {
    broadcastDbChange('external_sync', { fromPeer: true });
  }

  return { addedUsers, updatedFriendships, addedMessages };
}
