import { createEffect, createMemo, createSignal, onMount, Show } from 'solid-js';
import { useRepo } from '../db/context';
import { flushAll, stopFlushing } from '../lib/flush';
import { tokenFingerprint } from '../sync/crypto';
import { useSync } from '../sync/context';

type Fresh = { token: string; key: string };

/**
 * The sync tab of the help/settings overlay: state, enrolling, re-pull, unlink, purge. Syncing is
 * not done from here — ⌘⇧S does it silently and the dot reports it — so this screen never starts a
 * request just by being opened.
 */
export default function SyncSettings() {
  const sync = useSync();
  const repo = useRepo();
  const [token, setToken] = createSignal('');
  const [key, setKey] = createSignal('');
  const [fresh, setFresh] = createSignal<Fresh>();
  const [error, setError] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [confirmUnlink, setConfirmUnlink] = createSignal(false);
  const [confirmPurge, setConfirmPurge] = createSignal(false);
  const [fingerprint, setFingerprint] = createSignal('');

  // The non-secret label the server logs and every request event carries, so the
  // panel and Acta can be lined up without either side touching the token.
  createEffect(() => {
    const value = sync.token();
    if (!value) {
      setFingerprint('');
      return;
    }
    void tokenFingerprint(value).then(setFingerprint);
  });

  let field: HTMLInputElement | undefined;

  const usage = createMemo(() => {
    const s = sync.status();
    if (!s.cap) return '';
    const mb = (bytes: number) => (bytes / (1024 * 1024)).toFixed(bytes > 10 * 1024 * 1024 ? 0 : 1);
    return `${mb(s.usage)} of ${mb(s.cap)} MB used`;
  });

  const ready = () => token().trim().length > 0 && key().trim().length > 0;

  const attempt = async (action: () => Promise<unknown>) => {
    if (busy()) return;
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const join = () => {
    if (ready()) void attempt(() => sync.enrol(token(), key()));
  };

  onMount(() => {
    if (!sync.enrolled()) field?.focus(); // the only thing to do here is paste the two secrets
  });

  const secret = (label: string, value: string) => (
    <>
      <p class="small">{label}</p>
      <p class="code">{value}</p>
    </>
  );

  /** Shown once, right after signup: the key is not stored anywhere afterwards. */
  const freshView = (created: Fresh) => (
    <>
      <p class="small">
        Account created. These two strings are the only way back in, and this page is the only place the key will
        ever be shown.
      </p>
      {secret('1. Token — identifies the account on the server. Keep it, it is not secret on its own.', created.token)}
      {secret('2. Key — decrypts every note, forever. Nobody can recover it for you.', created.key)}
      <p class="small">
        Copy the key somewhere safe now, for example a password manager or the download below. Losing it loses every
        note on the server, and there is no reset.
      </p>
      <a
        class="small"
        download="varia-account.txt"
        href={`data:text/plain,${encodeURIComponent(`token: ${created.token}\nkey: ${created.key}\n`)}`}
      >
        download both
      </a>
      <p class="separator small">both strings are needed to sync another device</p>
      <button type="button" class="action primary" onClick={() => setFresh(undefined)}>
        I have saved the key
      </button>
    </>
  );

  const enrolForm = () => (
    <>
      <p class="small">sync is off. Paste the token and the key of an existing account:</p>
      {/* Which server this window asks: a token from another deployment is the usual reason for a 401. */}
      <p class="small">server: {sync.endpoint()}</p>
      <input
        ref={field}
        class="search"
        aria-label="account token"
        autocomplete="off"
        spellcheck={false}
        // A phone keyboard would otherwise capitalise the first character of the paste.
        autocapitalize="off"
        autocorrect="off"
        placeholder="token"
        value={token()}
        onInput={(e) => setToken(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') join();
        }}
      />
      <input
        class="search"
        aria-label="account key"
        autocomplete="off"
        spellcheck={false}
        autocapitalize="off"
        autocorrect="off"
        placeholder="key"
        value={key()}
        onInput={(e) => setKey(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') join();
        }}
      />
      <button type="button" class="action primary" disabled={busy() || !ready()} onClick={join}>
        join this device
      </button>
      <p class="separator small">or start from scratch</p>
      <button
        type="button"
        class="action"
        disabled={busy()}
        onClick={() =>
          void attempt(async () => {
            const created = await sync.signup();
            setFresh(created);
          })
        }
      >
        create a new account
      </button>
    </>
  );

  const enrolledView = () => (
    <>
      <Show when={usage()}>
        <p class="small">{usage()}</p>
      </Show>
      <Show when={sync.status().skipped > 0}>
        <p class="small warn">
          {sync.status().skipped} remote op{sync.status().skipped === 1 ? '' : 's'} could not be applied. Sync and account
          export are incomplete; re-pull the log after upgrading or repairing the account.
        </p>
      </Show>
      <Show when={sync.status().oversized > 0}>
        <p class="small">
          {sync.status().oversized} change{sync.status().oversized === 1 ? '' : 's'} too large to sync — split the note or item
        </p>
      </Show>
      {secret('Token — this account on the server. The key that decrypts it is not stored here.', sync.token())}
      <p class="small muted">fingerprint: {fingerprint()}</p>
      <p class="separator small">stop syncing this device; every note stays where it is</p>
      <button
        type="button"
        class="action"
        disabled={busy()}
        onClick={() => {
          if (!confirmUnlink()) {
            setConfirmUnlink(true); // two steps: nothing can be re-linked without the key
            return;
          }
          void attempt(() => sync.unlink());
        }}
      >
        {confirmUnlink() ? 'click again to unlink' : 'unlink this device'}
      </button>
      <p class="separator small">
        re-pull the whole log: fills a version that never arrived, applies only what is missing
      </p>
      <button type="button" class="action" disabled={busy()} onClick={() => void attempt(() => sync.repair())}>
        re-pull the log
      </button>
    </>
  );

  return (
    <>
      <Show when={fresh()} keyed fallback={<Show when={sync.enrolled()} fallback={enrolForm()}>{enrolledView()}</Show>}>
        {(created) => freshView(created)}
      </Show>
      <Show when={error()}>
        <p class="small">{error()}</p>
      </Show>
      {/* Outside the two views: a device that never enrolled has test data to get rid of too. */}
      <Show when={!fresh()}>
        <p class="separator small">
          delete every note and its history on this device: the log on the server stays, so signing in
          again brings it all back
        </p>
        <button
          type="button"
          class="action danger"
          disabled={busy()}
          onClick={() => {
            if (!confirmPurge()) {
              setConfirmPurge(true); // two steps: this cannot be undone on this device
              return;
            }
            void attempt(async () => {
              // Let the queues settle first: a save that is already on its way would otherwise land
              // after the purge and put the note back. Then nothing may write again, including the
              // flush the reload itself triggers.
              await flushAll();
              stopFlushing();
              await sync.unlink(); // stop syncing, so an in-flight push cannot write into the wipe
              await repo.purge();
              location.reload();
            });
          }}
        >
          {confirmPurge() ? 'click again to delete everything' : 'purge local data'}
        </button>
      </Show>
    </>
  );
}
