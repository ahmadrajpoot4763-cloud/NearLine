import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Film,
  ImagePlus,
  Link2,
  RefreshCw,
  Send,
  Share2,
  Upload,
} from 'lucide-react';
import {
  createUserPost,
  exportSyncPayload,
  mergeSyncPayload,
} from '../lib/offlineDb';
import { sharedPeerLink, type PeerLinkSnapshot } from '../lib/p2pSync';
import type { SyncPayload } from '../types';

interface OfflineSyncPanelProps {
  currentUserId: string;
  onSynced: () => Promise<void>;
}

const MAX_IMAGE_DIM = 1280;
const MAX_VIDEO_DATAURL_BYTES = 10 * 1024 * 1024;
const MAX_VIDEO_BYTES = 45 * 1024 * 1024;

async function compressImageToDataUrl(file: File): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not load image file.'));
      el.src = objectUrl;
    });
    const scale = Math.min(
      1,
      MAX_IMAGE_DIM / Math.max(img.naturalWidth || 1, img.naturalHeight || 1)
    );
    const width = Math.max(1, Math.round(img.naturalWidth * scale));
    const height = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable.');
    ctx.drawImage(img, 0, 0, width, height);
    return canvas.toDataURL('image/jpeg', 0.82);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Could not read file.'));
    };
    reader.onerror = () => reject(new Error('Failed to read file.'));
    reader.readAsDataURL(file);
  });
}

