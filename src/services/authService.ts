import { ApiTokenInfo, AuthTokenResponse, UserProfile } from '../types/models';

const STORAGE_KEYS = {
  ACCESS_TOKEN: 'pawsitive_access_token',
  REFRESH_TOKEN: 'pawsitive_refresh_token',
  USER_PROFILE: 'pawsitive_user_profile',
  BACKEND_URL: 'pawsitive_backend_url',
  PKCE_VERIFIER: 'pawsitive_pkce_verifier',
  OAUTH_STATE: 'pawsitive_oauth_state',
};

const DEFAULT_BACKEND_URL =
  import.meta.env.VITE_BACKEND_URL ||
  (typeof window !== 'undefined' ? `${window.location.origin}/api/v1` : '/api/v1');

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
  const randomBytes = new Uint8Array(32);
  if (typeof window !== 'undefined' && window.crypto?.getRandomValues) {
    window.crypto.getRandomValues(randomBytes);
  } else {
    for (let i = 0; i < 32; i++) {
      randomBytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const codeVerifier = base64UrlEncode(randomBytes);

  let challengeBytes: Uint8Array;
  if (typeof window !== 'undefined' && window.crypto?.subtle) {
    const encoder = new TextEncoder();
    const data = encoder.encode(codeVerifier);
    const digest = await window.crypto.subtle.digest('SHA-256', data);
    challengeBytes = new Uint8Array(digest);
  } else {
    challengeBytes = sha256Bytes(codeVerifier);
  }

  const codeChallenge = base64UrlEncode(challengeBytes);
  return { codeVerifier, codeChallenge };
}

export const AuthService = {
  getBackendUrl(): string {
    return (
      localStorage.getItem(STORAGE_KEYS.BACKEND_URL) || DEFAULT_BACKEND_URL
    ).replace(/\/+$/, '');
  },

  setBackendUrl(url: string): void {
    const clean = url.trim().replace(/\/+$/, '');
    const normalized = clean.endsWith('/api/v1') ? clean : `${clean}/api/v1`;
    localStorage.setItem(STORAGE_KEYS.BACKEND_URL, normalized);
  },

  getAccessToken(): string | null {
    return localStorage.getItem(STORAGE_KEYS.ACCESS_TOKEN);
  },

  getRefreshToken(): string | null {
    return localStorage.getItem(STORAGE_KEYS.REFRESH_TOKEN);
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
    return Boolean(this.getAccessToken());
  },

  saveAuthSession(auth: AuthTokenResponse): void {
    localStorage.setItem(STORAGE_KEYS.ACCESS_TOKEN, auth.access_token);
    if (auth.refresh_token) {
      localStorage.setItem(STORAGE_KEYS.REFRESH_TOKEN, auth.refresh_token);
    }
    localStorage.setItem(STORAGE_KEYS.USER_PROFILE, JSON.stringify(auth.user));
  },

  clearAuthSession(): void {
    localStorage.removeItem(STORAGE_KEYS.ACCESS_TOKEN);
    localStorage.removeItem(STORAGE_KEYS.REFRESH_TOKEN);
    localStorage.removeItem(STORAGE_KEYS.USER_PROFILE);
    sessionStorage.removeItem(STORAGE_KEYS.PKCE_VERIFIER);
    sessionStorage.removeItem(STORAGE_KEYS.OAUTH_STATE);
  },

  getCallbackRedirectUri(): string {
    return `${window.location.origin}/auth/callback`;
  },

  /**
   * Starts VoidAuth OIDC login flow via the backend's `/auth/oauth/voidauth/authorize` endpoint
   * with PKCE S256 challenge.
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
    );
    if (!res.ok) {
      throw new Error(`Failed to initialize VoidAuth login (${res.status})`);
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
    sessionStorage.setItem(STORAGE_KEYS.OAUTH_STATE, data.state);
    window.location.href = data.authorization_url;
  },

  /**
   * Completes the VoidAuth OIDC callback by verifying state and sending the authorization code
   * and PKCE verifier to the backend `/auth/oauth/voidauth/callback` endpoint.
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
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code,
          redirect_uri: redirectUri,
          code_verifier: codeVerifier,
        }),
      },
    );

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(
        (errBody as { detail?: string }).detail ||
          `VoidAuth callback failed with status ${res.status}`,
      );
    }

    const tokenData = (await res.json()) as AuthTokenResponse;
    this.saveAuthSession(tokenData);
    sessionStorage.removeItem(STORAGE_KEYS.PKCE_VERIFIER);
    sessionStorage.removeItem(STORAGE_KEYS.OAUTH_STATE);
    return tokenData;
  },

  /**
   * Allows signing in directly with a Personal Access Token (`paw_pat_...`) or JWT.
   */
  async loginWithPersonalToken(token: string): Promise<UserProfile> {
    const cleanToken = token.trim();
    const res = await fetch(`${this.getBackendUrl()}/auth/me`, {
      headers: { Authorization: `Bearer ${cleanToken}` },
    });
    if (!res.ok) {
      throw new Error('Invalid or expired API token.');
    }
    const user = (await res.json()) as UserProfile;
    localStorage.setItem(STORAGE_KEYS.ACCESS_TOKEN, cleanToken);
    localStorage.setItem(STORAGE_KEYS.USER_PROFILE, JSON.stringify(user));
    return user;
  },

  async fetchCurrentUser(): Promise<UserProfile> {
    const token = this.getAccessToken();
    if (!token) throw new Error('Not authenticated');
    const res = await fetch(`${this.getBackendUrl()}/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.status === 401) {
      const refreshed = await this.tryRefreshToken();
      if (refreshed) return refreshed.user;
      this.clearAuthSession();
      throw new Error('Session expired');
    }
    if (!res.ok) {
      throw new Error(`Failed to fetch profile (${res.status})`);
    }
    const user = (await res.json()) as UserProfile;
    localStorage.setItem(STORAGE_KEYS.USER_PROFILE, JSON.stringify(user));
    return user;
  },

  async tryRefreshToken(): Promise<AuthTokenResponse | null> {
    const refresh = this.getRefreshToken();
    if (!refresh) return null;
    try {
      const res = await fetch(`${this.getBackendUrl()}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: refresh }),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as AuthTokenResponse;
      this.saveAuthSession(data);
      return data;
    } catch {
      return null;
    }
  },

  // --- API Tokens Management ---
  async listApiTokens(): Promise<ApiTokenInfo[]> {
    const token = this.getAccessToken();
    if (!token) return [];
    const res = await fetch(`${this.getBackendUrl()}/auth/tokens`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return [];
    return (await res.json()) as ApiTokenInfo[];
  },

  async createApiToken(
    name: string,
    scopes: string[],
    expiresInDays: number | null = 30,
  ): Promise<ApiTokenInfo> {
    const token = this.getAccessToken();
    if (!token) throw new Error('Not authenticated');
    const res = await fetch(`${this.getBackendUrl()}/auth/tokens`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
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
    const token = this.getAccessToken();
    if (!token) throw new Error('Not authenticated');
    const res = await fetch(`${this.getBackendUrl()}/auth/tokens/${tokenId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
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
    const token = this.getAccessToken();
    if (!token) throw new Error('Not authenticated');
    const res = await fetch(`${this.getBackendUrl()}/auth/tokens/${tokenId}/refresh`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        expires_in_days: expiresInDays !== undefined ? expiresInDays : null,
      }),
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(
        (errBody as { detail?: string }).detail ||
          `Failed to refresh API token (${res.status})`,
      );
    }
    return (await res.json()) as ApiTokenInfo;
  },
};
