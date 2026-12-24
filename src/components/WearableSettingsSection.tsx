import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AuthService } from '../services/authService';

const DEFAULT_WS_PATH = '/api/v2/data/real_time?types=heart_rate,battery_level,ingestion_pause';

function getDefaultWsUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${DEFAULT_WS_PATH}`;
}

function extractCleanSessionId(rawInput: string): string {
  let cleaned = rawInput.trim();
  if (cleaned.toLowerCase().startsWith('session id:')) {
    cleaned = cleaned.slice('session id:'.length).trim();
  }
  if (cleaned.includes('://') || cleaned.includes('/') || cleaned.includes('?')) {
    try {
      const u = new URL(cleaned.includes('://') ? cleaned : `https://${cleaned}`);
      const qId = u.searchParams.get('id');
      if (qId) return qId.trim();
      const parts = u.pathname.split('/').filter(Boolean);
      if (parts.length > 0) return parts[parts.length - 1].trim();
    } catch {
      // Fallback to raw string
    }
  }
  return cleaned;
}

export const WearableSettingsSection: React.FC = () => {
  const { t } = useTranslation();
  // Wear OS 6-digit pairing
  const [watchPairCode, setWatchPairCode] = useState<string>('');
  const [watchPairNotice, setWatchPairNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [isApprovingWatch, setIsApprovingWatch] = useState<boolean>(false);

  // External Session ID Bridge (Server-managed downstream bridge)
  const [sessionBridgeId, setSessionBridgeId] = useState<string>(
    () => localStorage.getItem('hp_session_bridge_id') || '',
  );
  const [sessionBridgeActive, setSessionBridgeActive] = useState<boolean>(false);
  const [sessionBridgeStatus, setSessionBridgeStatus] = useState<string>('disconnected');
  const [sessionBridgeNotice, setSessionBridgeNotice] = useState<{ type: 'info' | 'error'; text: string } | null>(null);

  // Manual Stream Configuration (collapsible)
  const [manualOpen, setManualOpen] = useState<boolean>(false);
  const [wsUrl, setWsUrl] = useState<string>(
    () => localStorage.getItem('hp_hr_ws_url') || getDefaultWsUrl(),
  );
  const [apiToken, setApiToken] = useState<string>(
    () =>
      sessionStorage.getItem('hp_hr_token') ||
      localStorage.getItem('hp_hr_token') ||
      '',
  );
  const [manualSavedNotice, setManualSavedNotice] = useState<string | null>(null);

  const tokenOverride = apiToken.trim() || undefined;

  useEffect(() => {
    const checkBridgeStatus = async () => {
      try {
        const baseUrl = AuthService.getBackendUrl();
        const res = await AuthService.authenticatedFetch(
          `${baseUrl}/data/session_bridge/status`,
          {},
          tokenOverride,
        );
        if (res.ok) {
          const data = (await res.json()) as {
            active: boolean;
            session_id?: string | null;
            status: string;
          };
          if (data.active) {
            setSessionBridgeActive(true);
            setSessionBridgeStatus(data.status || 'connected');
            if (data.session_id) setSessionBridgeId(data.session_id);
          }
        }
      } catch {
        // Ignore offline status check
      }
    };
    void checkBridgeStatus();
  }, [tokenOverride]);

  const handleApproveWatchCode = async () => {
    const clean = watchPairCode.trim();
    if (clean.length !== 6) {
      setWatchPairNotice({ type: 'error', text: t('hr.wearable.errCode6') });
      return;
    }
    setIsApprovingWatch(true);
    setWatchPairNotice(null);
    try {
      const baseUrl = AuthService.getBackendUrl();
      const res = await AuthService.authenticatedFetch(
        `${baseUrl}/watch/pair/approve`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: clean, device_name: 'Wear OS Smartwatch' }),
        },
        tokenOverride,
      );
      if (res.ok) {
        setWatchPairCode('');
        setWatchPairNotice({
          type: 'success',
          text: t('hr.wearable.watchPaired'),
        });
      } else {
        setWatchPairNotice({
          type: 'error',
          text: t('hr.wearable.pairFailed', { status: res.status }),
        });
      }
    } catch (err) {
      setWatchPairNotice({
        type: 'error',
        text: err instanceof Error ? err.message : t('hr.wearable.approveFailed'),
      });
    } finally {
      setIsApprovingWatch(false);
    }
  };

  const handleStartSessionBridge = async () => {
    const cleanId = extractCleanSessionId(sessionBridgeId);
    if (!cleanId || !/^[A-Za-z0-9_-]{1,64}$/.test(cleanId)) {
      setSessionBridgeNotice({
        type: 'error',
        text: t('hr.wearable.errSessionId'),
      });
      return;
    }
    setSessionBridgeId(cleanId);
    localStorage.setItem('hp_session_bridge_id', cleanId);

    try {
      setSessionBridgeNotice({ type: 'info', text: t('hr.wearable.bridgeStarting') });
      const baseUrl = AuthService.getBackendUrl();
      const res = await AuthService.authenticatedFetch(
        `${baseUrl}/data/session_bridge/start`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ session_id: cleanId }),
        },
        tokenOverride,
      );
      if (res.ok) {
        const data = (await res.json()) as { status: string; session_id: string };
        setSessionBridgeActive(true);
        setSessionBridgeStatus(data.status || 'connected');
        setSessionBridgeNotice({
          type: 'info',
          text: t('hr.wearable.bridgeActive', { id: data.session_id }),
        });
      } else {
        setSessionBridgeNotice({
          type: 'error',
          text: t('hr.wearable.bridgeStartFailedHttp', { status: res.status }),
        });
      }
    } catch (err) {
      setSessionBridgeNotice({
        type: 'error',
        text: err instanceof Error ? err.message : t('hr.wearable.bridgeStartFailed'),
      });
    }
  };

  const handleStopSessionBridge = async () => {
    try {
      const baseUrl = AuthService.getBackendUrl();
      await AuthService.authenticatedFetch(
        `${baseUrl}/data/session_bridge/stop`,
        { method: 'POST' },
        tokenOverride,
      );
    } catch {
      // Ignore network error on stop
    }
    setSessionBridgeActive(false);
    setSessionBridgeStatus('disconnected');
    setSessionBridgeNotice({ type: 'info', text: t('hr.wearable.bridgeDisconnected') });
  };

  const handleSaveManualStream = () => {
    const cleanUrl = wsUrl.trim() || getDefaultWsUrl();
    setWsUrl(cleanUrl);
    localStorage.setItem('hp_hr_ws_url', cleanUrl);
    if (apiToken.trim()) {
      sessionStorage.setItem('hp_hr_token', apiToken.trim());
    } else {
      sessionStorage.removeItem('hp_hr_token');
    }
    localStorage.removeItem('hp_hr_token');
    window.dispatchEvent(new Event('pawsitive:hr-config-changed'));
    setManualSavedNotice(t('hr.wearable.streamSaved'));
    setTimeout(() => setManualSavedNotice(null), 3500);
  };

  const handleResetDefaultWs = () => {
    const def = getDefaultWsUrl();
    setWsUrl(def);
    localStorage.setItem('hp_hr_ws_url', def);
    window.dispatchEvent(new Event('pawsitive:hr-config-changed'));
    setManualSavedNotice(t('hr.wearable.wsReset'));
    setTimeout(() => setManualSavedNotice(null), 3000);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Top 2-column grid: Watch Pairing + External Session Bridge */}
      <div className="two-col-grid">
        {/* Pair Wear OS Watch */}
        <div className="m3-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="m3-section-header" style={{ marginBottom: 0 }}>
            <div>
              <h3 className="m3-section-title">
                <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)', fontSize: 20 }}>
                  watch
                </span>
                {t('hr.wearable.pairTitle')}
              </h3>
              <p className="m3-section-subtitle">
                {t('hr.wearable.pairSubtitle')}
              </p>
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
            <input
              type="text"
              inputMode="numeric"
              maxLength={6}
              value={watchPairCode}
              onChange={(e) => setWatchPairCode(e.target.value.replace(/\D/g, ''))}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && watchPairCode.trim().length === 6) {
                  void handleApproveWatchCode();
                }
              }}
              placeholder="000 000"
              className="m3-input"
              style={{
                width: 156,
                textAlign: 'center',
                fontSize: 16,
                fontWeight: 700,
                fontFamily: 'monospace',
                letterSpacing: 4,
              }}
            />
            <button
              type="button"
              className="m3-btn-filled"
              onClick={() => void handleApproveWatchCode()}
              disabled={watchPairCode.trim().length !== 6 || isApprovingWatch}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                link
              </span>
              {isApprovingWatch ? t('hr.wearable.approving') : t('hr.wearable.approveWatch')}
            </button>
          </div>

          {watchPairNotice && (
            <div className={`m3-banner ${watchPairNotice.type === 'success' ? 'm3-banner-success' : 'm3-banner-error'}`}>
              <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                {watchPairNotice.type === 'success' ? 'check_circle' : 'error'}
              </span>
              <span>{watchPairNotice.text}</span>
            </div>
          )}
        </div>

        {/* External Session ID Bridge (Server-Side Managed) */}
        <div className="m3-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="m3-section-header" style={{ marginBottom: 0 }}>
            <div>
              <h3 className="m3-section-title">
                <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)', fontSize: 20 }}>
                  cell_tower
                </span>
                {t('hr.wearable.bridgeTitle')}
              </h3>
              <p className="m3-section-subtitle">
                {t('hr.wearable.bridgeSubtitle')}
              </p>
            </div>
            <span
              className="m3-status-pill"
              style={{
                background: sessionBridgeActive
                  ? 'rgba(102, 187, 106, 0.15)'
                  : 'var(--md-sys-color-surface-container)',
                color: sessionBridgeActive
                  ? '#66BB6A'
                  : 'var(--md-sys-color-outline)',
              }}
            >
              <span
                className="m3-status-dot"
                style={{
                  background: sessionBridgeActive ? '#66BB6A' : 'var(--md-sys-color-outline)',
                }}
              />
              {sessionBridgeActive ? sessionBridgeStatus : t('hr.wearable.disconnectedStatus')}
            </span>
          </div>

          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, gap: 8, flexWrap: 'wrap' }}>
              <label className="m3-field-label" style={{ marginBottom: 0 }}>
                {t('hr.wearable.sessionIdLabel')}
              </label>
              <span style={{ fontSize: 11.5, color: 'var(--md-sys-color-outline)', fontWeight: 600 }}>
                {t('hr.wearable.backendBridge')}
              </span>
            </div>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              <input
                type="text"
                value={sessionBridgeId}
                onChange={(e) => setSessionBridgeId(e.target.value)}
                placeholder={t('hr.wearable.sessionIdPlaceholder')}
                className="m3-input"
                style={{ flex: 1, minWidth: 160, fontWeight: 600 }}
              />
              {!sessionBridgeActive ? (
                <button
                  type="button"
                  className="m3-btn-filled"
                  onClick={() => void handleStartSessionBridge()}
                  disabled={!sessionBridgeId.trim()}
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                    bolt
                  </span>
                  {t('hr.wearable.connect')}
                </button>
              ) : (
                <button
                  type="button"
                  className="m3-btn-outlined"
                  onClick={() => void handleStopSessionBridge()}
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                    link_off
                  </span>
                  {t('hr.wearable.disconnect')}
                </button>
              )}
            </div>
          </div>

          {sessionBridgeNotice && (
            <div className={`m3-banner ${sessionBridgeNotice.type === 'error' ? 'm3-banner-error' : 'm3-banner-info'}`}>
              <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                {sessionBridgeNotice.type === 'error' ? 'error' : 'info'}
              </span>
              <span>{sessionBridgeNotice.text}</span>
            </div>
          )}
        </div>
      </div>

      {/* Collapsible Manual Stream Configuration */}
      <div className="m3-card">
        <button
          type="button"
          className="m3-disclosure-btn"
          onClick={() => setManualOpen((o) => !o)}
          aria-expanded={manualOpen}
        >
          <div>
            <div className="m3-section-title">
              <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)', fontSize: 20 }}>
                settings_ethernet
              </span>
              {t('hr.wearable.manualTitle')}
            </div>
            <p className="m3-section-subtitle">
              {t('hr.wearable.manualSubtitle')}
            </p>
          </div>
          <span
            className="material-symbols-rounded"
            style={{
              color: 'var(--md-sys-color-on-surface-variant)',
              transition: 'transform 0.18s ease',
              transform: manualOpen ? 'rotate(180deg)' : 'rotate(0deg)',
            }}
          >
            expand_more
          </span>
        </button>

        {manualOpen && (
          <div style={{ marginTop: 16, paddingTop: 16, borderTop: '1px solid var(--md-sys-color-outline-variant)', display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div className="two-col-grid">
              <div>
                <label className="m3-field-label">{t('hr.wearable.wsUrlLabel')}</label>
                <input
                  type="text"
                  value={wsUrl}
                  onChange={(e) => setWsUrl(e.target.value)}
                  placeholder="wss://<host>/api/v2/data/real_time"
                  className="m3-input"
                />
              </div>
              <div>
                <label className="m3-field-label">{t('hr.wearable.tokenLabel')}</label>
                <input
                  type="password"
                  value={apiToken}
                  onChange={(e) => setApiToken(e.target.value)}
                  placeholder={t('hr.wearable.tokenPlaceholder')}
                  className="m3-input"
                />
              </div>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: 12, color: 'var(--md-sys-color-outline)' }}>
                {t('hr.wearable.tokenHint')}
              </span>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="m3-btn-outlined" onClick={handleResetDefaultWs}>
                  {t('hr.wearable.resetDefault')}
                </button>
                <button type="button" className="m3-btn-tonal" onClick={handleSaveManualStream}>
                  <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                    save
                  </span>
                  {t('hr.wearable.saveStream')}
                </button>
              </div>
            </div>

            {manualSavedNotice && (
              <div className="m3-banner m3-banner-success">
                <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                  check_circle
                </span>
                <span>{manualSavedNotice}</span>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
