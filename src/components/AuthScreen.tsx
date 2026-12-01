import React, { useEffect, useRef, useState } from 'react';
import {
  RecaptchaVerifier,
  signInWithPhoneNumber,
  signInWithPopup,
  type ConfirmationResult,
} from 'firebase/auth';
import {
  ArrowRight,
  Check,
  KeyRound,
  Moon,
  Phone,
  ShieldCheck,
  Sun,
  UserPlus,
  WifiOff,
} from 'lucide-react';
import { auth, googleProvider } from '../lib/firebase';
import { normalizeUsername } from '../lib/crypto';
import {
  cacheCredentialedUser,
  getAllUsers,
  getLocalCredentialedUsers,
  putInStore,
  quickSignInUser,
  setActiveSessionUserId,
  signInUser,
  signUpUser,
  toPublicUser,
} from '../lib/offlineDb';
import type { AvatarColor, PublicUser } from '../types';
import { AmbientBackground } from './AmbientBackground';
import { AVATAR_COLORS, Avatar } from './Avatar';
import { NearlineEmblem } from './NearlineEmblem';
import { PWAInstallButton } from './PWAInstallButton';

interface AuthScreenProps {
  isDark: boolean;
  onToggleTheme: () => void;
  onSignedIn: (user: PublicUser, isNewSignup?: boolean) => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({
  isDark,
  onToggleTheme,
  onSignedIn,
}) => {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [localAccounts, setLocalAccounts] = useState<PublicUser[]>([]);

  // Sign-in fields
  const [loginUsername, setLoginUsername] = useState('');
  const [loginPin, setLoginPin] = useState('');

  // Sign-up fields (easy offline defaults)
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [usernameEdited, setUsernameEdited] = useState(false);
  const [signupPhone, setSignupPhone] = useState('');
  const [pin, setPin] = useState('');
  const [quickLogin, setQuickLogin] = useState(true);
  const [bio, setBio] = useState('');
  const [avatarColor, setAvatarColor] = useState<AvatarColor>('teal');
  const [invitedBy, setInvitedBy] = useState<string | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Optional Firebase Phone Number verification state
  const [showPhoneVerify, setShowPhoneVerify] = useState(false);
  const [phoneNumber, setPhoneNumber] = useState('');
  const [phoneDisplayName, setPhoneDisplayName] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [confirmationResult, setConfirmationResult] = useState<ConfirmationResult | null>(null);
  const [phoneStatus, setPhoneStatus] = useState<string | null>(null);
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const recaptchaRef = useRef<RecaptchaVerifier | null>(null);
  const recaptchaContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let hasInvite = false;
    try {
      const params = new URLSearchParams(window.location.search);
      const inviter = params.get('invite');
      const prefillName = params.get('name');
      const prefillPhone = params.get('phone');
      if (inviter) {
        hasInvite = true;
        setInvitedBy(inviter);
        setMode('signup');
      }
      if (prefillName && !name) {
        setName(prefillName);
        setUsername(normalizeUsername(prefillName));
      }
      if (prefillPhone && !signupPhone) {
        setSignupPhone(prefillPhone);
      }
    } catch {
      // Ignore URL parse errors
    }

    getLocalCredentialedUsers()
      .then((users) => {
        setLocalAccounts(users);
        if (hasInvite) {
          setMode('signup');
        } else if (users.length > 0) {
          setMode('signin');
          setLoginUsername((prev) => prev || users[0].username);
        } else {
          setMode('signup');
        }
      })
      .catch(() => {});

    return () => {
      if (recaptchaRef.current) {
        try {
          recaptchaRef.current.clear();
        } catch {
          // Ignore cleanup errors
        }
        recaptchaRef.current = null;
      }
    };
  }, []);

  const handleOfflineSignUp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const user = await signUpUser({
        name,
        username: usernameEdited ? username : undefined,
        phone: signupPhone,
        pin: quickLogin ? undefined : pin,
        quickLogin,
        bio,
        avatarColor,
      });
      onSignedIn(user, true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create offline account.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleOfflineSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const user = await signInUser(loginUsername, loginPin);
      onSignedIn(user, false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign in failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleOptionalGoogleImport = async () => {
    setError(null);
    setSubmitting(true);
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      const fbUser = cred.user;
      const all = await getAllUsers();
      const existingById = all.find((u) => u.id === fbUser.uid);
      if (existingById) {
        setActiveSessionUserId(existingById.id);
        onSignedIn(toPublicUser(existingById), false);
        return;
      }

      const baseName = (fbUser.displayName || fbUser.email?.split('@')[0] || 'Nearline User').trim();
      const rawHandle = normalizeUsername(fbUser.email?.split('@')[0] || baseName) || 'user';
      let candidate = rawHandle.slice(0, 28);
      if (candidate.length < 3) candidate = `${candidate}_user`;
      let suffix = 1;
      while (all.some((u) => u.username === candidate)) {
        candidate = `${rawHandle.slice(0, 24)}${suffix++}`;
      }

      const now = Date.now();
      const profile: PublicUser = {
        id: fbUser.uid,
        name: baseName.slice(0, 60),
        username: candidate,
        bio: '',
        avatarColor: 'teal',
        createdAt: now,
        updatedAt: now,
      };
      await putInStore('users', {
        ...profile,
        pinHash: '',
        salt: '',
      });
      await cacheCredentialedUser(profile, '0000').catch(() => {});
      setActiveSessionUserId(profile.id);
      onSignedIn(profile, true);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Google sign-in requires internet. Use Offline Sign Up above with zero data.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const resetRecaptcha = () => {
    if (recaptchaRef.current) {
      try {
        recaptchaRef.current.clear();
      } catch {
        // Ignore cleanup errors
      }
      recaptchaRef.current = null;
    }
    if (recaptchaContainerRef.current) {
      recaptchaContainerRef.current.replaceChildren();
    }
  };

  const handleSendPhoneOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setPhoneError(null);
    setPhoneStatus(null);

    const cleanedPhone = phoneNumber.replace(/[\s()-]/g, '').trim();
    if (!/^\+[1-9]\d{6,14}$/.test(cleanedPhone)) {
      setPhoneError('Enter a valid phone number in international format, e.g. +15551234567.');
      return;
    }

    setSubmitting(true);
    try {
      resetRecaptcha();
      const container = recaptchaContainerRef.current;
      if (!container) {
        throw new Error('Verification container is not ready. Please try again.');
      }
      const mountNode = document.createElement('div');
      container.replaceChildren(mountNode);
      const verifier = new RecaptchaVerifier(auth, mountNode, {
        size: 'invisible',
      });
      recaptchaRef.current = verifier;
      const result = await signInWithPhoneNumber(auth, cleanedPhone, verifier);
      setConfirmationResult(result);
      setPhoneStatus(`Verification code sent to ${cleanedPhone}.`);
    } catch (err) {
      resetRecaptcha();
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes('auth/operation-not-allowed')) {
        setPhoneError(
          'Phone sign-in is not enabled yet in Firebase Console. Enable Authentication -> Sign-in method -> Phone.'
        );
      } else if (message.includes('auth/unauthorized-domain')) {
        setPhoneError(
          'Add this app domain to Firebase Console -> Authentication -> Settings -> Authorized domains.'
        );
      } else {
        setPhoneError(
          message || 'Could not send verification SMS. Check your connection and try again.'
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyPhoneOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!confirmationResult) return;
    setPhoneError(null);
    setPhoneStatus(null);

    const trimmedCode = otpCode.trim();
    if (trimmedCode.length < 6) {
      setPhoneError('Enter the 6-digit verification code from your SMS.');
      return;
    }

    setSubmitting(true);
    try {
      const cred = await confirmationResult.confirm(trimmedCode);
      const fbUser = cred.user;
      const all = await getAllUsers();
      const existingById = all.find((u) => u.id === fbUser.uid);
      if (existingById) {
        setActiveSessionUserId(existingById.id);
        onSignedIn(toPublicUser(existingById), false);
        return;
      }

      const digits = (fbUser.phoneNumber || '').replace(/\D/g, '');
      const last4 = digits.slice(-4) || 'user';
      const baseName = (phoneDisplayName || fbUser.displayName || `User ${last4}`).trim();
      const rawHandle = normalizeUsername(phoneDisplayName || `user_${last4}`) || `user_${last4}`;
      let candidate = rawHandle.slice(0, 28);
      if (candidate.length < 3) candidate = `${candidate}_user`;
      let suffix = 1;
      while (all.some((u) => u.username === candidate)) {
        candidate = `${rawHandle.slice(0, 24)}${suffix++}`;
      }

      const now = Date.now();
      const profile: PublicUser = {
        id: fbUser.uid,
        name: baseName.slice(0, 60),
        username: candidate,
        bio: '',
        avatarColor: 'teal',
        createdAt: now,
        updatedAt: now,
      };
      await putInStore('users', {
        ...profile,
        pinHash: '',
        salt: '',
      });
      await cacheCredentialedUser(profile, '0000').catch(() => {});
      setActiveSessionUserId(profile.id);
      onSignedIn(profile, true);
    } catch (err) {
      setPhoneError(
        err instanceof Error
          ? err.message
          : 'Invalid or expired verification code. Please try again.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="relative min-h-screen flex flex-col text-slate-900 dark:text-slate-100">
      <AmbientBackground />
      <header className="relative z-10 h-14 border-b border-slate-200/70 dark:border-white/10 bg-white/75 dark:bg-[#0d0e17]/75 backdrop-blur-2xl px-4 sm:px-8 flex items-center justify-between gap-8">
        <span className="inline-flex items-center gap-2 font-display text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0">
          <NearlineEmblem className="h-5 w-5 text-violet-600 dark:text-violet-400" />
          <span>Nearline</span>
        </span>
        <div className="flex items-center gap-3 shrink-0">
          <PWAInstallButton />
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
            className="nl-icon-btn group min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-slate-600 dark:text-slate-300 hover:bg-violet-50 dark:hover:bg-white/10 hover:text-violet-700 dark:hover:text-violet-300"
          >
            {isDark ? (
              <Sun className="h-4 w-4 transition-transform duration-300 group-hover:rotate-45" />
            ) : (
              <Moon className="h-4 w-4 transition-transform duration-300 group-hover:-rotate-12" />
            )}
          </button>
        </div>
      </header>

      <main className="relative z-10 flex-1 flex items-center justify-center px-4 py-8 sm:px-8">
        <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
          {/* Left editorial intro */}
          <div className="lg:col-span-6 space-y-8 pt-2">
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-xs font-medium text-violet-700 dark:text-violet-300">
                <WifiOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>100% Offline</span>
                <span aria-hidden="true">·</span>
                <span>Zero Mobile Data Required</span>
              </div>
              <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 dark:text-white [text-wrap:balance]">
                Sign up, add friends, and chat completely offline.
              </h1>
              <p className="text-base leading-relaxed text-slate-600 dark:text-slate-300 max-w-xl">
                Nearline runs directly on your device with no internet or mobile data needed. Only people registered in this app appear in Find People—connect tabs directly or pair nearby devices over local Wi-Fi or file sync.
              </p>
            </div>

            <div className="border-t border-slate-200/80 dark:border-white/10 pt-6 space-y-4">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                How offline chat works
              </h2>
              <ol className="space-y-3 text-sm text-slate-600 dark:text-slate-300">
                <li className="flex items-baseline gap-3">
                  <span className="font-mono text-xs font-semibold text-violet-600 dark:text-violet-400 tabular-nums">01.</span>
                  <span>Create a local @username and passcode right on your device—no email or data needed.</span>
                </li>
                <li className="flex items-baseline gap-3">
                  <span className="font-mono text-xs font-semibold text-violet-600 dark:text-violet-400 tabular-nums">02.</span>
                  <span>Find registered app users, send friend requests, and chat across tabs or local Wi-Fi P2P.</span>
                </li>
                <li className="flex items-baseline gap-3">
                  <span className="font-mono text-xs font-semibold text-violet-600 dark:text-violet-400 tabular-nums">03.</span>
                  <span>Send text, camera photos, and emoji reactions with zero internet usage.</span>
                </li>
              </ol>
            </div>
          </div>

          {/* Right Cosmic Auth Card (matching reference center screen) */}
          <div className="lg:col-span-6">
            <div className="relative overflow-hidden rounded-[28px] bg-white/88 dark:bg-[#0e0f19]/92 backdrop-blur-2xl border border-slate-200/80 dark:border-white/12 shadow-2xl shadow-violet-950/15 dark:shadow-black/60">
              {/* Cosmic Violet Orb Header inside Auth Card */}
              <div className="relative px-6 pt-9 pb-7 text-center overflow-hidden">
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute -top-28 left-1/2 -translate-x-1/2 h-64 w-[130%] rounded-full"
                  style={{
                    background:
                      'radial-gradient(circle at 50% 62%, rgba(139, 92, 246, 0.85), rgba(99, 102, 241, 0.55) 48%, rgba(67, 56, 202, 0.14) 72%, transparent 82%)',
                  }}
                />
                {/* Subtle starlight points */}
                <span aria-hidden="true" className="pointer-events-none absolute top-6 left-12 h-1 w-1 rounded-full bg-white/70" />
                <span aria-hidden="true" className="pointer-events-none absolute top-14 right-16 h-1 w-1 rounded-full bg-violet-200/80" />
                <span aria-hidden="true" className="pointer-events-none absolute top-10 left-1/3 h-0.5 w-0.5 rounded-full bg-white/60" />

                <div className="relative z-10 flex flex-col items-center gap-2">
                  <div className="text-violet-700 dark:text-white drop-shadow-[0_0_16px_rgba(167,139,250,0.65)]">
                    <NearlineEmblem className="h-11 w-11" />
                  </div>
                  <span className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-white">
                    Nearline
                  </span>
                </div>
              </div>

              <div className="px-6 sm:px-8 pb-7 space-y-5">
                <div className="text-center space-y-1">
                  <h2 className="font-display text-xl font-bold tracking-tight text-slate-900 dark:text-white">
                    {mode === 'signin' ? 'Welcome back' : 'Create offline account'}
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {mode === 'signin'
                      ? 'Sign in locally with your @username & passcode'
                      : 'Saved locally on your device · Works with zero data'}
                  </p>
                </div>

                <div className="flex items-center gap-1 p-1 bg-slate-100/90 dark:bg-white/[0.06] rounded-full border border-slate-200/70 dark:border-white/10">
                  <button
                    type="button"
                    onClick={() => {
                      setMode('signin');
                      setError(null);
                    }}
                    className={`flex-1 min-h-[38px] px-3 py-1.5 text-xs font-semibold rounded-full transition-all duration-200 whitespace-nowrap ${
                      mode === 'signin'
                        ? 'bg-white text-slate-950 shadow-sm'
                        : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    Sign In
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMode('signup');
                      setError(null);
                    }}
                    className={`flex-1 min-h-[38px] px-3 py-1.5 text-xs font-semibold rounded-full transition-all duration-200 whitespace-nowrap ${
                      mode === 'signup'
                        ? 'bg-white text-slate-950 shadow-sm'
                        : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    Sign Up
                  </button>
                </div>

                {invitedBy && (
                  <div className="rounded-2xl border border-violet-500/30 bg-violet-500/12 px-4 py-2.5 text-center text-xs text-violet-800 dark:text-violet-200">
                    Invited by <span className="font-mono font-semibold">@{invitedBy}</span> · Sign up offline in one step!
                  </div>
                )}

                {mode === 'signin' ? (
                  <form onSubmit={handleOfflineSignIn} className="space-y-3.5">
                    {localAccounts.length > 0 && (
                      <div className="space-y-2">
                        <span className="block text-xs font-medium text-slate-500 dark:text-slate-400">
                          Registered on this device (tap quick account to enter)
                        </span>
                        <div className="flex flex-wrap gap-2">
                          {localAccounts.map((acc) => {
                            const active =
                              normalizeUsername(loginUsername) === acc.username;
                            return (
                              <button
                                key={acc.id}
                                type="button"
                                onClick={async () => {
                                  setError(null);
                                  if (acc.quickLogin) {
                                    setSubmitting(true);
                                    try {
                                      const user = await quickSignInUser(acc.id);
                                      onSignedIn(user, false);
                                    } catch (err) {
                                      setError(err instanceof Error ? err.message : 'Sign in failed.');
                                    } finally {
                                      setSubmitting(false);
                                    }
                                    return;
                                  }
                                  setLoginUsername(acc.username);
                                }}
                                className={`nl-btn inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium ${
                                  active
                                    ? 'border-violet-500/60 bg-violet-500/15 text-violet-900 dark:text-violet-100'
                                    : 'border-slate-200 dark:border-white/12 bg-white/75 dark:bg-white/[0.04] hover:bg-white dark:hover:bg-white/[0.09]'
                                }`}
                              >
                                <Avatar name={acc.name} color={acc.avatarColor} imageUrl={acc.avatarImageUrl} size="sm" />
                                <span className="font-mono">@{acc.username}</span>
                                {acc.quickLogin && (
                                  <span className="text-[10px] font-semibold text-violet-600 dark:text-violet-300">
                                    1-tap
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    <div>
                      <label htmlFor="login-username" className="sr-only">
                        Username
                      </label>
                      <div className="relative">
                        <span className="absolute left-4 top-1/2 -translate-y-1/2 font-mono text-sm text-slate-400 select-none">
                          @
                        </span>
                        <input
                          id="login-username"
                          type="text"
                          required
                          value={loginUsername}
                          onChange={(e) => setLoginUsername(normalizeUsername(e.target.value))}
                          placeholder="Your username"
                          className="w-full min-h-[46px] rounded-full border border-slate-300/80 dark:border-white/12 bg-white dark:bg-[#141521] pl-9 pr-4 py-2 font-mono text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-violet-500"
                        />
                      </div>
                    </div>

                    <div>
                      <label htmlFor="login-pin" className="sr-only">
                        Passcode
                      </label>
                      <div className="relative">
                        <KeyRound
                          className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400"
                          aria-hidden="true"
                        />
                        <input
                          id="login-pin"
                          type="password"
                          required
                          minLength={4}
                          value={loginPin}
                          onChange={(e) => setLoginPin(e.target.value)}
                          placeholder="Enter your passcode"
                          className="w-full min-h-[46px] rounded-full border border-slate-300/80 dark:border-white/12 bg-white dark:bg-[#141521] pl-11 pr-4 py-2 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-violet-500"
                        />
                      </div>
                    </div>

                    {error && (
                      <div
                        role="alert"
                        className="rounded-2xl border border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-950/40 px-4 py-2.5 text-xs text-rose-700 dark:text-rose-300"
                      >
                        {error}
                      </div>
                    )}

                    <button
                      type="submit"
                      disabled={submitting}
                      className="nl-btn-primary group w-full min-h-[48px] rounded-full bg-gradient-to-r from-violet-500 via-purple-600 to-indigo-600 hover:from-violet-400 hover:via-purple-500 hover:to-indigo-500 disabled:opacity-60 text-white text-sm font-semibold px-4 py-2.5 flex items-center justify-center gap-2 shadow-lg shadow-violet-600/30"
                    >
                      <span>{submitting ? 'Signing in...' : 'Continue'}</span>
                      <ArrowRight className="h-4 w-4 transition-transform duration-200 group-hover:translate-x-0.5" aria-hidden="true" />
                    </button>
                  </form>
                ) : (
                  <form onSubmit={handleOfflineSignUp} className="space-y-3.5">
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                        Choose your profile avatar
                      </span>
                      <Avatar name={name || username || 'U'} color={avatarColor} />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="signup-name" className="sr-only">
                          Display Name
                        </label>
                        <input
                          id="signup-name"
                          type="text"
                          required
                          minLength={2}
                          maxLength={60}
                          value={name}
                          onChange={(e) => {
                            const nextName = e.target.value;
                            setName(nextName);
                            if (!usernameEdited) {
                              setUsername(normalizeUsername(nextName));
                            }
                          }}
                          placeholder="Your name (required)"
                          className="w-full min-h-[44px] rounded-2xl border border-slate-300/80 dark:border-white/12 bg-white dark:bg-[#141521] px-4 py-2 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-violet-500"
                        />
                      </div>

                      <div className="relative">
                        <label htmlFor="signup-username" className="sr-only">
                          Username
                        </label>
                        <span className="absolute left-3.5 top-1/2 -translate-y-1/2 font-mono text-sm text-slate-400 select-none">
                          @
                        </span>
                        <input
                          id="signup-username"
                          type="text"
                          maxLength={32}
                          value={username}
                          onChange={(e) => {
                            setUsernameEdited(true);
                            setUsername(normalizeUsername(e.target.value));
                          }}
                          placeholder="username (auto)"
                          className="w-full min-h-[44px] rounded-2xl border border-slate-300/80 dark:border-white/12 bg-white dark:bg-[#141521] pl-8 pr-3.5 py-2 font-mono text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-violet-500"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="signup-phone" className="sr-only">
                          Phone Number (optional, helps contacts find you)
                        </label>
                        <input
                          id="signup-phone"
                          type="tel"
                          value={signupPhone}
                          onChange={(e) => setSignupPhone(e.target.value)}
                          placeholder="Phone (optional, for contacts)"
                          className="w-full min-h-[44px] rounded-2xl border border-slate-300/80 dark:border-white/12 bg-white dark:bg-[#141521] px-4 py-2 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-violet-500"
                        />
                      </div>

                      <div>
                        <label htmlFor="signup-bio" className="sr-only">
                          Short Bio (optional)
                        </label>
                        <input
                          id="signup-bio"
                          type="text"
                          maxLength={120}
                          value={bio}
                          onChange={(e) => setBio(e.target.value)}
                          placeholder="Short bio (optional)"
                          className="w-full min-h-[44px] rounded-2xl border border-slate-300/80 dark:border-white/12 bg-white dark:bg-[#141521] px-4 py-2 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-violet-500"
                        />
                      </div>
                    </div>

                    <div className="rounded-2xl border border-slate-200/80 dark:border-white/10 bg-slate-50/70 dark:bg-white/[0.03] px-3.5 py-2.5 space-y-2.5">
                      <label className="flex items-center justify-between gap-3 cursor-pointer select-none">
                        <span className="text-xs font-medium text-slate-700 dark:text-slate-200">
                          Easy 1-tap offline login (no passcode needed)
                        </span>
                        <input
                          type="checkbox"
                          checked={quickLogin}
                          onChange={(e) => setQuickLogin(e.target.checked)}
                          className="h-4 w-4 accent-violet-600 rounded"
                        />
                      </label>

                      {!quickLogin && (
                        <div className="relative">
                          <label htmlFor="signup-pin" className="sr-only">
                            Passcode
                          </label>
                          <KeyRound
                            className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400"
                            aria-hidden="true"
                          />
                          <input
                            id="signup-pin"
                            type="password"
                            required={!quickLogin}
                            minLength={4}
                            value={pin}
                            onChange={(e) => setPin(e.target.value)}
                            placeholder="Set passcode (4+ chars)"
                            className="w-full min-h-[42px] rounded-2xl border border-slate-300/80 dark:border-white/12 bg-white dark:bg-[#141521] pl-10 pr-3.5 py-2 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-violet-500"
                          />
                        </div>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-2 flex-wrap pt-0.5">
                      <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                        Color
                      </span>
                      <div className="flex items-center gap-2 flex-wrap">
                        {AVATAR_COLORS.map((c) => (
                          <button
                            key={c.value}
                            type="button"
                            onClick={() => setAvatarColor(c.value)}
                            aria-label={`Select ${c.label} avatar color`}
                            aria-pressed={avatarColor === c.value}
                            className={`h-8 w-8 rounded-full flex items-center justify-center ${c.swatch} text-white transition-all duration-200 hover:scale-110 active:scale-95 ${
                              avatarColor === c.value
                                ? 'ring-2 ring-offset-2 ring-violet-500 dark:ring-white dark:ring-offset-[#0e0f19] scale-105'
                                : 'opacity-75 hover:opacity-100'
                            }`}
                          >
                            {avatarColor === c.value && <Check className="h-3.5 w-3.5" />}
                          </button>
                        ))}
                      </div>
                    </div>

                    {error && (
                      <div
                        role="alert"
                        className="rounded-2xl border border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-950/40 px-4 py-2.5 text-xs text-rose-700 dark:text-rose-300"
                      >
                        {error}
                      </div>
                    )}

                    <button
                      type="submit"
                      disabled={submitting}
                      className="nl-btn-primary w-full min-h-[48px] rounded-full bg-gradient-to-r from-violet-500 via-purple-600 to-indigo-600 hover:from-violet-400 hover:via-purple-500 hover:to-indigo-500 disabled:opacity-60 text-white text-sm font-semibold px-4 py-2.5 flex items-center justify-center gap-2 shadow-lg shadow-violet-600/30"
                    >
                      <UserPlus className="h-4 w-4" aria-hidden="true" />
                      <span>{submitting ? 'Creating Account...' : 'Create Offline Account'}</span>
                    </button>
                  </form>
                )}

                {/* Stacked Secondary Auth Options */}
                <div className="space-y-2.5 pt-1">
                  <div className="relative flex items-center justify-center">
                    <div className="w-full border-t border-slate-200/80 dark:border-white/10" />
                    <span className="px-3 text-[11px] font-medium text-slate-400 dark:text-slate-500 bg-white/90 dark:bg-[#0e0f19]">
                      {mode === 'signin' ? 'or continue with' : 'optional online sync'}
                    </span>
                    <div className="w-full border-t border-slate-200/80 dark:border-white/10" />
                  </div>

                  <button
                    type="button"
                    disabled={submitting}
                    onClick={handleOptionalGoogleImport}
                    className="nl-btn w-full min-h-[44px] rounded-full border border-slate-200/90 dark:border-white/12 bg-slate-50/90 dark:bg-[#171824] hover:bg-white dark:hover:bg-[#1f2030] px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 flex items-center justify-center gap-2"
                  >
                    <span>Continue with Google (optional)</span>
                  </button>

                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => {
                      if (showPhoneVerify) {
                        resetRecaptcha();
                      }
                      setShowPhoneVerify((v) => !v);
                      setPhoneError(null);
                      setPhoneStatus(null);
                    }}
                    className="nl-btn w-full min-h-[44px] rounded-full border border-slate-200/90 dark:border-white/12 bg-slate-50/90 dark:bg-[#171824] hover:bg-white dark:hover:bg-[#1f2030] px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 flex items-center justify-center gap-2"
                  >
                    <Phone className="h-3.5 w-3.5 text-violet-600 dark:text-violet-400" aria-hidden="true" />
                    <span>
                      {showPhoneVerify
                        ? 'Hide Phone Verification'
                        : 'Continue with Phone (SMS)'}
                    </span>
                  </button>

                  {showPhoneVerify && (
                    <div className="rounded-2xl border border-slate-200/80 dark:border-white/10 bg-slate-50/80 dark:bg-[#141521] p-4 space-y-3">
                      {!confirmationResult ? (
                        <form onSubmit={handleSendPhoneOtp} className="space-y-3">
                          <div>
                            <label
                              htmlFor="phone-display-name"
                              className="block text-xs font-medium text-slate-700 dark:text-slate-200 mb-1"
                            >
                              Display Name <span className="font-normal text-slate-400">(optional)</span>
                            </label>
                            <input
                              id="phone-display-name"
                              type="text"
                              maxLength={60}
                              value={phoneDisplayName}
                              onChange={(e) => setPhoneDisplayName(e.target.value)}
                              placeholder="e.g. Ahmad Rajpoot"
                              className="w-full min-h-[40px] rounded-xl border border-slate-300 dark:border-white/12 bg-white dark:bg-[#0e0f19] px-3 py-1.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-violet-500"
                            />
                          </div>
                          <div>
                            <label
                              htmlFor="phone-number-input"
                              className="block text-xs font-medium text-slate-700 dark:text-slate-200 mb-1"
                            >
                              Phone Number (with country code)
                            </label>
                            <input
                              id="phone-number-input"
                              type="tel"
                              required
                              value={phoneNumber}
                              onChange={(e) => setPhoneNumber(e.target.value)}
                              placeholder="+1 555 123 4567"
                              className="w-full min-h-[40px] rounded-xl border border-slate-300 dark:border-white/12 bg-white dark:bg-[#0e0f19] px-3 py-1.5 font-mono text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-violet-500"
                            />
                          </div>
                          <button
                            type="submit"
                            disabled={submitting}
                            className="nl-btn-primary w-full min-h-[40px] rounded-full bg-gradient-to-r from-violet-500 to-indigo-600 hover:from-violet-400 hover:to-indigo-500 disabled:opacity-60 text-white text-xs font-semibold px-3.5 py-2 flex items-center justify-center gap-2"
                          >
                            <Phone className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{submitting ? 'Sending SMS Code...' : 'Send Verification Code'}</span>
                          </button>
                        </form>
                      ) : (
                        <form onSubmit={handleVerifyPhoneOtp} className="space-y-3">
                          {phoneStatus && (
                            <p className="text-xs text-violet-700 dark:text-violet-300 font-medium">
                              {phoneStatus}
                            </p>
                          )}
                          <div>
                            <label
                              htmlFor="phone-otp-input"
                              className="block text-xs font-medium text-slate-700 dark:text-slate-200 mb-1"
                            >
                              6-Digit SMS Code
                            </label>
                            <input
                              id="phone-otp-input"
                              type="text"
                              inputMode="numeric"
                              autoComplete="one-time-code"
                              required
                              maxLength={8}
                              value={otpCode}
                              onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, ''))}
                              placeholder="123456"
                              className="w-full min-h-[40px] rounded-xl border border-slate-300 dark:border-white/12 bg-white dark:bg-[#0e0f19] px-3 py-1.5 font-mono text-sm tracking-widest text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-violet-500"
                            />
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              type="submit"
                              disabled={submitting}
                              className="nl-btn-primary flex-1 min-h-[40px] rounded-full bg-gradient-to-r from-violet-500 to-indigo-600 hover:from-violet-400 hover:to-indigo-500 disabled:opacity-60 text-white text-xs font-semibold px-3 py-2 flex items-center justify-center gap-1.5"
                            >
                              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>{submitting ? 'Verifying...' : 'Verify & Sign In'}</span>
                            </button>
                            <button
                              type="button"
                              disabled={submitting}
                              onClick={() => {
                                setConfirmationResult(null);
                                setOtpCode('');
                                setPhoneStatus(null);
                                setPhoneError(null);
                                resetRecaptcha();
                              }}
                              className="nl-btn min-h-[40px] rounded-full border border-slate-300 dark:border-white/12 bg-white/80 dark:bg-[#171824] px-3 py-2 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-[#1f2030]"
                            >
                              Change
                            </button>
                          </div>
                        </form>
                      )}

                      {phoneError && (
                        <div
                          role="alert"
                          className="rounded-xl border border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300"
                        >
                          {phoneError}
                        </div>
                      )}
                      <div ref={recaptchaContainerRef} />
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
};
