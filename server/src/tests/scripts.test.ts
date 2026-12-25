// The owner's scripts: keyEncryptionKey, migrate, schema:check and stream-check (against the real app on PGlite).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  keyEncryptionKeyIdOfFile,
  newKeyEncryptionKey,
  outsideRepository,
  REPOSITORY,
} from '../../scripts/key-encryption-key.js';
import { schemaReport } from '../../scripts/schema-check.js';
import { runStreamCheck } from '../../scripts/stream-check.js';
import { createApp } from '../app.js';
import { importKeyEncryptionKey, keyEncryptionKeyIdOfSync } from '../envelope.js';
import { client, createTestDb, createTestDeps, request, signUp } from './helpers.js';

describe('keyEncryptionKey', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tabinet-key-encryption-key-'));

  it('writes base64 of 32 bytes, no newline, mode 0600, and prints only the id', () => {
    const file = path.join(dir, 'a.keyEncryptionKey');
    const id = newKeyEncryptionKey(file);
    const text = readFileSync(file, 'utf8');
    expect(text).toMatch(/^[A-Za-z0-9+/]{43}=$/);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(id).toBe(keyEncryptionKeyIdOfSync(new Uint8Array(Buffer.from(text, 'base64'))));
    expect(id).toMatch(/^[0-9a-f]{16}$/);
    expect(keyEncryptionKeyIdOfFile(file)).toBe(id);
  });

  it('never overwrites a file', () => {
    const file = path.join(dir, 'b.keyEncryptionKey');
    newKeyEncryptionKey(file);
    const before = readFileSync(file, 'utf8');
    expect(() => newKeyEncryptionKey(file)).toThrow();
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('refuses a relative path and any path inside the repository, links resolved', () => {
    expect(() => newKeyEncryptionKey('a.keyEncryptionKey')).toThrow('absolute path');
    expect(() =>
      newKeyEncryptionKey(path.join(REPOSITORY, 'server', 'x.keyEncryptionKey')),
    ).toThrow('inside the repository');
    expect(() => outsideRepository(REPOSITORY)).toThrow('inside the repository');
    const link = path.join(dir, 'into-repo');
    symlinkSync(path.join(REPOSITORY, 'server'), link);
    expect(() => newKeyEncryptionKey(path.join(link, 'y.keyEncryptionKey'))).toThrow(
      'inside the repository',
    );
  });

  it('refuses a file that is not a key encryption key', async () => {
    const { writeFileSync } = await import('node:fs');
    const file = path.join(dir, 'bad.keyEncryptionKey');
    writeFileSync(file, `${Buffer.alloc(32).toString('base64')}\n`);
    expect(() => keyEncryptionKeyIdOfFile(file)).toThrow('base64 of 32 bytes');
  });
});

describe('migrate', () => {
  /** The real script, with this connection string and nothing else of this environment. */
  function migrate(connectionString: string) {
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      ['--import', 'tsx', 'scripts/migrate.ts'],
      {
        cwd: path.join(REPOSITORY, 'server'),
        env: { PATH: process.env.PATH, DATABASE_URL: connectionString },
        encoding: 'utf8',
        timeout: 15_000,
      },
    );
    return { status, output: stdout + stderr };
  }

  it.each([
    ['in quotes', '"postgres://fakeuser:hunter2-fake@127.0.0.1/db"'],
    ['with a bad port', 'postgres://fakeuser:hunter2-fake@127.0.0.1:bad/db'],
    ['with a host only the driver refuses', 'postgres://fakeuser:hunter2-fake@10.0.0.256/db'],
  ])('refuses a connection string %s without repeating it', (_name, value) => {
    expect(migrate(value)).toEqual({
      status: 1,
      output: 'Set DATABASE_URL to the Postgres connection string first.\n',
    });
  });

  it('takes one with a space before it, and does not repeat it when nothing answers', () => {
    const { status, output } = migrate(' postgres://fakeuser:hunter2-fake@127.0.0.1/db');
    expect(status).toBe(1);
    expect(output).not.toContain('Set DATABASE_URL');
    expect(output).not.toContain('hunter2-fake');
  });
});

describe('schema:check', () => {
  it('reports migrations, tables and counts with SELECTs only, never a row', async () => {
    const { db, query } = await createTestDb();
    await db.query(
      "INSERT INTO accounts (google_sub, email) VALUES ('secret-sub', 'secret@example.com')",
    );
    const statements: string[] = [];
    const lines = await schemaReport(async (text, params) => {
      statements.push(text);
      return query(text, params);
    });
    expect(lines).toEqual([
      'Applied migrations: 001_init.sql, 002_notes_images.sql, 003_sync_v2.sql',
      'Tables: account_records, account_tokens, accounts, schema_migrations',
      '  account_records: 0 rows',
      '  account_tokens: 0 rows',
      '  accounts: 1 rows',
      '  schema_migrations: 3 rows',
    ]);
    expect(statements.every((text) => /^SELECT\b/.test(text))).toBe(true);
    expect(lines.join('\n')).not.toMatch(/secret/);
    await db.close();
  });
});

