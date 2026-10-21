import React, { useState } from 'react';
import { E2eeService } from '../services/e2eeService';

interface VaultUnlockModalProps {
  isOpen: boolean;
  onClose: () => void;
  onUnlocked: () => Promise<void>;
}

export const VaultUnlockModal: React.FC<VaultUnlockModalProps> = ({
  isOpen,
  onClose,
  onUnlocked,
}) => {
  const [passphrase, setPassphrase] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!passphrase.trim()) {
      setError('Please enter your vault password.');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const success = await E2eeService.unlockWithPassphrase(passphrase.trim());
      if (!success) {
        setError('Incorrect password. Please verify and try again.');
        setLoading(false);
        return;
      }
      setPassphrase('');
      await onUnlocked();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to unlock vault.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: 'rgba(0, 0, 0, 0.72)',
        backdropFilter: 'blur(6px)',
        padding: 16,
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="vault-modal-title"
        style={{
          width: '100%',
          maxWidth: 440,
          background: 'var(--md-sys-color-surface-container, #1e1e24)',
          color: 'var(--md-sys-color-on-surface, #e0e0e6)',
          borderRadius: 24,
          border: '1px solid rgba(255, 179, 0, 0.35)',
          boxShadow: '0 16px 40px rgba(0, 0, 0, 0.65)',
          overflow: 'hidden',
          animation: 'fadeInScale 0.2s cubic-bezier(0.16, 1, 0.3, 1)',
        }}
      >
        <div style={{ padding: '24px 24px 20px' }}>
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 52,
              height: 52,
              borderRadius: 16,
              background: 'rgba(255, 179, 0, 0.16)',
              color: '#ffb300',
              marginBottom: 16,
            }}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 28 }}>
              lock
            </span>
          </div>

          <h2
            id="vault-modal-title"
            style={{
              fontSize: 20,
              fontWeight: 700,
              margin: '0 0 8px',
              letterSpacing: '-0.01em',
            }}
          >
            End-to-End Encryption Enabled
          </h2>
          <p
            style={{
              fontSize: 13.5,
              lineHeight: 1.5,
              color: 'var(--md-sys-color-on-surface-variant, #a0a0ab)',
              margin: '0 0 20px',
            }}
          >
            Your journal is end-to-end encrypted (zero-knowledge AES-256). Please enter your vault password to decrypt and sync your entries on this device.
          </p>

          {error && (
            <div
              role="alert"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '10px 14px',
                borderRadius: 12,
                background: 'rgba(239, 83, 80, 0.15)',
                color: '#ef5350',
                fontSize: 13,
                marginBottom: 16,
              }}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                error
              </span>
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit}>
            <div style={{ position: 'relative', marginBottom: 20 }}>
              <input
                type={showPassword ? 'text' : 'password'}
                autoFocus
                disabled={loading}
                placeholder="Enter vault password"
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                style={{
                  width: '100%',
                  boxSizing: 'border-box',
                  padding: '12px 44px 12px 14px',
                  borderRadius: 12,
                  border: '1px solid rgba(255, 255, 255, 0.2)',
                  background: 'var(--md-sys-color-surface, #121216)',
                  color: 'inherit',
                  fontSize: 14,
                  outline: 'none',
                }}
              />
              <button
                type="button"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                onClick={() => setShowPassword(!showPassword)}
                tabIndex={-1}
                style={{
                  position: 'absolute',
                  right: 10,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  background: 'none',
                  border: 'none',
                  color: 'var(--md-sys-color-outline, #888)',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  padding: 4,
                }}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 20 }}>
                  {showPassword ? 'visibility_off' : 'visibility'}
                </span>
              </button>
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'flex-end',
                gap: 10,
              }}
            >
              <button
                type="button"
                disabled={loading}
                onClick={onClose}
                className="m3-btn-outlined"
                style={{ padding: '8px 16px', fontSize: 13 }}
              >
                Skip for now
              </button>
              <button
                type="submit"
                disabled={loading || !passphrase.trim()}
                className="m3-btn-filled"
                style={{
                  padding: '8px 20px',
                  fontSize: 13,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                {loading && (
                  <span
                    className="material-symbols-rounded spin-anim"
                    style={{ fontSize: 16 }}
                  >
                    sync
                  </span>
                )}
                <span>{loading ? 'Decrypting...' : 'Unlock & Sync'}</span>
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};
