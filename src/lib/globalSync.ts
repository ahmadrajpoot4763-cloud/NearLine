import type {
  AvatarColor,
  ChatMessage,
  Friendship,
  GlobalConnectionState,
  PublicUser,
} from '../types';
import { generateId } from './crypto';
import {
  acceptFriendRequest,
  applyServerSnapshot,
  broadcastDbChange,
  cacheCredentialedUser,
  clearConversationMessages,
  getUnsyncedMessages,
  markConversationRead,
  markMessageSynced,
  putInStore,
  removeFriendship,
  sendChatMessage,
  sendFriendRequest,
  setActiveSessionUserId,
  signInUser,
  signUpUser,
} from './offlineDb';

// Bearer token is stored strictly in JS memory (never in localStorage/sessionStorage)
let memoryToken: string | null = null;

export function getAuthToken(): string | null {
  return memoryToken;
}

export function clearAuthToken(): void {
  memoryToken = null;
}

function authHeaders(): HeadersInit {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (memoryToken) {
    headers.Authorization = `Bearer ${memoryToken}`;
  }
  return headers;
}

async function parseError(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { error?: string };
    return data.error || fallback;
  } catch {
    return fallback;
  }
}

export async function globalSignUp(params: {
  name: string;
  username: string;
  pin: string;
  bio: string;
  avatarColor: AvatarColor;
}): Promise<{ user: PublicUser; offlineOnly: boolean }> {
  const clientId = generateId();
  try {
    const res = await fetch('/api/auth/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...params, id: clientId }),
    });
    if (res.ok) {
      const data = (await res.json()) as { user: PublicUser; token: string };
      memoryToken = data.token;
      await cacheCredentialedUser(data.user, params.pin.trim());
      setActiveSessionUserId(data.user.id);
      broadcastDbChange('user_signup');
      return { user: data.user, offlineOnly: false };
    }
    if (res.status >= 400 && res.status < 500) {
      throw new Error(await parseError(res, 'Could not create account.'));
    }
  } catch (err) {
    if (err instanceof Error && !/fetch|network|failed/i.test(err.message)) {
      throw err;
    }
  }

  // Fallback to local offline signup if server is unreachable
  const localUser = await signUpUser({ ...params, id: clientId });
  memoryToken = null;
  return { user: localUser, offlineOnly: true };
}

export async function globalSignIn(
  username: string,
  pin: string
): Promise<{ user: PublicUser; offlineOnly: boolean }> {
  let serverAuthError: string | null = null;
  try {
    const res = await fetch('/api/auth/signin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, pin }),
    });
    if (res.ok) {
      const data = (await res.json()) as { user: PublicUser; token: string };
      memoryToken = data.token;
      await cacheCredentialedUser(data.user, pin.trim());
      setActiveSessionUserId(data.user.id);
      return { user: data.user, offlineOnly: false };
    }
    if (res.status === 401) {
      serverAuthError = await parseError(res, 'Invalid username or passcode.');
    } else if (res.status >= 400 && res.status < 500) {
      throw new Error(await parseError(res, 'Invalid username or passcode.'));
    }
  } catch (err) {
    if (err instanceof Error && !/fetch|network|failed/i.test(err.message)) {
      throw err;
    }
  }

  // Offline local fallback (or promote offline-created account to global server)
  let localUser: PublicUser;
  try {
    localUser = await signInUser(username, pin);
  } catch (localErr) {
    if (serverAuthError) {
      throw new Error(serverAuthError);
    }
    throw localErr;
  }

  if (serverAuthError && navigator.onLine) {
    try {
      const regRes = await fetch('/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: localUser.id,
          name: localUser.name,
          username: localUser.username,
          pin,
          bio: localUser.bio,
          avatarColor: localUser.avatarColor,
        }),
      });
      if (regRes.ok) {
        const regData = (await regRes.json()) as { user: PublicUser; token: string };
        memoryToken = regData.token;
        return { user: regData.user, offlineOnly: false };
      }
    } catch {
      // Keep offline session
    }
  }
  memoryToken = null;
  return { user: localUser, offlineOnly: true };
}

export async function syncWithGlobalServer(currentUserId: string): Promise<boolean> {
  if (!memoryToken) return false;
  try {
    // First flush any unsynced offline messages
    const unsynced = await getUnsyncedMessages(currentUserId);
    if (unsynced.length > 0) {
      const flushRes = await fetch('/api/outbox/flush', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          messages: unsynced.map((m) => ({
            id: m.id,
            receiverId: m.receiverId,
            text: m.text,
            createdAt: m.createdAt,
          })),
        }),
      });
      if (flushRes.ok) {
        await Promise.all(unsynced.map((m) => markMessageSynced(m)));
      }
    }

    const res = await fetch('/api/sync', { headers: authHeaders() });
    if (res.status === 401) {
      memoryToken = null;
      return false;
    }
    if (!res.ok) return false;
    const snapshot = (await res.json()) as {
      users: PublicUser[];
      friendships: Friendship[];
      messages: ChatMessage[];
    };
    await applyServerSnapshot(currentUserId, snapshot);
    return true;
  } catch {
    return false;
  }
}

