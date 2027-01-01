import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { accountFingerprint, createAuthStore } from '../src/main/authStore.js';
import { authLockFileName, createWorkBuddyHost } from '../src/main/shim.js';
import { createController } from '../src/main/controller.js';

const root = resolve(fileURLToPath(import.meta.url), '..', '..');
const vendorIndex = join(root, 'vendor', 'upstream', 'index.mjs');

async function withTempDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'mir-workbuddy-acct-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const AUTH_A = {
  type: 'oauth',
  access: 'ACCESS-TOKEN-A-0001',
  refresh: 'REFRESH-TOKEN-A-0001',
  expires: 1_800_000_000_000,
  uid: 'uid-0000000001',
  accountId: 'Alice',
  source: 'browser'
};

const AUTH_B = {
  type: 'oauth',
  access: 'ACCESS-TOKEN-B-0002',
  refresh: 'REFRESH-TOKEN-B-0002',
  expires: 1_800_000_000_000,
  uid: 'uid-0000000002',
  accountId: 'Bob',
  source: 'browser'
};

// ---- authStore v2 ------------------------------------------------------------------

test('authStore migrates a v1 auth.json to v2 on load and keeps both accounts afterwards', async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, 'auth.json');
    writeFileSync(file, JSON.stringify({ version: 1, auth: AUTH_A, updatedAt: '2026-01-01T00:00:00.000Z' }, null, 2), 'utf8');

    const store = createAuthStore({ dir });
    store.load();
    assert.deepEqual(store.getAuth(), AUTH_A, 'v1 auth must still be readable');
    assert.equal(store.currentAccountId(), accountFingerprint(AUTH_A));

    // 迁移落盘为 v2
    const migrated = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(migrated.version, 2);
    assert.equal(migrated.currentId, accountFingerprint(AUTH_A));
    assert.deepEqual(Object.keys(migrated.accounts), [accountFingerprint(AUTH_A)]);
    assert.equal(migrated.accounts[accountFingerprint(AUTH_A)].auth.uid, AUTH_A.uid);
    assert.equal((await stat(file)).mode & 0o777, 0o600, 'auth.json must stay 0600');

    // 再登录一个账号：两个账号并存，当前切到新账号
    store.setAuth(AUTH_B);
    assert.equal(store.listAccounts().length, 2);
    assert.equal(store.currentAccountId(), accountFingerprint(AUTH_B));
    assert.deepEqual(store.getAuth(accountFingerprint(AUTH_A)), AUTH_A, 'the first account is still readable by key');
    assert.deepEqual(store.getAuth(), AUTH_B);

    // 显式按账号写入（上游续期写回）不切换当前账号
    const renewedA = { ...AUTH_A, access: 'ACCESS-TOKEN-A-0001-renewed' };
    store.setAuth(renewedA, accountFingerprint(AUTH_A));
    assert.equal(store.currentAccountId(), accountFingerprint(AUTH_B), 'updating another account must not steal the current slot');
    assert.equal(store.getAuth(accountFingerprint(AUTH_A)).access, renewedA.access);

    // select / rename
    store.select(accountFingerprint(AUTH_A));
    assert.equal(store.currentAccountId(), accountFingerprint(AUTH_A));
    assert.equal(store.rename(accountFingerprint(AUTH_A), '  工作号  '), '工作号');
    assert.equal(store.listAccounts().find((a) => a.id === accountFingerprint(AUTH_A)).label, '工作号');
    assert.throws(() => store.select('nope'), /unknown WorkBuddy account/);
    assert.throws(() => store.rename('nope', 'x'), /unknown WorkBuddy account/);

    // 移除当前账号：自动切到剩下那个；再移除最后一个就删掉 auth.json
    store.clear(accountFingerprint(AUTH_A));
    assert.equal(store.currentAccountId(), accountFingerprint(AUTH_B));
    assert.equal(store.listAccounts().length, 1);
    assert.equal(existsSync(file), true);

    store.clear();
    assert.equal(store.getAuth(), null);
    assert.equal(existsSync(file), false, 'removing the last account removes auth.json');
  });
});

