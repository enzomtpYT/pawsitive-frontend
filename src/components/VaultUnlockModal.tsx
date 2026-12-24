import React, { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { E2eeService } from '../services/e2eeService';
import { useModalFocusTrap } from '../utils/focusTrap';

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
  const { t } = useTranslation();
  const [mode, setMode] = useState<'passphrase' | 'recovery_kit'>('passphrase');
  const [passphrase, setPassphrase] = useState('');
  const [recoveryKitJson, setRecoveryKitJson] = useState('');
  const [kitFileName, setKitFileName] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useModalFocusTrap(isOpen, dialogRef, onClose);

  if (!isOpen) return null;

  const handleKitFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    try {
      const text = await file.text();
      setRecoveryKitJson(text);
      setKitFileName(file.name);
    } catch {
      setError(t('ui.vault.errReadKit'));
    }
    e.target.value = '';
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!passphrase.trim()) {
      setError(t('ui.vault.errEnterPassword'));
      return;
    }
    if (mode === 'recovery_kit' && !recoveryKitJson.trim()) {
      setError(t('ui.vault.errEnterKit'));
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const success =
        mode === 'recovery_kit'
          ? await E2eeService.unlockWithRecoveryKit(recoveryKitJson, passphrase)
          : await E2eeService.unlockWithPassphrase(passphrase);
      if (!success) {
        setError(
          mode === 'recovery_kit'
            ? t('ui.vault.errInvalidKit')
            : t('ui.vault.errIncorrectPassword'),
        );
        setLoading(false);
        return;
      }
      setPassphrase('');
      setRecoveryKitJson('');
      setKitFileName(null);
      await onUnlocked();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ui.vault.errUnlockFailed'));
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
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="vault-modal-title"
        tabIndex={-1}
        style={{
          width: '100%',
          maxWidth: 460,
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
            {t('ui.vault.title')}
          </h2>
          <p
            style={{
              fontSize: 13.5,
              lineHeight: 1.5,
              color: 'var(--md-sys-color-on-surface-variant, #a0a0ab)',
              margin: '0 0 16px',
            }}
          >
            {t('ui.vault.description')}
          </p>

          {/* Unlock Method Toggle */}
          <div className="segmented-group" role="tablist" aria-label={t('ui.vault.unlockMethodAria')} style={{ marginBottom: 16 }}>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'passphrase'}
              className={`segmented-btn ${mode === 'passphrase' ? 'active' : ''}`}
              onClick={() => {
                setMode('passphrase');
                setError(null);
              }}
              style={{ flex: 1, fontSize: 12.5 }}
            >
              {t('ui.vault.tabPassphrase')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'recovery_kit'}
              className={`segmented-btn ${mode === 'recovery_kit' ? 'active' : ''}`}
              onClick={() => {
                setMode('recovery_kit');
                setError(null);
              }}
              style={{ flex: 1, fontSize: 12.5 }}
            >
              {t('ui.vault.tabRecoveryKit')}
            </button>
          </div>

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
            {mode === 'recovery_kit' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 14 }}>
                <label
                  className="m3-btn-tonal"
                  style={{ cursor: 'pointer', display: 'inline-flex', alignSelf: 'flex-start', fontSize: 12.5 }}
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                    upload_file
                  </span>
                  {kitFileName ? t('ui.vault.kitLoaded', { name: kitFileName }) : t('ui.vault.uploadKit')}
                  <input
                    type="file"
                    accept="application/json,.json"
                    style={{ display: 'none' }}
                    onChange={(e) => void handleKitFileSelect(e)}
                  />
                </label>
                <textarea
                  rows={3}
                  disabled={loading}
                  placeholder={t('ui.vault.kitPlaceholder')}
                  aria-label={t('ui.vault.kitAria')}
                  value={recoveryKitJson}
                  onChange={(e) => setRecoveryKitJson(e.target.value)}
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    padding: '10px 12px',
                    borderRadius: 12,
                    border: '1px solid rgba(255, 255, 255, 0.2)',
                    background: 'var(--md-sys-color-surface, #121216)',
                    color: 'inherit',
                    fontSize: 12,
                    fontFamily: 'monospace',
                    outline: 'none',
                    resize: 'vertical',
                  }}
                />
              </div>
            )}

            <div style={{ position: 'relative', marginBottom: 20 }}>
              <input
                type={showPassword ? 'text' : 'password'}
                autoFocus={mode === 'passphrase'}
                disabled={loading}
                placeholder={t('ui.vault.passwordPlaceholder')}
                aria-label={t('ui.vault.passwordAria')}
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
                aria-label={showPassword ? t('ui.vault.hidePassword') : t('ui.vault.showPassword')}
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
                {t('ui.vault.skipForNow')}
              </button>
              <button
                type="submit"
                disabled={
                  loading ||
                  !passphrase.trim() ||
                  (mode === 'recovery_kit' && !recoveryKitJson.trim())
                }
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
                <span>
                  {loading
                    ? t('ui.vault.decrypting')
                    : mode === 'recovery_kit'
                      ? t('ui.vault.unlockWithKit')
                      : t('ui.vault.unlockAndSync')}
                </span>
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};
