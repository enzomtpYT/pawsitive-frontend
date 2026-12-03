import React, { useEffect, useState } from 'react';
import { AuthService } from '../services/authService';
import { SyncService } from '../services/syncService';
import { E2eeService } from '../services/e2eeService';
import { UserProfile } from '../types/models';
import { DEFAULT_PALETTES } from '../theme/palettes';
import { MoodIcon } from './MoodIcon';

interface AuthGateProps {
  onAuthenticated: (user: UserProfile) => void;
}

export const AuthGate: React.FC<AuthGateProps> = ({ onAuthenticated }) => {
  const [statusText, setStatusText] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [showAdvanced, setShowAdvanced] = useState<boolean>(false);
  const [patInput, setPatInput] = useState<string>('');
  const [serverUrl, setServerUrl] = useState<string>(AuthService.getBackendUrl());

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    const state = params.get('state');
    const error = params.get('error');

    if (error) {
      setErrorText(`VoidAuth returned error: ${error}`);
      window.history.replaceState({}, document.title, '/');
      return;
    }

    if (code) {
      setLoading(true);
      setStatusText('Verifying VoidAuth session & exchanging OIDC code...');
      (async () => {
        try {
          const authRes = await AuthService.handleOAuthCallback(code, state);
          window.history.replaceState({}, document.title, '/');
          setStatusText('Downloading your synced journal, categories & palettes...');
          await E2eeService.boot();
          await SyncService.syncAll(true);
          onAuthenticated(authRes.user);
        } catch (err) {
          setErrorText(
            err instanceof Error ? err.message : 'Failed to complete VoidAuth login.',
          );
          window.history.replaceState({}, document.title, '/');
        } finally {
          setLoading(false);
          setStatusText(null);
        }
      })();
    }
  }, [onAuthenticated]);

  const resolvedServerHost = (() => {
    try {
      return new URL(serverUrl).host;
    } catch {
      return 'Configured Backend';
    }
  })();

  const handleVoidAuthClick = async () => {
    setErrorText(null);
    setLoading(true);
    setStatusText(`Redirecting to OIDC provider via ${resolvedServerHost}...`);
    try {
      AuthService.setBackendUrl(serverUrl);
      await AuthService.startVoidAuthLogin();
    } catch (err) {
      setLoading(false);
      setStatusText(null);
      setErrorText(
        err instanceof Error
          ? err.message
          : 'Could not reach backend server to start OIDC login.',
      );
    }
  };

  const handleTokenLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!patInput.trim()) return;
    setErrorText(null);
    setLoading(true);
    setStatusText('Verifying Personal Access Token...');
    try {
      AuthService.setBackendUrl(serverUrl);
      const user = await AuthService.loginWithPersonalToken(patInput);
      setStatusText('Downloading your synced journal, categories & palettes...');
      await E2eeService.boot();
      await SyncService.syncAll(true);
      onAuthenticated(user);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : 'Token login failed.');
    } finally {
      setLoading(false);
      setStatusText(null);
    }
  };

  return (
    <div
      style={{
        height: '100vh',
        width: '100vw',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
        background:
          'radial-gradient(circle at 20% 20%, rgba(20, 184, 166, 0.14), transparent 48%), radial-gradient(circle at 80% 80%, rgba(126, 87, 194, 0.14), transparent 50%), var(--md-sys-color-background)',
      }}
    >
      <div
        className="m3-card-elevated"
        style={{
          width: '100%',
          maxWidth: 460,
          padding: 32,
          display: 'flex',
          flexDirection: 'column',
          gap: 22,
        }}
      >
        {/* Header & Mood Row */}
        <div style={{ textAlign: 'center' }}>
          <div
            style={{
              display: 'inline-flex',
              gap: 10,
              padding: '10px 18px',
              borderRadius: 999,
              background: 'var(--md-sys-color-surface-container-high)',
              marginBottom: 16,
            }}
          >
            {[1, 2, 3, 4, 5].map((s) => (
              <MoodIcon
                key={s}
                score={s}
                palette={DEFAULT_PALETTES[0]}
                size={24}
                withBadge
              />
            ))}
          </div>
          <h1
            style={{
              fontSize: 28,
              fontWeight: 800,
              letterSpacing: '-0.02em',
              marginBottom: 6,
            }}
          >
            Welcome to Pawsitive
          </h1>
          <p
            style={{
              fontSize: 14,
              color: 'var(--md-sys-color-on-surface-variant)',
              lineHeight: 1.5,
            }}
          >
            Sign in with your account to unlock your encrypted cloud backup, sync daily
            entries, and monitor live biometrics.
          </p>
        </div>

        {loading && (
          <div
            style={{
              padding: 16,
              borderRadius: 14,
              background: 'var(--md-sys-color-surface-container-high)',
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            <div className="m3-linear-progress" role="progressbar" aria-label="Authenticating" />
            <div
              style={{
                fontSize: 13,
                fontWeight: 600,
                textAlign: 'center',
                color: 'var(--md-sys-color-primary)',
              }}
            >
              {statusText || 'Authenticating...'}
            </div>
          </div>
        )}

        {errorText && (
          <div
            style={{
              padding: '12px 16px',
              borderRadius: 12,
              background: 'var(--md-sys-color-error-container)',
              color: 'var(--md-sys-color-on-error-container)',
              fontSize: 13,
              fontWeight: 600,
              display: 'flex',
              alignItems: 'center',
              gap: 10,
            }}
          >
            <span className="material-symbols-rounded">error</span>
            <span>{errorText}</span>
          </div>
        )}

        {/* Primary VoidAuth OIDC Button */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <button
            type="button"
            className="m3-btn-filled"
            onClick={handleVoidAuthClick}
            disabled={loading}
            style={{ width: '100%', height: 50, fontSize: 15 }}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 20 }}>
              passkey
            </span>
            Sign in with VoidAuth
          </button>

          <div
            style={{
              textAlign: 'center',
              fontSize: 12,
              color: 'var(--md-sys-color-on-surface-variant)',
            }}
          >
            Server: <strong>{resolvedServerHost}</strong> · Configured OIDC Provider
          </div>
        </div>

        <hr className="m3-divider" />

        {/* Advanced: Personal Access Token or Custom Backend URL */}
        <div>
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            style={{
              background: 'none',
              border: 'none',
              color: 'var(--md-sys-color-primary)',
              fontSize: 13,
              fontWeight: 700,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              width: '100%',
              fontFamily: 'inherit',
            }}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                vpn_key
              </span>
              Use Personal Access Token / Server Settings
            </span>
            <span className="material-symbols-rounded">
              {showAdvanced ? 'expand_less' : 'expand_more'}
            </span>
          </button>

          {showAdvanced && (
            <form
              onSubmit={handleTokenLogin}
              style={{
                marginTop: 14,
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <label
                  style={{
                    fontSize: 12,
                    fontWeight: 600,
                    color: 'var(--md-sys-color-on-surface-variant)',
                  }}
                >
                  Backend API Endpoint
                </label>
                <input
                  type="url"
                  value={serverUrl}
                  onChange={(e) => setServerUrl(e.target.value)}
                  placeholder="http://localhost:8080/api/v1"
                  style={{
                    padding: '10px 14px',
                    borderRadius: 12,
                    border: '1px solid var(--md-sys-color-outline-variant)',
                    background: 'var(--md-sys-color-surface-container-high)',
                    color: 'var(--md-sys-color-on-surface)',
                    fontFamily: 'inherit',
                    fontSize: 13,
                  }}
                />
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <label
                  style={{
                    fontSize: 12,
                    fontWeight: 600,
                    color: 'var(--md-sys-color-on-surface-variant)',
                  }}
                >
                  Personal Access Token (paw_pat_...)
                </label>
                <input
                  type="password"
                  value={patInput}
                  onChange={(e) => setPatInput(e.target.value)}
                  placeholder="paw_pat_..."
                  style={{
                    padding: '10px 14px',
                    borderRadius: 12,
                    border: '1px solid var(--md-sys-color-outline-variant)',
                    background: 'var(--md-sys-color-surface-container-high)',
                    color: 'var(--md-sys-color-on-surface)',
                    fontFamily: 'inherit',
                    fontSize: 13,
                  }}
                />
              </div>

              <button
                type="submit"
                className="m3-btn-outlined"
                disabled={loading || !patInput.trim()}
                style={{ width: '100%' }}
              >
                Connect with API Token
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
