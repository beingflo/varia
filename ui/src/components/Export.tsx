import { createSignal, Show } from 'solid-js';
import { useRepo } from '../db/context';
import { buildAccountFile } from '../lib/accountFile';
import { download } from '../lib/download';
import { markdownFiles } from '../lib/exportMarkdown';
import { flushAll } from '../lib/flush';
import { zipFiles } from '../lib/zip';
import { useSync } from '../sync/context';

const day = () => new Date().toISOString().slice(0, 10);

/** The export tab: a readable markdown zip, and the restorable (plaintext) account file. */
export default function Export() {
  const repo = useRepo();
  const sync = useSync();
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal('');
  const [done, setDone] = createSignal('');

  const guard = async (work: () => Promise<string>) => {
    if (busy()) return;
    setBusy(true);
    setError('');
    setDone('');
    try {
      setDone(await work());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const markdown = () =>
    guard(async () => {
      await flushAll();
      const notes = await repo.exportNotes();
      download(`varia-notes-${day()}.zip`, zipFiles(markdownFiles(notes)), 'application/zip');
      return `${notes.length} note${notes.length === 1 ? '' : 's'} exported`;
    });

  const account = () =>
    guard(async () => {
      await flushAll();
      const ops = await repo.exportOps();
      const file = buildAccountFile(ops, await repo.deviceId());
      download(`varia-account-${day()}.json`, JSON.stringify(file, null, 2), 'application/json');
      return `${ops.length} operation${ops.length === 1 ? '' : 's'} exported`;
    });

  const pending = () => sync.enrolled() && sync.status().pending > 0;

  return (
    <div class="export">
      <h3 class="row-head">markdown</h3>
      <p class="small">
        Every note and list as a markdown file in a zip. Lists become checklists. This is for reading
        and moving elsewhere: it holds no history and cannot be imported back.
      </p>
      <button type="button" class="action" disabled={busy()} onClick={() => void markdown()}>
        download markdown zip
      </button>

      <h3 class="row-head">account</h3>
      <p class="small">
        The whole operation log in one file, enough to rebuild this account on a fresh device. It is a
        plaintext copy of every note, so keep it somewhere safe.
      </p>
      <Show when={pending()}>
        <p class="small">
          {sync.status().pending} change{sync.status().pending === 1 ? '' : 's'} have not synced yet — the file
          will be only as complete as this device's log.
        </p>
      </Show>
      <button type="button" class="action" disabled={busy()} onClick={() => void account()}>
        download account file
      </button>

      <Show when={done()}>
        <p class="small">{done()}</p>
      </Show>
      <Show when={error()}>
        <p class="small">{error()}</p>
      </Show>
    </div>
  );
}
