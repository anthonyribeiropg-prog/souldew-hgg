#!/usr/bin/env node
// souldew-hgg (private build for HeartGold Generations): the Windows installer without the updater.
//
//   node scripts/dist-hgg.mjs        → dist/souldew-<version>-hgg-win-x64-setup.exe
//
// The same build as `npm run dist:win` (package.json build), with the packaged package.json's `updates` emptied: no
// repository, no feed, no key – the app has no update source at all (shared/update.mjs feedUrlFrom → null), so it
// never offers or installs the official souldew, which doesn't know hg-engine. Needs tools/jre, tools/ctr and
// tools/native for win32-x64 (copied from an installed souldew of the same version, or built as docs/DEVELOPMENT.md says).
import { readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
for (const d of ['tools/jre/win32-x64', 'tools/ctr/win32-x64', 'tools/native/win32-x64']) {
  if (!existsSync(join(root, d))) {
    console.error(`missing ${d}`);
    process.exit(1);
  }
}
const config = {
  ...pkg.build,
  extraMetadata: { updates: { repo: '', feed: '', countFeed: '', publicKey: '' } },
  win: { ...pkg.build.win, artifactName: 'souldew-${version}-hgg-win-${arch}-setup.${ext}' },
};
const file = join(root, 'build', 'hgg-builder.json');
writeFileSync(file, JSON.stringify(config, null, 2));
try {
  const r = spawnSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['electron-builder', '--config', file, '--win', 'nsis', '--x64'], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
  process.exitCode = r.status ?? 1;
} finally {
  rmSync(file, { force: true });
}
