import React, { useMemo } from 'react';
import { Check, MessageSquare, UserMinus, UserPlus, Users, X } from 'lucide-react';
import type { Friendship, PublicUser } from '../types';
import { Avatar } from './Avatar';

interface FriendsPaneProps {
  currentUser: PublicUser;
  allUsers: PublicUser[];
  friendships: Friendship[];
  onAcceptRequest: (friendshipId: string) => Promise<void>;
  onRemoveFriendship: (friendshipId: string) => Promise<void>;
  onOpenChat: (friendId: string) => void;
  onGoToDiscover: () => void;
}

export const FriendsPane: React.FC<FriendsPaneProps> = ({
  currentUser,
  allUsers,
  friendships,
  onAcceptRequest,
  onRemoveFriendship,
  onOpenChat,
  onGoToDiscover,
}) => {
  const userMap = useMemo(() => new Map(allUsers.map((u) => [u.id, u])), [allUsers]);

  const incomingRequests = useMemo(() => {
    return friendships
      .filter((f) => f.status === 'pending' && f.addresseeId === currentUser.id)
      .map((f) => ({ friendship: f, user: userMap.get(f.requesterId) }))
      .filter((item): item is { friendship: Friendship; user: PublicUser } => Boolean(item.user));
  }, [friendships, currentUser.id, userMap]);

  const outgoingRequests = useMemo(() => {
    return friendships
      .filter((f) => f.status === 'pending' && f.requesterId === currentUser.id)
      .map((f) => ({ friendship: f, user: userMap.get(f.addresseeId) }))
      .filter((item): item is { friendship: Friendship; user: PublicUser } => Boolean(item.user));
  }, [friendships, currentUser.id, userMap]);

  const acceptedFriends = useMemo(() => {
    return friendships
      .filter(
        (f) =>
          f.status === 'accepted' &&
          (f.requesterId === currentUser.id || f.addresseeId === currentUser.id)
      )
      .map((f) => {
        const peerId = f.requesterId === currentUser.id ? f.addresseeId : f.requesterId;
        return { friendship: f, user: userMap.get(peerId) };
      })
      .filter((item): item is { friendship: Friendship; user: PublicUser } => Boolean(item.user))
      .sort((a, b) => a.user.name.localeCompare(b.user.name));
  }, [friendships, currentUser.id, userMap]);

  return (
    <div className="flex-1 flex flex-col h-full bg-white/70 dark:bg-[#0d0e18]/78 backdrop-blur-2xl">
      <div className="p-4 sm:p-6 border-b border-slate-200/70 dark:border-white/10 bg-gradient-to-b from-violet-500/10 to-transparent flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-white">
            Friends & Requests
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
            {acceptedFriends.length} {acceptedFriends.length === 1 ? 'friend' : 'friends'}
            {incomingRequests.length > 0 ? ` · ${incomingRequests.length} incoming` : ''}
            {outgoingRequests.length > 0 ? ` · ${outgoingRequests.length} sent` : ''}
          </p>
        </div>
        <button
          type="button"
          onClick={onGoToDiscover}
          className="nl-btn-primary min-h-[40px] inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-violet-500 to-indigo-600 hover:from-violet-400 hover:to-indigo-500 px-4 py-2 text-xs font-semibold text-white whitespace-nowrap shrink-0"
        >
          <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
          Find People
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-8">
        {incomingRequests.length > 0 && (
          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Incoming Friend Requests
            </h3>
            <ul className="space-y-2">
              {incomingRequests.map(({ friendship, user }) => (
                <li
                  key={friendship.id}
                  className="nl-chat-card group p-4 rounded-2xl border border-slate-200/80 dark:border-white/10 bg-white/80 dark:bg-[#151624]/85 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:border-violet-400/40"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="transition-transform duration-200 group-hover:scale-105">
                      <Avatar name={user.name} color={user.avatarColor} imageUrl={user.avatarImageUrl} />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                        {user.name}
                      </div>
                      <div className="font-mono text-xs text-slate-500 dark:text-slate-400 truncate">
                        @{user.username}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => onAcceptRequest(friendship.id)}
                      className="nl-btn-primary min-h-[44px] inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-violet-500 to-indigo-600 hover:from-violet-400 hover:to-indigo-500 px-4 py-2 text-xs font-semibold text-white whitespace-nowrap"
                    >
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      Accept
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemoveFriendship(friendship.id)}
                      className="nl-btn min-h-[44px] inline-flex items-center gap-1.5 rounded-full border border-slate-300 dark:border-white/12 bg-white/80 dark:bg-[#1b1c2c] px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-[#242538] whitespace-nowrap"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                      Decline
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="space-y-3">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Your Friends
          </h3>
          {acceptedFriends.length === 0 ? (
            <div className="rounded-3xl border border-slate-200/80 dark:border-white/10 bg-white/75 dark:bg-[#141522]/85 p-8 text-center space-y-3">
              <div className="mx-auto h-12 w-12 rounded-2xl bg-violet-500/15 border border-violet-500/20 flex items-center justify-center text-violet-600 dark:text-violet-300">
                <Users className="h-5 w-5" aria-hidden="true" />
              </div>
              <p className="text-sm font-semibold text-slate-900 dark:text-white">
                No friends added yet
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
                Find registered users in the directory and send a friend request to start chatting offline.
              </p>
              <button
                type="button"
                onClick={onGoToDiscover}
                className="nl-btn-primary min-h-[44px] inline-flex items-center gap-2 rounded-full bg-gradient-to-r from-violet-500 to-indigo-600 hover:from-violet-400 hover:to-indigo-500 text-white px-5 py-2 text-xs font-semibold whitespace-nowrap"
              >
                <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
                Browse Registered Users
              </button>
            </div>
          ) : (
            <ul className="space-y-2">
              {acceptedFriends.map(({ friendship, user }) => (
                <li
                  key={friendship.id}
                  className="nl-chat-card group p-4 rounded-2xl border border-slate-200/80 dark:border-white/10 bg-white/80 dark:bg-[#151624]/85 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:border-violet-400/40"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="transition-transform duration-200 group-hover:scale-105">
                      <Avatar name={user.name} color={user.avatarColor} imageUrl={user.avatarImageUrl} />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                        {user.name}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                        <span className="font-mono">@{user.username}</span>
                        {user.bio ? ` · ${user.bio}` : ''}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => onOpenChat(user.id)}
                      className="nl-btn-primary min-h-[44px] inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-violet-500 to-indigo-600 hover:from-violet-400 hover:to-indigo-500 px-4 py-2 text-xs font-semibold text-white whitespace-nowrap"
                    >
                      <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                      Chat
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemoveFriendship(friendship.id)}
                      aria-label={`Remove ${user.name} from friends`}
                      className="nl-icon-btn min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-full border border-slate-300/80 dark:border-white/12 bg-white/75 dark:bg-[#1b1c2c] text-slate-600 dark:text-slate-300 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200 dark:hover:bg-rose-950/40 dark:hover:text-rose-300"
                    >
                      <UserMinus className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        {outgoingRequests.length > 0 && (
          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Sent Requests
            </h3>
            <ul className="space-y-2">
              {outgoingRequests.map(({ friendship, user }) => (
                <li
                  key={friendship.id}
                  className="nl-chat-card p-4 rounded-2xl border border-slate-200/80 dark:border-white/10 bg-white/80 dark:bg-[#151624]/85 flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <Avatar name={user.name} color={user.avatarColor} imageUrl={user.avatarImageUrl} size="sm" />
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-slate-900 dark:text-white truncate">
                        {user.name}
                      </div>
                      <div className="font-mono text-xs text-slate-500 dark:text-slate-400 truncate">
                        @{user.username} · Pending approval
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onRemoveFriendship(friendship.id)}
                    className="nl-btn min-h-[40px] rounded-full border border-slate-300 dark:border-white/12 bg-white/80 dark:bg-[#1b1c2c] px-3.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-[#242538] whitespace-nowrap shrink-0"
                  >
                    Cancel
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
};
