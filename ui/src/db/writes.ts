// Methods that changed the database: the change ping (client.ts) notifies on them, and the worker
// rejects them on a leader change rather than replaying a write that may already have committed.
export const WRITES = new Set<string>([
  'createNote', 'saveBody', 'importNotes', 'restoreNote', 'addItem', 'toggleItem', 'setItemText',
  'removeItem', 'clearDone', 'applyRemote', 'importAccount',
]);
