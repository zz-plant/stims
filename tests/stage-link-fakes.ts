/**
 * A stand-in for the part of the Durable Object runtime the AI link uses:
 * storage with an alarm, a socket pair, and a 101 response, so
 * `stage-link-room.ts` runs whole under `bun test`.
 */
import {
  handleStageLink,
  StageLink,
  type StageLinkEnv,
} from '../scripts/stage-link-room.ts';

type Message = Record<string, unknown>;

export class FakeSocket {
  readyState = 1;
  peer: FakeSocket | null = null;
  /** The object holding this end, for the server side. */
  onmessage: ((data: string) => void) | null = null;
  onclose: ((code: number) => void) | null = null;
  readonly received: Message[] = [];

  accept() {}

  send(data: string) {
    if (this.readyState !== 1) throw new Error('closed');
    const peer = this.peer;
    if (!peer) return;
    peer.received.push(JSON.parse(data));
    peer.onmessage?.(data);
  }

  close(code = 1000) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    const peer = this.peer;
    if (peer && peer.readyState !== 3) {
      peer.readyState = 3;
      peer.onclose?.(code);
    }
  }

  last(type: string): Message | undefined {
    return this.received.findLast((message) => message.type === type);
  }
}

class FakeWebSocketPair {
  0 = new FakeSocket();
  1 = new FakeSocket();
  constructor() {
    this[0].peer = this[1];
    this[1].peer = this[0];
  }
}

const RealResponse = globalThis.Response;

/** Installs the runtime's globals; returns the function that removes them. */
export function installWorkerGlobals(): () => void {
  const target = globalThis as unknown as Record<string, unknown>;
  const before = { pair: target.WebSocketPair, response: target.Response };
  target.WebSocketPair = FakeWebSocketPair;
  target.Response = new Proxy(RealResponse, {
    construct(Real, [body, init]) {
      if (init?.status === 101) {
        return { status: 101, ok: false, webSocket: init.webSocket };
      }
      return new Real(body, init);
    },
  });
  return () => {
    target.WebSocketPair = before.pair;
    target.Response = before.response;
  };
}

export class FakeLinkWorker {
  readonly objects = new Map<
    string,
    {
      link: StageLink;
      storage: Map<string, unknown>;
      sockets: FakeSocket[];
      alarmAt: number | null;
    }
  >();

  constructor(private readonly limiter?: StageLinkEnv['STAGE_LINK_LIMITER']) {}

  private object(name: string) {
    let object = this.objects.get(name);
    if (object) return object;
    const storage = new Map<string, unknown>();
    const sockets: FakeSocket[] = [];
    const state = {
      storage: {
        // Copies, as the real one gives, so a forgotten write shows.
        get: async (key: string) => structuredClone(storage.get(key)),
        put: async (key: string, value: unknown) => {
          storage.set(key, structuredClone(value));
        },
        deleteAll: async () => storage.clear(),
        setAlarm: async (at: number) => {
          created.alarmAt = at;
        },
        deleteAlarm: async () => {
          created.alarmAt = null;
        },
      },
      acceptWebSocket: (socket: FakeSocket) => {
        sockets.push(socket);
        socket.onmessage = (data) =>
          void created.link.webSocketMessage(
            socket as unknown as WebSocket,
            data,
          );
        socket.onclose = (code) =>
          void created.link.webSocketClose(
            socket as unknown as WebSocket,
            code,
          );
      },
      getWebSockets: () => sockets.filter((socket) => socket.readyState === 1),
    };
    const created = {
      link: new StageLink(state as unknown as DurableObjectState),
      storage,
      sockets,
      alarmAt: null as number | null,
    };
    object = created;
    this.objects.set(name, object);
    return object;
  }

  fetch = async (request: Request): Promise<Response> => {
    const response = await handleStageLink(request, {
      STAGE_LINK: {
        idFromName: (name) => name,
        get: (id) => this.object(String(id)).link,
      },
      STAGE_LINK_LIMITER: this.limiter,
    });
    return response ?? new Response('Not found', { status: 404 });
  };

  /** What a tab does: opens the socket and gets its end. */
  async openTab(
    path = '/api/stages/ws',
    origin = 'https://toil.fyi',
  ): Promise<{ status: number; socket: FakeSocket | null }> {
    const response = await this.fetch(
      new Request(`https://stims-sync.example${path}`, {
        headers: { Upgrade: 'websocket', Origin: origin },
      }),
    );
    return {
      status: response.status,
      socket:
        (response as unknown as { webSocket?: FakeSocket }).webSocket ?? null,
    };
  }
}

/** Lets queued promise work run. */
export const settle = async () => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};