test('authStore v2 keeps 0600/atomic writes and disk-refresh semantics across stores', async () => {
  await withTempDir(async (dir) => {
    const storeA = createAuthStore({ dir });
    storeA.load();
    storeA.setAuth(AUTH_A);
    const storeB = createAuthStore({ dir });
    storeB.load();
    assert.deepEqual(storeB.getAuth(), AUTH_A);

    // 另一个 store 新增账号 → A 按 mtime/size 回读，看到两个账号
    storeB.setAuth(AUTH_B);
    assert.equal(storeA.listAccounts().length, 2);
    assert.equal(storeA.currentAccountId(), accountFingerprint(AUTH_B));

    const file = join(dir, 'auth.json');
    const onDisk = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(onDisk.version, 2);
    assert.ok(!JSON.stringify(onDisk).includes('undefined'));
    assert.equal((await stat(file)).mode & 0o777, 0o600);

    // API key 账号按 key 的指纹区分：不同 key 是两个账号，同一 key 归并
    storeA.setAuth({ type: 'api', key: 'wb-key-one' });
    storeA.setAuth({ type: 'api', key: 'wb-key-two' });
    assert.equal(storeA.listAccounts().length, 4);
    storeA.setAuth({ type: 'api', key: 'wb-key-one' });
    assert.equal(storeA.listAccounts().length, 4, 'the same API key must not create a second account');
    assert.notEqual(accountFingerprint({ type: 'api', key: 'wb-key-one' }), accountFingerprint({ type: 'api', key: 'wb-key-two' }));
  });
});

// ---- shim 账号 scope ----------------------------------------------------------------

test('shim: runAsAccount scopes getAuth / client.auth.set / lock to one account and never crosses over', async () => {
  const mod = await import(pathToFileURL(vendorIndex).href);
  await withTempDir(async (dir) => {
    const authStore = createAuthStore({ dir });
    authStore.load();
    authStore.setAuth(AUTH_A);
    authStore.setAuth(AUTH_B); // current = B
    const keyA = accountFingerprint(AUTH_A);
    const keyB = accountFingerprint(AUTH_B);

    const host = await createWorkBuddyHost({ mod, siteId: 'workbuddy', authStore, getOptions: () => ({}), lockTimeoutMs: 500, lockRetryMs: 5 });

    // scope A：getAuth 读 A；scope 外读当前（B）
    const inA = await host.runAsAccount(keyA, () => host.getAuth());
    assert.equal(inA.access, AUTH_A.access);
    assert.equal((await host.getAuth()).access, AUTH_B.access);

    // scope A 里 client.auth.set：只更新 A，当前仍是 B
    const renewedA = { ...AUTH_A, access: 'ACCESS-TOKEN-A-0001-renewed' };
    await host.runAsAccount(keyA, () => host.client.auth.set({ path: { id: 'workbuddy' }, body: renewedA }));
    assert.equal(authStore.getAuth(keyA).access, renewedA.access, 'scoped set must write the scoped account');
    assert.equal(authStore.getAuth(keyB).access, AUTH_B.access, 'the other account must be untouched');
    assert.equal(authStore.currentAccountId(), keyB, 'scoped set must not switch the current account');

    // scope A 里 lock：fn 拿到 A 的 auth，锁文件是 auth.<keyA>.lock
    let seenInA = null;
    let lockFileSeen = '';
    await host.runAsAccount(keyA, () =>
      host.client.auth.lock({ path: { id: 'workbuddy' } }, async (stored) => {
        seenInA = stored;
        lockFileSeen = existsSync(join(dir, authLockFileName(keyA))) ? authLockFileName(keyA) : '';
      })
    );
    assert.equal(seenInA.access, renewedA.access, 'the lock callback must receive the scoped account auth');
    assert.equal(lockFileSeen, `auth.${keyA}.lock`);
    assert.equal(existsSync(join(dir, `auth.${keyA}.lock`)), false, 'the lock file must be released');

    // 两个账号的锁互不阻塞：A 持锁期间 B 仍能拿到锁
    let releaseA;
    const gateA = new Promise((resolveGate) => {
      releaseA = resolveGate;
    });
    let aStarted = false;
    const lockA = host.runAsAccount(keyA, () =>
      host.client.auth.lock({ path: { id: 'workbuddy' } }, async () => {
        aStarted = true;
        await gateA;
      })
    );
    while (!aStarted) await new Promise((r) => setTimeout(r, 5));
    assert.equal(existsSync(join(dir, `auth.${keyA}.lock`)), true);
    assert.equal(existsSync(join(dir, `auth.${keyB}.lock`)), false, 'a different account must use a different lock file');
    let seenInB = null;
    await host.runAsAccount(keyB, () =>
      host.client.auth.lock({ path: { id: 'workbuddy' } }, async (stored) => {
        seenInB = stored;
      })
    );
    assert.equal(seenInB.access, AUTH_B.access, 'account B lock must not wait for account A');
    releaseA();
    await lockA;
    assert.equal(existsSync(join(dir, `auth.${keyA}.lock`)), false);

    // 无 scope 的 set（例如网关转发时的续期）：写到当前账号（B），不会凭空多出第三个账号
    await host.client.auth.set({ path: { id: 'workbuddy' }, body: { type: 'oauth', access: 'ACCESS-B-RENEWED', refresh: 'REFRESH-B-RENEWED', expires: 1_900_000_000_000 } });
    assert.equal(authStore.listAccounts().length, 2, 'a scope-less renewal must update the current account, not add a new one');
    assert.equal(authStore.getAuth(keyB).access, 'ACCESS-B-RENEWED');
    assert.equal(authStore.getAuth(keyA).access, renewedA.access, 'the other account must stay untouched');
  });
});