export async function globalSendFriendRequest(
  requesterId: string,
  addresseeId: string
): Promise<void> {
  if (memoryToken) {
    try {
      const res = await fetch('/api/friendships/request', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ addresseeId }),
      });
      if (res.ok) {
        const data = (await res.json()) as { friendship: Friendship };
        await putInStore('friendships', data.friendship);
        broadcastDbChange('friendship_requested');
        return;
      }
    } catch {
      // Fallback to local
    }
  }
  await sendFriendRequest(requesterId, addresseeId);
}

export async function globalAcceptFriendRequest(friendshipId: string): Promise<void> {
  if (memoryToken) {
    try {
      const res = await fetch(`/api/friendships/${encodeURIComponent(friendshipId)}/accept`, {
        method: 'POST',
        headers: authHeaders(),
      });
      if (res.ok) {
        const data = (await res.json()) as { friendship: Friendship };
        await putInStore('friendships', data.friendship);
        broadcastDbChange('friendship_accepted');
        return;
      }
    } catch {
      // Fallback to local
    }
  }
  await acceptFriendRequest(friendshipId);
}

export async function globalRemoveFriendship(friendshipId: string): Promise<void> {
  await removeFriendship(friendshipId);
  if (memoryToken) {
    try {
      await fetch(`/api/friendships/${encodeURIComponent(friendshipId)}`, {
        method: 'DELETE',
        headers: authHeaders(),
      });
    } catch {
      // Best-effort offline
    }
  }
}

export async function globalSendChatMessage(
  senderId: string,
  receiverId: string,
  text: string
): Promise<ChatMessage> {
  const localMsg = await sendChatMessage(senderId, receiverId, text, { synced: false });
  if (memoryToken) {
    try {
      const res = await fetch('/api/messages', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          id: localMsg.id,
          receiverId,
          text: localMsg.text,
          createdAt: localMsg.createdAt,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { message: ChatMessage };
        const syncedMsg: ChatMessage = { ...data.message, synced: true };
        await markMessageSynced(syncedMsg);
        return syncedMsg;
      }
    } catch {
      // Queued locally with synced: false; will auto-flush when online
    }
  }
  return localMsg;
}

export async function globalMarkConversationRead(
  viewerId: string,
  peerId: string
): Promise<boolean> {
  const localChanged = await markConversationRead(viewerId, peerId);
  if (memoryToken && localChanged) {
    try {
      await fetch('/api/messages/read', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ peerId }),
      });
    } catch {
      // Ignore offline
    }
  }
  return localChanged;
}

export async function globalClearConversation(
  userA: string,
  userB: string
): Promise<void> {
  await clearConversationMessages(userA, userB);
  if (memoryToken) {
    try {
      await fetch(`/api/messages/conversation/${encodeURIComponent(userB)}`, {
        method: 'DELETE',
        headers: authHeaders(),
      });
    } catch {
      // Ignore offline
    }
  }
}

export function createGlobalSocket(
  onSyncHint: () => void,
  onStateChange: (state: GlobalConnectionState) => void
): () => void {
  let disposed = false;
  let ws: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;

  const connect = () => {
    if (disposed) return;
    if (!memoryToken || !navigator.onLine) {
      onStateChange('offline');
      return;
    }

    onStateChange('connecting');
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws`;

    try {
      ws = new WebSocket(wsUrl);
    } catch {
      onStateChange('offline');
      return;
    }

    ws.onopen = () => {
      if (disposed || !ws) return;
      if (memoryToken) {
        ws.send(JSON.stringify({ type: 'auth', token: memoryToken }));
      }
    };

    ws.onmessage = (ev) => {
      if (disposed) return;
      try {
        const msg = JSON.parse(ev.data) as { type?: string };
        if (msg.type === 'authed') {
          attempt = 0;
          onStateChange('connected');
          onSyncHint();
        } else if (msg.type === 'sync_hint') {
          onSyncHint();
        }
      } catch {
        // Ignore
      }
    };

    ws.onclose = () => {
      ws = null;
      if (disposed) return;
      onStateChange('offline');
      if (memoryToken && navigator.onLine) {
        const delay = Math.min(10_000, 1000 * Math.pow(1.5, attempt++));
        reconnectTimer = setTimeout(connect, delay);
      }
    };

    ws.onerror = () => {
      // onclose handles reconnect
    };
  };

  const handleOnline = () => {
    if (!ws && memoryToken) {
      attempt = 0;
      connect();
    }
  };
  const handleOffline = () => {
    onStateChange('offline');
    ws?.close();
  };

  window.addEventListener('online', handleOnline);
  window.addEventListener('offline', handleOffline);
  connect();

  return () => {
    disposed = true;
    window.removeEventListener('online', handleOnline);
    window.removeEventListener('offline', handleOffline);
    if (reconnectTimer) clearTimeout(reconnectTimer);
    ws?.close();
  };
}
