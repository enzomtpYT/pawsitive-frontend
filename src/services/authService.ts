import {
  ApiTokenInfo,
  AuthSessionInfo,
  AuthTokenResponse,
  OAuthProviderInfo,
  UserProfile,
} from '../types/models';
import { isValidHttpUrl } from '../utils/security';

const STORAGE_KEYS = {
  LEGACY_ACCESS_TOKEN: 'pawsitive_access_token',
  LEGACY_REFRESH_TOKEN: 'pawsitive_refresh_token',
  PAT_TOKEN: 'pawsitive_pat_token',
  AUTH_MODE: 'pawsitive_auth_mode',
  USER_PROFILE: 'pawsitive_user_profile',
  BACKEND_URL: 'pawsitive_backend_url',
  PKCE_VERIFIER: 'pawsitive_pkce_verifier',
  OAUTH_STATE: 'pawsitive_oauth_state',
};

type AuthMode = 'cookie' | 'pat';

export class AuthExpiredError extends Error {
  constructor(message = 'Session expired') {
    super(message);
    this.name = 'AuthExpiredError';
  }
}

const DEFAULT_BACKEND_URL =
  import.meta.env.VITE_BACKEND_URL ||
  (typeof window !== 'undefined' ? `${window.location.origin}/api/v1` : '/api/v1');

let memoryPatToken: string | null = null;
let refreshInFlight: Promise<AuthTokenResponse | null> | null = null;

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function sha256Bytes(ascii: string): Uint8Array {
  function rightRotate(value: number, amount: number): number {
    return (value >>> amount) | (value << (32 - amount));
  }

  const words: number[] = [];
  const asciiBitLength = ascii.length * 8;
  const hash = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ];
  const k = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];

  for (let i = 0; i < ascii.length; i++) {
    const code = ascii.charCodeAt(i);
    words[i >> 2] |= (code & 0xff) << (24 - (i % 4) * 8);
  }
  words[ascii.length >> 2] |= 0x80 << (24 - (ascii.length % 4) * 8);
  words[(((ascii.length + 8) >> 6) << 4) + 15] = asciiBitLength;

  const w = Array.from<number>({ length: 64 });
  for (let j = 0; j < words.length; j += 16) {
    let a = hash[0], b = hash[1], c = hash[2], d = hash[3];
    let e = hash[4], f = hash[5], g = hash[6], h = hash[7];

    for (let kIdx = 0; kIdx < 64; kIdx++) {
      if (kIdx < 16) {
        w[kIdx] = words[j + kIdx] | 0;
      } else {
        const gamma0 = rightRotate(w[kIdx - 15], 7) ^ rightRotate(w[kIdx - 15], 18) ^ (w[kIdx - 15] >>> 3);
        const gamma1 = rightRotate(w[kIdx - 2], 17) ^ rightRotate(w[kIdx - 2], 19) ^ (w[kIdx - 2] >>> 10);
        w[kIdx] = (w[kIdx - 16] + gamma0 + w[kIdx - 7] + gamma1) | 0;
      }

      const s1 = rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + k[kIdx] + w[kIdx]) | 0;
      const s0 = rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) | 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) | 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) | 0;
    }

    hash[0] = (hash[0] + a) | 0;
    hash[1] = (hash[1] + b) | 0;
    hash[2] = (hash[2] + c) | 0;
    hash[3] = (hash[3] + d) | 0;
    hash[4] = (hash[4] + e) | 0;
    hash[5] = (hash[5] + f) | 0;
    hash[6] = (hash[6] + g) | 0;
    hash[7] = (hash[7] + h) | 0;
  }

  const out = new Uint8Array(32);
  for (let idx = 0; idx < 8; idx++) {
    out[idx * 4] = (hash[idx] >>> 24) & 0xff;
    out[idx * 4 + 1] = (hash[idx] >>> 16) & 0xff;
    out[idx * 4 + 2] = (hash[idx] >>> 8) & 0xff;
    out[idx * 4 + 3] = hash[idx] & 0xff;
  }
  return out;
}

