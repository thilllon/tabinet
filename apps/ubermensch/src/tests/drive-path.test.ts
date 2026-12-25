import { describe, expect, it } from 'vitest';

import { POLICY } from '@/constants';
import { type PathDeps, resolvePath } from '@/lib/drive-path';
import type { DriveFile } from '@/types';

function deps(files: DriveFile[]): PathDeps & { asked: string[] } {
  const byId = new Map(files.map((file) => [file.id, file]));
  const asked: string[] = [];
  return {
    asked,
    getFile: async (id) => {
      asked.push(id);
      return byId.get(id);
    },
    getRootId: async () => 'root',
  };
}

describe('resolvePath', () => {
  it('walks a My Drive file up to the root', async () => {
    const path = await resolvePath(
      'doc',
      deps([
        { id: 'doc', name: 'Plan', parents: ['f2'] },
        { id: 'f2', name: '2026', parents: ['f1'] },
        { id: 'f1', name: 'Projects', parents: ['root'] },
        { id: 'root', name: 'My Drive' },
      ]),
    );
    expect(path).toEqual({
      kind: 'path',
      partial: false,
      segments: [
        { id: 'root', name: 'My Drive', kind: 'my-drive' },
        { id: 'f1', name: 'Projects', kind: 'folder' },
        { id: 'f2', name: '2026', kind: 'folder' },
      ],
    });
  });

  it('starts at the shared drive, without a name, and does not read it as a folder', async () => {
    const d = deps([
      { id: 'doc', name: 'Budget', parents: ['f1'], driveId: 'drive1' },
      { id: 'f1', name: 'Finance', parents: ['drive1'], driveId: 'drive1' },
    ]);
    const path = await resolvePath('doc', d);
    expect(path).toEqual({
      kind: 'path',
      partial: false,
      segments: [
        { id: 'drive1', name: '', kind: 'shared-drive' },
        { id: 'f1', name: 'Finance', kind: 'folder' },
      ],
    });
    expect(d.asked).not.toContain('drive1');
  });

  it('a file at the top of a shared drive is the drive alone', async () => {
    const path = await resolvePath(
      'doc',
      deps([{ id: 'doc', name: 'x', parents: ['d'], driveId: 'd' }]),
    );
    expect(path).toEqual({
      kind: 'path',
      partial: false,
      segments: [{ id: 'd', name: '', kind: 'shared-drive' }],
    });
  });

  it('a guest of one folder in a shared drive sees that folder, not the drive', async () => {
    // Google leaves the parent out for an account that can open neither it nor the drive.
    const top: DriveFile = { id: 'f1', name: 'Client files', driveId: 'd' };
    const nested = await resolvePath(
      'doc',
      deps([
        { id: 'doc', name: 'x', parents: ['f2'], driveId: 'd' },
        { id: 'f2', name: 'Contracts', parents: ['f1'], driveId: 'd' },
        top,
      ]),
    );
    expect(nested).toEqual({
      kind: 'path',
      partial: true,
      segments: [
        { id: 'f1', name: 'Client files', kind: 'folder' },
        { id: 'f2', name: 'Contracts', kind: 'folder' },
      ],
    });
    const direct = await resolvePath(
      'doc',
      deps([{ id: 'doc', name: 'x', parents: ['f1'], driveId: 'd' }, top]),
    );
    expect(direct).toEqual({
      kind: 'path',
      partial: true,
      segments: [{ id: 'f1', name: 'Client files', kind: 'folder' }],
    });
  });

  it('a file without parents is hidden, with its owner', async () => {
    expect(
      await resolvePath(
        'doc',
        deps([{ id: 'doc', name: 'x', owners: [{ displayName: 'Kim Example' }] }]),
      ),
    ).toEqual({
      kind: 'hidden',
      owner: 'Kim Example',
    });
    expect(await resolvePath('doc', deps([{ id: 'doc', name: 'x', owners: [{}] }]))).toEqual({
      kind: 'hidden',
    });
  });

  it('a file the account cannot read is hidden without an owner', async () => {
    expect(await resolvePath('doc', deps([]))).toEqual({ kind: 'hidden' });
  });

  it('an unreadable parent hides the location', async () => {
    const path = await resolvePath(
      'doc',
      deps([{ id: 'doc', name: 'x', parents: ['secret'], owners: [{ displayName: 'Lee' }] }]),
    );
    expect(path).toEqual({ kind: 'hidden', owner: 'Lee' });
  });

  it('an unreadable ancestor higher up gives a partial path', async () => {
    const path = await resolvePath(
      'doc',
      deps([
        { id: 'doc', name: 'x', parents: ['f1'] },
        { id: 'f1', name: 'Shared stuff', parents: ['secret'] },
      ]),
    );
    expect(path).toEqual({
      kind: 'path',
      partial: true,
      segments: [{ id: 'f1', name: 'Shared stuff', kind: 'folder' }],
    });
  });

  it('a folder shared with the account, not in its Drive, ends a partial path', async () => {
    const path = await resolvePath(
      'doc',
      deps([
        { id: 'doc', name: 'x', parents: ['f1'] },
        { id: 'f1', name: 'Shared with me', owners: [{ displayName: 'Other' }] },
      ]),
    );
    expect(path).toEqual({
      kind: 'path',
      partial: true,
      segments: [{ id: 'f1', name: 'Shared with me', kind: 'folder' }],
    });
  });

  it('stops after the maximum depth', async () => {
    const files: DriveFile[] = [{ id: 'doc', name: 'x', parents: ['f0'] }];
    for (let i = 0; i < POLICY.path.maxDepth + 5; i += 1) {
      files.push({ id: `f${i}`, name: `F${i}`, parents: [`f${i + 1}`] });
    }
    const path = await resolvePath('doc', deps(files));
    expect(path.kind === 'path' && path.partial).toBe(true);
    expect(path.kind === 'path' ? path.segments.length : 0).toBe(POLICY.path.maxDepth);
  });

  it('lets a failure other than "not visible" through', async () => {
    const failing: PathDeps = {
      getFile: async () => {
        throw new Error('offline');
      },
      getRootId: async () => 'root',
    };
    await expect(resolvePath('doc', failing)).rejects.toThrow('offline');
  });
});
