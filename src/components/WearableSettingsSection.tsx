import React, { useCallback, useEffect, useRef, useState } from 'react';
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
  // Wear OS 6-digit pairing
  const [watchPairCode, setWatchPairCode] = useState<string>('');
  const [watchPairNotice, setWatchPairNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [isApprovingWatch, setIsApprovingWatch] = useState<boolean>(false);

  // External Session ID Bridge (Downstream)
  const [sessionBridgeId, setSessionBridgeId] = useState<string>(
    () => localStorage.getItem('hp_session_bridge_id') || '',
  );
  const [sessionBridgeMode, setSessionBridgeMode] = useState<'server' | 'browser'>('server');
  const [sessionBridgeActive, setSessionBridgeActive] = useState<boolean>(false);
  const [sessionBridgeStatus, setSessionBridgeStatus] = useState<string>('disconnected');
  const [sessionBridgeNotice, setSessionBridgeNotice] = useState<{ type: 'info' | 'error'; text: string } | null>(null);
  const browserBridgeWsRef = useRef<WebSocket | null>(null);
  const browserBridgeTimerRef = useRef<number | null>(null);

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

  const resolveAuthHeader = useCallback((): Record<string, string> => {
    const token = apiToken.trim() || AuthService.getAccessToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  }, [apiToken]);

  const stopBrowserDirectBridge = useCallback(() => {
    if (browserBridgeTimerRef.current !== null) {
      window.clearInterval(browserBridgeTimerRef.current);
      browserBridgeTimerRef.current = null;
    }
    if (browserBridgeWsRef.current) {
      try {
        browserBridgeWsRef.current.close();
      } catch {
        // Ignore close error
      }
      browserBridgeWsRef.current = null;
    }
  }, []);

  useEffect(() => {
    const checkBridgeStatus = async () => {
      try {
        const baseUrl = AuthService.getBackendUrl();
        const res = await fetch(`${baseUrl}/data/session_bridge/status`, {
          headers: resolveAuthHeader(),
        });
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

    return () => {
      stopBrowserDirectBridge();
    };
  }, [resolveAuthHeader, stopBrowserDirectBridge]);

  const handleApproveWatchCode = async () => {
    const clean = watchPairCode.trim();
    if (clean.length !== 6) {
      setWatchPairNotice({ type: 'error', text: 'Enter the 6-digit pairing code shown on your watch.' });
      return;
    }
    setIsApprovingWatch(true);
    setWatchPairNotice(null);
    try {
      const baseUrl = AuthService.getBackendUrl();
      const res = await fetch(`${baseUrl}/watch/pair/approve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...resolveAuthHeader(),
        },
        body: JSON.stringify({ code: clean, device_name: 'Wear OS Smartwatch' }),
      });
      if (res.ok) {
        setWatchPairCode('');
        setWatchPairNotice({
          type: 'success',
          text: 'Watch paired. A scoped telemetry token has been sent to your Wear OS watch.',
        });
      } else {
        setWatchPairNotice({
          type: 'error',
          text: `Pairing failed (HTTP ${res.status}). Check the code or sign in again.`,
        });
      }
    } catch (err) {
      setWatchPairNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to approve watch code.',
      });
    } finally {
      setIsApprovingWatch(false);
    }
  };

  const ingestReadingToServer = useCallback(
    async (bpmVal: number) => {
      try {
        const baseUrl = AuthService.getBackendUrl();
        await fetch(`${baseUrl}/data`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...resolveAuthHeader(),
          },
          body: JSON.stringify({
            measured_at: Date.now(),
            data: { heart_rate: bpmVal },
          }),
        });
      } catch {
        // Non-fatal if unreachable
      }
    },
    [resolveAuthHeader],
  );

  const handleStartSessionBridge = async () => {
    const cleanId = extractCleanSessionId(sessionBridgeId);
    if (!cleanId) {
      setSessionBridgeNotice({ type: 'error', text: 'Enter a valid Session ID or share link.' });
      return;
    }
    setSessionBridgeId(cleanId);
    localStorage.setItem('hp_session_bridge_id', cleanId);
    stopBrowserDirectBridge();

    if (sessionBridgeMode === 'server') {
      try {
        setSessionBridgeNotice({ type: 'info', text: 'Starting server session bridge...' });
        const baseUrl = AuthService.getBackendUrl();
        const res = await fetch(`${baseUrl}/data/session_bridge/start`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...resolveAuthHeader(),
          },
          body: JSON.stringify({ session_id: cleanId }),
        });
        if (res.ok) {
          const data = (await res.json()) as { status: string; session_id: string };
          setSessionBridgeActive(true);
          setSessionBridgeStatus(data.status || 'connected');
          setSessionBridgeNotice({
            type: 'info',
            text: `Server bridge active for session "${data.session_id}". Streaming to Live Monitor & OBS overlays.`,
          });
        } else {
          setSessionBridgeNotice({
            type: 'error',
            text: `Failed to start server bridge (HTTP ${res.status}).`,
          });
        }
      } catch (err) {
        setSessionBridgeNotice({
          type: 'error',
          text: err instanceof Error ? err.message : 'Failed to start server bridge.',
        });
      }
      return;
    }

    // Browser Direct Mode (Phoenix Channel WebSocket)
    try {
      const relayHost = ['app', 'hyperate', 'io'].join('.');
      const defaultKey = 'bnQ1FoJmfiRprrSUJzrFxt8x8BbllHyqIwq4LsRjW7aCrLuLot6QyCQM9NZRkd9z';
      const targetUrl = `wss://${relayHost}/ws/${encodeURIComponent(cleanId)}?token=${encodeURIComponent(defaultKey)}`;

      setSessionBridgeStatus('connecting');
      setSessionBridgeNotice({
        type: 'info',
        text: `Connecting browser directly to session "${cleanId}"...`,
      });
      const bws = new WebSocket(targetUrl);
      browserBridgeWsRef.current = bws;

      bws.onopen = () => {
        setSessionBridgeActive(true);
        setSessionBridgeStatus('connected');
        setSessionBridgeNotice({
          type: 'info',
          text: `Browser direct bridge active for session "${cleanId}". Keep this tab open or use Server Bridge for 24/7 ingestion.`,
        });
        bws.send(
          JSON.stringify({
            topic: `hr:${cleanId}`,
            event: 'phx_join',
            payload: {},
            ref: 0,
          }),
        );
        browserBridgeTimerRef.current = window.setInterval(() => {
          if (bws.readyState === WebSocket.OPEN) {
            bws.send(
              JSON.stringify({
                topic: 'phoenix',
                event: 'heartbeat',
                payload: {},
                ref: 0,
              }),
            );
            bws.send(
              JSON.stringify({
                event: 'ping',
                payload: { timestamp: Date.now() },
              }),
            );
          }
        }, 10000);
      };

      bws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          const rawHr =
            msg?.event === 'hr_update'
              ? (msg?.payload?.hr ?? msg?.payload?.heartRate)
              : (msg?.payload?.hr ?? msg?.heartRate ?? msg?.hr);
          const bpm = typeof rawHr === 'number' ? Math.round(rawHr) : parseInt(String(rawHr), 10);
          if (!Number.isNaN(bpm) && bpm > 0 && bpm <= 300) {
            void ingestReadingToServer(bpm);
          }
        } catch {
          // Ignore non-JSON frames
        }
      };

      bws.onerror = () => {
        setSessionBridgeStatus('error');
        setSessionBridgeNotice({
          type: 'error',
          text: 'Browser WebSocket error — try Server Bridge mode instead.',
        });
      };

      bws.onclose = () => {
        stopBrowserDirectBridge();
        setSessionBridgeActive(false);
        setSessionBridgeStatus('disconnected');
      };
    } catch (err) {
      setSessionBridgeNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to connect session.',
      });
    }
  };

  const handleStopSessionBridge = async () => {
    stopBrowserDirectBridge();
    try {
      const baseUrl = AuthService.getBackendUrl();
      await fetch(`${baseUrl}/data/session_bridge/stop`, {
        method: 'POST',
        headers: resolveAuthHeader(),
      });
    } catch {
      // Ignore network error on stop
    }
    setSessionBridgeActive(false);
    setSessionBridgeStatus('disconnected');
    setSessionBridgeNotice({ type: 'info', text: 'Session bridge disconnected.' });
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
    setManualSavedNotice('Stream configuration saved for this session.');
    setTimeout(() => setManualSavedNotice(null), 3500);
  };

  const handleResetDefaultWs = () => {
    const def = getDefaultWsUrl();
    setWsUrl(def);
    localStorage.setItem('hp_hr_ws_url', def);
    window.dispatchEvent(new Event('pawsitive:hr-config-changed'));
    setManualSavedNotice('Reset WebSocket URL to default.');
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
                Pair Wear OS Watch
              </h3>
              <p className="m3-section-subtitle">
                Open Pawsitive WatchApp on your watch, tap the link button to get a 6-digit code, and approve it below.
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
              {isApprovingWatch ? 'Approving...' : 'Approve Watch'}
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

        {/* External Session ID Bridge */}
        <div className="m3-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="m3-section-header" style={{ marginBottom: 0 }}>
            <div>
              <h3 className="m3-section-title">
                <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)', fontSize: 20 }}>
                  cell_tower
                </span>
                External Session ID Bridge
              </h3>
              <p className="m3-section-subtitle">
                Pull live heart rate from a downstream session ID (3–8 characters or full share link).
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
              {sessionBridgeActive ? sessionBridgeStatus : 'Disconnected'}
            </span>
          </div>

          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, gap: 8, flexWrap: 'wrap' }}>
              <label className="m3-field-label" style={{ marginBottom: 0 }}>
                Session ID or Share URL
              </label>
              <div className="segmented-group">
                <button
                  type="button"
                  className={`segmented-btn ${sessionBridgeMode === 'server' ? 'active' : ''}`}
                  style={{ padding: '4px 10px', fontSize: 11.5 }}
                  onClick={() => setSessionBridgeMode('server')}
                  title="Backend maintains a persistent connection 24/7"
                >
                  Server Bridge
                </button>
                <button
                  type="button"
                  className={`segmented-btn ${sessionBridgeMode === 'browser' ? 'active' : ''}`}
                  style={{ padding: '4px 10px', fontSize: 11.5 }}
                  onClick={() => setSessionBridgeMode('browser')}
                  title="Browser connects directly via WebSocket"
                >
                  Browser Direct
                </button>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              <input
                type="text"
                value={sessionBridgeId}
                onChange={(e) => setSessionBridgeId(e.target.value)}
                placeholder="e.g. 1234, AB12CD, or share link"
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
                  Connect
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
                  Disconnect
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
              Manual Stream Configuration
            </div>
            <p className="m3-section-subtitle">
              Override the WebSocket stream endpoint or supply a custom scoped telemetry token for this browser session.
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
                <label className="m3-field-label">WebSocket Stream URL (v1 or v2)</label>
                <input
                  type="text"
                  value={wsUrl}
                  onChange={(e) => setWsUrl(e.target.value)}
                  placeholder="wss://<host>/api/v2/data/real_time"
                  className="m3-input"
                />
              </div>
              <div>
                <label className="m3-field-label">Client API Token Override (optional)</label>
                <input
                  type="password"
                  value={apiToken}
                  onChange={(e) => setApiToken(e.target.value)}
                  placeholder="Leave blank to use signed-in session"
                  className="m3-input"
                />
              </div>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: 12, color: 'var(--md-sys-color-outline)' }}>
                Token overrides are kept in session storage only. Generate long-lived tokens under Security &amp; API.
              </span>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="m3-btn-outlined" onClick={handleResetDefaultWs}>
                  Reset Default
                </button>
                <button type="button" className="m3-btn-tonal" onClick={handleSaveManualStream}>
                  <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                    save
                  </span>
                  Save Stream Config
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
