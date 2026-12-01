import {
  Timestamp,
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { deleteObject, getDownloadURL, ref, uploadBytes } from 'firebase/storage';
import type { AvatarColor, ChatMessage, Friendship, PublicUser } from '../types';
import { generateId, normalizeUsername } from './crypto';
import { OperationType, db, handleFirestoreError, storage } from './firebase';

const ALLOWED_COLORS = new Set<AvatarColor>([
  'teal',
  'slate',
  'amber',
  'sky',
  'rose',
  'emerald',
]);

export const REACTION_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🙏'] as const;
const ALLOWED_REACTIONS = new Set<string>(REACTION_EMOJIS);

export function getFirebaseFriendshipId(uidA: string, uidB: string): string {
  return uidA < uidB ? `${uidA}__${uidB}` : `${uidB}__${uidA}`;
}

function sortedParticipants(uidA: string, uidB: string): [string, string] {
  return uidA < uidB ? [uidA, uidB] : [uidB, uidA];
}

function toMillis(val: unknown): number {
  if (val instanceof Timestamp) return val.toMillis();
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (val && typeof (val as { toMillis?: () => number }).toMillis === 'function') {
    return (val as { toMillis: () => number }).toMillis();
  }
  return Date.now();
}

function toNullableMillis(val: unknown): number | null {
  if (val === null || val === undefined) return null;
  if (val instanceof Timestamp) return val.toMillis();
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (val && typeof (val as { toMillis?: () => number }).toMillis === 'function') {
    return (val as { toMillis: () => number }).toMillis();
  }
  return null;
}

export async function getUserProfileDoc(uid: string): Promise<PublicUser | null> {
  const path = `users/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (!snap.exists()) return null;
    const d = snap.data();
    return {
      id: String(d.uid || snap.id),
      name: String(d.name || ''),
      username: String(d.username || ''),
      bio: String(d.bio || ''),
      avatarColor: ALLOWED_COLORS.has(d.avatarColor) ? d.avatarColor : 'teal',
      createdAt: toMillis(d.createdAt),
      updatedAt: toMillis(d.updatedAt),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function createUserProfileDoc(params: {
  uid: string;
  email: string;
  name: string;
  username: string;
  bio: string;
  avatarColor: AvatarColor;
}): Promise<PublicUser> {
  const cleanName = params.name.trim().slice(0, 60);
  const cleanUsername = normalizeUsername(params.username).slice(0, 32);
  const cleanBio = params.bio.trim().slice(0, 120);
  const cleanColor: AvatarColor = ALLOWED_COLORS.has(params.avatarColor)
    ? params.avatarColor
    : 'teal';

  if (cleanName.length < 2) {
    throw new Error('Display name must be at least 2 characters.');
  }
  if (!/^[a-z0-9_]{3,32}$/.test(cleanUsername)) {
    throw new Error('Username must be 3–32 letters, numbers, or underscores.');
  }

  // Enforce unique username across registered users via /usernames/{username} lookup
  const usernameDocPath = `usernames/${cleanUsername}`;
  try {
    const claimSnap = await getDoc(doc(db, 'usernames', cleanUsername));
    if (claimSnap.exists() && claimSnap.data()?.uid !== params.uid) {
      throw new Error(`@${cleanUsername} is already taken by another user.`);
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes('already taken')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.GET, usernameDocPath);
  }

  const userDocPath = `users/${params.uid}`;
  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'users', params.uid), {
      uid: params.uid,
      name: cleanName,
      username: cleanUsername,
      bio: cleanBio,
      avatarColor: cleanColor,
      discoverable: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'usernames', cleanUsername), {
      uid: params.uid,
      username: cleanUsername,
      createdAt: serverTimestamp(),
    });
    if (params.email) {
      batch.set(doc(db, 'users', params.uid, 'private', 'info'), {
        uid: params.uid,
        email: params.email.slice(0, 254),
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, userDocPath);
  }

  const now = Date.now();
  return {
    id: params.uid,
    name: cleanName,
    username: cleanUsername,
    bio: cleanBio,
    avatarColor: cleanColor,
    createdAt: now,
    updatedAt: now,
  };
}

export function subscribeAllUsers(
  onData: (users: PublicUser[]) => void,
  onError?: (err: Error) => void
): () => void {
  const path = 'users';
  const q = query(collection(db, 'users'), where('discoverable', '==', true));
  return onSnapshot(
    q,
    (snapshot) => {
      const list: PublicUser[] = snapshot.docs.map((snap) => {
        const d = snap.data();
        return {
          id: String(d.uid || snap.id),
          name: String(d.name || ''),
          username: String(d.username || ''),
          bio: String(d.bio || ''),
          avatarColor: ALLOWED_COLORS.has(d.avatarColor) ? d.avatarColor : 'teal',
          createdAt: toMillis(d.createdAt),
          updatedAt: toMillis(d.updatedAt),
        };
      });
      list.sort((a, b) => a.name.localeCompare(b.name));
      onData(list);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) onError(wrapped);
      }
    }
  );
}

export function subscribeFriendships(
  uid: string,
  onData: (friendships: Friendship[]) => void,
  onError?: (err: Error) => void
): () => void {
  const path = 'friendships';
  const q = query(collection(db, 'friendships'), where('participants', 'array-contains', uid));
  return onSnapshot(
    q,
    (snapshot) => {
      const list: Friendship[] = snapshot.docs.map((snap) => {
        const d = snap.data();
        return {
          id: String(d.id || snap.id),
          requesterId: String(d.requesterId),
          addresseeId: String(d.addresseeId),
          status: d.status === 'accepted' ? 'accepted' : 'pending',
          createdAt: toMillis(d.createdAt),
          updatedAt: toMillis(d.updatedAt),
        };
      });
      onData(list);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) onError(wrapped);
      }
    }
  );
}

export function subscribeConversationMessages(
  friendshipId: string,
  uid: string,
  onData: (messages: ChatMessage[]) => void,
  onError?: (err: Error) => void
): () => void {
  const path = `friendships/${friendshipId}/messages`;
  const q = query(
    collection(db, 'friendships', friendshipId, 'messages'),
    where('participants', 'array-contains', uid)
  );
  return onSnapshot(
    q,
    { includeMetadataChanges: true },
    (snapshot) => {
      const list: ChatMessage[] = snapshot.docs.map((snap) => {
        const d = snap.data();
        const rawReactions =
          d.reactions && typeof d.reactions === 'object' && !Array.isArray(d.reactions)
            ? (d.reactions as Record<string, unknown>)
            : null;
        const reactions: Record<string, string> = {};
        if (rawReactions) {
          for (const [uidKey, emojiVal] of Object.entries(rawReactions)) {
            if (typeof emojiVal === 'string' && ALLOWED_REACTIONS.has(emojiVal)) {
              reactions[uidKey] = emojiVal;
            }
          }
        }
        return {
          id: String(d.id || snap.id),
          pairKey: friendshipId,
          senderId: String(d.senderId),
          receiverId: String(d.receiverId),
          text: String(d.text || ''),
          imageUrl: typeof d.imageUrl === 'string' ? d.imageUrl : null,
          imagePath: typeof d.imagePath === 'string' ? d.imagePath : null,
          reactions,
          createdAt: toMillis(d.createdAt),
          deliveredAt: toNullableMillis(d.deliveredAt),
          readAt: toNullableMillis(d.readAt),
          synced: !snap.metadata.hasPendingWrites,
        };
      });
      list.sort((a, b) => a.createdAt - b.createdAt);
      onData(list);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) onError(wrapped);
      }
    }
  );
}

export async function sendFirebaseFriendRequest(
  requesterId: string,
  addresseeId: string
): Promise<void> {
  if (requesterId === addresseeId) {
    throw new Error('You cannot add yourself as a friend.');
  }
  const friendshipId = getFirebaseFriendshipId(requesterId, addresseeId);
  const path = `friendships/${friendshipId}`;
  const ref = doc(db, 'friendships', friendshipId);

  try {
    const existingSnap = await getDoc(ref);
    if (existingSnap.exists()) {
      const existing = existingSnap.data();
      if (existing.status === 'pending' && existing.requesterId === addresseeId) {
        await updateDoc(ref, {
          status: 'accepted',
          updatedAt: serverTimestamp(),
        });
      }
      return;
    }

    await setDoc(ref, {
      id: friendshipId,
      requesterId,
      addresseeId,
      participants: sortedParticipants(requesterId, addresseeId),
      status: 'pending',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function acceptFirebaseFriendRequest(friendshipId: string): Promise<void> {
  const path = `friendships/${friendshipId}`;
  try {
    await updateDoc(doc(db, 'friendships', friendshipId), {
      status: 'accepted',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function removeFirebaseFriendship(friendshipId: string): Promise<void> {
  const path = `friendships/${friendshipId}`;
  try {
    await deleteDoc(doc(db, 'friendships', friendshipId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function sendFirebaseMessage(
  friendshipId: string,
  senderId: string,
  receiverId: string,
  text: string,
  imageBlob?: Blob | null
): Promise<void> {
  const cleanText = text.trim();
  if (!imageBlob && (!cleanText || cleanText.length > 4000)) {
    throw new Error('Message must be between 1 and 4,000 characters.');
  }
  if (cleanText.length > 4000) {
    throw new Error('Caption must be 4,000 characters or less.');
  }

  const messageId = generateId();
  let imageUrl: string | null = null;
  let imagePath: string | null = null;

  if (imageBlob) {
    imagePath = `chat-attachments/${friendshipId}/${senderId}/${messageId}.jpg`;
    const storageRef = ref(storage, imagePath);
    try {
      await uploadBytes(storageRef, imageBlob, { contentType: 'image/jpeg' });
      imageUrl = await getDownloadURL(storageRef);
    } catch (error) {
      const code = (error as { code?: string })?.code || '';
      if (code === 'storage/unauthorized' || code === 'storage/unauthenticated') {
        throw new Error(
          'Firebase Storage upload was denied. Ensure Firebase Storage is enabled and storage.rules are deployed in Firebase Console.'
        );
      }
      throw new Error(
        error instanceof Error
          ? `Could not upload image to Firebase Storage: ${error.message}`
          : 'Could not upload image to Firebase Storage.'
      );
    }
  }

  const path = `friendships/${friendshipId}/messages/${messageId}`;
  try {
    const payload: Record<string, unknown> = {
      id: messageId,
      friendshipId,
      senderId,
      receiverId,
      participants: sortedParticipants(senderId, receiverId),
      text: cleanText,
      createdAt: serverTimestamp(),
      deliveredAt: null,
      readAt: null,
    };
    if (imageUrl && imagePath) {
      payload.imageUrl = imageUrl;
      payload.imagePath = imagePath;
    }
    await setDoc(doc(db, 'friendships', friendshipId, 'messages', messageId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function markFirebaseMessagesDelivered(
  friendshipId: string,
  receiverId: string,
  messages: ChatMessage[]
): Promise<void> {
  const pending = messages.filter(
    (m) => m.receiverId === receiverId && !m.deliveredAt && m.synced !== false
  );
  if (pending.length === 0) return;

  const path = `friendships/${friendshipId}/messages`;
  try {
    const batch = writeBatch(db);
    for (const msg of pending) {
      batch.update(doc(db, 'friendships', friendshipId, 'messages', msg.id), {
        deliveredAt: serverTimestamp(),
      });
    }
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function markFirebaseMessagesRead(
  friendshipId: string,
  receiverId: string,
  messages: ChatMessage[]
): Promise<void> {
  const unread = messages.filter(
    (m) => m.receiverId === receiverId && !m.readAt && m.synced !== false
  );
  if (unread.length === 0) return;

  const path = `friendships/${friendshipId}/messages`;
  try {
    const batch = writeBatch(db);
    for (const msg of unread) {
      const updates: Record<string, unknown> = {
        readAt: serverTimestamp(),
      };
      if (!msg.deliveredAt) {
        updates.deliveredAt = serverTimestamp();
      }
      batch.update(doc(db, 'friendships', friendshipId, 'messages', msg.id), updates);
    }
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function clearFirebaseConversation(
  friendshipId: string,
  messages: ChatMessage[]
): Promise<void> {
  if (messages.length === 0) return;
  const path = `friendships/${friendshipId}/messages`;
  try {
    const batch = writeBatch(db);
    for (const msg of messages) {
      batch.delete(doc(db, 'friendships', friendshipId, 'messages', msg.id));
    }
    await batch.commit();

    const imagePaths = messages
      .map((m) => m.imagePath)
      .filter((p): p is string => Boolean(p));
    if (imagePaths.length > 0) {
      await Promise.all(
        imagePaths.map((p) => deleteObject(ref(storage, p)).catch(() => {}))
      );
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function reactToFirebaseMessage(
  friendshipId: string,
  messageId: string,
  userId: string,
  emoji: string | null
): Promise<void> {
  if (emoji !== null && !ALLOWED_REACTIONS.has(emoji)) {
    throw new Error('Unsupported reaction emoji.');
  }
  const path = `friendships/${friendshipId}/messages/${messageId}`;
  try {
    await updateDoc(doc(db, 'friendships', friendshipId, 'messages', messageId), {
      [`reactions.${userId}`]: emoji ? emoji : deleteField(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}