describe('stream-check', () => {
  let close: () => Promise<void>;
  let deps: ReturnType<typeof createTestDeps>['deps'];

  beforeAll(async () => {
    const test = await createTestDb();
    close = () => test.db.close();
    deps = createTestDeps(test.store, {
      now: () => Date.now(),
      keyEncryptionKey: await importKeyEncryptionKey(new Uint8Array(32).fill(3)),
    }).deps;
  });

  afterAll(async () => {
    await close();
  });

  /** The app behind a line that breaks: `fail` gets the number of each write, to answer or throw. */
  function failing(fail: (write: number) => Response | undefined): typeof fetch {
    const app = createApp(deps);
    let writes = 0;
    return async (input, init) => {
      const req = new Request(String(input), init);
      return (req.method === 'POST' ? fail(++writes) : undefined) ?? app.fetch(req);
    };
  }

  const refused = () => new Response(null, { status: 503 });
  const dropped = () => {
    throw new TypeError('fetch failed');
  };

  it('writes 40 MiB of junk, cuts, resumes, cancels and tombstones it all', async () => {
    const account = await signUp(deps);
    const app = createApp(deps);
    const lines: string[] = [];
    await runStreamCheck({
      apiBase: 'https://sync.example.test',
      token: account.token,
      keyId: account.keyId,
      fetch: async (input, init) => app.fetch(new Request(String(input), init)),
      log: (line) => lines.push(line),
    });
    expect(lines).toHaveLength(8);
    expect(lines[1]).toMatch(/^Wrote 40 records/);
    expect(lines[2]).toMatch(/^Cut a pull after \d+ bytes/);
    expect(lines[3]).toMatch(/^Resumed and completed/);
    expect(lines[4]).toMatch(/^Cancelled a pull after its first batch: 1 records/);
    expect(lines[5]).toMatch(/^Tombstoned 40 of 40/);
    expect(lines[6]).toBe('Stream check passed');
    expect(lines[7]).toMatch(/^Now use Settings > Account > Delete cloud data/);
    expect(lines.join('\n')).not.toContain(account.token);
    const me = await app.fetch(
      new Request('https://sync.example.test/v2/me', {
        headers: { Authorization: `Bearer ${account.token}` },
      }),
    );
    const { usage } = (await me.json()) as { usage: { bytes: number } };
    expect(usage.bytes).toBe(40 * 640);
  }, 60_000);

  it.each([
    { upload: 'refused', fail: refused, message: 'POST /v2/records answered 503' },
    { upload: 'dropped', fail: dropped, message: 'fetch failed' },
  ])(
    'tombstones what it wrote when an upload is $upload, and can run again',
    async ({ upload, fail, message }) => {
      const account = await signUp(deps, `sub-${upload}`);
      const lines: string[] = [];
      const options = {
        apiBase: 'https://sync.example.test',
        token: account.token,
        keyId: account.keyId,
        fetch: failing((write) => (write === 21 ? fail() : undefined)),
        log: (line: string) => lines.push(line),
      };
      await expect(runStreamCheck(options)).rejects.toThrow(message);
      expect(lines.at(-1)).toMatch(/^Tombstoned 20 of 20/);
      const me = await client(deps).call(request('GET', '/v2/me', { token: account.token }));
      expect(me.body.usage.bytes).toBe(20 * 640);
      await runStreamCheck(options);
      expect(lines).toContain('Stream check passed');
    },
    60_000,
  );

  it.each([
    { after: 'a good run', drop: 0, refuse: 45, message: 'answered 503', count: '39 of 40' },
    { after: 'a dropped upload', drop: 21, refuse: 25, message: 'fetch failed', count: '19 of 20' },
  ])(
    'goes on when a tombstone fails after $after, and reports the first failure',
    async ({ after, drop, refuse, message, count }) => {
      const account = await signUp(deps, `sub-tombstone-${after}`);
      const lines: string[] = [];
      await expect(
        runStreamCheck({
          apiBase: 'https://sync.example.test',
          token: account.token,
          keyId: account.keyId,
          fetch: failing((write) =>
            write === drop ? dropped() : write === refuse ? refused() : undefined,
          ),
          log: (line) => lines.push(line),
        }),
      ).rejects.toThrow(message);
      expect(lines.at(-1)).toMatch(new RegExp(`^Tombstoned ${count}`));
    },
    60_000,
  );

  it('refuses an account already holding more than 5 MiB, writing nothing', async () => {
    const account = await signUp(deps, 'sub-full');
    const app = createApp(deps);
    const posts: string[] = [];
    const fetchFn: typeof fetch = async (input, init) => {
      const req = new Request(String(input), init);
      if (req.method === 'POST') {
        posts.push(req.url);
      }
      const res = await app.fetch(req);
      if (req.url.endsWith('/v2/me')) {
        const body = (await res.json()) as { usage: { bytes: number } };
        body.usage.bytes = 5 * 2 ** 20 + 1;
        return Response.json(body);
      }
      return res;
    };
    await expect(
      runStreamCheck({
        apiBase: 'https://x.test',
        token: account.token,
        keyId: account.keyId,
        fetch: fetchFn,
        log: () => {},
      }),
    ).rejects.toThrow('more than 5 MiB');
    expect(posts).toEqual([]);
  });
});