// ---- controller 多账号 ---------------------------------------------------------------

function createFakeCtx() {
  const storeMap = new Map();
  const events = [];
  return {
    store: {
      get: (k) => storeMap.get(k),
      set: (k, v) => storeMap.set(k, v),
      delete: (k) => storeMap.delete(k)
    },
    ipc: {
      registerHandler: () => {},
      registerOn: () => {},
      send: (channel, payload) => events.push({ channel, payload })
    },
    paths: { userData: '', home: '', pluginsDir: '', pluginDir: root },
    shell: { openExternal: async () => {} },
    authWindow: { open: async () => ({ url: null, cancelled: true }) },
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    events,
    storeMap
  };
}

async function withController(fn) {
  const dataDir = await mkdtemp(join(tmpdir(), 'mir-workbuddy-ctl2-'));
  const ctx = createFakeCtx();
  const controller = createController({
    ctx,
    dataDir,
    pluginDir: root,
    fetchImpl: async () => {
      throw new Error('offline in tests');
    },
    logger: ctx.logger
  });
  try {
    const info = await controller.init();
    return await fn({ controller, ctx, dataDir, info });
  } finally {
    await controller.dispose();
    await rm(dataDir, { recursive: true, force: true });
  }
}

async function waitLogin(controller) {
  for (let i = 0; i < 200; i += 1) {
    const state = await controller.getState();
    if (!state.login.pending) return state.login;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('sign-in did not settle');
}

test('controller: API-key logins add / dedupe accounts, switch current, and state never exposes tokens', async () => {
  await withController(async ({ controller, dataDir }) => {
    controller.loginApiKey('wb-key-alpha');
    controller.loginApiKey('wb-key-beta');
    let state = await controller.getState();
    assert.equal(state.accounts.length, 2);
    const keyOf = (key) => accountFingerprint({ type: 'api', key });
    assert.equal(state.currentAccountId, keyOf('wb-key-beta'));
    assert.equal(state.accounts.find((a) => a.current).id, keyOf('wb-key-beta'));

    // 同一把 key 再登录一次 → 不新增账号，切回该账号
    const res = controller.loginApiKey('wb-key-alpha');
    assert.equal(res.sameAccount, true);
    state = await controller.getState();
    assert.equal(state.accounts.length, 2, 'the same API key must not create a second account');
    assert.equal(state.currentAccountId, keyOf('wb-key-alpha'));

    // state 绝不含任何 token / key 明文
    const serialized = JSON.stringify(state);
    assert.ok(!serialized.includes('wb-key-alpha'), 'state must not expose the API key');
    assert.ok(!serialized.includes('wb-key-beta'), 'state must not expose the API key');
    for (const account of state.accounts) {
      assert.ok(!('auth' in account), 'accounts in state must be describeAuth-shaped, never raw auth');
      assert.equal(account.source, 'key');
      assert.equal(account.accountId, '');
      assert.equal(account.hasRefresh, false);
    }

    // 重命名 / 切换 / 移除
    controller.renameAccount(keyOf('wb-key-alpha'), '工作号');
    state = await controller.getState();
    assert.equal(state.accounts.find((a) => a.id === keyOf('wb-key-alpha')).label, '工作号');

    controller.selectAccount(keyOf('wb-key-beta'));
    assert.equal((await controller.getState()).currentAccountId, keyOf('wb-key-beta'));

    controller.removeAccount(keyOf('wb-key-alpha'));
    state = await controller.getState();
    assert.equal(state.accounts.length, 1);
    assert.equal(state.currentAccountId, keyOf('wb-key-beta'));
    assert.equal(controller.authStore.getAuth(keyOf('wb-key-alpha')), null);
    assert.ok(existsSync(join(dataDir, 'auth.json')), 'the remaining account keeps auth.json');
  });
});

test('controller: oauth sign-ins dedupe by account identity (upstream same()) instead of overwriting blindly', async () => {
  await withController(async ({ controller }) => {
    const cur = controller.getCurrent();
    const methods = cur.host.hooks.auth.methods;
    const index = methods.findIndex((m) => m.type === 'oauth');
    assert.ok(index >= 0);
    const original = methods[index].authorize;
    const signIn = (uid, accountId, access) => ({
      url: '',
      instructions: '',
      async callback() {
        return { type: 'success', access, refresh: `refresh-${uid}`, expires: Date.now() + 3600_000, uid, accountId, source: 'browser' };
      }
    });
    try {
      methods[index].authorize = async () => signIn('uid-1', 'Alice', 'access-1');
      await controller.startLogin({ index });
      let login = await waitLogin(controller);
      assert.equal(login.sameAccount, false);
      assert.equal((await controller.getState()).accounts.length, 1);

      methods[index].authorize = async () => signIn('uid-2', 'Bob', 'access-2');
      await controller.startLogin({ index });
      login = await waitLogin(controller);
      assert.equal(login.sameAccount, false, 'a different uid is a new account');
      let state = await controller.getState();
      assert.equal(state.accounts.length, 2);
      assert.equal(state.currentAccountId, accountFingerprint({ uid: 'uid-2' }));

      // 同一个 uid 再登录 → 覆盖原账号，不新增
      methods[index].authorize = async () => signIn('uid-1', 'Alice', 'access-1-renewed');
      await controller.startLogin({ index });
      login = await waitLogin(controller);
      assert.equal(login.sameAccount, true);
      state = await controller.getState();
      assert.equal(state.accounts.length, 2, 'the same account must be updated in place');
      assert.equal(state.currentAccountId, accountFingerprint({ uid: 'uid-1' }));
      assert.equal(controller.authStore.getAuth(accountFingerprint({ uid: 'uid-1' })).access, 'access-1-renewed');

      const serialized = JSON.stringify(state);
      for (const secret of ['access-1', 'access-2', 'refresh-uid-1', 'refresh-uid-2']) {
        assert.ok(!serialized.includes(secret), `state must not expose ${secret}`);
      }
    } finally {
      methods[index].authorize = original;
    }
  });
});

test('controller: per-account usage snapshots survive logout/removal and authExpired is per account', async () => {
  await withController(async ({ controller, dataDir }) => {
    const keyA = accountFingerprint(AUTH_A);
    const keyB = accountFingerprint(AUTH_B);
    controller.authStore.setAuth(AUTH_A);
    controller.authStore.setAuth(AUTH_B);

    const hooks = controller.getCurrent().host.hooks;
    const originalUsage = hooks.auth.usage;
    try {
      // A 的额度可读 → 写快照；B 先可读、随后变成 expired
      let bExpired = false;
      hooks.auth.usage = async (getAuth) => {
        const auth = await getAuth();
        if (auth?.uid === AUTH_A.uid) {
          return {
            plan: 'Pro',
            windows: [{ name: 'Credits', display: '1,000 / 2,000 credits', used: 50, limit: 2000, amount: 1000, unit: 'credits', resetsAt: '2027-01-01T00:00:00.000Z' }],
            signIn: 'kept'
          };
        }
        if (bExpired) {
          return { error: "WorkBuddy refused this account's sign-in (401); this account is held signed out", signIn: 'expired' };
        }
        return { plan: 'Free plan', windows: [{ name: 'Credits', display: '0 / 500 credits', used: 0, limit: 500, amount: 0, unit: 'credits' }], signIn: 'kept' };
      };

      // A：读额度（显式传账号 key）
      const usageA = await controller.getUsage(keyA);
      assert.equal(usageA.plan, 'Pro');
      assert.equal(usageA.accountId, keyA);
      assert.equal((await controller.getState()).authExpired, false, 'the current account (B) is not expired yet');

      // 快照落盘 0600，且只含展示字段
      const cacheFile = join(dataDir, 'usage-cache.json');
      assert.equal((await stat(cacheFile)).mode & 0o777, 0o600, 'usage-cache.json must be 0600');
      const cached = JSON.parse(readFileSync(cacheFile, 'utf8'));
      assert.equal(cached.accounts[keyA].plan, 'Pro');
      assert.equal(cached.accounts[keyA].windows[0].display, '1,000 / 2,000 credits');
      assert.ok(!JSON.stringify(cached).includes(AUTH_A.access), 'usage cache must never store tokens');

      // B：先正常读一次（写快照）
      const usageBFirst = await controller.getUsage();
      assert.equal(usageBFirst.plan, 'Free plan');

      // B：当前账号，读取返回 expired → 只标记 B，且不覆盖已有快照
      bExpired = true;
      const usageB = await controller.getUsage();
      assert.equal(usageB.signIn, 'expired');
      let state = await controller.getState();
      assert.equal(state.authExpired, true, 'the current account B is expired');
      assert.equal(state.accounts.find((a) => a.id === keyB).expired, true);
      assert.equal(state.accounts.find((a) => a.id === keyB).usage.plan, 'Free plan', 'a failed read must keep the previous snapshot');
      assert.equal(state.accounts.find((a) => a.id === keyA).expired, false, 'account A must not be marked expired');

      // 切到 A → 面板的 authExpired 跟着账号走
      controller.selectAccount(keyA);
      state = await controller.getState();
      assert.equal(state.authExpired, false);
      assert.equal(state.accounts.find((a) => a.id === keyA).usage.plan, 'Pro');
      controller.selectAccount(keyB);
      assert.equal((await controller.getState()).authExpired, true);

      // 移除 A：凭据没了，但额度快照仍在 state.orphanUsage 里
      controller.removeAccount(keyA);
      state = await controller.getState();
      assert.equal(state.accounts.length, 1);
      assert.equal(state.orphanUsage.length, 1);
      assert.equal(state.orphanUsage[0].accountId, keyA);
      assert.equal(state.orphanUsage[0].plan, 'Pro');
      assert.equal(state.orphanUsage[0].windows[0].display, '1,000 / 2,000 credits');
      assert.ok(existsSync(cacheFile), 'removing credentials must not delete the usage snapshot file');
      assert.ok(!JSON.stringify(state).includes(AUTH_A.access));

      // 退出最后一个账号后，状态仍能给出快照（未登录也能看上次额度）
      controller.logout();
      state = await controller.getState();
      assert.equal(state.signedIn, false);
      assert.equal(state.accounts.length, 0);
      assert.equal(state.orphanUsage.length, 2);
      assert.ok(state.orphanUsage.some((o) => o.accountId === keyA && o.windows.length > 0));
      assert.ok(state.orphanUsage.some((o) => o.accountId === keyB && o.plan === 'Free plan'));
    } finally {
      hooks.auth.usage = originalUsage;
    }
  });
});
