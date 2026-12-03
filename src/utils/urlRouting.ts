import type { StatsTimeRange } from './statsAnalytics';

export type NavTab = 'calendar' | 'diary' | 'stats' | 'heart_rate' | 'settings';
export type StatsSubTab = 'overview' | 'trends' | 'drivers' | 'habits';

export interface AppRouteState {
  tab: NavTab;
  date?: string;
  statsTab?: StatsSubTab;
  statsRange?: StatsTimeRange;
}

const VALID_TABS = new Set<NavTab>(['calendar', 'diary', 'stats', 'heart_rate', 'settings']);
const VALID_STATS_TABS = new Set<StatsSubTab>(['overview', 'trends', 'drivers', 'habits']);
const VALID_STATS_RANGES = new Set<StatsTimeRange>(['30d', '90d', '1y', 'all']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Parses URL pathname + query params into initial navigation state.
 */
export function parseRouteFromLocation(pathname: string, search: string): AppRouteState {
  const params = new URLSearchParams(search);
  let tab: NavTab = 'calendar';

  if (
    pathname.startsWith('/ui/integrations') ||
    pathname.startsWith('/ui/dashboard') ||
    pathname.startsWith('/ui/widgets')
  ) {
    tab = 'heart_rate';
  } else {
    const pathSegment = pathname.replace(/^\/+|\/+$/g, '').split('/')[0] as NavTab;
    if (VALID_TABS.has(pathSegment)) {
      tab = pathSegment;
    }
  }

  const queryTab = params.get('tab') as NavTab | null;
  if (queryTab && VALID_TABS.has(queryTab)) {
    tab = queryTab;
  }

  const dateParam = params.get('date');
  const date = dateParam && DATE_RE.test(dateParam) ? dateParam : undefined;

  const statsTabParam = params.get('statsTab') as StatsSubTab | null;
  const statsTab =
    statsTabParam && VALID_STATS_TABS.has(statsTabParam) ? statsTabParam : undefined;

  const statsRangeParam = params.get('statsRange') as StatsTimeRange | null;
  const statsRange =
    statsRangeParam && VALID_STATS_RANGES.has(statsRangeParam) ? statsRangeParam : undefined;

  return { tab, date, statsTab, statsRange };
}

/**
 * Serializes navigation state into a clean relative URL path + query string.
 */
export function buildRouteUrl(state: AppRouteState): string {
  const params = new URLSearchParams();
  if (state.tab !== 'calendar') {
    params.set('tab', state.tab);
  }
  if (state.date && DATE_RE.test(state.date)) {
    params.set('date', state.date);
  }
  if (state.tab === 'stats') {
    if (state.statsTab && state.statsTab !== 'overview') {
      params.set('statsTab', state.statsTab);
    }
    if (state.statsRange && state.statsRange !== '90d') {
      params.set('statsRange', state.statsRange);
    }
  }
  const qs = params.toString();
  return qs ? `/?${qs}` : '/';
}
