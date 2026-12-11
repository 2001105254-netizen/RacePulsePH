import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import ErrorBoundary from './components/ui/ErrorBoundary';
import FeedbackProvider from './components/ui/FeedbackProvider';
import { installGlobalErrorListeners } from './lib/telemetry/errorReporter';
import './index.css';

installGlobalErrorListeners();

const appFonts = document.querySelector<HTMLLinkElement>('#app-fonts');
if (appFonts) appFonts.rel = 'stylesheet';

/**
 * Promotes the preloaded production entry stylesheet to an active stylesheet and
 * waits for its rules before React replaces `.startup-screen` (zero FOUC, zero CLS).
 */
function ensureEntryStylesheetLoaded(): Promise<void> {
  const entryCss = document.querySelector<HTMLLinkElement>('#app-entry-css');
  if (!entryCss || entryCss.rel === 'stylesheet') {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(fallbackTimer);
      entryCss.removeEventListener('load', finish);
      entryCss.removeEventListener('error', finish);
      resolve();
    };
    const fallbackTimer = window.setTimeout(finish, 4000);
    entryCss.addEventListener('load', finish, { once: true });
    entryCss.addEventListener('error', finish, { once: true });
    entryCss.rel = 'stylesheet';
    if (entryCss.sheet) {
      finish();
    }
  });
}

// Keep the offline shell out of the local Vite server. This prevents a
// previously cached module from causing a blank local page after source
// changes. Any old RacePulse dev cache is removed once.
const isLocalDevelopment = ['localhost', '127.0.0.1'].includes(window.location.hostname);

if ('serviceWorker' in navigator && !isLocalDevelopment) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch((error) => {
      console.warn('RacePulsePH offline service worker could not start:', error);
    });
  });
} else if ('serviceWorker' in navigator) {
  void navigator.serviceWorker.getRegistrations().then((registrations) =>
    Promise.all(registrations.map((registration) => registration.unregister()))
  );
  void caches.keys().then((keys) =>
    Promise.all(keys
      .filter((key) => key.startsWith('racepulseph-shell-'))
      .map((key) => caches.delete(key)))
  );
}

void ensureEntryStylesheetLoaded().then(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ErrorBoundary title="RacePulsePH encountered an unexpected view error">
        <FeedbackProvider><App /></FeedbackProvider>
      </ErrorBoundary>
    </StrictMode>,
  );
});
