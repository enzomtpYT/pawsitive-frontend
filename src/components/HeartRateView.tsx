import React, { useState, useEffect, useRef } from 'react';
import { AuthService } from '../services/authService';

interface HeartRateSample {
  measured_at: number;
  data: {
    heart_rate: number;
  };
}

export const HeartRateView: React.FC = () => {
  const [wsUrl, setWsUrl] = useState<string>(() => {
    const saved = localStorage.getItem('hp_hr_ws_url');
    if (saved) return saved;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}/api/v1/data/real_time`;
  });
  const [apiToken, setApiToken] = useState<string>(
    () =>
      sessionStorage.getItem('hp_hr_token') ||
      localStorage.getItem('hp_hr_token') ||
      AuthService.getAccessToken() ||
      ''
  );
  const [connected, setConnected] = useState(false);
  const [samples, setSamples] = useState<HeartRateSample[]>([]);
  const [statusMessage, setStatusMessage] = useState<string>(
    'Disconnected — Connect a live WebSocket or poll HTTP endpoint'
  );
  const wsRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    return () => {
      if (wsRef.current) {
        wsRef.current.close();
      }
    };
  }, []);

  const connectWebSocket = () => {
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }

    if (!wsUrl.trim()) {
      setStatusMessage('Please enter a WebSocket URL first.');
      return;
    }

    try {
      localStorage.setItem('hp_hr_ws_url', wsUrl);
      sessionStorage.setItem('hp_hr_token', apiToken);
      localStorage.removeItem('hp_hr_token');

      const urlWithToken =
        apiToken && !wsUrl.includes('access_token=')
          ? `${wsUrl}${wsUrl.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(apiToken)}`
          : wsUrl;

      setStatusMessage('Connecting to WebSocket...');
      const ws = new WebSocket(urlWithToken);
      wsRef.current = ws;

      ws.onopen = () => {
        setConnected(true);
        setStatusMessage('Connected to live heart-rate stream');
      };

      ws.onmessage = (event) => {
        try {
          let hr: number | null = null;
          let ts = Date.now();
          if (typeof event.data === 'string' && /^\d+$/.test(event.data.trim())) {
            hr = parseInt(event.data.trim(), 10);
          } else {
            const payload = JSON.parse(event.data);
            hr = payload?.data?.heart_rate ?? payload?.heart_rate;
            ts = payload?.measured_at ?? Date.now();
          }

          if (typeof hr === 'number' && hr > 0) {
            setSamples((prev) => [
              ...prev.slice(-59),
              { measured_at: ts, data: { heart_rate: hr } },
            ]);
          }
        } catch {
          // Ignore malformed non-JSON ping frames
        }
      };

      ws.onerror = () => {
        setStatusMessage('WebSocket error — check endpoint & token');
      };

      ws.onclose = () => {
        setConnected(false);
        setStatusMessage('WebSocket disconnected');
      };
    } catch (err) {
      setStatusMessage(
        err instanceof Error ? err.message : 'Failed to connect WebSocket'
      );
    }
  };

  const disconnectWebSocket = () => {
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    setConnected(false);
    setStatusMessage('Disconnected');
  };

  const pollLatestHeartRate = async () => {
    try {
      setStatusMessage('Polling latest heart rate...');
      const baseUrl = AuthService.getBackendUrl();
      const token = apiToken.trim() || AuthService.getAccessToken();
      const res = await fetch(`${baseUrl}/data/heart_rate/latest`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (res.status === 412) {
        setStatusMessage('No heart rate data recorded on server yet (HTTP 412).');
        return;
      }
      if (!res.ok) {
        setStatusMessage(`HTTP Error: ${res.status} ${res.statusText}`);
        return;
      }
      const data = (await res.json()) as HeartRateSample;
      setSamples((prev) => [
        ...prev.slice(-59),
        { measured_at: data.measured_at, data: { heart_rate: data.data.heart_rate } },
      ]);
      setStatusMessage(`Fetched latest reading: ${data.data.heart_rate} BPM`);
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Failed to fetch latest heart rate');
    }
  };

  const postTestSample = async () => {
    try {
      const bpm = 70 + Math.floor(Math.random() * 30);
      const baseUrl = AuthService.getBackendUrl();
      const token = apiToken.trim() || AuthService.getAccessToken();
      const res = await fetch(`${baseUrl}/data`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          measured_at: Date.now(),
          data: { heart_rate: bpm },
        }),
      });
      if (res.ok) {
        setStatusMessage(`Ingested sample: ${bpm} BPM via POST /api/v1/data`);
      } else {
        setStatusMessage(`Failed to ingest sample: ${res.status}`);
      }
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Error posting sample');
    }
  };

  const currentBpm =
    samples.length > 0 ? samples[samples.length - 1].data.heart_rate : null;
  const minBpm =
    samples.length > 0
      ? Math.min(...samples.map((s) => s.data.heart_rate))
      : null;
  const maxBpm =
    samples.length > 0
      ? Math.max(...samples.map((s) => s.data.heart_rate))
      : null;
  const avgBpm =
    samples.length > 0
      ? Math.round(
          samples.reduce((a, b) => a + b.data.heart_rate, 0) / samples.length
        )
      : null;

  const getZoneInfo = (bpm: number | null) => {
    if (bpm === null) return { label: 'Idle (No Signal)', color: '#90909A' };
    if (bpm < 95) return { label: 'Resting / Normal', color: '#43A047' };
    if (bpm < 120) return { label: 'Warm Up / Light', color: '#8BC34A' };
    if (bpm < 145) return { label: 'Cardio / Aerobic', color: '#FFA726' };
    return { label: 'Peak / High Intensity', color: '#E53935' };
  };

  const zone = getZoneInfo(currentBpm);

  // Build SVG waveform points
  const chartWidth = 600;
  const chartHeight = 160;
  const points = samples
    .map((s, idx) => {
      const x =
        samples.length <= 1
          ? chartWidth / 2
          : (idx / (samples.length - 1)) * chartWidth;
      const clamped = Math.min(180, Math.max(50, s.data.heart_rate));
      const y = chartHeight - ((clamped - 50) / 130) * (chartHeight - 28) - 14;
      return `${x},${y}`;
    })
    .join(' ');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Header Card */}
      <div
        className="m3-card"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
        }}
      >
        <div>
          <h2 style={{ margin: 0, fontSize: 20, fontWeight: 700 }}>
            Heart Rate Telemetry
          </h2>
          <p
            style={{
              margin: '4px 0 0 0',
              fontSize: 13,
              color: 'var(--md-sys-color-on-surface-variant)',
            }}
          >
            Real-time WebSocket &amp; HTTP telemetry stream
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {!connected ? (
            <button
              type="button"
              className="m3-btn-filled"
              onClick={connectWebSocket}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                sensors
              </span>
              Connect Live WS
            </button>
          ) : (
            <button
              type="button"
              className="m3-btn-outlined"
              onClick={disconnectWebSocket}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                link_off
              </span>
              Disconnect
            </button>
          )}
          <button
            type="button"
            className="m3-btn-tonal"
            onClick={pollLatestHeartRate}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
              sync
            </span>
            Poll Latest
          </button>
          <button
            type="button"
            className="m3-btn-tonal"
            onClick={postTestSample}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
              favorite
            </span>
            Simulate Pulse
          </button>
          {samples.length > 0 && (
            <button
              type="button"
              className="m3-btn-tonal"
              onClick={() => setSamples([])}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                restart_alt
              </span>
              Clear History
            </button>
          )}
        </div>
      </div>

      {/* Live BPM Hero & Chart Grid */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
          gap: 16,
        }}
      >
        {/* Current BPM Card */}
        <div
          className="m3-card"
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 28,
            position: 'relative',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 12,
            }}
          >
            <span
              className="material-symbols-rounded"
              style={{
                fontSize: 44,
                color: zone.color,
              }}
            >
              favorite
            </span>
            <div>
              <div style={{ fontSize: 48, fontWeight: 800, lineHeight: 1 }}>
                {currentBpm !== null ? currentBpm : '--'}
              </div>
              <div
                style={{
                  fontSize: 12,
                  color: 'var(--md-sys-color-on-surface-variant)',
                  fontWeight: 600,
                  marginTop: 2,
                }}
              >
                BPM
              </div>
            </div>
          </div>

          <div
            style={{
              marginTop: 14,
              padding: '5px 14px',
              borderRadius: 999,
              background: `${zone.color}22`,
              color: zone.color,
              fontSize: 13,
              fontWeight: 700,
            }}
          >
            {zone.label}
          </div>

          <div
            style={{
              marginTop: 12,
              fontSize: 12,
              color: 'var(--md-sys-color-outline)',
              textAlign: 'center',
            }}
          >
            {statusMessage}
          </div>

          {/* Mini Stats Row */}
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-around',
              width: '100%',
              marginTop: 20,
              paddingTop: 14,
              borderTop: '1px solid rgba(255,255,255,0.06)',
            }}
          >
            <div style={{ textAlign: 'center' }}>
              <div style={{ fontSize: 11, color: 'var(--md-sys-color-outline)' }}>
                MIN
              </div>
              <div style={{ fontSize: 17, fontWeight: 700 }}>
                {minBpm ?? '--'}
              </div>
            </div>
            <div style={{ textAlign: 'center' }}>
              <div style={{ fontSize: 11, color: 'var(--md-sys-color-outline)' }}>
                AVG
              </div>
              <div style={{ fontSize: 17, fontWeight: 700 }}>
                {avgBpm ?? '--'}
              </div>
            </div>
            <div style={{ textAlign: 'center' }}>
              <div style={{ fontSize: 11, color: 'var(--md-sys-color-outline)' }}>
                MAX
              </div>
              <div style={{ fontSize: 17, fontWeight: 700 }}>
                {maxBpm ?? '--'}
              </div>
            </div>
          </div>
        </div>

        {/* Live Waveform Card */}
        <div
          className="m3-card"
          style={{
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: 10,
            }}
          >
            <span style={{ fontWeight: 700, fontSize: 15 }}>
              Real-Time Telemetry Stream
            </span>
            <span
              style={{
                fontSize: 12,
                color: connected
                  ? '#66BB6A'
                  : 'var(--md-sys-color-outline)',
              }}
            >
              {connected ? '● LIVE' : '○ OFFLINE'}
            </span>
          </div>

          {samples.length < 2 ? (
            <div
              style={{
                height: 160,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'var(--md-sys-color-outline)',
                fontSize: 13,
                background: 'rgba(0,0,0,0.18)',
                borderRadius: 12,
              }}
            >
              Waiting for wearable heart rate telemetry...
            </div>
          ) : (
            <svg
              viewBox={`0 0 ${chartWidth} ${chartHeight}`}
              style={{
                width: '100%',
                height: 160,
                background: 'rgba(0,0,0,0.18)',
                borderRadius: 12,
              }}
            >
              <defs>
                <linearGradient id="hrGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={zone.color} stopOpacity="0.45" />
                  <stop offset="100%" stopColor={zone.color} stopOpacity="0.0" />
                </linearGradient>
              </defs>
              <polygon
                points={`0,${chartHeight} ${points} ${chartWidth},${chartHeight}`}
                fill="url(#hrGrad)"
              />
              <polyline
                fill="none"
                stroke={zone.color}
                strokeWidth="3"
                strokeLinecap="round"
                strokeLinejoin="round"
                points={points}
              />
            </svg>
          )}

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              fontSize: 11,
              color: 'var(--md-sys-color-outline)',
              marginTop: 8,
            }}
          >
            <span>60s window</span>
            <span>Now</span>
          </div>
        </div>
      </div>

      {/* Wearable Stream Endpoint Configuration */}
      <div className="m3-card">
        <h3 style={{ margin: '0 0 12px 0', fontSize: 16, fontWeight: 700 }}>
          Wearable Stream Configuration
        </h3>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
            gap: 12,
          }}
        >
          <div>
            <label
              style={{
                display: 'block',
                fontSize: 12,
                color: 'var(--md-sys-color-on-surface-variant)',
                marginBottom: 6,
              }}
            >
              WebSocket Stream URL
            </label>
            <input
              type="text"
              value={wsUrl}
              onChange={(e) => setWsUrl(e.target.value)}
              placeholder="wss://<stream-host>/api/v1/data/real_time"
              style={{
                width: '100%',
                padding: '10px 12px',
                borderRadius: 12,
                border: '1px solid var(--md-sys-color-outline-variant)',
                background: 'var(--md-sys-color-surface)',
                color: 'var(--md-sys-color-on-surface)',
                fontSize: 13,
                outline: 'none',
              }}
            />
          </div>
          <div>
            <label
              style={{
                display: 'block',
                fontSize: 12,
                color: 'var(--md-sys-color-on-surface-variant)',
                marginBottom: 6,
              }}
            >
              Bearer / Access Token (Optional)
            </label>
            <input
              type="password"
              value={apiToken}
              onChange={(e) => setApiToken(e.target.value)}
              placeholder="Wearable API or HealthPlatform token"
              style={{
                width: '100%',
                padding: '10px 12px',
                borderRadius: 12,
                border: '1px solid var(--md-sys-color-outline-variant)',
                background: 'var(--md-sys-color-surface)',
                color: 'var(--md-sys-color-on-surface)',
                fontSize: 13,
                outline: 'none',
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );
};
