# Nearline Security Specification (Phase 0 TDD)

## Data Invariants
1. **Profile Ownership & Verification**: Only an authenticated, email-verified user (`request.auth.uid == userId && request.auth.token.email_verified == true`) may create or update their `/users/{userId}` public profile or `/users/{userId}/private/{docId}` PII document.
2. **No PII in Public Profiles & Query-Enforced Discovery**: `/users/{userId}` strictly forbids fields outside `['uid', 'name', 'username', 'bio', 'avatarColor', 'discoverable', 'createdAt', 'updatedAt']` (`discoverable == true`). Emails live strictly inside `/users/{userId}/private/info` readable only by `userId`. Directory `list` queries require `where('discoverable', '==', true)` enforced by `existing().discoverable == true`.
3. **Atomic Username Uniqueness**: `/usernames/{username}` maps each lowercase `@username` to `{ uid, username, createdAt }` via `get`-only lookup (`allow list: if false`) and must be written atomically in the same batch as `/users/{userId}` (`existsAfter` / `getAfter`).
4. **Friendship Integrity**: A friendship document can only be created by `requesterId == request.auth.uid` with `status == 'pending'`, distinct valid `requesterId` and `addresseeId` users, and `participants == [requesterId, addresseeId]` (or sorted pair). Only `addresseeId` can transition `status` from `'pending'` to `'accepted'`.
5. **Master Gate on Messages**: A message inside `/friendships/{friendshipId}/messages/{messageId}` can only be created when the parent `/friendships/{friendshipId}` exists with `status == 'accepted'`, `request.auth.uid in friendship.participants`, `senderId == request.auth.uid`, and either non-empty `text` or a valid HTTPS `imageUrl` (plus optional `imagePath`).
6. **Receipt & Reaction Message Updates**: Only `receiverId` may update `deliveredAt` and/or `readAt` to `request.time`. Either participant (`request.auth.uid in existing().participants`) may update strictly their own key inside `reactions` (`reactions[request.auth.uid]`) with an allowlisted emoji. Content, image attachment fields, sender, receiver, and `createdAt` remain immutable.
7. **Temporal & Key Enforcement**: All `createdAt` and `updatedAt` fields must equal `request.time`, and every create/update strictly enforces `keys().hasAll` + `keys().hasOnly` / `affectedKeys().hasOnly`.

## Dirty Dozen Adversarial Payloads (Must Return PERMISSION_DENIED)
1. Unauthenticated read on `/users/u1` (`auth == null`).
2. Unverified email user creating `/users/u1` (`email_verified: false`).
3. Spoofed profile creation `/users/u2` by `u1` (`uid: 'u2'`).
4. Shadow field injection on `/users/u1` (`{ ..., isAdmin: true }` or `{ ..., email: 'x@y.com' }`).
5. Oversized `username` or invalid characters (`username: 'Bad User!!'`).
6. Non-owner reading `/users/u1/private/info` as `u2`.
7. Creating `/friendships/u1__u2` with `status: 'accepted'` directly (state shortcutting).
8. Creating `/friendships/u1__u2` with `requesterId: 'u2'` while signed in as `u1` (identity spoofing).
9. Requester `u1` attempting to accept their own pending friendship (`status: 'accepted'`).
10. Sending a message under `/friendships/u1__u2/messages/m1` while friendship `status == 'pending'`.
11. Sending a message with spoofed `senderId: 'u2'` while signed in as `u1`.
12. Sender `u1` attempting to update `text` or forge `readAt` on a sent message.
