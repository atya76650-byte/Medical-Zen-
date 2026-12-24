import { createRoot } from 'react-dom/client';
import './index.css';

function renderStartupError(rootEl: HTMLElement, err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  console.error('Application startup failed:', err);

  const wrapper = document.createElement('div');
  wrapper.className = 'min-h-screen bg-slate-50 flex items-center justify-center p-6';

  const card = document.createElement('div');
  card.className =
    'max-w-lg w-full bg-white border border-red-200 rounded-2xl p-6 shadow-sm space-y-3';
  card.setAttribute('role', 'alert');

  const title = document.createElement('h1');
  title.className = 'text-base font-bold text-red-700';
  title.textContent = 'Configuration Error — Unable to Start Medical Zen';

  const body = document.createElement('p');
  body.className =
    'text-xs text-slate-700 bg-red-50 border border-red-200 rounded-xl p-3 font-mono break-words';
  body.textContent = message;

  const hint = document.createElement('p');
  hint.className = 'text-xs text-slate-500';
  hint.textContent =
    'Verify firebase-applet-config.json contains valid projectId, appId, apiKey, authDomain, storageBucket, and firestoreDatabaseId values.';

  card.append(title, body, hint);
  wrapper.appendChild(card);
  rootEl.replaceChildren(wrapper);
}

const rootEl = document.getElementById('root')!;

import('./App.tsx')
  .then(({ default: App }) => {
    createRoot(rootEl).render(<App />);
  })
  .catch((err) => {
    renderStartupError(rootEl, err);
  });
