import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { i18nReady } from './lib/i18n';
import App from './app/App.tsx';
import { reportNativeCrash } from './lib/native.ts';
import { startTelemetry } from './lib/telemetry.ts';
import { reportWebVitals } from './lib/webVitals.ts';

// Before the first render, so an error in it is caught too.
startTelemetry();
void reportNativeCrash();

// At once in English; another language is one small file first, so nobody sees
// the page change language under them.
void i18nReady.finally(() =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  ),
);

// Measure real-user Core Web Vitals and pipe them into the tracking pipeline.
reportWebVitals();
