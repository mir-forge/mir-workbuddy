import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  accountFingerprint,
  authLogLine,
  createAuthStore,
  describeAuth,
  maskAccount,
  redactLogText,
  sanitizeAuth
} from '../src/main/authStore.js';

async function withTempDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'mir-workbuddy-auth-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const OAUTH_AUTH = {
  type: 'oauth',
  access: 'ACCESS-TOKEN-v1-abcdef',
  refresh: 'REFRESH-TOKEN-v1-zzzzzz',
  expires: 1_800_000_000_000,
  uid: 'uid-000123456',
  accountId: 'Zhang San',
  source: 'browser'
};

test('authStore writes auth.json with mode 0600, reads it back and clears it', async () => {
  await withTempDir(async (dir) => {
    const store = createAuthStore({ dir });
    store.load();
    assert.equal(store.getAuth(), null);

    store.setAuth(OAUTH_AUTH);
    const file = join(dir, 'auth.json');
    assert.ok(existsSync(file), 'auth.json should exist');
    const st = await stat(file);
    assert.equal(st.mode & 0o777, 0o600, 'auth.json must be 0600');

    const onDisk = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(onDisk.version, 2, 'auth.json must be written in the v2 multi-account shape');
    const key = accountFingerprint(OAUTH_AUTH);
    assert.equal(onDisk.currentId, key);
    assert.equal(onDisk.accounts[key].auth.refresh, OAUTH_AUTH.refresh);
    assert.equal(onDisk.accounts[key].id, key);
    assert.ok(onDisk.updatedAt);

    // a fresh store (new process) reads the same auth back
    const store2 = createAuthStore({ dir });
    store2.load();
    assert.deepEqual(store2.getAuth(), OAUTH_AUTH);

    store2.clear();
    assert.equal(store2.getAuth(), null);
    assert.equal(existsSync(file), false, 'auth.json must be removed on logout');
    assert.equal(createAuthStore({ dir }).load(), null);
  });
});

test('authStore.getAuth re-reads auth.json when another process writes or deletes it', async () => {
  await withTempDir(async (dir) => {
    const store = createAuthStore({ dir });
    store.load();
    store.setAuth(OAUTH_AUTH);
    assert.equal(store.getAuth().access, OAUTH_AUTH.access);

    // 外部写入（另一个进程 / 另一个 store 实例）：mtime 与内容都变了
    const external = {
      type: 'oauth',
      access: 'ACCESS-TOKEN-v2-external-9999',
      refresh: 'REFRESH-TOKEN-v2-external-8888',
      expires: 1_900_000_000_000,
      uid: 'uid-000123456',
      accountId: 'Zhang San',
      source: 'browser'
    };
    const file = join(dir, 'auth.json');
    writeFileSync(file, JSON.stringify({ version: 1, auth: external, updatedAt: new Date().toISOString() }, null, 2), 'utf8');
    assert.equal(store.getAuth().access, external.access, 'getAuth must pick up the externally written auth');
    assert.equal(store.getAuth().refresh, external.refresh);

    // 外部删除 → 视为未登录
    await rm(file, { force: true });
    assert.equal(store.getAuth(), null, 'a deleted auth.json must be treated as signed out');
    assert.equal(store.getRaw(), null);
  });
});

test('authStore API-key auth and desktop marker shapes', async () => {
  await withTempDir(async (dir) => {
    const store = createAuthStore({ dir });
    store.setAuth({ type: 'api', key: 'sk-workbuddy-test', accountId: 'API Key' });
    assert.equal(store.getAuth().type, 'api');
    assert.equal(store.getAuth().key, 'sk-workbuddy-test');

    store.setAuth({ type: 'oauth', access: '', refresh: '', expires: 0, source: 'desktop', accountId: 'desk', uid: 'u-1' });
    assert.equal(store.getAuth().source, 'desktop');

    assert.throws(() => store.setAuth({ type: 'api' }), /malformed/);
    assert.throws(() => store.setAuth({ type: 'oauth', access: '', refresh: '' }), /malformed/);
    assert.throws(() => store.setAuth(null), /malformed/);
  });
});

test('authStore never leaks tokens through logs or panel-facing descriptions', async () => {
  await withTempDir(async (dir) => {
    const lines = [];
    const logger = {
      info: (...a) => lines.push(a.join(' ')),
      warn: (...a) => lines.push(a.join(' ')),
      error: (...a) => lines.push(a.join(' '))
    };
    const store = createAuthStore({ dir, logger });
    store.setAuth(OAUTH_AUTH);

    // corrupt file → warn without content
    await writeFile(join(dir, 'auth.json'), `{"auth":{"type":"oauth","access":"${OAUTH_AUTH.access}`, 'utf8');
    const store2 = createAuthStore({ dir, logger });
    assert.equal(store2.load(), null);

    const desc = describeAuth(OAUTH_AUTH);
    assert.equal(desc.signedIn, true);
    assert.equal(desc.type, 'oauth');
    assert.equal(desc.source, 'browser');
    assert.ok(!JSON.stringify(desc).includes(OAUTH_AUTH.access));
    assert.ok(!JSON.stringify(desc).includes(OAUTH_AUTH.refresh));
    assert.ok(!JSON.stringify(desc).includes('uid-000123456'), 'uid should be truncated to its tail');
    assert.equal(desc.uidTail, '…3456');

    const line = authLogLine(OAUTH_AUTH);
    assert.ok(!line.includes(OAUTH_AUTH.access));
    assert.ok(!line.includes(OAUTH_AUTH.refresh));
    assert.ok(line.includes('fp='));
    assert.equal(line.includes('uid-000123456'), false);

    // redactLogText masks JWT-ish / bearer / sk-style strings
    // (the JWT below is the public jwt.io example, not a real credential)
    const jwt = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk'].join('.');
    const skKey = 'sk-' + 'x'.repeat(24);
    const redacted = redactLogText(`Bearer ${OAUTH_AUTH.access} ${skKey} ${jwt}`);
    assert.ok(!redacted.includes(OAUTH_AUTH.access));
    assert.ok(!redacted.includes(skKey));
    assert.ok(!redacted.includes(jwt));

    const all = lines.join('\n');
    assert.ok(!all.includes(OAUTH_AUTH.access), 'stored token must not be logged');
    assert.ok(!all.includes(OAUTH_AUTH.refresh));

    // fingerprints are stable but not reversible to the uid
    assert.equal(accountFingerprint(OAUTH_AUTH), accountFingerprint({ ...OAUTH_AUTH }));
    assert.notEqual(accountFingerprint(OAUTH_AUTH), 'uid-000123456');
    assert.equal(maskAccount('13800001111'), '13***1');
    // API-key auth has no account name; legacy stored accountId must not surface as a masked string
    const apiDesc = describeAuth({ type: 'api', key: 'sk-workbuddy-test', accountId: 'API Key' });
    assert.equal(apiDesc.source, 'key');
    assert.equal(apiDesc.accountId, '');
    assert.equal(sanitizeAuth({ type: 'oauth', access: 'a' }).access, 'a');
  });
});
