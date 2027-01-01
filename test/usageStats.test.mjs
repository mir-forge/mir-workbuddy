import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MAX_DAYS,
  clearLedgerCache,
  createUsageStats,
  dayKey,
  readMirLedgerSummary,
  stripSitePrefix,
  summarizeLedgerRecords
} from '../src/main/usageStats.js';
import { MAX_SNAPSHOTS, createUsageCache, sanitizeWindows } from '../src/main/usageCache.js';
import { createGateway, createSseUsageSniffer, generateGatewayKey, normalizeUsage } from '../src/main/gateway.js';
import { createController } from '../src/main/controller.js';

const root = resolve(fileURLToPath(import.meta.url), '..', '..');

async function withTempDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'mir-workbuddy-usage-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ---- gateway usage parsing ----------------------------------------------------------

test('normalizeUsage maps OpenAI-style usage fields and ignores empty payloads', () => {
  assert.deepEqual(normalizeUsage({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }), {
    in: 10,
    out: 5,
    cacheRead: 0,
    cacheWrite: 0,
    total: 15
  });
  assert.deepEqual(
    normalizeUsage({ prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 60 } }),
    { in: 100, out: 20, cacheRead: 60, cacheWrite: 0, total: 120 }
  );
  assert.deepEqual(normalizeUsage({ input_tokens: 7, output_tokens: 3, cache_read_input_tokens: 2, cache_creation_input_tokens: 1 }), {
    in: 7,
    out: 3,
    cacheRead: 2,
    cacheWrite: 1,
    total: 10
  });
  assert.equal(normalizeUsage(null), null);
  assert.equal(normalizeUsage({}), null);
  assert.equal(normalizeUsage({ prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }), null);
});

test('createSseUsageSniffer picks up a usage frame split across arbitrary chunk boundaries', () => {
  const frames = [
    `data: ${JSON.stringify({ id: 'x', choices: [{ index: 0, delta: { content: 'hello' } }] })}\n\n`,
    `data: ${JSON.stringify({ id: 'x', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 } })}\n\n`,
    'data: [DONE]\n\n'
  ].join('');
  const bytes = new TextEncoder().encode(frames);
  const sniffer = createSseUsageSniffer();
  // 逐 7 字节喂入（跨行、跨帧切断）
  for (let i = 0; i < bytes.length; i += 7) sniffer.feedBytes(bytes.subarray(i, i + 7));
  sniffer.flush();
  assert.equal(sniffer.usage().total_tokens, 15);
  assert.equal(sniffer.usage().prompt_tokens, 12);
});

test('gateway reports usage through onUsage for streaming and aggregated replies', async () => {
  const MODEL = { id: 'glm-5.3', name: 'GLM-5.3', apiUrl: 'https://copilot.tencent.com/v2', compatible: true };
  const sseText = [
    `data: ${JSON.stringify({ id: 'c1', choices: [{ index: 0, delta: { content: 'hi' } }] })}\n\n`,
    `data: ${JSON.stringify({ id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 } })}\n\n`,
    'data: [DONE]\n\n'
  ].join('');
  const seen = [];
  const apiKey = generateGatewayKey();
  const gateway = createGateway({
    getHost: () => ({
      siteId: 'workbuddy',
      getAuth: async () => ({ type: 'api', key: 'k' }),
      hooks: {
        auth: {
          loader: async () => ({
            fetch: async () =>
              new Response(sseText, { status: 200, headers: { 'content-type': 'text/event-stream' } })
          })
        }
      }
    }),
    listModels: async () => ({ models: [MODEL], unsupported: [] }),
    apiKey,
    onUsage: (entry) => seen.push(entry)
  });
  const started = await gateway.start(0);
  const base = `http://127.0.0.1:${started.port}`;
  try {
    for (const stream of [true, false]) {
      const res = await fetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ model: 'glm-5.3', stream, messages: [{ role: 'user', content: 'hi' }] })
      });
      assert.equal(res.status, 200);
      await res.text();
    }
    assert.equal(seen.length, 2);
    assert.equal(seen[0].stream, true);
    assert.equal(seen[1].stream, false);
    for (const entry of seen) {
      assert.equal(entry.model, 'glm-5.3');
      assert.deepEqual(entry.usage, { in: 4, out: 2, cacheRead: 0, cacheWrite: 0, total: 6 });
      assert.ok(!('messages' in entry), 'usage entries must not carry prompt content');
    }
  } finally {
    await gateway.stop();
  }
});

// ---- usage stats store --------------------------------------------------------------

