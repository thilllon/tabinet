/**
 * The sync server for the two-profile check (`scripts/e2e/sync.ts`): the real app
 * (`createApp()` from server/src/app.ts) over an in-memory PGlite with every migration, on
 * 127.0.0.1 and an ephemeral port. A harness, never deployed and never imported by server/:
 * `server/src/dev.ts` keeps refusing every sign-in without real Google client ids.
 *
 * What is not the production server:
 *  - Google is injected: a verifier that knows exactly the two fixed test tokens below, for two
 *    fixed fixture accounts, and refuses everything else. No request ever goes to Google.
 *  - The key encryption key is random and lives in memory for one run.
 *  - In front of the app sits a small `node:http` bridge that logs every request (method, path,
 *    query, the bearer it carried, the status) and can inject two faults: a profile "offline"
 *    (its bearer's requests have their connection dropped before an answer) and a streamed pull
 *    cut after its first checkpoint (half of the next line sent, then the connection dropped).
 */

import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';

import { PGlite } from '@electric-sql/pglite';

import { createApp } from '../../../../server/src/app';
import { runMigrations } from '../../../../server/src/db/migrations';
import { createSqlStore, type Query } from '../../../../server/src/db/store';
import { importKeyEncryptionKey, KEY_ENCRYPTION_KEY_BYTES } from '../../../../server/src/envelope';

/** The two fixture accounts the injected Google knows, by the access token that signs in as each. */
export const TEST_ACCOUNTS = {
  one: { token: 'e2e-google-token-one', sub: 'e2e-sub-one', email: 'fixture.one@example.com' },
  two: { token: 'e2e-google-token-two', sub: 'e2e-sub-two', email: 'fixture.two@example.com' },
} as const;

export interface LoggedRequest {
  /** Milliseconds since the epoch, when the request arrived. */
  at: number;
  method: string;
  path: string;
  search: string;
  /** The bearer token the request carried, `''` without one. */
  bearer: string;
  /** The answer's status; `'dropped'` when a fault closed the connection instead. */
  status: number | 'dropped' | 'pending';
}

export interface CutPull {
  /** The `since` the cut request asked from. */
  since: number;
  /** The cursor of the checkpoint that was let through before the cut. */
  checkpoint: number;
  /** The `through` the start line announced. */
  through: number;
}

export interface SyncHarnessServer {
  /** e.g. `http://127.0.0.1:41234` */
  origin: string;
  /** Answers CORS for this origin from now on (`chrome-extension://<id>`). */
  allowOrigin(origin: string): void;
  /** SQL against the server's own database, for checking what it stores. */
  query: Query;
  /** Every request, in arrival order. */
  log: LoggedRequest[];
  /** Bearers whose requests are dropped, as if that profile had no network. */
  offline: Set<string>;
  /** Cuts the next `GET /v2/records` carrying `bearer` after its first checkpoint. */
  cutNextPull(bearer: string): Promise<CutPull>;
  close(): Promise<void>;
}

const ACCOUNTS_BY_TOKEN = new Map<string, { sub: string; email: string }>(
  Object.values(TEST_ACCOUNTS).map((account) => [
    account.token,
    { sub: account.sub, email: account.email },
  ]),
);

function bearerOf(request: IncomingMessage): string {
  const header = request.headers.authorization ?? '';
  return header.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
}

function toRequest(request: IncomingMessage, origin: string): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (typeof value === 'string') {
      headers.set(name, value);
    } else if (Array.isArray(value)) {
      for (const item of value) {
        headers.append(name, item);
      }
    }
  }
  const method = request.method ?? 'GET';
  const hasBody = method !== 'GET' && method !== 'HEAD';
  return new Request(new URL(request.url ?? '/', origin), {
    method,
    headers,
    ...(hasBody
      ? { body: Readable.toWeb(request) as ReadableStream<Uint8Array>, duplex: 'half' }
      : {}),
  } as RequestInit);
}

function writeChunk(response: ServerResponse, chunk: Uint8Array): Promise<void> {
  return new Promise((resolve, reject) => {
    response.write(chunk, (err) => (err ? reject(err) : resolve()));
  });
}

interface PendingCut {
  bearer: string;
  resolve(cut: CutPull): void;
}