export const OfflineSyncPanel: React.FC<OfflineSyncPanelProps> = ({
  currentUserId,
  onSynced,
}) => {
  const [peerSnap, setPeerSnap] = useState<PeerLinkSnapshot>(() => sharedPeerLink.getSnapshot());
  const [offerCode, setOfferCode] = useState('');
  const [remoteOfferInput, setRemoteOfferInput] = useState('');
  const [answerCode, setAnswerCode] = useState('');
  const [remoteAnswerInput, setRemoteAnswerInput] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [selectedMediaFile, setSelectedMediaFile] = useState<File | null>(null);
  const [mediaCaption, setMediaCaption] = useState('');
  const [busyMedia, setBusyMedia] = useState(false);
  const sendMediaInputRef = useRef<HTMLInputElement>(null);

  const [importText, setImportText] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    sharedPeerLink.setLocalUserId(currentUserId);
    const unsub = sharedPeerLink.subscribe((snap) => {
      setPeerSnap(snap);
      if (snap.lastStats) {
        const { addedUsers, updatedFriendships, addedMessages } = snap.lastStats;
        if (addedUsers > 0 || updatedFriendships > 0 || addedMessages > 0) {
          setStatusMsg(
            `Received via direct link: +${addedUsers} contacts, ${updatedFriendships} friend updates, +${addedMessages} messages.`
          );
        }
      }
    });
    return unsub;
  }, [currentUserId]);

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      setErrorMsg('Clipboard access blocked. Select and copy the code manually.');
    }
  };

  const handleCreateOffer = async () => {
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const code = await sharedPeerLink.createOffer();
      setOfferCode(code);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to create share code.');
    }
  };

  const handleAcceptOffer = async () => {
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const code = await sharedPeerLink.acceptOfferAndCreateAnswer(remoteOfferInput);
      setAnswerCode(code);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Invalid share code.');
    }
  };

  const handleCompleteAnswer = async () => {
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await sharedPeerLink.completeWithAnswer(remoteAnswerInput);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Invalid reply code.');
    }
  };

  const handlePushNow = async () => {
    const ok = await sharedPeerLink.pushSync();
    if (ok) {
      setStatusMsg('Sent your latest photos, videos, posts, and messages to the paired device.');
    }
  };

  const handleSendDirectMediaFile = async () => {
    if (!selectedMediaFile) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setBusyMedia(true);

    try {
      if (
        typeof navigator.share === 'function' &&
        navigator.canShare &&
        navigator.canShare({ files: [selectedMediaFile] })
      ) {
        await navigator.share({
          title: 'Nearline Offline Media',
          text: mediaCaption.trim() || selectedMediaFile.name,
          files: [selectedMediaFile],
        });
        setStatusMsg(`Shared "${selectedMediaFile.name}" via your device share menu.`);
        setSelectedMediaFile(null);
        setMediaCaption('');
        return;
      }

      // Fallback: package into an offline Nearline bundle so any Bluetooth/USB/cable transfer works
      const isVideo = selectedMediaFile.type.startsWith('video/');
      if (isVideo && selectedMediaFile.size > MAX_VIDEO_BYTES) {
        throw new Error('Video must be under 45 MB.');
      }
      const mediaUrl = isVideo
        ? selectedMediaFile.size <= MAX_VIDEO_DATAURL_BYTES
          ? await readAsDataUrl(selectedMediaFile)
          : ''
        : await compressImageToDataUrl(selectedMediaFile);

      await createUserPost({
        authorId: currentUserId,
        caption: mediaCaption.trim() || `Shared offline (${selectedMediaFile.name})`,
        mediaType: isVideo ? 'video' : 'image',
        mediaUrl,
        mediaBlob: isVideo ? selectedMediaFile : null,
        fileName: selectedMediaFile.name,
      });
      await onSynced();

      const payload = await exportSyncPayload();
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `nearline-media-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);

      setStatusMsg(
        `Saved "${selectedMediaFile.name}" into your Profile & downloaded an offline bundle to send via Bluetooth or USB.`
      );
      setSelectedMediaFile(null);
      setMediaCaption('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not send media.');
    } finally {
      setBusyMedia(false);
    }
  };

  const handleDownloadBundle = async () => {
    setErrorMsg(null);
    const payload = await exportSyncPayload();
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `nearline-media-bundle-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setStatusMsg('Downloaded offline media & chat bundle. Send this file via Bluetooth, USB, or Nearby Share.');
  };

  const handleShareBundleNative = async () => {
    setErrorMsg(null);
    try {
      const payload = await exportSyncPayload();
      const json = JSON.stringify(payload, null, 2);
      const file = new File(
        [json],
        `nearline-media-bundle-${new Date().toISOString().slice(0, 10)}.json`,
        { type: 'application/json' }
      );
      if (
        typeof navigator.share === 'function' &&
        navigator.canShare &&
        navigator.canShare({ files: [file] })
      ) {
        await navigator.share({
          title: 'Nearline Offline Bundle',
          text: 'Import this file in Nearline -> Offline Sync -> Receive File.',
          files: [file],
        });
        setStatusMsg('Shared offline bundle via Bluetooth / Nearby Share.');
        return;
      }
      await handleDownloadBundle();
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      await handleDownloadBundle();
    }
  };

  const handleImportBundle = async (raw: string) => {
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const parsed = JSON.parse(raw.trim()) as SyncPayload;
      const stats = await mergeSyncPayload(parsed, currentUserId);
      await onSynced();
      setImportText('');
      setStatusMsg(
        `Received offline bundle: +${stats.addedUsers} users, ${stats.updatedFriendships} friend updates, +${stats.addedMessages} messages (and synced media posts).`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not import sync bundle.');
    }
  };

  const handleReceiveFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setErrorMsg(null);
    setStatusMsg(null);

    // Allow receiving raw photos or videos directly via Bluetooth/USB, OR .json Nearline bundles
    if (file.type.startsWith('image/') || file.type.startsWith('video/')) {
      try {
        const isVideo = file.type.startsWith('video/');
        if (isVideo && file.size > MAX_VIDEO_BYTES) {
          throw new Error('Video must be under 45 MB.');
        }
        const mediaUrl = isVideo
          ? file.size <= MAX_VIDEO_DATAURL_BYTES
            ? await readAsDataUrl(file)
            : ''
          : await compressImageToDataUrl(file);

        await createUserPost({
          authorId: currentUserId,
          caption: `Received offline (${file.name})`,
          mediaType: isVideo ? 'video' : 'image',
          mediaUrl,
          mediaBlob: isVideo ? file : null,
          fileName: file.name,
        });
        await onSynced();
        setStatusMsg(`Saved received ${isVideo ? 'video' : 'photo'} "${file.name}" into your Profile feed!`);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Could not import media file.');
      }
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        handleImportBundle(reader.result);
      }
    };
    reader.readAsText(file);
  };

  return (
    <div className="flex-1 overflow-y-auto bg-white/70 dark:bg-[#0d0e18]/78 backdrop-blur-2xl p-4 sm:p-6">
      <div className="max-w-3xl mx-auto space-y-8 pb-10">
        <div className="border-b border-slate-200/70 dark:border-white/10 pb-5 flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h2 className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-white">
              Send & Receive Media Without Internet
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Share pictures, videos, profile posts, and chats offline in 3 simple steps—via Bluetooth/USB files or local Wi-Fi/Hotspot.
            </p>
          </div>
          <a
            href={typeof window !== 'undefined' ? window.location.href : '/'}
            target="_blank"
            rel="noopener noreferrer"
            className="nl-btn min-h-[40px] inline-flex items-center gap-1.5 rounded-full border border-slate-300/80 dark:border-white/12 bg-white/75 dark:bg-[#171824] px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-[#1f2030] whitespace-nowrap shrink-0"
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            Open Second User Tab
          </a>
        </div>

        {/* Simple 3-Step Visual Guide */}
        <section className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="rounded-2xl border border-slate-200/80 dark:border-white/10 bg-white/80 dark:bg-[#151624]/85 p-4 space-y-1.5">
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-violet-500/20 text-xs font-bold text-violet-700 dark:text-violet-300">
              1
            </span>
            <h3 className="text-xs font-bold text-slate-900 dark:text-white">
              Pick Photo, Video, or Bundle
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
              Choose any picture or video from your device, or package all your chats and profile posts.
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200/80 dark:border-white/10 bg-white/80 dark:bg-[#151624]/85 p-4 space-y-1.5">
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-violet-500/20 text-xs font-bold text-violet-700 dark:text-violet-300">
              2
            </span>
            <h3 className="text-xs font-bold text-slate-900 dark:text-white">
              Send Offline
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
              Tap Send via Bluetooth / Nearby Share, copy to USB, or pair over local Wi-Fi / Hotspot.
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200/80 dark:border-white/10 bg-white/80 dark:bg-[#151624]/85 p-4 space-y-1.5">
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-violet-500/20 text-xs font-bold text-violet-700 dark:text-violet-300">
              3
            </span>
            <h3 className="text-xs font-bold text-slate-900 dark:text-white">
              Receive & View
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
              On the receiving device, tap Receive File to import the photo, video, or chat bundle instantly.
            </p>
          </div>
        </section>

        {statusMsg && (
          <div className="rounded-2xl border border-violet-200 dark:border-violet-500/30 bg-violet-50/90 dark:bg-violet-500/15 px-4 py-3 text-sm text-violet-900 dark:text-violet-200">
            {statusMsg}
          </div>
        )}
        {errorMsg && (
          <div className="rounded-2xl border border-rose-200 dark:border-rose-500/30 bg-rose-50/90 dark:bg-rose-950/50 px-4 py-3 text-sm text-rose-700 dark:text-rose-300">
            {errorMsg}
          </div>
        )}

        {/* Step-by-Step Offline Send & Receive Media Cards */}
        <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* SEND MEDIA CARD */}
          <div className="rounded-3xl border border-slate-200/80 dark:border-white/10 bg-white/80 dark:bg-[#151624]/85 p-5 space-y-4">
            <div className="space-y-1">
              <h3 className="text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                <Send className="h-4 w-4 text-violet-500" aria-hidden="true" />
                <span>Send Media Offline</span>
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Select a picture or video to share directly, or export your full Nearline media & chat bundle.
              </p>
            </div>

            <input
              ref={sendMediaInputRef}
              type="file"
              accept="image/*,video/*"
              onChange={(e) => {
                const file = e.target.files?.[0] ?? null;
                e.target.value = '';
                setSelectedMediaFile(file);
                setErrorMsg(null);
              }}
              className="hidden"
            />

            <div className="space-y-2.5">
              <button
                type="button"
                onClick={() => sendMediaInputRef.current?.click()}
                className="nl-btn w-full min-h-[44px] inline-flex items-center justify-center gap-2 rounded-full border border-dashed border-violet-400/60 dark:border-violet-400/40 bg-violet-500/5 hover:bg-violet-500/12 px-4 py-2 text-xs font-semibold text-violet-700 dark:text-violet-300"
              >
                <ImagePlus className="h-4 w-4" aria-hidden="true" />
                <span>
                  {selectedMediaFile
                    ? `Selected: ${selectedMediaFile.name}`
                    : 'Step 1: Choose Picture or Video'}
                </span>
              </button>

              {selectedMediaFile && (
                <div className="space-y-2 rounded-2xl bg-slate-100/70 dark:bg-[#0d0e18] p-3 border border-slate-200/70 dark:border-white/10">
                  <div className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200">
                    {selectedMediaFile.type.startsWith('video/') ? (
                      <Film className="h-4 w-4 text-indigo-400 shrink-0" />
                    ) : (
                      <ImagePlus className="h-4 w-4 text-violet-400 shrink-0" />
                    )}
                    <span className="truncate font-medium">{selectedMediaFile.name}</span>
                  </div>
                  <input
                    type="text"
                    value={mediaCaption}
                    onChange={(e) => setMediaCaption(e.target.value)}
                    placeholder="Optional note or caption..."
                    className="w-full min-h-[38px] rounded-full border border-slate-300/80 dark:border-white/12 bg-white dark:bg-[#161724] px-3.5 py-1.5 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-violet-500"
                  />
                  <button
                    type="button"
                    disabled={busyMedia}
                    onClick={handleSendDirectMediaFile}
                    className="nl-btn-primary w-full min-h-[42px] inline-flex items-center justify-center gap-2 rounded-full bg-gradient-to-r from-violet-500 to-indigo-600 hover:from-violet-400 hover:to-indigo-500 text-white px-4 py-2 text-xs font-semibold"
                  >
                    <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{busyMedia ? 'Preparing...' : 'Step 2: Send Media Now'}</span>
                  </button>
                </div>
              )}

              <div className="pt-2 border-t border-slate-200/70 dark:border-white/10 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={handleShareBundleNative}
                  className="nl-btn-primary flex-1 min-h-[42px] inline-flex items-center justify-center gap-1.5 rounded-full bg-gradient-to-r from-violet-500 to-indigo-600 hover:from-violet-400 hover:to-indigo-500 px-3.5 py-2 text-xs font-semibold text-white whitespace-nowrap"
                >
                  <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Share All Media</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadBundle}
                  className="nl-btn flex-1 min-h-[42px] inline-flex items-center justify-center gap-1.5 rounded-full border border-slate-300/80 dark:border-white/12 bg-white/80 dark:bg-[#171824] px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-[#1f2030] whitespace-nowrap"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Save File</span>
                </button>
              </div>
            </div>
          </div>

          {/* RECEIVE MEDIA CARD */}
          <div className="rounded-3xl border border-slate-200/80 dark:border-white/10 bg-white/80 dark:bg-[#151624]/85 p-5 space-y-4 flex flex-col justify-between">
            <div className="space-y-3">
              <div className="space-y-1">
                <h3 className="text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                  <Upload className="h-4 w-4 text-violet-500" aria-hidden="true" />
                  <span>Receive Media Offline</span>
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Import a received Nearline bundle (`.json`) or any picture/video transferred via Bluetooth, USB, or Nearby Share.
                </p>
              </div>

              <label className="nl-btn-primary w-full min-h-[48px] inline-flex items-center justify-center gap-2 rounded-full bg-gradient-to-r from-violet-500 via-purple-600 to-indigo-600 hover:from-violet-400 hover:to-indigo-500 px-5 py-2.5 text-xs font-semibold text-white cursor-pointer">
                <Upload className="h-4 w-4" aria-hidden="true" />
                <span>Select Received Photo, Video, or Bundle</span>
                <input
                  type="file"
                  accept=".json,application/json,image/*,video/*"
                  onChange={handleReceiveFileUpload}
                  className="sr-only"
                />
              </label>
            </div>

            <div className="space-y-2 pt-2 border-t border-slate-200/70 dark:border-white/10">
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
                Or paste received bundle text:
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={importText}
                  onChange={(e) => setImportText(e.target.value)}
                  placeholder='{"version":1,"users":[...]}'
                  className="flex-1 min-h-[40px] rounded-full border border-slate-300/80 dark:border-white/12 bg-white/80 dark:bg-[#141521] px-3.5 py-1.5 font-mono text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-violet-500"
                />
                <button
                  type="button"
                  disabled={!importText.trim()}
                  onClick={() => handleImportBundle(importText)}
                  className="nl-btn-primary min-h-[40px] rounded-full bg-gradient-to-r from-violet-500 to-indigo-600 disabled:opacity-40 text-white px-4 py-1.5 text-xs font-semibold whitespace-nowrap"
                >
                  Receive
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* Live Wi-Fi / Hotspot Direct Link */}
        <section className="border-t border-slate-200/70 dark:border-white/10 pt-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                Direct Wi-Fi / Hotspot Live Sync (No Internet Needed)
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Status: {peerSnap.detail}
              </p>
            </div>
            {peerSnap.state === 'connected' && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handlePushNow}
                  className="nl-btn-primary min-h-[40px] inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-violet-500 to-indigo-600 hover:from-violet-400 hover:to-indigo-500 px-4 py-2 text-xs font-semibold text-white whitespace-nowrap"
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  Send Media Now
                </button>
                <button
                  type="button"
                  onClick={() => sharedPeerLink.close()}
                  className="nl-btn min-h-[40px] rounded-full border border-slate-300 dark:border-white/12 bg-white/80 dark:bg-[#171824] px-3.5 py-2 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-[#1f2030]"
                >
                  Disconnect
                </button>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Sender / Host */}
            <div className="rounded-2xl border border-slate-200/80 dark:border-white/10 p-4 space-y-3 bg-white/75 dark:bg-[#151624]/85">
              <div className="text-sm font-semibold text-slate-900 dark:text-white">
                Device 1 · Start Link
              </div>
              <button
                type="button"
                onClick={handleCreateOffer}
                className="nl-btn-primary w-full min-h-[44px] inline-flex items-center justify-center gap-2 rounded-full bg-gradient-to-r from-violet-500 to-indigo-600 hover:from-violet-400 hover:to-indigo-500 text-white px-4 py-2 text-xs font-semibold"
              >
                <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
                Create Share Code
              </button>

              {offerCode && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                      Send this code to Device 2:
                    </span>
                    <button
                      type="button"
                      onClick={() => copyText('offer', offerCode)}
                      className="nl-icon-btn inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs font-medium text-violet-600 dark:text-violet-300 hover:bg-violet-500/15"
                    >
                      {copiedKey === 'offer' ? (
                        <Check className="h-3.5 w-3.5" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      {copiedKey === 'offer' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                  <textarea
                    readOnly
                    rows={2}
                    value={offerCode}
                    className="w-full rounded-xl border border-slate-200 dark:border-white/12 bg-white dark:bg-[#0d0e18] p-2.5 font-mono text-[11px] text-slate-700 dark:text-slate-300"
                  />
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 pt-1">
                    Paste Device 2&apos;s Reply Code:
                  </label>
                  <textarea
                    rows={2}
                    value={remoteAnswerInput}
                    onChange={(e) => setRemoteAnswerInput(e.target.value)}
                    placeholder="Paste Reply Code here..."
                    className="w-full rounded-xl border border-slate-300 dark:border-white/12 bg-white dark:bg-[#0d0e18] p-2.5 font-mono text-[11px] text-slate-900 dark:text-slate-100"
                  />
                  <button
                    type="button"
                    disabled={!remoteAnswerInput.trim()}
                    onClick={handleCompleteAnswer}
                    className="nl-btn-primary w-full min-h-[40px] rounded-full bg-gradient-to-r from-violet-500 to-indigo-600 hover:from-violet-400 hover:to-indigo-500 disabled:opacity-40 text-white text-xs font-semibold px-3 py-2"
                  >
                    Connect &amp; Send Media
                  </button>
                </div>
              )}
            </div>

            {/* Receiver / Guest */}
            <div className="rounded-2xl border border-slate-200/80 dark:border-white/10 p-4 space-y-3 bg-white/75 dark:bg-[#151624]/85">
              <div className="text-sm font-semibold text-slate-900 dark:text-white">
                Device 2 · Join &amp; Receive
              </div>
              <label className="block text-xs text-slate-600 dark:text-slate-300">
                Paste Device 1&apos;s Share Code:
              </label>
              <textarea
                rows={2}
                value={remoteOfferInput}
                onChange={(e) => setRemoteOfferInput(e.target.value)}
                placeholder="Paste Share Code here..."
                className="w-full rounded-xl border border-slate-300 dark:border-white/12 bg-white dark:bg-[#0d0e18] p-2.5 font-mono text-[11px] text-slate-900 dark:text-slate-100"
              />
              <button
                type="button"
                disabled={!remoteOfferInput.trim()}
                onClick={handleAcceptOffer}
                className="nl-btn-primary w-full min-h-[44px] rounded-full bg-gradient-to-r from-violet-500 to-indigo-600 hover:from-violet-400 hover:to-indigo-500 disabled:opacity-40 text-white px-4 py-2 text-xs font-semibold"
              >
                Create Reply Code
              </button>

              {answerCode && (
                <div className="space-y-2 pt-1">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                      Send this Reply Code back to Device 1:
                    </span>
                    <button
                      type="button"
                      onClick={() => copyText('answer', answerCode)}
                      className="nl-icon-btn inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs font-medium text-violet-600 dark:text-violet-300 hover:bg-violet-500/15"
                    >
                      {copiedKey === 'answer' ? (
                        <Check className="h-3.5 w-3.5" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      {copiedKey === 'answer' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                  <textarea
                    readOnly
                    rows={2}
                    value={answerCode}
                    className="w-full rounded-xl border border-slate-200 dark:border-white/12 bg-white dark:bg-[#0d0e18] p-2.5 font-mono text-[11px] text-slate-700 dark:text-slate-300"
                  />
                </div>
              )}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};
