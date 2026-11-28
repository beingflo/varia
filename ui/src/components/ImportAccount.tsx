import { createSignal, Show } from 'solid-js';
import { useRepo } from '../db/context';
import type { Op } from '../db/types';
import { parseAccountFile } from '../lib/accountFile';
import { useSync } from '../sync/context';

/** Operations applied per worker call: one transaction each, so progress cannot run ahead of the rows. */
const CHUNK = 2000;

/** Restores an account from the export tab's file. Idempotent, so re-running it completes a partial. */
export default function ImportAccount() {
  const repo = useRepo();
  const sync = useSync();
  const [ops, setOps] = createSignal<Op[]>();
  const [filename, setFilename] = createSignal('');
  const [error, setError] = createSignal('');
  const [confirm, setConfirm] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [progress, setProgress] = createSignal(0);
  const [done, setDone] = createSignal('');

  const pick = async (input: HTMLInputElement) => {
    setOps(undefined);
    setError('');
    setDone('');
    setConfirm(false);
    setProgress(0);
    const file = input.files?.[0];
    setFilename(file?.name ?? '');
    if (!file) return;
    try {
      setOps(parseAccountFile(await file.text()));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const run = async () => {
    const list = ops();
    if (!list || busy()) return;
    // An enrolled device would push the restored log to whoever it is linked to: make that explicit.
    if (sync.enrolled() && !confirm()) {
      setConfirm(true);
      return;
    }
    setBusy(true);
    setError('');
    try {
      let applied = 0;
      let merged = 0;
      let skipped = 0;
      for (let at = 0; at < list.length; at += CHUNK) {
        const result = await repo.importAccount(list.slice(at, at + CHUNK));
        applied += result.applied;
        merged += result.merged;
        skipped += result.skipped;
        setProgress(Math.min(at + CHUNK, list.length));
      }
      const parts = [`${applied} applied`, `${merged} already present`];
      if (skipped) parts.push(`${skipped} skipped`);
      setDone(parts.join(' · '));
      // A restore changes every materialised table; reload so no open view or the sync dot stays stale.
      setTimeout(() => location.reload(), 1200);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="import-account">
      <h3 class="row-head">import varia account</h3>
      <p class="small">
        Restore the account log from a file made by the export tab. Operations already on this device
        are merged, so importing the same file twice is safe.
      </p>
      <input
        type="file"
        accept=".json,application/json"
        aria-label="account export file"
        onChange={(e) => void pick(e.currentTarget)}
      />
      <Show when={filename()}>
        <p class="small muted">{filename()}</p>
      </Show>
      <Show when={ops()}>{(list) => <p class="small">{list().length} operations ready to import</p>}</Show>
      <Show when={error()}>
        <p class="small warn">{error()}</p>
      </Show>
      <Show when={busy() && progress() > 0}>
        <p class="small muted">
          {progress()} of {ops()?.length} applied…
        </p>
      </Show>
      <Show when={done()}>
        <p class="small">{done()} — reloading…</p>
      </Show>
      <button type="button" class="action primary" disabled={!ops() || busy()} onClick={() => void run()}>
        {!ops()
          ? 'import account'
          : confirm() && sync.enrolled()
            ? `click again to import into ${sync.token().slice(0, 8)}…`
            : `import ${ops()!.length} operations`}
      </button>
    </div>
  );
}
