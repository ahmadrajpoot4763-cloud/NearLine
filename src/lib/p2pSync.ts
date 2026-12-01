import type { SyncPayload } from '../types';
import { exportSyncPayload, mergeSyncPayload } from './offlineDb';

export type PeerConnectionState =
  | 'idle'
  | 'creating'
  | 'waiting_answer'
  | 'connecting'
  | 'connected'
  | 'error';

export interface PeerSyncStats {
  addedUsers: number;
  updatedFriendships: number;
  addedMessages: number;
}

export interface PeerLinkSnapshot {
  state: PeerConnectionState;
  detail: string;
  lastStats: PeerSyncStats | null;
}

const CHUNK_SIZE = 48 * 1024;

function encodeSignal(desc: RTCSessionDescriptionInit): string {
  const json = JSON.stringify({ type: desc.type, sdp: desc.sdp });
  return btoa(unescape(encodeURIComponent(json)));
}

function decodeSignal(token: string): RTCSessionDescriptionInit {
  const trimmed = token.trim();
  const json = decodeURIComponent(escape(atob(trimmed)));
  const parsed = JSON.parse(json) as { type: RTCSdpType; sdp: string };
  if (!parsed.type || !parsed.sdp) {
    throw new Error('Invalid pairing code.');
  }
  return parsed;
}

function waitForIceGathering(pc: RTCPeerConnection, timeoutMs = 1500): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pc.removeEventListener('icegatheringstatechange', onChange);
      resolve();
    }, timeoutMs);
    const onChange = () => {
      if (pc.iceGatheringState === 'complete') {
        clearTimeout(timer);
        pc.removeEventListener('icegatheringstatechange', onChange);
        resolve();
      }
    };
    pc.addEventListener('icegatheringstatechange', onChange);
  });
}

export class OfflinePeerLink {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private localUserId: string | null = null;
  private incomingChunks = new Map<string, { total: number; parts: string[] }>();
  private listeners = new Set<(snap: PeerLinkSnapshot) => void>();
  private snapshot: PeerLinkSnapshot = {
    state: 'idle',
    detail: 'Not paired',
    lastStats: null,
  };
  private pushScheduled = false;

  constructor() {
    if (typeof window !== 'undefined') {
      window.addEventListener('nearline:local-db-change', () => {
        if (this.dc?.readyState === 'open' && !this.pushScheduled) {
          this.pushScheduled = true;
          setTimeout(() => {
            this.pushScheduled = false;
            this.pushSync().catch(() => {});
          }, 120);
        }
      });
    }
  }

  setLocalUserId(uid: string | null) {
    this.localUserId = uid;
  }

  getSnapshot(): PeerLinkSnapshot {
    return this.snapshot;
  }

