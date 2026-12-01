import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import dotenv from 'dotenv';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { WebSocket, WebSocketServer } from 'ws';

dotenv.config();

type AvatarColor = 'teal' | 'slate' | 'amber' | 'sky' | 'rose' | 'emerald';

interface ServerUser {
  id: string;
  name: string;
  username: string;
  bio: string;
  avatarColor: AvatarColor;
  pinHash: string;
  salt: string;
  createdAt: number;
  updatedAt: number;
}

type PublicUser = Omit<ServerUser, 'pinHash' | 'salt'>;

interface Friendship {
  id: string;
  requesterId: string;
  addresseeId: string;
  status: 'pending' | 'accepted';
  createdAt: number;
  updatedAt: number;
}

interface ChatMessage {
  id: string;
  pairKey: string;
  senderId: string;
  receiverId: string;
  text: string;
  createdAt: number;
  deliveredAt: number | null;
  readAt: number | null;
}

interface StoreData {
  users: ServerUser[];
  friendships: Friendship[];
  messages: ChatMessage[];
}

interface AuthenticatedRequest extends Request {
  userId?: string;
}

const PORT = Number(process.env.PORT) || 3000;
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days
const ALLOWED_COLORS = new Set<AvatarColor>(['teal', 'slate', 'amber', 'sky', 'rose', 'emerald']);

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DATA_FILE = path.resolve(DATA_DIR, 'store.json');

function loadStore(): StoreData {
  try {
    if (!fs.existsSync(DATA_FILE)) {
      return { users: [], friendships: [], messages: [] };
    }
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<StoreData>;
    return {
      users: Array.isArray(parsed.users) ? parsed.users : [],
      friendships: Array.isArray(parsed.friendships) ? parsed.friendships : [],
      messages: Array.isArray(parsed.messages) ? parsed.messages : [],
    };
  } catch {
    return { users: [], friendships: [], messages: [] };
  }
}

const store: StoreData = loadStore();
let writeChain: Promise<void> = Promise.resolve();

function persistStore(): Promise<void> {
  writeChain = writeChain.then(async () => {
    await fs.promises.mkdir(DATA_DIR, { recursive: true });
    const tmpFile = `${DATA_FILE}.tmp`;
    await fs.promises.writeFile(tmpFile, JSON.stringify(store), 'utf8');
    await fs.promises.rename(tmpFile, DATA_FILE);
  });
  return writeChain;
}

function normalizeUsername(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .toLowerCase()
    .replace(/^@+/, '')
    .replace(/[^a-z0-9_]/g, '');
}

function getPairKey(a: string, b: string): string {
  return a < b ? `${a}::${b}` : `${b}::${a}`;
}

function toPublicUser(u: ServerUser): PublicUser {
  return {
    id: u.id,
    name: u.name,
    username: u.username,
    bio: u.bio,
    avatarColor: u.avatarColor,
    createdAt: u.createdAt,
    updatedAt: u.updatedAt,
  };
}

function hashPinServer(pin: string, salt: string): string {
  return crypto.scryptSync(pin, salt, 64).toString('hex');
}

function verifyPinServer(pin: string, salt: string, expectedHash: string): boolean {
  const actualBuf = Buffer.from(hashPinServer(pin, salt), 'hex');
  const expectedBuf = Buffer.from(expectedHash, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function signToken(userId: string): string {
  const payload = Buffer.from(
    JSON.stringify({ uid: userId, exp: Date.now() + TOKEN_TTL_MS }),
    'utf8'
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyToken(token: string): string | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  if (!payload || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payload)
    .digest('base64url');

  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      uid?: string;
      exp?: number;
    };
    if (!decoded.uid || typeof decoded.exp !== 'number' || decoded.exp < Date.now()) {
      return null;
    }
    if (!store.users.some((u) => u.id === decoded.uid)) {
      return null;
    }
    return decoded.uid;
  } catch {
    return null;
  }
}

function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  const userId = verifyToken(token);
  if (!userId) {
    res.status(401).json({ error: 'Session expired. Please sign in again.' });
    return;
  }
  req.userId = userId;
  next();
}

// WebSocket hub
const socketsByUser = new Map<string, Set<WebSocket>>();

function registerSocket(userId: string, ws: WebSocket): void {
  let set = socketsByUser.get(userId);
  if (!set) {
    set = new Set();
    socketsByUser.set(userId, set);
  }
  set.add(ws);
}

function unregisterSocket(userId: string, ws: WebSocket): void {
  const set = socketsByUser.get(userId);
  if (!set) return;
  set.delete(ws);
  if (set.size === 0) {
    socketsByUser.delete(userId);
  }
}

