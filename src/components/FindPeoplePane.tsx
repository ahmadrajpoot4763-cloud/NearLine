import React, { useMemo, useRef, useState } from 'react';
import {
  BookUser,
  Check,
  ClipboardPaste,
  Contact,
  Copy,
  ExternalLink,
  FileSpreadsheet,
  MessageSquare,
  Phone,
  Search,
  Send,
  Share2,
  Trash2,
  Upload,
  UserCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { normalizeUsername } from '../lib/crypto';
import { normalizePhone, phonesMatch } from '../lib/offlineDb';
import type { Friendship, PublicUser, SavedContact } from '../types';
import { Avatar } from './Avatar';

interface FindPeoplePaneProps {
  currentUser: PublicUser;
  allUsers: PublicUser[];
  friendships: Friendship[];
  contacts: SavedContact[];
  onSendRequest: (targetUserId: string) => Promise<void>;
  onAcceptRequest: (friendshipId: string) => Promise<void>;
  onCancelOrRemove: (friendshipId: string) => Promise<void>;
  onSaveContacts: (
    entries: { name: string; phone?: string; username?: string }[]
  ) => Promise<number>;
  onDeleteContact: (contactId: string) => Promise<void>;
  onOpenChat: (friendId: string) => void;
  onGoToSync: () => void;
}

interface NavigatorWithContacts extends Navigator {
  contacts?: {
    select: (
      properties: ('name' | 'tel' | 'email')[],
      options?: { multiple?: boolean }
    ) => Promise<Array<{ name?: string[]; tel?: string[] }>>;
  };
}

interface ContactDraft {
  name: string;
  phone?: string;
  username?: string;
}

function decodeQuotedPrintable(input: string): string {
  const cleaned = input.replace(/=\r?\n/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < cleaned.length; i++) {
    if (cleaned[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(cleaned.slice(i + 1, i + 3))) {
      bytes.push(parseInt(cleaned.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(cleaned.charCodeAt(i));
    }
  }
  try {
    return new TextDecoder('utf-8').decode(new Uint8Array(bytes));
  } catch {
    return cleaned;
  }
}

function parseVcfContacts(vcfText: string): ContactDraft[] {
  // Unfold RFC 2425 / 6350 folded lines and handle soft line-breaks in quoted-printable
  const unfolded = vcfText
    .replace(/=\r?\n/g, '=')
    .replace(/\r?\n[ \t]/g, '');
  const results: ContactDraft[] = [];
  const cards = unfolded.split(/BEGIN:VCARD/i).slice(1);

  for (const card of cards) {
    const lines = card.split(/\r?\n/);
    let fnName = '';
    let nName = '';
    let orgName = '';
    const phones: string[] = [];

    for (const rawLine of lines) {
      const colonIdx = rawLine.indexOf(':');
      if (colonIdx === -1) continue;
      const meta = rawLine.slice(0, colonIdx).toUpperCase();
      let val = rawLine.slice(colonIdx + 1).trim();
      if (!val) continue;

      if (meta.includes('QUOTED-PRINTABLE')) {
        val = decodeQuotedPrintable(val).trim();
      }

      const propName = meta.split(';')[0].replace(/^ITEM\d+\./, '');
      if (propName === 'FN' && !fnName) {
        fnName = val;
      } else if (propName === 'N' && !nName) {
        const parts = val.split(';').map((s) => s.trim()).filter(Boolean);
        if (parts.length >= 2) {
          nName = `${parts[1]} ${parts[0]}`.trim();
        } else if (parts[0]) {
          nName = parts[0];
        }
      } else if (propName === 'ORG' && !orgName) {
        orgName = val.replace(/;/g, ' ').trim();
      } else if (propName === 'TEL') {
        const cleanTel = val.replace(/^tel:/i, '').trim();
        if (cleanTel && !phones.includes(cleanTel)) {
          phones.push(cleanTel);
        }
      }
    }

    const name = fnName || nName || orgName;
    if (name && phones.length > 0) {
      results.push({ name, phone: phones[0] });
    } else if (!name && phones.length > 0) {
      results.push({ name: phones[0], phone: phones[0] });
    }
  }
  return results;
}

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function parseCsvContacts(csvText: string): ContactDraft[] {
  const lines = csvText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];
  const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase());

  const nameIdx = headers.findIndex((h) => h === 'name' || h === 'full name' || h === 'display name');
  const firstIdx = headers.findIndex((h) => h.includes('first') || h.includes('given'));
  const lastIdx = headers.findIndex((h) => h.includes('last') || h.includes('family'));
  const phoneIndices = headers
    .map((h, i) => ({ h, i }))
    .filter(({ h }) => h.includes('phone') || h.includes('mobile') || h.includes('tel') || h.includes('number'))
    .map(({ i }) => i);

  if (phoneIndices.length === 0) return [];
  const results: ContactDraft[] = [];

  for (let r = 1; r < lines.length; r++) {
    const row = parseCsvLine(lines[r]);
    let name = nameIdx >= 0 ? row[nameIdx] || '' : '';
    if (!name && (firstIdx >= 0 || lastIdx >= 0)) {
      name = `${firstIdx >= 0 ? row[firstIdx] || '' : ''} ${lastIdx >= 0 ? row[lastIdx] || '' : ''}`.trim();
    }
    const phone = phoneIndices.map((idx) => row[idx]?.trim()).find((v) => Boolean(v)) || '';
    if (phone) {
      results.push({ name: name || phone, phone });
    }
  }
  return results;
}

function parseQuickPasteContacts(rawText: string): ContactDraft[] {
  const trimmed = rawText.trim();
  if (!trimmed) return [];
  if (/BEGIN:VCARD/i.test(trimmed)) {
    return parseVcfContacts(trimmed);
  }

  const results: ContactDraft[] = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const clean = line.trim();
    if (!clean) continue;

    // Match @username anywhere on line
    const userMatch = clean.match(/@([a-zA-Z0-9_]{3,32})/);
    if (userMatch) {
      const username = normalizeUsername(userMatch[1]);
      const namePart = clean.replace(userMatch[0], '').replace(/[,:;\-|]+/g, ' ').trim();
      if (username) {
        results.push({ name: namePart || `@${username}`, username });
        continue;
      }
    }

    // Match phone number pattern (+ / digits / spaces / dashes / parens, >= 6 digits)
    const phoneMatch = clean.match(/(\+?\d[\d\s\-().]{5,}\d)/);
    if (phoneMatch) {
      const phone = phoneMatch[1].trim();
      const namePart = clean
        .replace(phoneMatch[0], '')
        .replace(/[,:;\-|]+/g, ' ')
        .trim();
      results.push({ name: namePart || phone, phone });
    }
  }
  return results;
}

function buildInviteUrl(inviterUsername: string, contactName?: string, contactPhone?: string): string {
  const base =
    typeof window !== 'undefined'
      ? `${window.location.origin}${window.location.pathname}`
      : 'https://nearline.app/';
  const params = new URLSearchParams();
  params.set('invite', inviterUsername);
  if (contactName) params.set('name', contactName);
  if (contactPhone) params.set('phone', contactPhone);
  return `${base}?${params.toString()}`;
}

export const FindPeoplePane: React.FC<FindPeoplePaneProps> = ({
  currentUser,
  allUsers,
  friendships,
  contacts,
  onSendRequest,
  onAcceptRequest,
  onCancelOrRemove,
  onSaveContacts,
  onDeleteContact,
  onOpenChat,
  onGoToSync,
}) => {
  const [subTab, setSubTab] = useState<'directory' | 'contacts'>('directory');
  const [query, setQuery] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  // Manual contact / invite input state
  const [contactName, setContactName] = useState('');
  const [contactIdentifier, setContactIdentifier] = useState('');
  const [contactStatus, setContactStatus] = useState<string | null>(null);
  const [contactError, setContactError] = useState<string | null>(null);
  const [copiedContactId, setCopiedContactId] = useState<string | null>(null);
  const [showPickerModal, setShowPickerModal] = useState(false);
  const [pickerReason, setPickerReason] = useState<'unsupported' | 'iframe' | 'empty'>('unsupported');
  const [pasteContactsText, setPasteContactsText] = useState('');
  const vcfInputRef = useRef<HTMLInputElement>(null);

  const isInIframe = useMemo(() => {
    try {
      return typeof window !== 'undefined' && window.self !== window.top;
    } catch {
      return true;
    }
  }, []);

  const hasDeviceContactApi = useMemo(() => {
    const nav = typeof navigator !== 'undefined' ? (navigator as NavigatorWithContacts) : null;
    return Boolean(nav?.contacts && typeof nav.contacts.select === 'function');
  }, []);

  const parsedPasteContacts = useMemo(
    () => parseQuickPasteContacts(pasteContactsText),
    [pasteContactsText]
  );

  // Strictly show ONLY users who signed up in this app (excluding self)
  const otherUsers = useMemo(
    () => allUsers.filter((u) => u.id !== currentUser.id),
    [allUsers, currentUser.id]
  );

  const filteredUsers = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/^@/, '');
    if (!q) return otherUsers;
    return otherUsers.filter(
      (u) =>
        u.name.toLowerCase().includes(q) ||
        u.username.toLowerCase().includes(q) ||
        (u.phone && u.phone.includes(q)) ||
        u.bio.toLowerCase().includes(q)
    );
  }, [otherUsers, query]);

  // Match each saved contact against signed-up Nearline users
  const matchedContacts = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/^@/, '');
    return contacts
      .filter((c) => {
        if (!q) return true;
        return (
          c.name.toLowerCase().includes(q) ||
          (c.phone && c.phone.includes(q)) ||
          (c.username && c.username.includes(q))
        );
      })
      .map((contact) => {
        const matchedUser =
          otherUsers.find((u) => {
            if (contact.username && u.username === normalizeUsername(contact.username)) {
              return true;
            }
            if (contact.phone && u.phone && phonesMatch(contact.phone, u.phone)) {
              return true;
            }
            if (u.name.trim().toLowerCase() === contact.name.trim().toLowerCase()) {
              return true;
            }
            return false;
          }) ?? null;
        return { contact, matchedUser };
      })
      .sort((a, b) => {
        // Put already-signed-up contacts first for quick adding
        if (a.matchedUser && !b.matchedUser) return -1;
        if (!a.matchedUser && b.matchedUser) return 1;
        return a.contact.name.localeCompare(b.contact.name);
      });
  }, [contacts, otherUsers, query]);

  const signedUpContactCount = useMemo(
    () => matchedContacts.filter((item) => Boolean(item.matchedUser)).length,
    [matchedContacts]
  );

  const getRelationship = (otherId: string) => {
    return friendships.find(
      (f) =>
        (f.requesterId === currentUser.id && f.addresseeId === otherId) ||
        (f.requesterId === otherId && f.addresseeId === currentUser.id)
    );
  };

  const handleAction = async (id: string, fn: () => Promise<void>) => {
    setBusyId(id);
    try {
      await fn();
    } finally {
      setBusyId(null);
    }
  };

  const handleImportDeviceContacts = async () => {
    setContactError(null);
    setContactStatus(null);
    const nav = navigator as NavigatorWithContacts;

    if (!nav.contacts || typeof nav.contacts.select !== 'function') {
      setPickerReason('unsupported');
      setShowPickerModal(true);
      return;
    }

    try {
      const picked = await nav.contacts.select(['name', 'tel'], { multiple: true });
      const entries: ContactDraft[] = [];
      for (const p of picked) {
        const name = p.name?.find((n) => n.trim())?.trim() || '';
        const phone = p.tel?.find((t) => t.trim())?.trim() || '';
        if (name || phone) {
          entries.push({ name: name || phone, phone: phone || undefined });
        }
      }

      if (entries.length === 0) {
        setPickerReason('empty');
        setShowPickerModal(true);
        return;
      }
      const added = await onSaveContacts(entries);
      setContactStatus(
        added > 0
          ? `Added ${added} ${added === 1 ? 'contact' : 'contacts'} from your phone. Signed-up friends are highlighted below!`
          : 'Selected contacts are already in your list.'
      );
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      // Browsers block Contact Picker inside iframes (SecurityError) or when restricted
      setPickerReason(isInIframe ? 'iframe' : 'unsupported');
      setShowPickerModal(true);
    }
  };

  const handleImportVcf = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setContactError(null);
    setContactStatus(null);

    const reader = new FileReader();
    reader.onload = async () => {
      if (typeof reader.result !== 'string') return;
      const lower = file.name.toLowerCase();
      const parsed = lower.endsWith('.csv')
        ? parseCsvContacts(reader.result)
        : parseVcfContacts(reader.result);

      if (parsed.length === 0) {
        setContactError('No contacts with phone numbers were found in that file.');
        return;
      }
      const added = await onSaveContacts(parsed);
      setShowPickerModal(false);
      setContactStatus(
        added > 0
          ? `Imported ${added} ${added === 1 ? 'contact' : 'contacts'} from ${file.name}.`
          : 'All contacts from that file are already saved.'
      );
    };
    reader.readAsText(file);
  };

  const handleSavePastedContacts = async () => {
    if (parsedPasteContacts.length === 0) return;
    const added = await onSaveContacts(parsedPasteContacts);
    setPasteContactsText('');
    setShowPickerModal(false);
    setContactError(null);
    setContactStatus(
      added > 0
        ? `Imported ${added} ${added === 1 ? 'contact' : 'contacts'}. Signed-up friends are matched below!`
        : 'Those contacts are already in your list.'
    );
  };

  const handleAddManualContact = async (e: React.FormEvent) => {
    e.preventDefault();
    setContactError(null);
    setContactStatus(null);

    const cleanName = contactName.trim();
    const rawId = contactIdentifier.trim();
    if (cleanName.length < 2) {
      setContactError('Enter the contact name (at least 2 characters).');
      return;
    }
    if (!rawId) {
      setContactError('Enter a phone number or @username.');
      return;
    }

    const digits = normalizePhone(rawId);
    const isUsername = rawId.startsWith('@') || digits.length < 5;
    const entry = isUsername
      ? { name: cleanName, username: normalizeUsername(rawId) }
      : { name: cleanName, phone: rawId };

    const added = await onSaveContacts([entry]);
    if (added > 0) {
      setContactName('');
      setContactIdentifier('');
      setContactStatus(`Saved ${cleanName} to your Contacts.`);
    } else {
      setContactError('This contact is already saved in your list.');
    }
  };

  const handleInviteAction = async (
    contactKey: string,
    targetName?: string,
    targetPhone?: string
  ) => {
    setContactError(null);
    const inviteUrl = buildInviteUrl(currentUser.username, targetName, targetPhone);
    const inviteText = `Hey${targetName ? ` ${targetName}` : ''}! Join me on Nearline — sign up offline in 1 tap and chat without internet: ${inviteUrl}`;

    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'Join me on Nearline',
          text: inviteText,
          url: inviteUrl,
        });
        setContactStatus(`Invite shared${targetName ? ` with ${targetName}` : ''}!`);
        return;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
      }
    }

    try {
      await navigator.clipboard.writeText(inviteText);
      setCopiedContactId(contactKey);
      setTimeout(() => setCopiedContactId(null), 2000);
      setContactStatus('Invite message copied! Paste it into SMS, WhatsApp, or Nearby Share.');
    } catch {
      setContactError('Could not copy invite. You can use the SMS button instead.');
    }
  };

  const renderUserActions = (user: PublicUser) => {
    const rel = getRelationship(user.id);
    const isFriend = rel?.status === 'accepted';
    const isIncoming = rel?.status === 'pending' && rel.addresseeId === currentUser.id;
    const isOutgoing = rel?.status === 'pending' && rel.requesterId === currentUser.id;
    const isBusy = busyId === user.id || busyId === rel?.id;

    if (isFriend) {
      return (
        <>
          <span className="text-xs font-medium text-violet-600 dark:text-violet-300 inline-flex items-center gap-1 mr-1 whitespace-nowrap">
            <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
            Friends
          </span>
          <button
            type="button"
            onClick={() => onOpenChat(user.id)}
            className="nl-btn-primary min-h-[42px] inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-violet-500 to-indigo-600 hover:from-violet-400 hover:to-indigo-500 px-4 py-2 text-xs font-semibold text-white whitespace-nowrap"
          >
            <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
            Message
          </button>
        </>
      );
    }

    if (isIncoming && rel) {
      return (
        <>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => handleAction(rel.id, () => onAcceptRequest(rel.id))}
            className="nl-btn-primary min-h-[42px] inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-violet-500 to-indigo-600 hover:from-violet-400 hover:to-indigo-500 px-4 py-2 text-xs font-semibold text-white whitespace-nowrap"
          >
            <Check className="h-3.5 w-3.5" aria-hidden="true" />
            Accept
          </button>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => handleAction(rel.id, () => onCancelOrRemove(rel.id))}
            className="nl-btn min-h-[42px] inline-flex items-center gap-1.5 rounded-full border border-slate-300 dark:border-white/12 bg-white/80 dark:bg-[#1b1c2c] px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-[#242538] whitespace-nowrap"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
            Decline
          </button>
        </>
      );
    }

    if (isOutgoing && rel) {
      return (
        <>
          <span className="text-xs text-slate-500 dark:text-slate-400 mr-1 whitespace-nowrap">
            Request sent
          </span>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => handleAction(rel.id, () => onCancelOrRemove(rel.id))}
            className="nl-btn min-h-[42px] inline-flex items-center gap-1.5 rounded-full border border-slate-300 dark:border-white/12 bg-white/80 dark:bg-[#1b1c2c] px-3.5 py-2 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-[#242538] whitespace-nowrap"
          >
            Cancel
          </button>
        </>
      );
    }

    return (
      <button
        type="button"
        disabled={isBusy}
        onClick={() => handleAction(user.id, () => onSendRequest(user.id))}
        className="nl-btn-primary min-h-[42px] inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-violet-500 to-indigo-600 hover:from-violet-400 hover:to-indigo-500 px-4 py-2 text-xs font-semibold text-white whitespace-nowrap"
      >
        <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
        Add Friend
      </button>
    );
  };

  return (
    <div className="flex-1 flex flex-col h-full bg-white/70 dark:bg-[#0d0e18]/78 backdrop-blur-2xl">
      <div className="p-4 sm:p-6 border-b border-slate-200/70 dark:border-white/10 bg-gradient-to-b from-violet-500/10 to-transparent space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-white">
              Contacts &amp; Explore
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Add contacts who already signed up, or invite new people to join Nearline offline.
            </p>
          </div>
          <a
            href={typeof window !== 'undefined' ? window.location.href : '/'}
            target="_blank"
            rel="noopener noreferrer"
            className="nl-btn inline-flex items-center gap-1.5 min-h-[40px] rounded-full border border-slate-300/80 dark:border-white/12 bg-white/75 dark:bg-[#171824] px-3.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-[#1f2030] whitespace-nowrap shrink-0"
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            New User Tab
          </a>
        </div>

        {/* Sub-tab Pill Switch */}
        <div className="inline-flex items-center gap-1 rounded-full bg-slate-100/90 dark:bg-[#161724] p-1 border border-slate-200/70 dark:border-white/[0.08]">
          <button
            type="button"
            onClick={() => setSubTab('directory')}
            className={`min-h-[36px] rounded-full px-4 py-1 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
              subTab === 'directory'
                ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-950 shadow-xs'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Users className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Signed Up ({otherUsers.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setSubTab('contacts')}
            className={`min-h-[36px] rounded-full px-4 py-1 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
              subTab === 'contacts'
                ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-950 shadow-xs'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <BookUser className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Contacts &amp; Invite ({contacts.length})</span>
          </button>
        </div>

        <div className="relative">
          <Search
            className="h-4 w-4 text-slate-400 absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              subTab === 'directory'
                ? 'Find signed-up users by name, @username, or phone...'
                : 'Search your contacts by name or phone...'
            }
            aria-label="Search users or contacts"
            className="w-full min-h-[44px] rounded-full border border-slate-300/80 dark:border-white/12 bg-white/80 dark:bg-[#141521] pl-10 pr-4 py-2 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-violet-500 transition-shadow"
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4 sm:p-6">
        {subTab === 'directory' ? (
          otherUsers.length === 0 ? (
            <div className="max-w-md mx-auto text-center py-12 space-y-4">
              <div className="mx-auto h-12 w-12 rounded-2xl bg-violet-500/15 border border-violet-500/20 flex items-center justify-center text-violet-600 dark:text-violet-300">
                <Users className="h-6 w-6" aria-hidden="true" />
              </div>
              <div className="space-y-1.5">
                <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                  No other users signed up yet
                </h3>
                <p className="text-sm text-slate-500 dark:text-slate-400 leading-relaxed">
                  Invite friends from your Contacts tab, open a second browser tab to sign up another user, or sync with a nearby device in Offline Media.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setSubTab('contacts')}
                  className="nl-btn-primary inline-flex items-center gap-2 min-h-[44px] rounded-full bg-gradient-to-r from-violet-500 to-indigo-600 hover:from-violet-400 hover:to-indigo-500 px-5 py-2 text-sm font-semibold text-white whitespace-nowrap"
                >
                  <BookUser className="h-4 w-4" aria-hidden="true" />
                  Contacts &amp; Invite
                </button>
                <a
                  href={typeof window !== 'undefined' ? window.location.href : '/'}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="nl-btn inline-flex items-center gap-2 min-h-[44px] rounded-full border border-slate-300/80 dark:border-white/12 bg-white/80 dark:bg-[#171824] px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-[#1f2030] whitespace-nowrap"
                >
                  <ExternalLink className="h-4 w-4" aria-hidden="true" />
                  Open Second Tab
                </a>
                <button
                  type="button"
                  onClick={onGoToSync}
                  className="nl-btn inline-flex items-center gap-2 min-h-[44px] rounded-full border border-slate-300/80 dark:border-white/12 bg-white/80 dark:bg-[#171824] px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-[#1f2030] whitespace-nowrap"
                >
                  Sync Nearby Device
                </button>
              </div>
            </div>
          ) : filteredUsers.length === 0 ? (
            <div className="text-center py-12 space-y-2">
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                No signed-up user matches &ldquo;{query}&rdquo;
              </p>
              <button
                type="button"
                onClick={() => setSubTab('contacts')}
                className="nl-btn inline-flex items-center gap-1.5 rounded-full bg-violet-500/15 px-4 py-2 text-xs font-semibold text-violet-700 dark:text-violet-300 mt-2"
              >
                <Send className="h-3.5 w-3.5" aria-hidden="true" />
                Invite {query} in Contacts
              </button>
            </div>
          ) : (
            <ul className="space-y-2.5">
              {filteredUsers.map((user, index) => (
                <li
                  key={user.id}
                  className="nl-chat-card group p-4 rounded-2xl border border-slate-200/80 dark:border-white/10 bg-white/80 dark:bg-[#151624]/85 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:border-violet-400/40"
                >
                  <div className="flex items-start sm:items-center gap-3.5 min-w-0">
                    <span className="hidden sm:inline-block w-4 text-xs font-mono text-slate-400 dark:text-slate-500 tabular-nums shrink-0">
                      {index + 1}
                    </span>
                    <div className="transition-transform duration-200 group-hover:scale-105">
                      <Avatar
                        name={user.name}
                        color={user.avatarColor}
                        imageUrl={user.avatarImageUrl}
                      />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                          {user.name}
                        </span>
                        <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
                          @{user.username}
                        </span>
                      </div>
                      {user.bio ? (
                        <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5 line-clamp-2">
                          {user.bio}
                        </p>
                      ) : (
                        <p className="text-xs text-slate-400 dark:text-slate-500 mt-0.5">
                          Signed up on Nearline
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {renderUserActions(user)}
                  </div>
                </li>
              ))}
            </ul>
          )
        ) : (
          <div className="space-y-6">
            {/* Import & Quick Invite Bar */}
            <div className="rounded-3xl border border-violet-500/25 bg-gradient-to-r from-violet-500/12 via-purple-500/8 to-indigo-500/12 p-4 sm:p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Import Contacts or Invite Friends Offline
                  </h3>
                  <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                    Contacts already on Nearline can be added in 1 tap. Anyone not signed up yet gets an instant offline invite.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleInviteAction('quick-invite')}
                  className="nl-btn-primary min-h-[40px] inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-violet-500 to-indigo-600 hover:from-violet-400 hover:to-indigo-500 px-4 py-2 text-xs font-semibold text-white whitespace-nowrap"
                >
                  {copiedContactId === 'quick-invite' ? (
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>
                    {copiedContactId === 'quick-invite' ? 'Invite Copied' : 'Share App Invite'}
                  </span>
                </button>
              </div>

              <input
                ref={vcfInputRef}
                type="file"
                accept=".vcf,.csv,text/vcard,text/x-vcard,text/csv"
                onChange={handleImportVcf}
                className="hidden"
              />

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleImportDeviceContacts}
                  className="nl-btn min-h-[40px] inline-flex items-center gap-1.5 rounded-full border border-slate-300/80 dark:border-white/12 bg-white/85 dark:bg-[#171824] px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-[#212234]"
                >
                  <Contact className="h-3.5 w-3.5 text-violet-500" aria-hidden="true" />
                  <span>Pick from Phone Contacts</span>
                </button>
                <button
                  type="button"
                  onClick={() => vcfInputRef.current?.click()}
                  className="nl-btn min-h-[40px] inline-flex items-center gap-1.5 rounded-full border border-slate-300/80 dark:border-white/12 bg-white/85 dark:bg-[#171824] px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-[#212234]"
                >
                  <Upload className="h-3.5 w-3.5 text-indigo-500" aria-hidden="true" />
                  <span>Import .vcf / .csv File</span>
                </button>
              </div>

              {/* Manual Add Contact Form */}
              <form
                onSubmit={handleAddManualContact}
                className="grid grid-cols-1 sm:grid-cols-12 gap-2 pt-2 border-t border-slate-200/60 dark:border-white/10"
              >
                <input
                  type="text"
                  value={contactName}
                  onChange={(e) => setContactName(e.target.value)}
                  placeholder="Contact name (e.g. Bilal)"
                  className="sm:col-span-4 min-h-[42px] rounded-full border border-slate-300/80 dark:border-white/12 bg-white/90 dark:bg-[#141521] px-4 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-violet-500"
                />
                <input
                  type="text"
                  value={contactIdentifier}
                  onChange={(e) => setContactIdentifier(e.target.value)}
                  placeholder="Phone number or @username"
                  className="sm:col-span-5 min-h-[42px] rounded-full border border-slate-300/80 dark:border-white/12 bg-white/90 dark:bg-[#141521] px-4 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-violet-500"
                />
                <button
                  type="submit"
                  className="sm:col-span-3 nl-btn-primary min-h-[42px] inline-flex items-center justify-center gap-1.5 rounded-full bg-gradient-to-r from-violet-500 to-indigo-600 hover:from-violet-400 hover:to-indigo-500 px-4 py-2 text-xs font-semibold text-white"
                >
                  <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Add Contact</span>
                </button>
              </form>
            </div>

            {contactStatus && (
              <div className="rounded-2xl border border-violet-200 dark:border-violet-500/30 bg-violet-50/90 dark:bg-violet-500/15 px-4 py-2.5 text-xs text-violet-900 dark:text-violet-200">
                {contactStatus}
              </div>
            )}
            {contactError && (
              <div className="rounded-2xl border border-rose-200 dark:border-rose-500/30 bg-rose-50/90 dark:bg-rose-950/50 px-4 py-2.5 text-xs text-rose-700 dark:text-rose-300">
                {contactError}
              </div>
            )}

            {/* Saved Contacts List */}
            {matchedContacts.length === 0 ? (
              <div className="rounded-3xl border border-slate-200/80 dark:border-white/10 bg-white/75 dark:bg-[#141522]/85 p-8 text-center space-y-2">
                <p className="text-sm font-semibold text-slate-900 dark:text-white">
                  No contacts saved yet
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
                  Pick from your phone contacts, import a .vcf file, or type a friend&apos;s name and phone/@username above to check if they signed up or invite them.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 px-1">
                  <span>
                    {signedUpContactCount} on Nearline · {matchedContacts.length - signedUpContactCount} to invite
                  </span>
                </div>

                <ul className="space-y-2.5">
                  {matchedContacts.map(({ contact, matchedUser }) => {
                    const smsHref = contact.phone
                      ? `sms:${contact.phone}?body=${encodeURIComponent(
                          `Hey ${contact.name}! Join me on Nearline so we can chat and share media offline: ${buildInviteUrl(
                            currentUser.username,
                            contact.name,
                            contact.phone
                          )}`
                        )}`
                      : null;

                    return (
                      <li
                        key={contact.id}
                        className="nl-chat-card p-4 rounded-2xl border border-slate-200/80 dark:border-white/10 bg-white/80 dark:bg-[#151624]/85 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          {matchedUser ? (
                            <Avatar
                              name={matchedUser.name}
                              color={matchedUser.avatarColor}
                              imageUrl={matchedUser.avatarImageUrl}
                            />
                          ) : (
                            <Avatar name={contact.name} color="slate" />
                          )}
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                                {contact.name}
                              </span>
                              {matchedUser ? (
                                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 border border-emerald-500/25 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                                  Already Signed Up
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 rounded-full bg-slate-200/80 dark:bg-white/[0.08] px-2 py-0.5 text-[10px] font-medium text-slate-600 dark:text-slate-300">
                                  Not signed up yet
                                </span>
                              )}
                            </div>
                            <div className="font-mono text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                              {matchedUser
                                ? `@${matchedUser.username}`
                                : contact.phone || (contact.username ? `@${contact.username}` : '')}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          {matchedUser ? (
                            renderUserActions(matchedUser)
                          ) : (
                            <>
                              {smsHref && (
                                <a
                                  href={smsHref}
                                  className="nl-btn min-h-[40px] inline-flex items-center gap-1.5 rounded-full border border-slate-300/80 dark:border-white/12 bg-white dark:bg-[#1b1c2c] px-3.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#25263a]"
                                >
                                  <Phone className="h-3.5 w-3.5 text-violet-500" aria-hidden="true" />
                                  <span>SMS</span>
                                </a>
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  handleInviteAction(contact.id, contact.name, contact.phone)
                                }
                                className="nl-btn-primary min-h-[40px] inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-violet-500 to-indigo-600 hover:from-violet-400 hover:to-indigo-500 px-4 py-1.5 text-xs font-semibold text-white"
                              >
                                {copiedContactId === contact.id ? (
                                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                                ) : (
                                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                                )}
                                <span>
                                  {copiedContactId === contact.id ? 'Copied' : 'Invite'}
                                </span>
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => onDeleteContact(contact.id)}
                            aria-label={`Remove ${contact.name} from contacts`}
                            className="nl-icon-btn min-h-[40px] min-w-[40px] rounded-full text-slate-400 hover:text-rose-500 hover:bg-rose-500/10 flex items-center justify-center"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Phone Contacts Importer Modal (shown when Contact Picker API is blocked in iframe or unsupported on iOS/Desktop) */}
      {showPickerModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="phone-contacts-modal-title"
        >
          <div className="w-full max-w-lg rounded-3xl border border-slate-200/80 dark:border-white/12 bg-white dark:bg-[#121320] p-5 sm:p-6 shadow-2xl space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="h-10 w-10 rounded-2xl bg-violet-500/15 border border-violet-500/25 flex items-center justify-center text-violet-600 dark:text-violet-300 shrink-0">
                  <Contact className="h-5 w-5" aria-hidden="true" />
                </div>
                <div>
                  <h3
                    id="phone-contacts-modal-title"
                    className="font-display text-base font-bold text-slate-900 dark:text-white"
                  >
                    Import Phone Contacts
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {pickerReason === 'iframe'
                      ? 'Your browser blocks the native Android contact picker inside embedded preview frames.'
                      : pickerReason === 'empty'
                        ? 'No contacts with phone numbers were returned by the system picker.'
                        : 'Direct web Contact Picker only runs on Android Chrome outside embedded frames. Use one of these instant options:'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowPickerModal(false)}
                aria-label="Close contacts importer"
                className="min-h-[36px] min-w-[36px] rounded-full flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/10"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {isInIframe && hasDeviceContactApi && (
              <div className="rounded-2xl border border-violet-500/25 bg-violet-500/10 p-3.5 flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-slate-700 dark:text-slate-200">
                  <span className="font-semibold">Using Android Chrome?</span> Open Nearline in a full browser tab to pick directly from your phone book.
                </div>
                <a
                  href={typeof window !== 'undefined' ? window.location.href : '/'}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="nl-btn-primary min-h-[38px] inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-violet-500 to-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white whitespace-nowrap"
                >
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  Open Full Tab
                </a>
              </div>
            )}

            {contactError && (
              <div className="rounded-2xl border border-rose-200 dark:border-rose-500/30 bg-rose-50/90 dark:bg-rose-950/50 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300">
                {contactError}
              </div>
            )}

            {/* Option 1: Upload .vcf / .csv exported from Android/iOS Contacts */}
            <div className="rounded-2xl border border-slate-200/80 dark:border-white/10 bg-slate-50/80 dark:bg-[#171828] p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-900 dark:text-white inline-flex items-center gap-1.5">
                  <FileSpreadsheet className="h-4 w-4 text-indigo-500" aria-hidden="true" />
                  1. Choose .vcf or .csv Contacts File
                </span>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                On your phone: open <span className="font-medium text-slate-700 dark:text-slate-200">Contacts → Fix &amp; manage / Share → Export to .vcf file</span>, then select it here.
              </p>
              <button
                type="button"
                onClick={() => vcfInputRef.current?.click()}
                className="nl-btn w-full min-h-[42px] inline-flex items-center justify-center gap-2 rounded-full border border-slate-300 dark:border-white/15 bg-white dark:bg-[#202135] px-4 py-2 text-xs font-semibold text-slate-800 dark:text-white hover:bg-slate-50 dark:hover:bg-[#282942]"
              >
                <Upload className="h-4 w-4 text-violet-500" aria-hidden="true" />
                <span>Select .vcf or .csv Contacts File</span>
              </button>
            </div>

            {/* Option 2: Paste Multiple Contacts */}
            <div className="rounded-2xl border border-slate-200/80 dark:border-white/10 bg-slate-50/80 dark:bg-[#171828] p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-900 dark:text-white inline-flex items-center gap-1.5">
                  <ClipboardPaste className="h-4 w-4 text-violet-500" aria-hidden="true" />
                  2. Paste Contacts (One Per Line)
                </span>
                {parsedPasteContacts.length > 0 && (
                  <span className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 tabular-nums">
                    {parsedPasteContacts.length} detected
                  </span>
                )}
              </div>
              <textarea
                rows={4}
                value={pasteContactsText}
                onChange={(e) => setPasteContactsText(e.target.value)}
                placeholder={'Ali +923001234567\nSara, 0301-5550199\nHamza @hamza'}
                className="w-full rounded-2xl border border-slate-300/80 dark:border-white/12 bg-white dark:bg-[#121320] px-3.5 py-2.5 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-violet-500"
              />
              <button
                type="button"
                disabled={parsedPasteContacts.length === 0}
                onClick={handleSavePastedContacts}
                className="nl-btn-primary w-full min-h-[42px] inline-flex items-center justify-center gap-1.5 rounded-full bg-gradient-to-r from-violet-500 to-indigo-600 hover:from-violet-400 hover:to-indigo-500 disabled:opacity-50 px-4 py-2 text-xs font-semibold text-white"
              >
                <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {parsedPasteContacts.length > 0
                    ? `Import ${parsedPasteContacts.length} ${parsedPasteContacts.length === 1 ? 'Contact' : 'Contacts'}`
                    : 'Paste Name + Phone Above to Import'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