  subscribe(listener: (snap: PeerLinkSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(state: PeerConnectionState, detail: string, lastStats?: PeerSyncStats | null) {
    this.snapshot = {
      state,
      detail,
      lastStats: lastStats !== undefined ? lastStats : this.snapshot.lastStats,
    };
    this.listeners.forEach((fn) => fn(this.snapshot));
  }

  private async processIncomingPayload(payload: SyncPayload) {
    const stats = await mergeSyncPayload(payload, this.localUserId);
    const hasChanges =
      stats.addedUsers > 0 || stats.updatedFriendships > 0 || stats.addedMessages > 0;
    this.emit(
      'connected',
      'Direct local peer connected (live sync active)',
      hasChanges ? stats : this.snapshot.lastStats
    );
  }

  private setupDataChannel(dc: RTCDataChannel) {
    this.dc = dc;
    dc.onopen = async () => {
      this.emit('connected', 'Direct local peer connected (live sync active)');
      await this.pushSync();
    };
    dc.onclose = () => {
      this.emit('idle', 'Peer link closed');
    };
    dc.onerror = () => {
      this.emit('error', 'Peer link error');
    };
    dc.onmessage = async (ev) => {
      try {
        const parsed = JSON.parse(ev.data) as
          | { kind: 'sync'; payload: SyncPayload }
          | {
              kind: 'chunk';
              transferId: string;
              index: number;
              total: number;
              data: string;
            };

        if (parsed.kind === 'sync' && parsed.payload) {
          await this.processIncomingPayload(parsed.payload);
        } else if (parsed.kind === 'chunk' && parsed.transferId) {
          let entry = this.incomingChunks.get(parsed.transferId);
          if (!entry) {
            entry = { total: parsed.total, parts: new Array(parsed.total).fill('') };
            this.incomingChunks.set(parsed.transferId, entry);
          }
          entry.parts[parsed.index] = parsed.data;
          if (entry.parts.every((p) => p !== '')) {
            this.incomingChunks.delete(parsed.transferId);
            const fullJson = entry.parts.join('');
            const payload = JSON.parse(fullJson) as SyncPayload;
            await this.processIncomingPayload(payload);
          }
        }
      } catch {
        // Ignore malformed packets
      }
    };
  }

  async createOffer(): Promise<string> {
    this.close();
    this.emit('creating', 'Preparing local pairing code...');
    // iceServers: [] avoids internet STUN servers and uses local LAN/host ICE candidates
    const pc = new RTCPeerConnection({ iceServers: [] });
    this.pc = pc;
    const dc = pc.createDataChannel('nearline-sync');
    this.setupDataChannel(dc);

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
        this.emit('error', 'Peer connection lost');
      }
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitForIceGathering(pc);

    if (!pc.localDescription) {
      throw new Error('Could not generate pairing code.');
    }
    this.emit('waiting_answer', 'Share this Offer Code with the other device');
    return encodeSignal(pc.localDescription);
  }

  async acceptOfferAndCreateAnswer(offerToken: string): Promise<string> {
    this.close();
    this.emit('connecting', 'Processing Offer Code...');
    const offerDesc = decodeSignal(offerToken);
    if (offerDesc.type !== 'offer') {
      throw new Error('Expected an Offer Code from the host device.');
    }

    const pc = new RTCPeerConnection({ iceServers: [] });
    this.pc = pc;
    pc.ondatachannel = (ev) => {
      this.setupDataChannel(ev.channel);
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
        this.emit('error', 'Peer connection lost');
      }
    };

    await pc.setRemoteDescription(offerDesc);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await waitForIceGathering(pc);

    if (!pc.localDescription) {
      throw new Error('Could not generate Answer Code.');
    }
    this.emit('connecting', 'Send Answer Code back to host device');
    return encodeSignal(pc.localDescription);
  }

  async completeWithAnswer(answerToken: string): Promise<void> {
    if (!this.pc) {
      throw new Error('Create an Offer Code first.');
    }
    this.emit('connecting', 'Completing direct link...');
    const answerDesc = decodeSignal(answerToken);
    if (answerDesc.type !== 'answer') {
      throw new Error('Expected an Answer Code.');
    }
    await this.pc.setRemoteDescription(answerDesc);
  }

  async pushSync(): Promise<boolean> {
    if (!this.dc || this.dc.readyState !== 'open') return false;
    const payload = await exportSyncPayload();
    const serialized = JSON.stringify(payload);
    if (serialized.length <= CHUNK_SIZE) {
      this.dc.send(JSON.stringify({ kind: 'sync', payload }));
      return true;
    }

    const transferId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const total = Math.ceil(serialized.length / CHUNK_SIZE);
    for (let i = 0; i < total; i++) {
      const chunk = serialized.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
      this.dc.send(
        JSON.stringify({
          kind: 'chunk',
          transferId,
          index: i,
          total,
          data: chunk,
        })
      );
    }
    return true;
  }

  close() {
    this.incomingChunks.clear();
    try {
      this.dc?.close();
    } catch {
      // Ignore
    }
    try {
      this.pc?.close();
    } catch {
      // Ignore
    }
    this.dc = null;
    this.pc = null;
    this.emit('idle', 'Not paired');
  }
}

export const sharedPeerLink = new OfflinePeerLink();
