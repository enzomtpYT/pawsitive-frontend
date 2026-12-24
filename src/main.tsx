import React, { Suspense, lazy } from 'react';
import ReactDOM from 'react-dom/client';
import './styles/m3-theme.css';
import './i18n';

const pathname = typeof window !== 'undefined' ? window.location.pathname : '';
const widgetMatch = pathname.startsWith('/widget/view/')
  ? pathname.replace(/^\/widget\/view\//, '').split('/')[0]
  : '';

if (!widgetMatch && typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Service worker registration is optional / resilient
    });
  });
}

// Route-split OBS public overlays BEFORE importing dashboard code so overlays stay tiny & fast
const WidgetOverlayView = lazy(() =>
  import('./components/WidgetOverlayView').then((m) => ({
    default: m.WidgetOverlayView,
  })),
);
const App = lazy(() => import('./App').then((m) => ({ default: m.App })));

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Suspense fallback={null}>
      {widgetMatch ? <WidgetOverlayView widgetId={widgetMatch} /> : <App />}
    </Suspense>
  </React.StrictMode>,
);
