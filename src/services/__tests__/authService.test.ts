import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '../authService';

describe('AuthService Security & State Validation', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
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

  it('completes handleOAuthCallback successfully when state matches', async () => {
    const validState = 'valid-test-state-abc';
    sessionStorage.setItem('pawsitive_oauth_state', validState);
    sessionStorage.setItem('pawsitive_pkce_verifier', 'verifier-123');

    const fakeResponse = {
      access_token: 'paw_pat_mock_token_123',
      refresh_token: 'refresh_mock_token_456',
      token_type: 'Bearer',
      expires_in: 3600,
      user: {
        id: 'usr_1',
        email: 'test@example.com',
        username: 'testuser',
      },
    };

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => fakeResponse,
    } as Response);

    const result = await AuthService.handleOAuthCallback('valid-code', validState);

    expect(result.access_token).toBe('paw_pat_mock_token_123');
    expect(AuthService.getAccessToken()).toBe('paw_pat_mock_token_123');
    expect(sessionStorage.getItem('pawsitive_oauth_state')).toBeNull();
    expect(sessionStorage.getItem('pawsitive_pkce_verifier')).toBeNull();
  });

  it('logs in with personal access token and saves auth session', async () => {
    const fakeUser = {
      id: 'usr_2',
      email: 'pat@example.com',
      username: 'patuser',
    };

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => fakeUser,
    } as Response);

    const user = await AuthService.loginWithPersonalToken('paw_pat_my_secret_token');
    expect(user.username).toBe('patuser');
    expect(AuthService.getAccessToken()).toBe('paw_pat_my_secret_token');
    expect(AuthService.getStoredUser()?.id).toBe('usr_2');
  });
});
