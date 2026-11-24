import React, { useEffect, useMemo, useRef, useState } from 'react';
import { addMonths, format, getISODay, subMonths } from 'date-fns';
import { DayEntry, MoodPalette } from '../types/models';
import { getMoodColorHex, MOOD_LABELS } from '../theme/palettes';

interface CalendarViewProps {
  entries: DayEntry[];
  palette: MoodPalette;
  selectedDate: string;
  onSelectDate: (date: string) => void;
  onRefresh: () => void;
}

const WEEKDAYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export const CalendarView: React.FC<CalendarViewProps> = ({
  entries,
  palette,
  selectedDate,
  onSelectDate,
  onRefresh,
}) => {
  // Default to 'continuous' (YearGridWidget on phone) so it matches the phone screenshot
  const [viewMode, setViewMode] = useState<'continuous' | 'month' | 'pixels'>(
    'continuous',
  );
  const [currentMonth, setCurrentMonth] = useState<Date>(() => new Date());
  const currentMonthRef = useRef<HTMLDivElement | null>(null);

  const entriesByDate = useMemo(() => {
    const map = new Map<string, DayEntry>();
    for (const e of entries) {
      if (!e.is_deleted) {
        map.set(e.date, e);
      }
    }
    return map;
  }, [entries]);

  const now = useMemo(() => new Date(), []);
  const todayStr = useMemo(() => format(now, 'yyyy-MM-dd'), [now]);

  // Build continuous list of months (from earliest logged year - 1 up to current year + 1)
  const continuousMonths = useMemo(() => {
    let minYear = now.getFullYear() - 1;
    let maxYear = now.getFullYear();
    for (const key of entriesByDate.keys()) {
      const y = parseInt(key.split('-')[0], 10);
      if (!Number.isNaN(y)) {
        if (y < minYear) minYear = y;
        if (y > maxYear) maxYear = y;
      }
    }
    const list: { year: number; month: number }[] = [];
    for (let y = minYear; y <= maxYear; y++) {
      for (let m = 1; m <= 12; m++) {
        if (y === maxYear && m > now.getMonth() + 2) break;
        list.push({ year: y, month: m });
      }
    }
    return list;
  }, [entriesByDate, now]);

  useEffect(() => {
    if (viewMode === 'continuous' && currentMonthRef.current) {
      const scrollParent = currentMonthRef.current.closest('.app-main-scroll') as HTMLElement | null;
      if (scrollParent) {
        const parentRect = scrollParent.getBoundingClientRect();
        const elRect = currentMonthRef.current.getBoundingClientRect();
        const targetScrollTop =
          scrollParent.scrollTop +
          (elRect.top - parentRect.top) -
          (parentRect.height / 2 - elRect.height / 2);
        scrollParent.scrollTo({ top: Math.max(0, targetScrollTop), behavior: 'instant' });
      }
      window.scrollTo(0, 0);
    }
  }, [viewMode]);

  // Exact replica of Flutter's DayCellWidget (zero date-fns format() calls per cell)
  const renderDayCell = (year: number, month: number, dayNum: number, borderRadius = 12) => {
    const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;
    const entry = entriesByDate.get(dateStr);
    const hasLogged = Boolean(entry);
    const hasNotes = Boolean(entry?.notes && entry.notes.trim().length > 0);
    const scores =
      entry && entry.scores && entry.scores.length > 0
        ? entry.scores
        : entry
          ? [entry.score]
          : [];
    const isToday = dateStr === todayStr;
    const isSelected = dateStr === selectedDate;

    let backgroundStyle: string | undefined;
    let boxShadowStyle: string | undefined;

    if (scores.length > 1) {
      const gradColors = scores.map((s) => getMoodColorHex(palette, s));
      backgroundStyle = `linear-gradient(135deg, ${gradColors.join(', ')})`;
      boxShadowStyle = `0 2px 6px ${gradColors[0]}59`;
    } else if (scores.length === 1) {
      const color = getMoodColorHex(palette, scores[0]);
      backgroundStyle = color;
      boxShadowStyle = `0 2px 5px ${color}4D`;
    }

    const tooltip = `${dayNum} ${MONTH_NAMES[month - 1]} ${year}: ${
      hasLogged
        ? scores.map((s) => MOOD_LABELS[s] || s).join(' → ')
        : 'Not logged'
    }`;

    return (
      <div
        key={dateStr}
        title={tooltip}
        onClick={() => onSelectDate(dateStr)}
        className={`day-cell ${hasLogged ? 'logged' : ''} ${
          isToday ? 'today' : ''
        } ${isSelected ? 'selected' : ''}`}
        style={{
          borderRadius,
          background: backgroundStyle,
          boxShadow: boxShadowStyle,
        }}
      >
        <span className="day-cell-number">{dayNum}</span>
        {hasNotes && (
          <span className="material-symbols-rounded filled day-cell-note-badge">
            sticky_note_2
          </span>
        )}
      </div>
    );
  };

  // Exact replica of Flutter's _buildMonthSection in YearGridWidget
  const renderMonthSection = (year: number, month: number) => {
    const firstDay = new Date(year, month - 1, 1);
    const daysInMonth = new Date(year, month, 0).getDate();
    const leadingBlanks = getISODay(firstDay) - 1;
    const monthPrefix = `${year}-${String(month).padStart(2, '0')}-`;

    let loggedCount = 0;
    for (let d = 1; d <= daysInMonth; d++) {
      if (entriesByDate.has(`${monthPrefix}${String(d).padStart(2, '0')}`)) {
        loggedCount++;
      }
    }

    const isCurrentMonth =
      now.getFullYear() === year && now.getMonth() + 1 === month;

    return (
      <div
        key={`${year}-${month}`}
        ref={isCurrentMonth ? currentMonthRef : null}
        className="month-section"
      >
        {/* Month & Year Header + Monthly Logged Badge Pill */}
        <div className="month-header-row">
          <div>
            <div
              className="month-title"
              style={{
                color: isCurrentMonth
                  ? 'var(--md-sys-color-primary)'
                  : 'var(--md-sys-color-on-surface)',
              }}
            >
              {MONTH_NAMES[month - 1]}
            </div>
            <div className="month-year-subtitle">{year}</div>
          </div>

          <div
            className={`month-logged-pill ${
              isCurrentMonth ? 'current-month' : ''
            }`}
          >
            <span
              className="material-symbols-rounded"
              style={{ fontSize: 15 }}
            >
              {loggedCount === daysInMonth ? 'check_circle' : 'insights'}
            </span>
            <span>
              {loggedCount}/{daysInMonth} logged
            </span>
          </div>
        </div>

        {/* Weekdays Row (M T W T F S S) */}
        <div className="calendar-weekdays">
          {WEEKDAYS.map((w, i) => (
            <div key={i}>{w}</div>
          ))}
        </div>

        {/* 7-Column Day Grid */}
        <div className="calendar-grid">
          {Array.from({ length: leadingBlanks }).map((_, idx) => (
            <div key={`blank-${idx}`} />
          ))}
          {Array.from({ length: daysInMonth }, (_, i) =>
            renderDayCell(year, month, i + 1, 11),
          )}
        </div>
      </div>
    );
  };

  // Single Month Focus View (Matching Flutter's MonthCalendarWidget)
  const renderSingleMonthView = () => {
    const year = currentMonth.getFullYear();
    const month = currentMonth.getMonth() + 1;
    const firstDay = new Date(year, month - 1, 1);
    const daysInMonth = new Date(year, month, 0).getDate();
    const leadingBlanks = getISODay(firstDay) - 1;

    return (
      <div>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '8px 4px 20px',
          }}
        >
          <button
            type="button"
            className="m3-icon-btn-tonal"
            onClick={() => setCurrentMonth((d) => subMonths(d, 1))}
            title="Previous Month"
          >
            <span className="material-symbols-rounded">chevron_left</span>
          </button>

          <div style={{ textAlign: 'center' }}>
            <div style={{ fontSize: 26, fontWeight: 800, letterSpacing: -0.5 }}>
              {MONTH_NAMES[month - 1]}
            </div>
            <div
              style={{
                fontSize: 14,
                color: 'var(--md-sys-color-on-surface-variant)',
                fontWeight: 600,
              }}
            >
              {year}
            </div>
          </div>

          <button
            type="button"
            className="m3-icon-btn-tonal"
            onClick={() => setCurrentMonth((d) => addMonths(d, 1))}
            title="Next Month"
          >
            <span className="material-symbols-rounded">chevron_right</span>
          </button>
        </div>

        <div className="calendar-weekdays">
          {WEEKDAYS.map((w, i) => (
            <div key={i}>{w}</div>
          ))}
        </div>

        <div className="calendar-grid">
          {Array.from({ length: leadingBlanks }).map((_, idx) => (
            <div key={`blank-${idx}`} />
          ))}
          {Array.from({ length: daysInMonth }, (_, i) =>
            renderDayCell(year, month, i + 1, 12),
          )}
        </div>
      </div>
    );
  };

  // Compact Year in Pixels Matrix
  const renderYearPixelsView = () => {
    const year = currentMonth.getFullYear();
    const monthsShort = [
      'J',
      'F',
      'M',
      'A',
      'M',
      'J',
      'J',
      'A',
      'S',
      'O',
      'N',
      'D',
    ];

    return (
      <div className="m3-card" style={{ overflowX: 'auto' }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: 16,
          }}
        >
          <div>
            <h3 style={{ fontSize: 18, fontWeight: 800 }}>
              {year} — Year in Pixels
            </h3>
            <p
              style={{
                fontSize: 12,
                color: 'var(--md-sys-color-on-surface-variant)',
              }}
            >
              Compact 365-day emotion matrix
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="m3-icon-btn-tonal"
              onClick={() => setCurrentMonth((d) => subMonths(d, 12))}
              title="Previous Year"
            >
              <span className="material-symbols-rounded">chevron_left</span>
            </button>
            <button
              type="button"
              className="m3-icon-btn-tonal"
              onClick={() => setCurrentMonth((d) => addMonths(d, 12))}
              title="Next Year"
            >
              <span className="material-symbols-rounded">chevron_right</span>
            </button>
          </div>
        </div>

        <div className="year-pixels-matrix">
          <div />
          {monthsShort.map((m, idx) => (
            <div
              key={idx}
              style={{
                textAlign: 'center',
                fontSize: 11,
                fontWeight: 800,
                color: 'var(--md-sys-color-on-surface-variant)',
              }}
            >
              {m}
            </div>
          ))}

          {Array.from({ length: 31 }, (_, dayIdx) => {
            const dayNum = dayIdx + 1;
            return (
              <React.Fragment key={dayNum}>
                <div
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    color: 'var(--md-sys-color-on-surface-variant)',
                    textAlign: 'right',
                    paddingRight: 4,
                  }}
                >
                  {dayNum}
                </div>
                {monthsShort.map((_, mIdx) => {
                  const monthNum = mIdx + 1;
                  const testDate = new Date(year, mIdx, dayNum);
                  if (testDate.getMonth() !== mIdx) {
                    return <div key={mIdx} style={{ width: 22, height: 22 }} />;
                  }
                  const dateKey = `${year}-${String(monthNum).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;
                  const entry = entriesByDate.get(dateKey);
                  const scores =
                    entry && entry.scores && entry.scores.length > 1
                      ? entry.scores
                      : entry
                        ? [entry.score]
                        : [];
                  const bg =
                    scores.length > 1
                      ? `linear-gradient(135deg, ${scores
                          .map((s) => getMoodColorHex(palette, s))
                          .join(', ')})`
                      : scores.length === 1
                        ? getMoodColorHex(palette, scores[0])
                        : undefined;

                  return (
                    <div
                      key={mIdx}
                      className="year-pixel-cell"
                      onClick={() => onSelectDate(dateKey)}
                      title={`${dateKey}${
                        entry ? ` — ${MOOD_LABELS[entry.score]}` : ''
                      }`}
                      style={{
                        background: bg,
                        outline:
                          selectedDate === dateKey
                            ? '2px solid #ffffff'
                            : 'none',
                      }}
                    />
                  );
                })}
              </React.Fragment>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Phone-Identical Top AppBar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingBottom: 8,
        }}
      >
        <h1 style={{ fontSize: 24, fontWeight: 700 }}>
          {viewMode === 'month'
            ? 'Month View'
            : viewMode === 'pixels'
              ? 'Year in Pixels'
              : 'Pawsitive'}
        </h1>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            className="m3-icon-btn-tonal"
            onClick={() =>
              setViewMode((prev) =>
                prev === 'continuous'
                  ? 'month'
                  : prev === 'month'
                    ? 'pixels'
                    : 'continuous',
              )
            }
            title={
              viewMode === 'continuous'
                ? 'Switch to Single Month View'
                : viewMode === 'month'
                  ? 'Switch to Year in Pixels'
                  : 'Switch to Continuous Calendar'
            }
          >
            <span className="material-symbols-rounded">
              {viewMode === 'continuous'
                ? 'calendar_month'
                : viewMode === 'month'
                  ? 'grid_on'
                  : 'calendar_view_day'}
            </span>
          </button>

          <button
            type="button"
            className="m3-icon-btn"
            onClick={onRefresh}
            title="Reload & Sync"
          >
            <span className="material-symbols-rounded">refresh</span>
          </button>
        </div>
      </div>

      {/* Main Calendar Content */}
      {viewMode === 'continuous' && (
        <div className="calendar-months-flow">
          {continuousMonths.map(({ year, month }) =>
            renderMonthSection(year, month),
          )}
        </div>
      )}

      {viewMode === 'month' && renderSingleMonthView()}

      {viewMode === 'pixels' && renderYearPixelsView()}

      {/* Extended FAB "+ Today" matching Phone UI */}
      <button
        type="button"
        className="m3-fab-today"
        onClick={() => onSelectDate(todayStr)}
      >
        <span className="material-symbols-rounded" style={{ fontSize: 22 }}>
          add
        </span>
        <span>Today</span>
      </button>
    </div>
  );
};