test('usageStats aggregates by day / model / account, writes 0600 and never stores prompt text', async () => {
  await withTempDir(async (dir) => {
    const stats = createUsageStats({ dir });
    const at = Date.now();
    stats.record({
      model: 'glm-5.3',
      accountKey: 'acct-a',
      usage: { in: 100, out: 20, cacheRead: 60, cacheWrite: 0, total: 120 },
      at,
      prompt: 'SECRET-PROMPT-TEXT' // 必须被忽略
    });
    stats.record({ model: 'glm-5.3', accountKey: 'acct-a', usage: { in: 50, out: 10, cacheRead: 0, cacheWrite: 0, total: 60 }, at });
    stats.record({ model: 'deepseek-v4.1-flash', accountKey: 'acct-b', usage: { in: 7, out: 3, cacheRead: 0, cacheWrite: 0, total: 10 }, at });

    const file = join(dir, 'usage-stats.json');
    assert.equal((await stat(file)).mode & 0o777, 0o600, 'usage-stats.json must be 0600');
    const raw = readFileSync(file, 'utf8');
    assert.ok(!raw.includes('SECRET-PROMPT-TEXT'), 'prompt content must never be stored');

    const summary = stats.summary();
    assert.equal(summary.totals.calls, 3);
    assert.equal(summary.totals.in, 157);
    assert.equal(summary.totals.out, 33);
    assert.equal(summary.totals.cacheRead, 60);
    assert.equal(summary.totals.total, 190);
    assert.equal(summary.days.length, 1);
    assert.equal(summary.days[0].date, dayKey(at));
    assert.equal(summary.byModel.find((m) => m.model === 'glm-5.3').calls, 2);
    assert.equal(summary.byModel.find((m) => m.model === 'glm-5.3').total, 180);
    assert.equal(summary.byAccount.find((a) => a.accountKey === 'acct-a').calls, 2);
    assert.equal(summary.byAccount.find((a) => a.accountKey === 'acct-b').total, 10);
  });
});

test('usageStats prunes old days to the retention window and survives a corrupt file', async () => {
  await withTempDir(async (dir) => {
    const stats = createUsageStats({ dir });
    const base = Date.now() - MAX_DAYS * 24 * 3600 * 1000 * 2;
    for (let i = 0; i < MAX_DAYS + 5; i += 1) {
      stats.record({
        model: 'glm-5.3',
        accountKey: 'acct-a',
        usage: { in: 1, out: 1, cacheRead: 0, cacheWrite: 0, total: 2 },
        at: base + i * 24 * 3600 * 1000
      });
    }
    const summary = stats.summary();
    assert.equal(summary.days.length, MAX_DAYS, 'only the newest MAX_DAYS days are kept');
    assert.equal(summary.totals.calls, MAX_DAYS);

    // 文件被写坏：不抛错，按空数据处理
    writeFileSync(join(dir, 'usage-stats.json'), '{not json', 'utf8');
    const fresh = createUsageStats({ dir });
    assert.equal(fresh.summary().totals.calls, 0);
    fresh.record({ model: 'glm-5.3', accountKey: 'a', usage: { in: 1, out: 1, cacheRead: 0, cacheWrite: 0, total: 2 } });
    assert.equal(fresh.summary().totals.calls, 1);
  });
});

// ---- MIR ledger (read-only cross-check) ---------------------------------------------

test('summarizeLedgerRecords keeps WorkBuddy models only and excludes error records', () => {
  const records = [
    { date: '2026-12-10', modelId: 'workbuddy/glm-5.3', turns: 2, inputTokens: 100, outputTokens: 20, totalTokens: 120, cacheReadTokens: 40, cacheWriteTokens: 5, usageSource: 'response' },
    { date: '2026-12-10', modelId: 'workbuddy-ai/deepseek-v4.1-flash', turns: 1, inputTokens: 10, outputTokens: 5, totalTokens: 15, usageSource: 'usage_update' },
    { date: '2026-12-11', modelId: 'workbuddy/glm-5.3', turns: 1, inputTokens: 0, outputTokens: 4_452_277, totalTokens: 4_452_277, usageSource: 'usage_update', error: true },
    { date: '2026-12-11', modelId: 'deepseek-chat', turns: 3, inputTokens: 999, outputTokens: 999, totalTokens: 1998, usageSource: 'response' },
    { date: '2026-12-12', modelId: 'workbuddy/glm-5.3', turns: 15, inputTokens: 1000, outputTokens: 100, totalTokens: 1100, usageSource: 'legacy' }
  ];
  const out = summarizeLedgerRecords(records);
  assert.equal(out.matched, 3, 'only workbuddy/ + workbuddy-ai/ records without error');
  assert.equal(out.excludedErrors, 1, 'the error record is counted but excluded');
  assert.equal(out.totals.calls, 18);
  assert.equal(out.totals.in, 1110);
  assert.equal(out.totals.out, 125);
  assert.equal(out.totals.total, 1235);
  assert.equal(out.totals.cacheRead, 40);
  assert.equal(out.totals.cacheWrite, 5);
  assert.deepEqual(out.byModel.map((m) => m.model).sort(), ['deepseek-v4.1-flash', 'glm-5.3']);
  assert.equal(out.byModel.find((m) => m.model === 'glm-5.3').calls, 17);
  assert.deepEqual(out.bySource.map((s) => s.usageSource).sort(), ['legacy', 'response', 'usage_update']);
  assert.equal(out.days.length, 2, 'only days with valid WorkBuddy records are kept');
  assert.equal(out.days[0].date, '2026-12-12', 'days are newest first');
  assert.equal(out.days[1].date, '2026-12-10');
  assert.equal(stripSitePrefix('workbuddy-ai/x'), 'x');
  assert.equal(stripSitePrefix('workbuddy/x'), 'x');
  assert.equal(stripSitePrefix('other/x'), 'other/x');
});

