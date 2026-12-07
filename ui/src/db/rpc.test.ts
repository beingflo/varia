import { describe, expect, it, vi } from 'vitest';
import { createRouter, type RpcChannel, type RpcMessage } from './rpc';

/** Channels that deliver to each other asynchronously, so routing is exercised end to end. */
function bus() {
  const endpoints: RpcChannel[] = [];
  const connect = (): RpcChannel => {
    const endpoint: RpcChannel = {
      onmessage: null,
      postMessage: (message) =>
        queueMicrotask(() => endpoints.filter((other) => other !== endpoint).forEach((other) => other.onmessage?.({ data: message }))),
    };
    endpoints.push(endpoint);
    return endpoint;
  };
  return connect;
}

/** One channel that records instead of answering, for the leader-change cases. */
function recorder() {
  const posted: RpcMessage[] = [];
  const channel: RpcChannel = { onmessage: null, postMessage: (message) => posted.push(message) };
  return { channel, posted };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('leader router', () => {
  it("[CLNT-001] answers a follower's request from the leader", async () => {
    const connect = bus();
    const leader = createRouter({ id: 'L', channel: connect(), writes: new Set(), send: vi.fn() });
    const sent = vi.fn();
    const follower = createRouter({ id: 'F', channel: connect(), writes: new Set(), send: sent });

    leader.becomeLeader({ listNotes: () => ['a'] });
    await settle();
    follower.request(1, 'listNotes', []);
    await settle();

    expect(sent).toHaveBeenCalledWith(1, ['a'], undefined);
  });

  it('[CLNT-001] ignores a reply addressed to another tab', async () => {
    const { channel } = recorder();
    const sent = vi.fn();
    const router = createRouter({ id: 'F', channel, writes: new Set(), send: sent });
    channel.onmessage?.({ data: { type: 'leader' } });
    router.request(1, 'listNotes', []);

    channel.onmessage?.({ data: { to: 'other', id: 1, result: 'not mine' } });
    expect(sent).not.toHaveBeenCalled();
  });

  it('[CLNT-001] resends reads and rejects writes after the leader changes', () => {
    const { channel, posted } = recorder();
    const sent = vi.fn();
    const router = createRouter({ id: 'F', channel, writes: new Set(['saveBody']), send: sent });
    channel.onmessage?.({ data: { type: 'leader' } });
    router.request(1, 'listNotes', []);
    router.request(2, 'saveBody', ['n', 'body']);
    expect(posted).toHaveLength(2);

    channel.onmessage?.({ data: { type: 'leader' } });

    // The read went out again; the write did not, and its caller was told.
    expect(posted.filter((m) => 'method' in m && m.method === 'listNotes')).toHaveLength(2);
    expect(posted.filter((m) => 'method' in m && m.method === 'saveBody')).toHaveLength(1);
    expect(sent).toHaveBeenCalledWith(2, undefined, expect.stringContaining('leader changed'));
  });

  it('[CLNT-001] waits for a leader before a follower sends anything', () => {
    const { channel, posted } = recorder();
    const router = createRouter({ id: 'F', channel, writes: new Set(), send: vi.fn() });
    router.request(1, 'listNotes', []);
    // It asks whether a leader exists, but does not send the request to a leader that isn't there yet.
    expect(posted).toEqual([{ type: 'leader?' }]);

    channel.onmessage?.({ data: { type: 'leader' } });
    expect(posted.filter((m) => 'from' in m)).toHaveLength(1);
  });

  it('[CLNT-001] re-announces itself to a tab that started after the leader broadcast', async () => {
    const connect = bus();
    const leader = createRouter({ id: 'L', channel: connect(), writes: new Set(), send: vi.fn() });
    leader.becomeLeader({ listNotes: () => ['a'] });
    // Connected only now: the one-shot broadcast is long gone.
    const sent = vi.fn();
    const follower = createRouter({ id: 'F', channel: connect(), writes: new Set(), send: sent });

    follower.request(1, 'listNotes', []);
    await settle();

    expect(sent).toHaveBeenCalledWith(1, ['a'], undefined);
  });

  it('[CLNT-001] fails everything waiting when the database never opens', () => {
    const { channel } = recorder();
    const sent = vi.fn();
    const router = createRouter({ id: 'F', channel, writes: new Set(), send: sent });
    router.request(1, 'listNotes', []);
    router.fail('database unavailable');
    expect(sent).toHaveBeenCalledWith(1, undefined, 'database unavailable');
  });
});
