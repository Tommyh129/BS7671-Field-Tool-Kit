import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = new URL('../', import.meta.url);
const script = readFileSync(new URL('scripts/upload-testflight.sh', root), 'utf8');
const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : '/bin/bash';
const shellPath = value => value.replaceAll('\\', '/').replace(/^([A-Za-z]):/, (_, drive) => `/${drive.toLowerCase()}`);

function run(options = {}) {
  const directory = mkdtempSync(path.join(tmpdir(), 'testflight-'));
  try {
    for (const folder of ['bin', 'fallback', 'build/ios/ipa']) {
      mkdirSync(path.join(directory, folder), { recursive: true });
    }
    const cli = `#!/bin/bash
printf '%s\\n' "$@"
case "$APP_STORE_CONNECT_PRIVATE_KEY" in *$'\\n'*) echo KEY_NORMALIZED;; *) exit 91;; esac
exit ${options.publishExit ?? 0}
`;
    if (!options.noExecutable) {
      writeFileSync(path.join(directory, options.fallback ? 'fallback' : 'bin', 'app-store-connect'), cli, { mode: 0o755 });
    }
    writeFileSync(path.join(directory, 'bin/python3'), `#!/bin/bash
if [ "$1" = '-m' ]; then
  echo INSTALL_CALLED
  exit ${options.installExit ?? 0}
fi
printf '%s/fallback/app-store-connect\\n' "$PWD"
`, { mode: 0o755 });
    for (let i = 0; i < (options.ipaCount ?? 1); i++) {
      writeFileSync(path.join(directory, `build/ios/ipa/App ${i}.ipa`), 'test');
    }
    return spawnSync(bash, ['--noprofile', '--norc', '-s'], {
      cwd: directory,
      input: script,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${shellPath(directory)}/bin:/usr/bin:/bin`,
        APP_STORE_CONNECT_ISSUER_ID: 'example-issuer',
        APP_STORE_CONNECT_KEY_ID: '',
        APP_STORE_CONNECT_KEY_IDENTIFIER: 'example-key',
        APP_STORE_CONNECT_PRIVATE_KEY: 'private\\nkey',
        ...options.env,
      },
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('uses the PATH executable, preserves IPA spaces and accepts the key ID alias', () => {
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /example-key/);
  assert.match(result.stdout, /build\/ios\/ipa\/App 0\.ipa/);
  assert.match(result.stdout, /KEY_NORMALIZED/);
  assert.match(result.stdout, /@env:APP_STORE_CONNECT_PRIVATE_KEY/);
  assert.doesNotMatch(result.stdout, /INSTALL_CALLED|private\\nkey/);
});

test('installs missing tools and resolves the actual Python scripts directory', () => {
  const result = run({ fallback: true });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /INSTALL_CALLED/);
  assert.match(result.stdout, /--testflight/);
});

test('installation and publishing failures propagate', () => {
  assert.equal(run({ fallback: true, installExit: 23 }).status, 23);
  assert.equal(run({ publishExit: 17 }).status, 17);
});

test('reports a missing executable even if pip reports success', () => {
  const result = run({ noExecutable: true });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /unavailable after installing/);
  assert.doesNotMatch(result.stdout, /Submitting/);
});

test('preserves multiline keys and gives explicit key IDs precedence', () => {
  const result = run({ env: { APP_STORE_CONNECT_KEY_ID: 'explicit-id', APP_STORE_CONNECT_PRIVATE_KEY: 'private\nkey' } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /explicit-id/);
  assert.doesNotMatch(result.stdout, /example-key/);
  assert.match(result.stdout, /KEY_NORMALIZED/);
});

test('missing credentials fail before installation or publication', () => {
  const result = run({ env: { APP_STORE_CONNECT_ISSUER_ID: '' } });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /Set APP_STORE_CONNECT_ISSUER_ID/);
  assert.doesNotMatch(result.stdout, /Submitting|INSTALL_CALLED/);
});

test('missing or ambiguous IPA artifacts fail before uploading', () => {
  for (const ipaCount of [0, 2]) {
    const result = run({ ipaCount });
    assert.equal(result.status, 1);
    assert.match(result.stdout, /Expected exactly one IPA/);
    assert.doesNotMatch(result.stdout, /Submitting/);
  }
});

test('workflow invokes the tested upload script without guessing a Python path', () => {
  const config = require('js-yaml').load(readFileSync(new URL('codemagic.yaml', root), 'utf8'));
  const upload = config.workflows['ios-workflow'].scripts.find(step => step.name === 'Upload to TestFlight');
  assert.equal(upload.script.trim(), 'bash scripts/upload-testflight.sh');
});