test('readMirLedgerSummary is read-only, tolerant of missing / malformed files', async () => {
  clearLedgerCache();
  assert.equal(readMirLedgerSummary('').available, false);
  await withTempDir(async (dir) => {
    assert.equal(readMirLedgerSummary(dir).available, false, 'a missing ledger is not an error');

    const file = join(dir, 'acp-usage-ledger.json');
    const payload = JSON.stringify({
      v: 1,
      records: [
        { date: '2026-12-10', modelId: 'workbuddy/glm-5.3', turns: 1, inputTokens: 10, outputTokens: 5, totalTokens: 15, usageSource: 'response' },
        { date: '2026-12-10', modelId: 'workbuddy/glm-5.3', turns: 1, inputTokens: 0, outputTokens: 999, totalTokens: 999, usageSource: 'usage_update', error: true }
      ]
    });
    await writeFile(file, payload, 'utf8');
    const before = await stat(file);
    clearLedgerCache();
    const summary = readMirLedgerSummary(dir);
    assert.equal(summary.available, true);
    assert.equal(summary.file, 'acp-usage-ledger.json');
    assert.equal(summary.matched, 1);
    assert.equal(summary.excludedErrors, 1);
    assert.equal(summary.totals.total, 15);
    const after = await stat(file);
    assert.equal(after.size, before.size, 'the ledger must never be written by the plugin');
    assert.equal(after.mtimeMs, before.mtimeMs, 'the ledger must never be written by the plugin');
    assert.equal(await readFile(file, 'utf8'), payload);

    await writeFile(file, '{ broken', 'utf8');
    clearLedgerCache();
    assert.equal(readMirLedgerSummary(dir).available, false, 'a malformed ledger must not throw');
  });
});

// ---- usage snapshot cache -----------------------------------------------------------

test('usageCache stores display fields only, enforces 0600 and caps snapshots', async () => {
  await withTempDir(async (dir) => {
    const cache = createUsageCache({ dir });
    cache.set(
      'acct-a',
      {
        plan: 'Pro',
        signIn: 'kept',
        label: '工作号',
        windows: [{ name: 'Credits', display: '1,000 / 2,000 credits', used: 50, limit: 2000, token: 'SHOULD-NOT-BE-STORED' }]
      },
      1_800_000_000_000
    );
    const file = join(dir, 'usage-cache.json');
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    const raw = readFileSync(file, 'utf8');
    assert.ok(!raw.includes('SHOULD-NOT-BE-STORED'), 'only whitelisted window fields are persisted');
    const entry = cache.get('acct-a');
    assert.equal(entry.plan, 'Pro');
    assert.equal(entry.label, '工作号');
    assert.equal(entry.windows[0].display, '1,000 / 2,000 credits');
    assert.equal(entry.windows[0].token, undefined);
    assert.equal(sanitizeWindows(null).length, 0);

    for (let i = 0; i < MAX_SNAPSHOTS + 3; i += 1) {
      cache.set(`acct-${i}`, { plan: 'Free plan', windows: [] }, 1_800_000_000_000 + i);
    }
    assert.equal(cache.list().length, MAX_SNAPSHOTS, 'snapshots are capped (oldest dropped)');
    assert.equal(cache.get('acct-a'), null, 'the oldest snapshot is the one dropped');
    assert.ok(cache.list().every((s) => typeof s.at === 'number' && s.accountId));
  });
});

// ---- controller token stats ---------------------------------------------------------

