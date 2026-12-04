import { render } from 'solid-js/web';
import App from './App';
import { createClient } from './db/client';
import { RepoProvider } from './db/context';
import { commandFor, runCommand } from './lib/commands';
import { claimFirstRun } from './lib/entry';
import { flushAll } from './lib/flush';
import './style.css';

const worker = new Worker(new URL('./db/worker.ts', import.meta.url), { type: 'module' });
const repo = createClient(worker);

// Once per device: the flag gates the welcome note the app writes, nothing else.
const firstRun = claimFirstRun();

// Best effort only: this does not protect against WebKit's 7-day deletion rule (design/001 D6).
void navigator.storage?.persist?.();

// An installed app has no browser chrome to zoom back out of, so lock zoom there. iOS ignores
// `user-scalable=no` (accessibility), so cancel its proprietary pinch gestures by hand; a browser
// tab keeps pinch-zoom. `maximum-scale` is for Android, which does honour the meta.
const standalone =
  (typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches) ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true;
if (standalone) {
  for (const type of ['gesturestart', 'gesturechange', 'gestureend'])
    document.addEventListener(type, (event) => event.preventDefault(), { passive: false });
  document
    .querySelector('meta[name="viewport"]')
    ?.setAttribute('content', 'width=device-width, initial-scale=1, viewport-fit=cover, maximum-scale=1, user-scalable=no');
}

// One global readiness marker, so tests and loading states do not have to guess per view. A
// database that never answers is shown, not left as a blank page: offline, the reason matters.
function reportDbFailure(reason: string): void {
  if (document.documentElement.dataset.db) return;
  document.documentElement.dataset.db = 'error';
  const boot = document.getElementById('boot');
  if (!boot || boot.querySelector('.boot-error')) return;
  const line = document.createElement('p');
  line.className = 'boot-error';
  line.textContent = `${reason} · online: ${navigator.onLine}`;
  boot.append(line);
}

const dbTimeout = setTimeout(() => reportDbFailure('database did not open within 8s'), 8000);
void repo.deviceId().then(
  () => {
    clearTimeout(dbTimeout);
    document.documentElement.dataset.db = 'ready';
  },
  (err: unknown) => {
    clearTimeout(dbTimeout);
    reportDbFailure(`database unavailable: ${err instanceof Error ? err.message : String(err)}`);
  },
);

render(
  () => (
    <RepoProvider repo={repo}>
      <App firstRun={firstRun} />
    </RepoProvider>
  ),
  document.getElementById('root')!,
);

function openDebug() {
  // Its own chunk, mounted behind an ErrorBoundary: a failure here cannot reach the app.
  void import('./debug/mount')
    .then((m) => m.toggleDebug(repo))
    .catch((err) => console.warn('debug overlay unavailable', err));
}

window.addEventListener('keydown', (event) => {
  const command = commandFor(event);
  if (!command) return;
  event.preventDefault();
  if (command === 'debug') openDebug();
  else runCommand(command);
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') void flushAll();
});

if (new URLSearchParams(location.search).has('debug')) openDebug();