function hasOpenSocket(userId: string): boolean {
  const set = socketsByUser.get(userId);
  if (!set) return false;
  for (const ws of set) {
    if (ws.readyState === WebSocket.OPEN) return true;
  }
  return false;
}

function pushToUsers(userIds: string[], payload: Record<string, unknown>): void {
  const raw = JSON.stringify(payload);
  const visited = new Set<string>();
  for (const uid of userIds) {
    if (visited.has(uid)) continue;
    visited.add(uid);
    const set = socketsByUser.get(uid);
    if (!set) continue;
    for (const ws of set) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(raw);
      }
    }
  }
}

function pushToAll(payload: Record<string, unknown>): void {
  const raw = JSON.stringify(payload);
  for (const set of socketsByUser.values()) {
    for (const ws of set) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(raw);
      }
    }
  }
}

function areFriends(userA: string, userB: string): boolean {
  const key = getPairKey(userA, userB);
  return store.friendships.some((f) => f.id === key && f.status === 'accepted');
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.post('/api/auth/signup', async (req, res) => {
    try {
      const body = req.body as Record<string, unknown>;
      const name = typeof body.name === 'string' ? body.name.trim().slice(0, 60) : '';
      const username = normalizeUsername(body.username);
      const pin = typeof body.pin === 'string' ? body.pin.trim() : '';
      const bio = typeof body.bio === 'string' ? body.bio.trim().slice(0, 120) : '';
      const avatarColor: AvatarColor =
        typeof body.avatarColor === 'string' && ALLOWED_COLORS.has(body.avatarColor as AvatarColor)
          ? (body.avatarColor as AvatarColor)
          : 'teal';

      if (name.length < 2) {
        res.status(400).json({ error: 'Display name must be at least 2 characters.' });
        return;
      }
      if (username.length < 3 || username.length > 32) {
        res.status(400).json({ error: 'Username must be 3–32 letters, numbers, or underscores.' });
        return;
      }
      if (pin.length < 4 || pin.length > 128) {
        res.status(400).json({ error: 'Passcode must be at least 4 characters.' });
        return;
      }
      if (store.users.some((u) => u.username === username)) {
        res.status(409).json({ error: `@${username} is already registered in this app.` });
        return;
      }

      const clientId =
        typeof body.id === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(body.id)
          ? body.id
          : crypto.randomUUID();
      if (store.users.some((u) => u.id === clientId)) {
        res.status(409).json({ error: 'Account ID already exists.' });
        return;
      }

      const salt = crypto.randomBytes(16).toString('hex');
      const pinHash = hashPinServer(pin, salt);
      const now = Date.now();

      const newUser: ServerUser = {
        id: clientId,
        name,
        username,
        bio,
        avatarColor,
        pinHash,
        salt,
        createdAt: now,
        updatedAt: now,
      };

      store.users.push(newUser);
      await persistStore();

      const publicUser = toPublicUser(newUser);
      const token = signToken(newUser.id);
      pushToAll({ type: 'sync_hint', reason: 'user_signup', user: publicUser });
      res.status(201).json({ user: publicUser, token });
    } catch {
      res.status(500).json({ error: 'Could not create account.' });
    }
  });

  app.post('/api/auth/signin', (req, res) => {
    const body = req.body as Record<string, unknown>;
    const username = normalizeUsername(body.username);
    const pin = typeof body.pin === 'string' ? body.pin.trim() : '';

    if (!username || !pin) {
      res.status(400).json({ error: 'Enter both your username and passcode.' });
      return;
    }

    const found = store.users.find((u) => u.username === username);
    if (!found) {
      res.status(401).json({ error: `No registered account found for @${username}.` });
      return;
    }

    if (!verifyPinServer(pin, found.salt, found.pinHash)) {
      res.status(401).json({ error: 'Incorrect passcode.' });
      return;
    }

    const token = signToken(found.id);
    res.json({ user: toPublicUser(found), token });
  });

  app.get('/api/sync', requireAuth, async (req: AuthenticatedRequest, res) => {
    const uid = req.userId!;
    const now = Date.now();
    const sendersToNotify = new Set<string>();
    let deliveredChanged = false;

    for (const msg of store.messages) {
      if (msg.receiverId === uid && !msg.deliveredAt) {
        msg.deliveredAt = now;
        deliveredChanged = true;
        sendersToNotify.add(msg.senderId);
      }
    }

    if (deliveredChanged) {
      await persistStore();
      pushToUsers(Array.from(sendersToNotify), {
        type: 'sync_hint',
        reason: 'messages_delivered',
      });
    }

    const users = store.users.map(toPublicUser).sort((a, b) => a.name.localeCompare(b.name));
    const friendships = store.friendships.filter(
      (f) => f.requesterId === uid || f.addresseeId === uid
    );
    const messages = store.messages
      .filter((m) => m.senderId === uid || m.receiverId === uid)
      .sort((a, b) => a.createdAt - b.createdAt);

    res.json({ users, friendships, messages });
  });

  app.post('/api/friendships/request', requireAuth, async (req: AuthenticatedRequest, res) => {
    const uid = req.userId!;
    const body = req.body as Record<string, unknown>;
    const addresseeId = typeof body.addresseeId === 'string' ? body.addresseeId : '';

    if (!addresseeId || addresseeId === uid) {
      res.status(400).json({ error: 'Invalid target user.' });
      return;
    }
    if (!store.users.some((u) => u.id === addresseeId)) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    const pairId = getPairKey(uid, addresseeId);
    const existing = store.friendships.find((f) => f.id === pairId);
    if (existing) {
      if (existing.status === 'pending' && existing.requesterId === addresseeId) {
        existing.status = 'accepted';
        existing.updatedAt = Date.now();
        await persistStore();
        pushToUsers([uid, addresseeId], { type: 'sync_hint', reason: 'friendship_accepted' });
      }
      res.json({ friendship: existing });
      return;
    }

    const now = Date.now();
    const friendship: Friendship = {
      id: pairId,
      requesterId: uid,
      addresseeId,
      status: 'pending',
      createdAt: now,
      updatedAt: now,
    };
    store.friendships.push(friendship);
    await persistStore();
    pushToUsers([uid, addresseeId], { type: 'sync_hint', reason: 'friendship_requested' });
    res.status(201).json({ friendship });
  });

  app.post('/api/friendships/:id/accept', requireAuth, async (req: AuthenticatedRequest, res) => {
    const uid = req.userId!;
    const friendshipId = req.params.id;
    const found = store.friendships.find((f) => f.id === friendshipId);
    if (!found) {
      res.status(404).json({ error: 'Friend request not found.' });
      return;
    }
    if (found.addresseeId !== uid) {
      res.status(403).json({ error: 'Only the recipient can accept this friend request.' });
      return;
    }
    found.status = 'accepted';
    found.updatedAt = Date.now();
    await persistStore();
    pushToUsers([found.requesterId, found.addresseeId], {
      type: 'sync_hint',
      reason: 'friendship_accepted',
    });
    res.json({ friendship: found });
  });

  app.delete('/api/friendships/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    const uid = req.userId!;
    const friendshipId = req.params.id;
    const idx = store.friendships.findIndex((f) => f.id === friendshipId);
    if (idx === -1) {
      res.json({ ok: true });
      return;
    }
    const found = store.friendships[idx];
    if (found.requesterId !== uid && found.addresseeId !== uid) {
      res.status(403).json({ error: 'Not authorized.' });
      return;
    }
    store.friendships.splice(idx, 1);
    await persistStore();
    pushToUsers([found.requesterId, found.addresseeId], {
      type: 'sync_hint',
      reason: 'friendship_removed',
    });
    res.json({ ok: true });
  });

  app.post('/api/messages', requireAuth, async (req: AuthenticatedRequest, res) => {
    const uid = req.userId!;
    const body = req.body as Record<string, unknown>;
    const receiverId = typeof body.receiverId === 'string' ? body.receiverId : '';
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    const clientMsgId =
      typeof body.id === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(body.id)
        ? body.id
        : crypto.randomUUID();
    const clientCreatedAt =
      typeof body.createdAt === 'number' &&
      Number.isFinite(body.createdAt) &&
      body.createdAt > 0 &&
      body.createdAt <= Date.now() + 60_000
        ? body.createdAt
        : Date.now();

    if (!receiverId || !text || text.length > 4000) {
      res.status(400).json({ error: 'Invalid message payload.' });
      return;
    }
    if (!areFriends(uid, receiverId)) {
      res.status(403).json({ error: 'You can only message accepted friends.' });
      return;
    }

    const existing = store.messages.find((m) => m.id === clientMsgId);
    if (existing) {
      res.json({ message: existing });
      return;
    }

    const message: ChatMessage = {
      id: clientMsgId,
      pairKey: getPairKey(uid, receiverId),
      senderId: uid,
      receiverId,
      text,
      createdAt: clientCreatedAt,
      deliveredAt: hasOpenSocket(receiverId) ? Date.now() : null,
      readAt: null,
    };
    store.messages.push(message);
    await persistStore();
    pushToUsers([uid, receiverId], { type: 'sync_hint', reason: 'message_sent', message });
    res.status(201).json({ message });
  });

  app.post('/api/messages/read', requireAuth, async (req: AuthenticatedRequest, res) => {
    const uid = req.userId!;
    const body = req.body as Record<string, unknown>;
    const peerId = typeof body.peerId === 'string' ? body.peerId : '';
    if (!peerId) {
      res.status(400).json({ error: 'peerId is required.' });
      return;
    }

    const pairKey = getPairKey(uid, peerId);
    const now = Date.now();
    let changed = false;
    for (const msg of store.messages) {
      if (msg.pairKey === pairKey && msg.receiverId === uid && msg.readAt === null) {
        msg.deliveredAt = msg.deliveredAt ?? now;
        msg.readAt = now;
        changed = true;
      }
    }
    if (changed) {
      await persistStore();
      pushToUsers([uid, peerId], { type: 'sync_hint', reason: 'messages_read' });
    }
    res.json({ ok: true, changed });
  });

  app.delete('/api/messages/conversation/:peerId', requireAuth, async (req: AuthenticatedRequest, res) => {
    const uid = req.userId!;
    const peerId = req.params.peerId;
    const pairKey = getPairKey(uid, peerId);
    const before = store.messages.length;
    store.messages = store.messages.filter((m) => m.pairKey !== pairKey);
    if (store.messages.length !== before) {
      await persistStore();
      pushToUsers([uid, peerId], { type: 'sync_hint', reason: 'messages_cleared' });
    }
    res.json({ ok: true });
  });

  app.post('/api/outbox/flush', requireAuth, async (req: AuthenticatedRequest, res) => {
    const uid = req.userId!;
    const body = req.body as Record<string, unknown>;
    const messagesIn = Array.isArray(body.messages) ? body.messages : [];
    const notifiedUsers = new Set<string>([uid]);
    let syncedCount = 0;

    for (const raw of messagesIn) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as Record<string, unknown>;
      const id = typeof item.id === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(item.id) ? item.id : null;
      const receiverId = typeof item.receiverId === 'string' ? item.receiverId : '';
      const text = typeof item.text === 'string' ? item.text.trim() : '';
      const createdAt =
        typeof item.createdAt === 'number' && Number.isFinite(item.createdAt)
          ? Math.min(item.createdAt, Date.now())
          : Date.now();

      if (!id || !receiverId || !text || text.length > 4000) continue;
      if (!areFriends(uid, receiverId)) continue;
      if (store.messages.some((m) => m.id === id)) continue;

      store.messages.push({
        id,
        pairKey: getPairKey(uid, receiverId),
        senderId: uid,
        receiverId,
        text,
        createdAt,
        deliveredAt: hasOpenSocket(receiverId) ? Date.now() : null,
        readAt: null,
      });
      notifiedUsers.add(receiverId);
      syncedCount++;
    }

    if (syncedCount > 0) {
      await persistStore();
      pushToUsers(Array.from(notifiedUsers), { type: 'sync_hint', reason: 'outbox_flushed' });
    }
    res.json({ syncedCount });
  });

  const httpServer = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: { server: httpServer },
        allowedHosts: true,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  httpServer.on('upgrade', (request, socket, head) => {
    const urlPath = (request.url || '').split('?')[0];
    if (urlPath === '/ws') {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
      return;
    }

    const protocol = request.headers['sec-websocket-protocol'];
    if (
      process.env.NODE_ENV !== 'production' &&
      (protocol === 'vite-hmr' || protocol === 'vite-ping')
    ) {
      return;
    }

    socket.destroy();
  });

  wss.on('connection', (ws) => {
    let authedUserId: string | null = null;
    let alive = true;

    const authTimeout = setTimeout(() => {
      if (!authedUserId) {
        ws.close(4001, 'Auth timeout');
      }
    }, 10_000);

    ws.on('pong', () => {
      alive = true;
    });

    ws.on('message', (rawData) => {
      try {
        const msg = JSON.parse(rawData.toString()) as { type?: string; token?: string };
        if (msg.type === 'auth' && typeof msg.token === 'string') {
          const uid = verifyToken(msg.token);
          if (!uid) {
            ws.close(4003, 'Invalid session');
            return;
          }
          clearTimeout(authTimeout);
          authedUserId = uid;
          registerSocket(uid, ws);
          ws.send(JSON.stringify({ type: 'authed', userId: uid }));
        }
      } catch {
        // Ignore malformed packets
      }
    });

    ws.on('close', () => {
      clearTimeout(authTimeout);
      if (authedUserId) {
        unregisterSocket(authedUserId, ws);
      }
    });

    const pingTimer = setInterval(() => {
      if (!alive) {
        clearInterval(pingTimer);
        ws.terminate();
        return;
      }
      alive = false;
      ws.ping();
    }, 30_000);

    ws.on('close', () => clearInterval(pingTimer));
  });

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Nearline server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