async function generatePkcePair(): Promise<{
  codeVerifier: string;
  codeChallenge: string;
}> {
  const cryptoApi = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (!cryptoApi?.getRandomValues) {
    throw new Error(
      'Cryptographically secure random generation (crypto.getRandomValues) is unavailable in this browser.',
    );
  }
  const randomBytes = new Uint8Array(32);
  cryptoApi.getRandomValues(randomBytes);
  const codeVerifier = base64UrlEncode(randomBytes);

  let challengeBytes: Uint8Array;
  if (cryptoApi.subtle) {
    const encoder = new TextEncoder();
    const data = encoder.encode(codeVerifier);
    const digest = await cryptoApi.subtle.digest('SHA-256', data);
    challengeBytes = new Uint8Array(digest);
  } else {
    challengeBytes = sha256Bytes(codeVerifier);
  }

  const codeChallenge = base64UrlEncode(challengeBytes);
  return { codeVerifier, codeChallenge };
}

function purgeLegacyLocalStorageTokens(): void {
  localStorage.removeItem(STORAGE_KEYS.LEGACY_ACCESS_TOKEN);
  localStorage.removeItem(STORAGE_KEYS.LEGACY_REFRESH_TOKEN);
}

export const AuthService = {
  getBackendUrl(): string {
    const stored = localStorage.getItem(STORAGE_KEYS.BACKEND_URL);
    if (stored && isValidHttpUrl(stored)) {
      return stored.replace(/\/+$/, '');
    }
    return DEFAULT_BACKEND_URL.replace(/\/+$/, '');
  },

  setBackendUrl(url: string): void {
    const clean = url.trim().replace(/\/+$/, '');
    if (!isValidHttpUrl(clean)) {
      throw new Error('Backend URL must be a valid http:// or https:// URL.');
    }
    const normalized = clean.endsWith('/api/v1') ? clean : `${clean}/api/v1`;
    localStorage.setItem(STORAGE_KEYS.BACKEND_URL, normalized);
  },

  getAuthMode(): AuthMode | null {
    const mode = localStorage.getItem(STORAGE_KEYS.AUTH_MODE);
    if (mode === 'cookie' || mode === 'pat') return mode;
    if (memoryPatToken || sessionStorage.getItem(STORAGE_KEYS.PAT_TOKEN)) return 'pat';
    return null;
  },

  /**
   * Returns a Bearer token ONLY when signed in via explicit Personal Access Token
   * (PAT) mode. Cookie-based OIDC sessions authenticate via HttpOnly cookies and
   * never expose JWT/refresh tokens in localStorage.
   */
  getAccessToken(): string | null {
    if (memoryPatToken) return memoryPatToken;
    const sessionPat = sessionStorage.getItem(STORAGE_KEYS.PAT_TOKEN);
    if (sessionPat) {
      memoryPatToken = sessionPat;
      return sessionPat;
    }
    return null;
  },

  getStoredUser(): UserProfile | null {
    const raw = localStorage.getItem(STORAGE_KEYS.USER_PROFILE);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as UserProfile;
    } catch {
      return null;
    }
  },

  isAuthenticated(): boolean {
    if (this.getAccessToken()) return true;
    return this.getAuthMode() === 'cookie' && Boolean(this.getStoredUser());
  },

  /**
   * Seamless one-time upgrade for browsers upgrading from v1.2.0 (`localStorage` tokens)
   * to v1.3.0 (`HttpOnly` cookie sessions / sessionStorage PAT). Also detects stale
   * zombie `pawsitive_user_profile` entries without an active session so the user is
   * never stuck viewing unsynced local data.
   */
  async migrateLegacySessionIfNeeded(): Promise<boolean> {
    if (this.isAuthenticated()) return true;

    const legacyRefresh = localStorage.getItem(STORAGE_KEYS.LEGACY_REFRESH_TOKEN)?.trim();
    const legacyAccess = localStorage.getItem(STORAGE_KEYS.LEGACY_ACCESS_TOKEN)?.trim();
    const storedUser = this.getStoredUser();

    if (legacyRefresh) {
      try {
        const res = await fetch(`${this.getBackendUrl()}/auth/refresh`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refresh_token: legacyRefresh }),
        });
        if (res.ok) {
          const data = (await res.json()) as AuthTokenResponse;
          if (data.user) {
            this.saveCookieSession(data.user);
            return true;
          }
        }
      } catch {
        // Offline — keep legacy refresh token for next online boot
        return false;
      }
    }

    if (legacyAccess && legacyAccess.startsWith('paw_pat_')) {
      purgeLegacyLocalStorageTokens();
      memoryPatToken = legacyAccess;
      sessionStorage.setItem(STORAGE_KEYS.PAT_TOKEN, legacyAccess);
      localStorage.setItem(STORAGE_KEYS.AUTH_MODE, 'pat');
      return true;
    }

    if (storedUser || legacyAccess) {
      // Check if an HttpOnly session cookie is already present (or refreshable)
      try {
        const meRes = await fetch(`${this.getBackendUrl()}/auth/me`, {
          credentials: 'include',
        });
        if (meRes.ok) {
          const freshUser = (await meRes.json()) as UserProfile;
          this.saveCookieSession(freshUser);
          return true;
        }
        const refreshed = await this.tryRefreshToken();
        if (refreshed?.user) {
          return true;
        }
        if (meRes.status === 401 || meRes.status === 403) {
          this.clearAuthSession();
          return false;
        }
      } catch {
        // Offline — avoid wiping cached profile
        return false;
      }
    }

    return false;
  },

  saveCookieSession(user: UserProfile): void {
    memoryPatToken = null;
    sessionStorage.removeItem(STORAGE_KEYS.PAT_TOKEN);
    purgeLegacyLocalStorageTokens();
    localStorage.setItem(STORAGE_KEYS.AUTH_MODE, 'cookie');
    localStorage.setItem(STORAGE_KEYS.USER_PROFILE, JSON.stringify(user));
  },

  clearAuthSession(): void {
    memoryPatToken = null;
    sessionStorage.removeItem(STORAGE_KEYS.PAT_TOKEN);
    purgeLegacyLocalStorageTokens();
    localStorage.removeItem(STORAGE_KEYS.AUTH_MODE);
    localStorage.removeItem(STORAGE_KEYS.USER_PROFILE);
    sessionStorage.removeItem(STORAGE_KEYS.PKCE_VERIFIER);
    sessionStorage.removeItem(STORAGE_KEYS.OAUTH_STATE);
  },

  getCallbackRedirectUri(): string {
    return `${window.location.origin}/auth/callback`;
  },

  /**
   * Authenticated fetch wrapper used across all backend API calls.
   * Always sends `credentials: 'include'` for HttpOnly cookie sessions, attaches
   * `Authorization: Bearer` when in PAT mode (or when `tokenOverride` is supplied),
   * and transparently retries once after a deduplicated `/auth/refresh` on HTTP 401.
   */
  async authenticatedFetch(
    url: string,
    init: RequestInit = {},
    tokenOverride?: string,
  ): Promise<Response> {
    const buildRequestInit = (override?: string): RequestInit => {
      const headers = new Headers(init.headers);
      const effectiveToken = override?.trim() || this.getAccessToken();
      if (effectiveToken && !headers.has('Authorization')) {
        headers.set('Authorization', `Bearer ${effectiveToken}`);
      }
      return {
        ...init,
        headers,
        credentials: 'include',
      };
    };

    const res = await fetch(url, buildRequestInit(tokenOverride));
    if (res.status !== 401 || tokenOverride) {
      return res;
    }

    // Attempt silent HttpOnly cookie refresh (only relevant for non-PAT sessions)
    if (this.getAuthMode() === 'pat' && this.getAccessToken()) {
      return res;
    }

    const refreshed = await this.tryRefreshToken();
    if (!refreshed) {
      return res;
    }

    return fetch(url, buildRequestInit());
  },

  /**
   * Starts OIDC login flow via `/auth/oauth/voidauth/authorize` with PKCE S256.
   */
  async startVoidAuthLogin(): Promise<void> {
    const { codeVerifier, codeChallenge } = await generatePkcePair();
    sessionStorage.setItem(STORAGE_KEYS.PKCE_VERIFIER, codeVerifier);

    const redirectUri = this.getCallbackRedirectUri();
    const params = new URLSearchParams({
      redirect_uri: redirectUri,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    });

    const res = await fetch(
      `${this.getBackendUrl()}/auth/oauth/voidauth/authorize?${params.toString()}`,
      { credentials: 'include' },
    );
    if (!res.ok) {
      throw new Error(`Failed to initialize OIDC login (${res.status})`);
    }
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      throw new Error(
        `Backend at ${this.getBackendUrl()} did not return JSON. Start the backend server or configure the Backend API Endpoint under Server Settings.`,
      );
    }
    const data = (await res.json()) as {
      provider: string;
      authorization_url: string;
      state: string;
    };
    if (!data.authorization_url || !isValidHttpUrl(data.authorization_url)) {
      throw new Error('Backend returned an invalid OIDC authorization URL.');
    }
    sessionStorage.setItem(STORAGE_KEYS.OAUTH_STATE, data.state);
    window.location.href = data.authorization_url;
  },

  /**
   * Completes the OIDC callback by verifying state and exchanging the code + PKCE
   * verifier + state with the backend, which sets HttpOnly session cookies.
   */
  async handleOAuthCallback(code: string, state?: string | null): Promise<AuthTokenResponse> {
    const savedState = sessionStorage.getItem(STORAGE_KEYS.OAUTH_STATE);
    if (!savedState || !state || state !== savedState) {
      sessionStorage.removeItem(STORAGE_KEYS.PKCE_VERIFIER);
      sessionStorage.removeItem(STORAGE_KEYS.OAUTH_STATE);
      throw new Error('OAuth state mismatch: potential login CSRF detected.');
    }

    const codeVerifier = sessionStorage.getItem(STORAGE_KEYS.PKCE_VERIFIER) || undefined;
    const redirectUri = this.getCallbackRedirectUri();

    const res = await fetch(
      `${this.getBackendUrl()}/auth/oauth/voidauth/callback`,
      {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code,
          redirect_uri: redirectUri,
          code_verifier: codeVerifier,
          state,
        }),
      },
    );

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(
        (errBody as { detail?: string }).detail ||
          `OIDC callback failed with status ${res.status}`,
      );
    }

    const tokenData = (await res.json()) as AuthTokenResponse;
    this.saveCookieSession(tokenData.user);
    sessionStorage.removeItem(STORAGE_KEYS.PKCE_VERIFIER);
    sessionStorage.removeItem(STORAGE_KEYS.OAUTH_STATE);
    return tokenData;
  },

  /**
   * Allows signing in directly with a Personal Access Token (`paw_pat_...`).
   * PATs are kept in sessionStorage/memory only (never localStorage).
   */
  async loginWithPersonalToken(token: string): Promise<UserProfile> {
    const cleanToken = token.trim();
    const res = await fetch(`${this.getBackendUrl()}/auth/me`, {
      credentials: 'include',
      headers: { Authorization: `Bearer ${cleanToken}` },
    });
    if (!res.ok) {
      throw new Error('Invalid or expired API token.');
    }
    const user = (await res.json()) as UserProfile;
    purgeLegacyLocalStorageTokens();
    memoryPatToken = cleanToken;
    sessionStorage.setItem(STORAGE_KEYS.PAT_TOKEN, cleanToken);
    localStorage.setItem(STORAGE_KEYS.AUTH_MODE, 'pat');
    localStorage.setItem(STORAGE_KEYS.USER_PROFILE, JSON.stringify(user));
    return user;
  },

  async fetchCurrentUser(): Promise<UserProfile> {
    if (!this.isAuthenticated()) {
      throw new AuthExpiredError('Not authenticated');
    }
    const res = await this.authenticatedFetch(`${this.getBackendUrl()}/auth/me`);
    if (res.status === 401) {
      this.clearAuthSession();
      throw new AuthExpiredError('Session expired');
    }
    if (!res.ok) {
      throw new Error(`Failed to fetch profile (${res.status})`);
    }
    const user = (await res.json()) as UserProfile;
    localStorage.setItem(STORAGE_KEYS.USER_PROFILE, JSON.stringify(user));
    return user;
  },

  async tryRefreshToken(): Promise<AuthTokenResponse | null> {
    if (refreshInFlight) return refreshInFlight;

    refreshInFlight = (async () => {
      try {
        const res = await fetch(`${this.getBackendUrl()}/auth/refresh`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        if (!res.ok) return null;
        const data = (await res.json()) as AuthTokenResponse;
        if (data.user) {
          this.saveCookieSession(data.user);
        }
        return data;
      } catch {
        return null;
      } finally {
        refreshInFlight = null;
      }
    })();

    return refreshInFlight;
  },

  /**
   * Signs out on the backend (revoking refresh token and clearing HttpOnly cookies)
   * and clears all local auth state.
   */
  async logout(): Promise<void> {
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      const pat = this.getAccessToken();
      if (pat) headers['Authorization'] = `Bearer ${pat}`;
      await fetch(`${this.getBackendUrl()}/auth/logout`, {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({}),
      });
    } catch {
      // Proceed with local session teardown even when offline
    }
    this.clearAuthSession();
  },

  // --- API Tokens Management ---
  async listApiTokens(): Promise<ApiTokenInfo[]> {
    if (!this.isAuthenticated()) return [];
    const res = await this.authenticatedFetch(`${this.getBackendUrl()}/auth/tokens`);
    if (!res.ok) return [];
    return (await res.json()) as ApiTokenInfo[];
  },

  async createApiToken(
    name: string,
    scopes: string[],
    expiresInDays: number | null = 30,
  ): Promise<ApiTokenInfo> {
    if (!this.isAuthenticated()) throw new Error('Not authenticated');
    const res = await this.authenticatedFetch(`${this.getBackendUrl()}/auth/tokens`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        scopes,
        expires_in_days: expiresInDays,
      }),
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(
        (errBody as { detail?: string }).detail ||
          `Failed to create API token (${res.status})`,
      );
    }
    return (await res.json()) as ApiTokenInfo;
  },

  async revokeApiToken(tokenId: string): Promise<void> {
    if (!this.isAuthenticated()) throw new Error('Not authenticated');
    const res = await this.authenticatedFetch(
      `${this.getBackendUrl()}/auth/tokens/${encodeURIComponent(tokenId)}`,
      { method: 'DELETE' },
    );
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(
        (errBody as { detail?: string }).detail ||
          `Failed to delete API token (${res.status})`,
      );
    }
  },

  async refreshApiToken(
    tokenId: string,
    expiresInDays?: number | null,
  ): Promise<ApiTokenInfo> {
    if (!this.isAuthenticated()) throw new Error('Not authenticated');
    const res = await this.authenticatedFetch(
      `${this.getBackendUrl()}/auth/tokens/${encodeURIComponent(tokenId)}/refresh`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expires_in_days: expiresInDays !== undefined ? expiresInDays : null,
        }),
      },
    );
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(
        (errBody as { detail?: string }).detail ||
          `Failed to refresh API token (${res.status})`,
      );
    }
    return (await res.json()) as ApiTokenInfo;
  },

  // --- Sessions, Connected Providers & Account Lifecycle (Sprint 2 API) ---
  async listSessions(): Promise<AuthSessionInfo[]> {
    if (!this.isAuthenticated()) return [];
    const res = await this.authenticatedFetch(`${this.getBackendUrl()}/auth/sessions`);
    if (!res.ok) return [];
    const data = (await res.json()) as { sessions?: AuthSessionInfo[] };
    return Array.isArray(data.sessions) ? data.sessions : [];
  },

  async revokeAllSessions(): Promise<{ revoked_count: number }> {
    if (!this.isAuthenticated()) throw new Error('Not authenticated');
    const res = await this.authenticatedFetch(`${this.getBackendUrl()}/auth/sessions/revoke-all`, {
      method: 'POST',
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(
        (errBody as { detail?: string }).detail ||
          `Failed to revoke sessions (${res.status})`,
      );
    }
    const data = (await res.json()) as { revoked_count?: number };
    this.clearAuthSession();
    return { revoked_count: data.revoked_count ?? 0 };
  },

  async listProviders(): Promise<OAuthProviderInfo[]> {
    if (!this.isAuthenticated()) return [];
    const res = await this.authenticatedFetch(`${this.getBackendUrl()}/auth/providers`);
    if (!res.ok) return [];
    const data = (await res.json()) as { providers?: OAuthProviderInfo[] };
    return Array.isArray(data.providers) ? data.providers : [];
  },

  async unlinkProvider(provider: string): Promise<void> {
    if (!this.isAuthenticated()) throw new Error('Not authenticated');
    const res = await this.authenticatedFetch(
      `${this.getBackendUrl()}/auth/providers/${encodeURIComponent(provider)}`,
      { method: 'DELETE' },
    );
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(
        (errBody as { detail?: string }).detail ||
          `Failed to unlink provider (${res.status})`,
      );
    }
  },

  async deleteAccount(): Promise<void> {
    if (!this.isAuthenticated()) throw new Error('Not authenticated');
    const res = await this.authenticatedFetch(
      `${this.getBackendUrl()}/auth/me?confirm=true`,
      { method: 'DELETE' },
    );
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(
        (errBody as { detail?: string }).detail ||
          `Failed to delete account (${res.status})`,
      );
    }
    this.clearAuthSession();
  },
};
