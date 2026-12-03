import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '../authService';

describe('AuthService Security, Cookie Sessions & State Validation', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    AuthService.clearAuthSession();
    vi.restoreAllMocks();
  });

  it('rejects handleOAuthCallback when state parameter does not match stored state (CSRF protection)', async () => {
    sessionStorage.setItem('pawsitive_oauth_state', 'expected-secure-state-12345');

    await expect(
      AuthService.handleOAuthCallback('auth-code-xyz', 'attacker-forged-state'),
    ).rejects.toThrow(/OAuth state mismatch: potential login CSRF detected/);
  });

  it('rejects handleOAuthCallback when state parameter is missing entirely', async () => {
    sessionStorage.setItem('pawsitive_oauth_state', 'expected-secure-state-12345');

    await expect(
      AuthService.handleOAuthCallback('auth-code-xyz', undefined),
    ).rejects.toThrow(/OAuth state mismatch: potential login CSRF detected/);
  });

  it('completes handleOAuthCallback with HttpOnly cookie session without writing tokens to localStorage', async () => {
    const validState = 'valid-test-state-abc';
    sessionStorage.setItem('pawsitive_oauth_state', validState);
    sessionStorage.setItem('pawsitive_pkce_verifier', 'verifier-123');

    const fakeResponse = {
      access_token: 'jwt_access_token_123',
      refresh_token: 'refresh_mock_token_456',
      token_type: 'Bearer',
      expires_in: 1800,
      user: {
        id: 'usr_1',
        email: 'test@example.com',
        username: 'testuser',
        avatar_url: null,
        created_at: 1,
        updated_at: 1,
      },
    };

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => fakeResponse,
    } as Response);

    const result = await AuthService.handleOAuthCallback('valid-code', validState);

    expect(result.user.username).toBe('testuser');
    expect(AuthService.isAuthenticated()).toBe(true);
    expect(AuthService.getAuthMode()).toBe('cookie');
    // OIDC tokens must NEVER be written to localStorage
    expect(localStorage.getItem('pawsitive_access_token')).toBeNull();
    expect(localStorage.getItem('pawsitive_refresh_token')).toBeNull();
    expect(AuthService.getAccessToken()).toBeNull();
    expect(sessionStorage.getItem('pawsitive_oauth_state')).toBeNull();
    expect(sessionStorage.getItem('pawsitive_pkce_verifier')).toBeNull();

    // Verify credentials: 'include' and state passed in callback payload
    const [url, init] = fetchSpy.mock.calls[0];
    expect(String(url)).toContain('/auth/oauth/voidauth/callback');
    expect(init?.credentials).toBe('include');
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(body.state).toBe(validState);
    expect(body.code_verifier).toBe('verifier-123');
  });

  it('logs in with personal access token in session-only PAT mode (never localStorage)', async () => {
    const fakeUser = {
      id: 'usr_2',
      email: 'pat@example.com',
      username: 'patuser',
      avatar_url: null,
      created_at: 1,
      updated_at: 1,
    };

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => fakeUser,
    } as Response);

    const user = await AuthService.loginWithPersonalToken('paw_pat_my_secret_token');
    expect(user.username).toBe('patuser');
    expect(AuthService.getAccessToken()).toBe('paw_pat_my_secret_token');
    expect(AuthService.getAuthMode()).toBe('pat');
    expect(localStorage.getItem('pawsitive_access_token')).toBeNull();
    expect(AuthService.getStoredUser()?.id).toBe('usr_2');
  });

  it('validates http(s) scheme on setBackendUrl and rejects javascript: URLs', () => {
    expect(() => AuthService.setBackendUrl('javascript:alert(1)')).toThrow(/http:\/\/ or https:\/\//);
    expect(() => AuthService.setBackendUrl('data:text/html,hi')).toThrow(/http:\/\/ or https:\/\//);
    AuthService.setBackendUrl('https://pawsitive.example.com/');
    expect(AuthService.getBackendUrl()).toBe('https://pawsitive.example.com/api/v1');
  });

  it('automatically retries once after 401 via HttpOnly cookie refresh in authenticatedFetch', async () => {
    AuthService.saveCookieSession({
      id: 'usr_1',
      email: 'a@b.com',
      username: 'alice',
      avatar_url: null,
      created_at: 1,
      updated_at: 1,
    });

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce({ ok: false, status: 401 } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          access_token: 'new_jwt',
          refresh_token: 'new_ref',
          token_type: 'Bearer',
          expires_in: 1800,
          user: { id: 'usr_1', email: 'a@b.com', username: 'alice', avatar_url: null, created_at: 1, updated_at: 1 },
        }),
      } as Response)
      .mockResolvedValueOnce({ ok: true, status: 200 } as Response);

    const res = await AuthService.authenticatedFetch('https://pawsitive.example.com/api/v1/sync/status');
    expect(res.ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(String(fetchSpy.mock.calls[1][0])).toContain('/auth/refresh');
    expect(fetchSpy.mock.calls[1][1]?.credentials).toBe('include');
  });

  it('calls POST /auth/logout with credentials include and clears local session on logout', async () => {
    AuthService.saveCookieSession({
      id: 'usr_1',
      email: 'a@b.com',
      username: 'alice',
      avatar_url: null,
      created_at: 1,
      updated_at: 1,
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({ ok: true } as Response);

    await AuthService.logout();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0][0])).toContain('/auth/logout');
    expect(fetchSpy.mock.calls[0][1]?.method).toBe('POST');
    expect(fetchSpy.mock.calls[0][1]?.credentials).toBe('include');
    expect(AuthService.isAuthenticated()).toBe(false);
    expect(AuthService.getStoredUser()).toBeNull();
  });

  it('URL-encodes tokenId in revokeApiToken', async () => {
    AuthService.saveCookieSession({
      id: 'usr_1',
      email: 'a@b.com',
      username: 'alice',
      avatar_url: null,
      created_at: 1,
      updated_at: 1,
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({ ok: true } as Response);
    await AuthService.revokeApiToken('tok/../admin');
    expect(String(fetchSpy.mock.calls[0][0])).toContain('/auth/tokens/tok%2F..%2Fadmin');
  });
});