/**
 * Sends a streamed pull up to and including its first checkpoint line, then half of the line
 * after it, then drops the connection. Returns what was let through.
 */
async function sendCut(
  body: ReadableStream<Uint8Array>,
  response: ServerResponse,
  since: number,
): Promise<CutPull> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let through = -1;
  let checkpoint = -1;
  let sentUpTo = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    text += decoder.decode(value, { stream: true });
    for (;;) {
      const end = text.indexOf('\n', sentUpTo);
      if (end === -1) {
        break;
      }
      const line = JSON.parse(text.slice(sentUpTo, end)) as {
        type: string;
        through?: number;
        cursor?: number;
      };
      if (checkpoint !== -1) {
        // The line after the checkpoint: half of it, then the connection goes.
        const half = text.slice(sentUpTo, sentUpTo + Math.floor((end - sentUpTo) / 2));
        await writeChunk(response, new TextEncoder().encode(half));
        await reader.cancel();
        response.socket?.destroy();
        return { since, checkpoint, through };
      }
      await writeChunk(response, new TextEncoder().encode(text.slice(sentUpTo, end + 1)));
      sentUpTo = end + 1;
      if (line.type === 'start') {
        through = line.through ?? -1;
      } else if (line.type === 'checkpoint') {
        checkpoint = line.cursor ?? -1;
      }
    }
  }
  response.socket?.destroy();
  throw new Error('the pull ended before a second batch could be cut');
}

export async function startSyncServer(): Promise<SyncHarnessServer> {
  const db = new PGlite('memory://');
  const query: Query = async (text, params) =>
    (await db.query<Record<string, unknown>>(text, params)).rows;
  await runMigrations({
    exec: async (sql) => {
      await db.exec(sql);
    },
    query,
  });
  const allowedOrigins: string[] = [];
  const app = createApp({
    keyEncryptionKey: await importKeyEncryptionKey(
      new Uint8Array(randomBytes(KEY_ENCRYPTION_KEY_BYTES)),
    ),
    store: createSqlStore(query),
    verifyGoogleToken: async (accessToken) => ACCOUNTS_BY_TOKEN.get(accessToken) ?? null,
    now: () => Date.now(),
    randomBytes: (size) => new Uint8Array(randomBytes(size)),
    allowedOrigins,
  });

  const log: LoggedRequest[] = [];
  const offline = new Set<string>();
  let pendingCut: PendingCut | null = null;
  let origin = '';

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', origin);
    const bearer = bearerOf(request);
    const entry: LoggedRequest = {
      at: Date.now(),
      method: request.method ?? 'GET',
      path: url.pathname,
      search: url.search,
      bearer,
      status: 'pending',
    };
    log.push(entry);
    if (bearer !== '' && offline.has(bearer)) {
      entry.status = 'dropped';
      request.socket.destroy();
      return;
    }
    const answer = await app.fetch(toRequest(request, origin));
    const headers: Record<string, string> = {};
    answer.headers.forEach((value, name) => {
      headers[name] = value;
    });
    response.writeHead(answer.status, headers);
    entry.status = answer.status;
    if (answer.body === null) {
      response.end();
      return;
    }
    const cut =
      pendingCut !== null &&
      pendingCut.bearer === bearer &&
      entry.method === 'GET' &&
      entry.path === '/v2/records' &&
      answer.status === 200
        ? pendingCut
        : null;
    if (cut !== null) {
      pendingCut = null;
      entry.status = 'dropped';
      cut.resolve(await sendCut(answer.body, response, Number(url.searchParams.get('since'))));
      return;
    }
    for await (const chunk of answer.body) {
      await writeChunk(response, chunk);
    }
    response.end();
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((err: unknown) => {
      console.error('[sync-server]', err instanceof Error ? err.name : 'error');
      response.socket?.destroy();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    origin,
    allowOrigin: (value) => {
      if (!allowedOrigins.includes(value)) {
        allowedOrigins.push(value);
      }
    },
    query,
    log,
    offline,
    cutNextPull: (bearer) =>
      new Promise<CutPull>((resolve) => {
        pendingCut = { bearer, resolve };
      }),
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await db.close();
    },
  };
}
