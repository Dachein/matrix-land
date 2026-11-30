import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { MATE_PET_OPTIONS, MATE_PET_MOTIONS } from '../../../shared/matePet.ts';

test('Agent editor initializes its bundled avatars and motions from site-relative asset URLs', async () => {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-mate-avatar-'));
  try {
    const outfile = join(dir, 'avatars.mjs');
    await build({ entryPoints: [fileURLToPath(new URL('./MateAvatarChoices.tsx', import.meta.url))],
      bundle: true, outfile, format: 'esm', platform: 'node', packages: 'external',
      loader: { '.css': 'empty' }, logLevel: 'silent' });
    const { MATE_AVATARS, defaultMateAvatarUrl } = await import(pathToFileURL(outfile).href);
    assert.equal(MATE_AVATARS.length, MATE_PET_OPTIONS.length);
    assert.equal(defaultMateAvatarUrl(), MATE_PET_OPTIONS[0].avatarUrl);
    for (const [index, avatar] of MATE_AVATARS.entries()) {
      assert.equal(avatar.avatarUrl, MATE_PET_OPTIONS[index].avatarUrl);
      for (const motion of MATE_PET_MOTIONS) assert.equal(avatar.motions[motion], MATE_PET_OPTIONS[index].motions[motion]);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});
