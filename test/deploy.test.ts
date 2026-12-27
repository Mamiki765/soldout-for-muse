// デプロイのシェルを隔離した道具で動かす。本物の Docker・ネットワーク・DB を使わない。
// This program is free software under the GNU GPL v2 or later. See LICENSE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

function deploy(kitExit: number, wrongMount = false, kit = true, dry = false) {
  const dir = mkdtempSync(join(tmpdir(), 'so-deploy-test-'));
  try {
    for (const path of ['tools', 'data/assets', 'bin']) mkdirSync(join(dir, path), { recursive: true });
    copyFileSync(resolve('tools/deploy.sh'), join(dir, 'tools/deploy.sh'));
    writeFileSync(join(dir, 'package.json'), '{\n  "version": "2.0.0"\n}\n');
    writeFileSync(join(dir, 'data/soldout.sqlite'), 'fixture');
    writeFileSync(join(dir, 'tools/build-kit.sh'), '#!/bin/sh\nexit "$KIT_EXIT"\n');
    const program = (name: string, src: string) => {
      const path = join(dir, 'bin', name);
      writeFileSync(path, '#!/bin/sh\n' + src + '\n');
      chmodSync(path, 0o700);
    };
    program('git', `
case "$1 $2" in
  'remote get-url') echo 'https://example.invalid/repo';;
  'hash-object tools/deploy.sh') echo unchanged;;
esac
exit 0`);
    program('docker', `
case "$1 $2 $3" in
  'compose ps -a') echo container-fixture;;
  'inspect -f '* ) printf '/data/assets|%s\\n' "$MOUNT";;
esac
exit 0`);
    program('curl', 'exit 0');
    const args = [join(dir, 'tools/deploy.sh'), ...(kit ? ['--kit'] : []), ...(dry ? ['--dry-run'] : [])];
    return spawnSync('sh', args, {
      cwd: dir, encoding: 'utf8', timeout: 10_000,
      env: { PATH: join(dir, 'bin') + ':' + process.env.PATH, HOME: dir, BACKUP_ROOT: join(dir, 'backup'),
        KIT_EXIT: String(kitExit), MOUNT: join(dir, wrongMount ? 'other-assets' : 'data/assets') },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('キット作成に失敗してもサービスは起動し、反映完了として扱わない', { skip: process.platform === 'win32' }, () => {
  const r = deploy(1);
  assert.match(r.stdout, /docker compose up -d/);
  assert.match(r.stderr, /キットの作成に失敗しました/);
  assert.notEqual(r.status, 0);
  assert.doesNotMatch(r.stdout, /できました:/);
});

test('キットを使わないマウント先だったときもサービスは起動し、反映完了として扱わない', { skip: process.platform === 'win32' }, () => {
  const r = deploy(0, true);
  assert.match(r.stdout, /docker compose up -d/);
  assert.match(r.stderr, /キットは作りません/);
  assert.notEqual(r.status, 0);
  assert.doesNotMatch(r.stdout, /できました:/);
});

test('正常なキット更新・通常の更新は完了とし、dry-run はキット作成を実行しない', { skip: process.platform === 'win32' }, () => {
  for (const r of [deploy(0), deploy(1, false, false)]) {
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /できました:/);
  }
  const r = deploy(1, false, true, true);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /キットの作成に失敗しました/);
  assert.doesNotMatch(r.stdout, /できました:/);
});
