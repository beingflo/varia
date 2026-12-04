// opfs-sahpool takes exclusive file handles, so one worker owns the database and serves the rest.
// This is the follower/leader routing on top of a BroadcastChannel, kept free of browser APIs so it
// can be unit-tested against fake channels.

export type RpcRequest = { from: string; id: number; method: string; args: unknown[] };
export type RpcReply = { to: string; id: number; result?: unknown; error?: string };
export type RpcLeader = { type: 'leader' };
/** A tab that started after the leader's one broadcast asks for another. */
export type RpcLeaderQuery = { type: 'leader?' };
export type RpcMessage = RpcRequest | RpcReply | RpcLeader | RpcLeaderQuery;

export type RpcChannel = {
  postMessage(message: RpcMessage): void;
  onmessage: ((event: { data: RpcMessage }) => void) | null;
};

type Handler = (...args: unknown[]) => unknown;
type Call = { method: string; args: unknown[]; sent: boolean };

export type Router = {
  /** A request from this tab. */
  request(id: number, method: string, args: unknown[]): void;
  /** This worker now owns the database and can answer for every tab. */
  becomeLeader(handlers: Record<string, Handler>): void;
  /** The database never opened: fail everything still waiting for one. */
  fail(message: string): void;
  readonly leader: boolean;
};

export function createRouter(options: {
  id: string;
  channel: RpcChannel;
  /** Methods that must not be retried after a leader change: a missing op id would duplicate one. */
  writes: ReadonlySet<string>;
  /** Deliver a reply to this tab. */
  send: (id: number, result?: unknown, error?: string) => void;
}): Router {
  const { id, channel, writes, send } = options;
  let leader = false;
  let hasLeader = false;
  let handlers: Record<string, Handler> | null = null;
  // Requests from this tab that have no answer yet, and whether they reached a leader.
  const calls = new Map<number, Call>();

  const run = (call: Call): { result?: unknown; error?: string } => {
    try {
      return { result: handlers![call.method](...call.args) };
    } catch (err) {
      return { error: `${(err as Error).message ?? err}` };
    }
  };

  const forward = (callId: number, call: Call) => {
    call.sent = true;
    channel.postMessage({ from: id, id: callId, method: call.method, args: call.args });
  };

  const onLeader = () => {
    if (leader) return;
    hasLeader = true;
    // A new leader owns the database. Reads are safe to retry; a write may already have been
    // committed by the leader that died, and retrying it would duplicate it.
    for (const [callId, call] of [...calls]) {
      if (!call.sent) forward(callId, call);
      else if (writes.has(call.method)) {
        calls.delete(callId);
        send(callId, undefined, 'the database leader changed before this write finished');
      } else forward(callId, call);
    }
  };

  channel.onmessage = ({ data }) => {
    if ('type' in data) {
      if (data.type === 'leader?') {
        if (leader) channel.postMessage({ type: 'leader' });
        return;
      }
      return onLeader();
    }
    if ('to' in data) {
      if (data.to !== id) return;
      const call = calls.get(data.id);
      if (!call || !call.sent) return;
      calls.delete(data.id);
      send(data.id, data.result, data.error);
      return;
    }
    // A request from another tab: only the leader answers.
    if (!leader || !handlers) return;
    try {
      channel.postMessage({ to: data.from, id: data.id, result: handlers[data.method](...data.args) });
    } catch (err) {
      channel.postMessage({ to: data.from, id: data.id, error: `${(err as Error).message ?? err}` });
    }
  };

  return {
    get leader() {
      return leader;
    },
    request(callId, method, args) {
      const call: Call = { method, args, sent: false };
      if (leader) {
        const out = run(call);
        send(callId, out.result, out.error);
        return;
      }
      calls.set(callId, call);
      // Before any leader exists there is nowhere to send: it waits for the leader to answer.
      if (hasLeader) forward(callId, call);
      else channel.postMessage({ type: 'leader?' });
    },
    becomeLeader(h) {
      handlers = h;
      leader = true;
      channel.postMessage({ type: 'leader' });
      for (const [callId, call] of [...calls]) {
        calls.delete(callId);
        if (call.sent && writes.has(call.method)) {
          send(callId, undefined, 'the database leader changed before this write finished');
          continue;
        }
        const out = run(call);
        send(callId, out.result, out.error);
      }
    },
    fail(message) {
      for (const callId of [...calls.keys()]) {
        calls.delete(callId);
        send(callId, undefined, message);
      }
    },
  };
}
