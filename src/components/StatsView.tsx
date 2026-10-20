import React, { useMemo } from 'react';
import { differenceInCalendarDays, getISODay, parseISO } from 'date-fns';
import { DayEntry, MoodPalette } from '../types/models';
import { getMoodColorHex, MOOD_LABELS } from '../theme/palettes';
import { MoodIcon } from './MoodIcon';

interface StatsViewProps {
  entries: DayEntry[];
  palette: MoodPalette;
}

export const StatsView: React.FC<StatsViewProps> = ({ entries, palette }) => {
  const activeEntries = useMemo(
    () =>
      entries
        .filter((e) => !e.is_deleted)
        .sort((a, b) => a.date.localeCompare(b.date)),
    [entries],
  );

  // Streaks & Overview
  const stats = useMemo(() => {
    if (activeEntries.length === 0) {
      return {
        currentStreak: 0,
        bestStreak: 0,
        avgMood: 0,
        totalLogs: 0,
        distribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } as Record<number, number>,
      };
    }

    let bestStreak = 1;
    let runningStreak = 1;
    for (let i = 1; i < activeEntries.length; i++) {
      const prev = parseISO(activeEntries[i - 1].date);
      const curr = parseISO(activeEntries[i].date);
      const diff = differenceInCalendarDays(curr, prev);
      if (diff === 1) {
        runningStreak++;
        if (runningStreak > bestStreak) bestStreak = runningStreak;
      } else if (diff > 1) {
        runningStreak = 1;
      }
    }

    const lastEntryDate = parseISO(activeEntries[activeEntries.length - 1].date);
    const diffFromToday = differenceInCalendarDays(new Date(), lastEntryDate);
    const currentStreak = diffFromToday <= 1 ? runningStreak : 0;

    const distribution: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    let sum = 0;
    for (const e of activeEntries) {
      distribution[e.score] = (distribution[e.score] || 0) + 1;
      sum += e.score;
    }

    return {
      currentStreak,
      bestStreak,
      avgMood: sum / activeEntries.length,
      totalLogs: activeEntries.length,
      distribution,
    };
  }, [activeEntries]);

  // Weekday averages (1 = Mon .. 7 = Sun)
  const weekdayAverages = useMemo(() => {
    const totals: Record<number, { sum: number; count: number }> = {
      1: { sum: 0, count: 0 },
      2: { sum: 0, count: 0 },
      3: { sum: 0, count: 0 },
      4: { sum: 0, count: 0 },
      5: { sum: 0, count: 0 },
      6: { sum: 0, count: 0 },
      7: { sum: 0, count: 0 },
    };
    for (const e of activeEntries) {
      try {
        const dow = getISODay(parseISO(e.date));
        totals[dow].sum += e.score;
        totals[dow].count += 1;
      } catch {
        // ignore invalid date
      }
    }
    const labels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    return labels.map((label, idx) => {
      const item = totals[idx + 1];
      const avg = item.count > 0 ? item.sum / item.count : 0;
      return { label, avg, count: item.count };
    });
  }, [activeEntries]);

  // Tag Mood Impact (delta from baseline average)
  const tagImpacts = useMemo(() => {
    if (activeEntries.length === 0) return [];
    const baseline = stats.avgMood;
    const map = new Map<string, { sum: number; count: number }>();

    for (const e of activeEntries) {
      const uniqueTags = new Set([...e.tags, ...e.emotions]);
      for (const t of uniqueTags) {
        const cur = map.get(t) || { sum: 0, count: 0 };
        cur.sum += e.score;
        cur.count += 1;
        map.set(t, cur);
      }
    }

    return Array.from(map.entries())
      .map(([tag, { sum, count }]) => {
        const avg = sum / count;
        return {
          tag,
          avg,
          delta: avg - baseline,
          count,
        };
      })
      .sort((a, b) => b.delta - a.delta);
  }, [activeEntries, stats.avgMood]);

  // Recent 30 entries for trend curve
  const trendEntries = useMemo(
    () => activeEntries.slice(-30),
    [activeEntries],
  );

  const renderTrendChart = () => {
    if (trendEntries.length < 2) {
      return (
        <div
          style={{
            padding: 28,
            textAlign: 'center',
            color: 'var(--md-sys-color-on-surface-variant)',
            fontSize: 13,
          }}
        >
          Log at least 2 days to unlock the Mood Trend Curve.
        </div>
      );
    }

    const width = 680;
    const height = 180;
    const padX = 28;
    const padY = 22;
    const usableW = width - padX * 2;
    const usableH = height - padY * 2;

    const pts = trendEntries.map((e, i) => {
      const x = padX + (i / (trendEntries.length - 1)) * usableW;
      const y = padY + ((5 - e.score) / 4) * usableH;
      return { x, y, entry: e };
    });

    let linePath = `M ${pts[0].x} ${pts[0].y}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i];
      const p1 = pts[i + 1];
      const cx = (p0.x + p1.x) / 2;
      linePath += ` C ${cx} ${p0.y}, ${cx} ${p1.y}, ${p1.x} ${p1.y}`;
    }
    const areaPath = `${linePath} L ${pts[pts.length - 1].x} ${height - padY} L ${pts[0].x} ${height - padY} Z`;

    return (
      <svg
        viewBox={`0 0 ${width} ${height}`}
        style={{ width: '100%', height: 190, overflow: 'visible' }}
      >
        <defs>
          <linearGradient id="moodTrendGrad" x1="0" y1="0" x2="0" y2="1">
            <stop
              offset="0%"
              stopColor="var(--md-sys-color-primary)"
              stopOpacity="0.34"
            />
            <stop
              offset="100%"
              stopColor="var(--md-sys-color-primary)"
              stopOpacity="0.0"
            />
          </linearGradient>
        </defs>

        {[1, 2, 3, 4, 5].map((s) => {
          const y = padY + ((5 - s) / 4) * usableH;
          return (
            <line
              key={s}
              x1={padX}
              y1={y}
              x2={width - padX}
              y2={y}
              stroke="var(--md-sys-color-outline-variant)"
              strokeDasharray="4 4"
              strokeWidth={1}
              opacity={0.45}
            />
          );
        })}

        <path d={areaPath} fill="url(#moodTrendGrad)" />
        <path
          d={linePath}
          fill="none"
          stroke="var(--md-sys-color-primary)"
          strokeWidth={3}
          strokeLinecap="round"
        />

        {pts.map((pt, idx) => (
          <g key={idx}>
            <circle
              cx={pt.x}
              cy={pt.y}
              r={5.5}
              fill={getMoodColorHex(palette, pt.entry.score)}
              stroke="var(--md-sys-color-surface)"
              strokeWidth={2}
            />
            <title>
              {pt.entry.date}: {MOOD_LABELS[pt.entry.score]} ({pt.entry.score}/5)
            </title>
          </g>
        ))}
      </svg>
    );
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div>
        <h1 style={{ fontSize: 26, fontWeight: 800, letterSpacing: '-0.02em' }}>
          Statistics & Insights
        </h1>
        <p
          style={{
            fontSize: 13,
            color: 'var(--md-sys-color-on-surface-variant)',
          }}
        >
          Streaks, mood trends, weekday patterns, and activity correlations
        </p>
      </div>

      {/* Top KPI Cards (Streaks & Averages) */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
          gap: 14,
        }}
      >
        <div className="m3-card" style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
          <div
            style={{
              width: 48,
              height: 48,
              borderRadius: 14,
              background: 'var(--md-sys-color-primary-container)',
              color: 'var(--md-sys-color-on-primary-container)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <span className="material-symbols-rounded filled">
              local_fire_department
            </span>
          </div>
          <div>
            <div
              style={{
                fontSize: 12,
                fontWeight: 600,
                color: 'var(--md-sys-color-on-surface-variant)',
              }}
            >
              Current Streak
            </div>
            <div style={{ fontSize: 24, fontWeight: 800 }}>
              {stats.currentStreak} <span style={{ fontSize: 13 }}>days</span>
            </div>
          </div>
        </div>

        <div className="m3-card" style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
          <div
            style={{
              width: 48,
              height: 48,
              borderRadius: 14,
              background: 'var(--md-sys-color-secondary-container)',
              color: 'var(--md-sys-color-on-secondary-container)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <span className="material-symbols-rounded filled">emoji_events</span>
          </div>
          <div>
            <div
              style={{
                fontSize: 12,
                fontWeight: 600,
                color: 'var(--md-sys-color-on-surface-variant)',
              }}
            >
              Best Streak
            </div>
            <div style={{ fontSize: 24, fontWeight: 800 }}>
              {stats.bestStreak} <span style={{ fontSize: 13 }}>days</span>
            </div>
          </div>
        </div>

        <div className="m3-card" style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
          <div
            style={{
              width: 48,
              height: 48,
              borderRadius: 14,
              background: 'var(--md-sys-color-tertiary-container)',
              color: 'var(--md-sys-color-on-tertiary-container)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <span className="material-symbols-rounded filled">analytics</span>
          </div>
          <div>
            <div
              style={{
                fontSize: 12,
                fontWeight: 600,
                color: 'var(--md-sys-color-on-surface-variant)',
              }}
            >
              Baseline Mood
            </div>
            <div style={{ fontSize: 24, fontWeight: 800 }}>
              {stats.totalLogs > 0 ? stats.avgMood.toFixed(2) : '—'}{' '}
              <span style={{ fontSize: 13 }}>/ 5</span>
            </div>
          </div>
        </div>
      </div>

      {/* Mood Trend Chart */}
      <div className="m3-card">
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: 12,
          }}
        >
          <div>
            <h3 style={{ fontSize: 16, fontWeight: 800 }}>Mood Trend Curve</h3>
            <p
              style={{
                fontSize: 12,
                color: 'var(--md-sys-color-on-surface-variant)',
              }}
            >
              Last {trendEntries.length} logged days
            </p>
          </div>
        </div>
        {renderTrendChart()}
      </div>

      {/* Two-Column Grid: Mood Breakdown + Weekday Analysis */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
          gap: 16,
        }}
      >
        {/* Mood Score Distribution */}
        <div
          className="m3-card"
          style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
        >
          <h3 style={{ fontSize: 16, fontWeight: 800 }}>Mood Distribution</h3>
          {[5, 4, 3, 2, 1].map((s) => {
            const count = stats.distribution[s] || 0;
            const pct =
              stats.totalLogs > 0 ? Math.round((count / stats.totalLogs) * 100) : 0;
            const colorHex = getMoodColorHex(palette, s);
            return (
              <div
                key={s}
                style={{ display: 'flex', alignItems: 'center', gap: 12 }}
              >
                <MoodIcon score={s} palette={palette} size={22} withBadge />
                <div style={{ flex: 1 }}>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 12.5,
                      fontWeight: 700,
                      marginBottom: 4,
                    }}
                  >
                    <span>{MOOD_LABELS[s]}</span>
                    <span>
                      {count} ({pct}%)
                    </span>
                  </div>
                  <div
                    style={{
                      height: 8,
                      borderRadius: 99,
                      background: 'var(--md-sys-color-surface-container-high)',
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        width: `${pct}%`,
                        height: '100%',
                        background: colorHex,
                        borderRadius: 99,
                      }}
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Weekday Analysis */}
        <div
          className="m3-card"
          style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
        >
          <div>
            <h3 style={{ fontSize: 16, fontWeight: 800 }}>Weekday Analysis</h3>
            <p
              style={{
                fontSize: 12,
                color: 'var(--md-sys-color-on-surface-variant)',
              }}
            >
              Average mood score by day of the week
            </p>
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(7, 1fr)',
              gap: 8,
              alignItems: 'end',
              height: 160,
              paddingTop: 16,
            }}
          >
            {weekdayAverages.map((w) => {
              const heightPct = w.avg > 0 ? (w.avg / 5) * 100 : 8;
              const roundedScore = Math.max(1, Math.min(5, Math.round(w.avg || 3)));
              const barColor =
                w.avg > 0
                  ? getMoodColorHex(palette, roundedScore)
                  : 'var(--md-sys-color-surface-container-high)';
              return (
                <div
                  key={w.label}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    height: '100%',
                    justifyContent: 'flex-end',
                    gap: 6,
                  }}
                >
                  <span style={{ fontSize: 11, fontWeight: 700 }}>
                    {w.avg > 0 ? w.avg.toFixed(1) : '—'}
                  </span>
                  <div
                    style={{
                      width: '100%',
                      maxWidth: 32,
                      height: `${heightPct}%`,
                      background: barColor,
                      borderRadius: '10px 10px 6px 6px',
                      transition: 'height 0.25s ease',
                    }}
                  />
                  <span
                    style={{
                      fontSize: 11,
                      fontWeight: 700,
                      color: 'var(--md-sys-color-on-surface-variant)',
                    }}
                  >
                    {w.label}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Tag Mood Impact Card */}
      <div
        className="m3-card"
        style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
      >
        <div>
          <h3 style={{ fontSize: 16, fontWeight: 800 }}>
            Tag & Emotion Mood Impact
          </h3>
          <p
            style={{
              fontSize: 12,
              color: 'var(--md-sys-color-on-surface-variant)',
            }}
          >
            How activities and feelings correlate with your baseline mood (
            {stats.avgMood.toFixed(2)})
          </p>
        </div>

        {tagImpacts.length === 0 ? (
          <div
            style={{
              fontSize: 13,
              color: 'var(--md-sys-color-on-surface-variant)',
            }}
          >
            Add tags or emotions to your daily entries to see correlation
            insights.
          </div>
        ) : (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
              gap: 10,
            }}
          >
            {tagImpacts.map((item) => {
              const positive = item.delta >= 0;
              return (
                <div
                  key={item.tag}
                  style={{
                    padding: '10px 14px',
                    borderRadius: 14,
                    background: 'var(--md-sys-color-surface-container-high)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                  }}
                >
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 700 }}>
                      {item.tag}
                    </div>
                    <div
                      style={{
                        fontSize: 11,
                        color: 'var(--md-sys-color-on-surface-variant)',
                      }}
                    >
                      {item.count} day{item.count > 1 ? 's' : ''} • avg{' '}
                      {item.avg.toFixed(1)}
                    </div>
                  </div>
                  <span
                    style={{
                      fontSize: 13,
                      fontWeight: 800,
                      padding: '4px 10px',
                      borderRadius: 99,
                      background: positive
                        ? 'rgba(45, 212, 191, 0.16)'
                        : 'rgba(255, 180, 171, 0.16)',
                      color: positive ? '#2dd4bf' : 'var(--md-sys-color-error)',
                    }}
                  >
                    {positive ? `+${item.delta.toFixed(2)}` : item.delta.toFixed(2)}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