test('controller: gateway traffic is recorded into usage-stats.json with the current account key', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'mir-workbuddy-ctl4-'));
  const ctx = {
    store: { get: () => undefined, set: () => {}, delete: () => {} },
    ipc: { registerHandler: () => {}, registerOn: () => {}, send: () => {} },
    paths: { userData: '', home: '', pluginsDir: '', pluginDir: root },
    shell: { openExternal: async () => {} },
    authWindow: { open: async () => ({}) },
    logger: { info: () => {}, warn: () => {}, error: () => {} }
  };
  const controller = createController({ ctx, dataDir, pluginDir: root, logger: ctx.logger });
  try {
    const info = await controller.init();
    controller.loginApiKey('wb-key-stats');
    const accountKey = controller.authStore.currentAccountId();
    const hooks = controller.getCurrent().host.hooks;
    const sseText = [
      `data: ${JSON.stringify({ id: 'c1', choices: [{ index: 0, delta: { content: 'ok' } }] })}\n\n`,
      `data: ${JSON.stringify({ id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 30, completion_tokens: 10, total_tokens: 40 } })}\n\n`,
      'data: [DONE]\n\n'
    ].join('');
    hooks.auth.loader = async () => ({
      fetch: async () => new Response(sseText, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    });

    const state = await controller.getState();
    const res = await fetch(`${state.gateway.apiBase}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${state.gateway.apiKey}` },
      body: JSON.stringify({ model: 'glm-5.3', stream: true, messages: [{ role: 'user', content: 'hi' }] })
    });
    assert.equal(res.status, 200);
    await res.text();
    // 给流收尾留一点时间（onUsage 在 finally 里同步触发）
    await new Promise((r) => setTimeout(r, 20));

    const after = await controller.getState();
    const gw = after.tokenStats.gateway;
    assert.equal(gw.totals.calls, 1, 'the gateway must record the call');
    assert.equal(gw.totals.total, 40);
    assert.equal(gw.byModel[0].model, 'glm-5.3');
    assert.equal(gw.byAccount[0].accountKey, accountKey, 'gateway usage is attributed to the current account');
    assert.equal(gw.days.length, 1);
    const raw = readFileSync(join(dataDir, 'usage-stats.json'), 'utf8');
    assert.ok(!raw.includes('"hi"'), 'no prompt content in usage-stats.json');
    assert.equal((await stat(join(dataDir, 'usage-stats.json'))).mode & 0o777, 0o600);
    // 与 MIR 账本分开：ledger 在这台机器上不可用（userData 为空）
    assert.equal(after.tokenStats.ledger.available, false);
  } finally {
    await controller.dispose();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('controller state exposes gateway stats and the read-only MIR ledger separately (never summed)', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'mir-workbuddy-ctl3-'));
  const userData = await mkdtemp(join(tmpdir(), 'mir-workbuddy-ud-'));
  const ledgerFile = join(userData, 'acp-usage-ledger.json');
  writeFileSync(
    ledgerFile,
    JSON.stringify({
      v: 1,
      records: [
        { date: '2026-12-10', modelId: 'workbuddy/glm-5.3', turns: 2, inputTokens: 100, outputTokens: 20, totalTokens: 120, usageSource: 'response' },
        { date: '2026-12-10', modelId: 'workbuddy/glm-5.3', turns: 1, inputTokens: 0, outputTokens: 12345, totalTokens: 12345, usageSource: 'usage_update', error: true },
        { date: '2026-12-10', modelId: 'deepseek-chat', turns: 1, inputTokens: 5, outputTokens: 5, totalTokens: 10, usageSource: 'response' }
      ]
    }),
    'utf8'
  );
  const ctx = {
    store: { get: () => undefined, set: () => {}, delete: () => {} },
    ipc: { registerHandler: () => {}, registerOn: () => {}, send: () => {} },
    paths: { userData, home: '', pluginsDir: '', pluginDir: root },
    shell: { openExternal: async () => {} },
    authWindow: { open: async () => ({}) },
    logger: { info: () => {}, warn: () => {}, error: () => {} }
  };
  const controller = createController({ ctx, dataDir, pluginDir: root, logger: ctx.logger });
  try {
    clearLedgerCache();
    await controller.init();
    const state = await controller.getState();
    const { gateway, ledger } = state.tokenStats;
    assert.ok(gateway && ledger, 'both sources must be present');
    assert.equal(gateway.totals.calls, 0, 'the plugin gateway has not served anything yet');
    assert.equal(ledger.available, true);
    assert.equal(ledger.matched, 1);
    assert.equal(ledger.excludedErrors, 1, 'error records must be excluded');
    assert.equal(ledger.totals.total, 120);
    assert.equal(ledger.byModel[0].model, 'glm-5.3');
    assert.equal(ledger.bySource[0].usageSource, 'response');
    // 两块分开存，绝不相加
    assert.equal(state.tokenStats.gateway.totals.total, 0);
    assert.equal(state.tokenStats.ledger.totals.total, 120);
    // 账本只读
    assert.ok(existsSync(ledgerFile));
    assert.ok(JSON.parse(readFileSync(ledgerFile, 'utf8')).records.length === 3);
  } finally {
    await controller.dispose();
    await rm(dataDir, { recursive: true, force: true });
    await rm(userData, { recursive: true, force: true });
  }
});
