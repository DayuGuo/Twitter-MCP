import test from 'node:test';
import assert from 'node:assert/strict';
import { ownerSetting, workersOrigin } from '../scripts/setup.mjs';

test('numeric IDs and prefixed handles preserve account identity', () => {
  assert.deepEqual(ownerSetting('0001'), { OWNER_X_HANDLE: '0001' });
  assert.deepEqual(ownerSetting('12345'), { OWNER_X_ID: '12345' });
  assert.deepEqual(ownerSetting('@12345'), { OWNER_X_HANDLE: '12345' });
  assert.deepEqual(ownerSetting('@Example'), { OWNER_X_HANDLE: 'example' });
  assert.throws(() => ownerSetting('@no spaces'));
});

test('obtain the production URL for the intended worker, skipping preview hosts', () => {
  assert.equal(workersOrigin('Preview https://random-worker.example.workers.dev\nhttps://worker.example.workers.dev', 'worker'), 'https://worker.example.workers.dev');
  assert.throws(() => workersOrigin('https://worker.example.other.workers.dev', 'worker'));
});

import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

function installer(t, existingTag = null, missingCode = '10007') {
  const dir = mkdtempSync(join(tmpdir(), 'twitter-mcp-install-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'scripts'));
  mkdirSync(join(dir, 'node_modules/wrangler/bin'), { recursive: true });
  copyFileSync(new URL('../scripts/setup.mjs', import.meta.url), join(dir, 'scripts/setup.mjs'));
  copyFileSync(new URL('../wrangler.jsonc', import.meta.url), join(dir, 'wrangler.jsonc'));
  if (existingTag) writeFileSync(join(dir, 'remote-tag'), existingTag);
  writeFileSync(join(dir, 'node_modules/wrangler/bin/wrangler.js'), `
    const fs = require('node:fs');
    const [command, ...args] = process.argv.slice(2);
    if (command === 'whoami') console.log(JSON.stringify({ accounts: [{id: 'example-account'}] }));
    else if (command === 'versions') {
      if (!fs.existsSync('remote-tag')) { console.error('[code: ${missingCode}]'); process.exit(1); }
      console.log(JSON.stringify([{ annotations: { 'workers/tag': fs.readFileSync('remote-tag', 'utf8') } }]));
    } else if (command === 'deploy') {
      const cfg = JSON.parse(fs.readFileSync(args[args.indexOf('--config') + 1]));
      fs.appendFileSync('deploy-calls', JSON.stringify(cfg.vars) + '\\n');
      fs.writeFileSync('remote-tag', args[args.indexOf('--tag') + 1]);
      console.log('https://' + cfg.name + '.fixture.workers.dev');
    } else process.exit(1);
  `);
  const invoke = (...args) => spawnSync(process.execPath, ['scripts/setup.mjs', ...args], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: 'example-account' },
  });
  return { dir, invoke };
}

test('first installation assigns the real X callback and resumes with the same owner and origin', (t) => {
  const { dir, invoke } = installer(t);
  const first = invoke('deploy', '--name', 'test-reader', '--owner', '@reader');
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /https:\/\/test-reader\.fixture\.workers\.dev\/oauth\/x\/callback/);
  const resume = invoke('deploy');
  assert.equal(resume.status, 0, resume.stderr);
  const calls = readFileSync(join(dir, 'deploy-calls'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[1], calls[2]);
  assert.equal(calls[1].OWNER_X_HANDLE, 'reader');
  assert.equal(calls[1].PUBLIC_ORIGIN, 'https://test-reader.fixture.workers.dev');
  assert.equal(invoke('deploy', '--owner', '@another').status, 1);
});

test('a missing worker reported as 10090 can still be created', (t) => {
  const { invoke } = installer(t, null, '10090');
  const first = invoke('deploy', '--name', 'test-reader', '--owner', '@reader');
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /https:\/\/test-reader\.fixture\.workers\.dev\/mcp/);
});

test('an existing unmanaged Worker is left untouched', (t) => {
  const { dir, invoke } = installer(t, 'unrelated-project');
  const result = invoke('deploy', '--name', 'test-reader', '--owner', '@reader');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /already exists/);
  assert.equal(existsSync(join(dir, 'deploy-calls')), false);
  assert.equal(existsSync(join(dir, '.setup/state.json')), false);
});
