import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MESSAGES,
  localizeCheckinMessage,
  localizeCreditDisplay,
  localizeError,
  localizeInstruction,
  localizeUsagePlan,
  localizeWindowName,
  modelsGroupHintKey,
  setLocale,
  t
} from '../src/renderer/i18n.js';

function placeholders(text) {
  return [...String(text).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
}

test('zh-CN and en message tables have identical keys, placeholders and non-empty values', () => {
  const zh = Object.keys(MESSAGES['zh-CN']).sort();
  const en = Object.keys(MESSAGES.en).sort();
  assert.deepEqual(en, zh, 'en table must cover every zh-CN key (and vice versa)');
  for (const key of zh) {
    assert.ok(String(MESSAGES['zh-CN'][key]).trim().length > 0, `zh-CN.${key} must not be empty`);
    assert.ok(String(MESSAGES.en[key]).trim().length > 0, `en.${key} must not be empty`);
    assert.deepEqual(
      placeholders(MESSAGES.en[key]),
      placeholders(MESSAGES['zh-CN'][key]),
      `placeholders of "${key}" must match between zh-CN and en`
    );
  }
});

test('zh-CN copy speaks Chinese for previously English labels', () => {
  setLocale('zh-CN');
  try {
    assert.equal(t('loginApi'), 'API 密钥');
    assert.equal(t('accountUid', { tail: '1234' }), 'UID 尾号 1234');
    assert.equal(t('accountSourceKey'), 'API 密钥');
    assert.equal(t('optionsSection'), '开关');
    assert.equal(t('modelsFreeGroup', { count: 3 }), '免费模型（3）');
    assert.equal(t('modelsPaidGroup', { count: 17 }), '收费模型（17）');
    assert.equal(t('modelsGroupHint'), '登录后显示免费 / 收费分组');
    assert.equal(t('modelsGroupNoPrice'), '当前账号未返回价格信息，暂无法区分免费 / 收费');
    assert.equal(t('modelsGroupLiveNoPrice'), '实时模型表未返回价格信息，暂无法区分免费 / 收费');
    assert.equal(t('modelsFreeOnlyFiltered'), '已开启「仅免费模型」，收费模型已隐藏');
    assert.equal(t('snapshotLines', { lines: 42 }), '42 行');
    assert.equal(t('checkinWithDetail', { label: '签到活动未开启', message: '维护中' }), '签到活动未开启：维护中');
    assert.equal(t('riskBanner').includes('官方 API 密钥'), true);
    assert.equal(t('riskBanner').includes('API Key'), false);
    assert.equal(t('wiredNeedLogin'), '请先登录或填写 API 密钥');
    assert.equal('usageSignInExpired' in MESSAGES['zh-CN'], false);
    assert.equal('usageSignInExpired' in MESSAGES.en, false);
    assert.equal(t('modelContext', { n: '1M' }), '上下文 1M');
    assert.equal(t('modelOutput', { n: '128K' }), '输出 128K');
    assert.equal(t('modelReasoning'), '深度思考');
    assert.equal(t('modelVision'), '支持图片');
    assert.equal(t('checkinDone'), '今日已签到');
    assert.equal(t('usageWindowFallback'), '暂无额度明细');
    assert.equal(t('authExpired'), '登录已失效，请重新登录');
    assert.match(t('authExpiredHint'), /WorkBuddy 面板|登录方式/);
  } finally {
    setLocale(null);
  }
});

test('localizeError maps the common upstream English errors to Chinese', () => {
  setLocale('zh-CN');
  try {
    assert.equal(localizeError('not signed in'), '未登录');
    assert.equal(localizeError('API key is empty'), 'API 密钥为空');
    assert.equal(localizeError('sign-in failed'), '登录失败');
    assert.equal(localizeError('a WorkBuddy sign-in is already in progress'), '已有登录进行中，请稍候');
    assert.equal(
      localizeError(
        'WorkBuddy desktop keeps its sign-in encrypted (WorkBuddy 5.6 and later), which magpie can\'t read; sign in with "WorkBuddy account (browser)" instead'
      ),
      'WorkBuddy 桌面端（5.6+）登录信息已加密，本插件无法读取，请改用「浏览器登录」'
    );
    assert.equal(localizeError("WorkBuddy desktop isn't signed in"), '未检测到 WorkBuddy 桌面端的登录状态');
    assert.equal(
      localizeError("WorkBuddy's config: HTTP 502"),
      '读取 WorkBuddy 模型配置失败（HTTP 502）'
    );
    assert.equal(
      localizeError(
        "Not a cloud-hosted enterprise's address: it ends in .sso.copilot.tencent.com, .copilot.qq.com or .sso.codebuddy.cn · 不是云托管企业的域名"
      ),
      '不是云托管企业的域名（应以 .sso.copilot.tencent.com、.copilot.qq.com 或 .sso.codebuddy.cn 结尾）'
    );
    assert.equal(localizeError('mir-workbuddy plugin context not initialized'), '插件上下文未就绪');
    assert.equal(localizeError('operation failed'), '操作失败');
    assert.equal(
      localizeError('this MIR build does not expose acpGetHarnessConfig / acpSetHarnessConfig'),
      '当前 MIR 版本不支持模型配置接口'
    );
    assert.equal(
      localizeError("WorkBuddy didn't confirm the sign-in within 5 minutes; sign in again"),
      'WorkBuddy 在 5 分钟内未确认登录，请重新登录'
    );
    assert.equal(
      localizeError(
        'installed 0.2.104 but activating it failed (kept vendor): boom'
      ),
      '已安装 0.2.104，但启用失败（当前保持：内置版）：boom'
    );
    assert.equal(
      localizeError('activating 0.2.104 failed (kept 0.2.103): boom'),
      '启用 0.2.104 失败（当前保持：0.2.103）：boom'
    );
    assert.equal(
      localizeError('snapshot 0.2.104 is not usable: bad tarball'),
      '快照 0.2.104 不可用：bad tarball'
    );
    assert.equal(
      localizeError(
        'cannot read @magpie-community/opencode-workbuddy-auth metadata from any registry: offline'
      ),
      '无法从任何 registry 读取 @magpie-community/opencode-workbuddy-auth 的元数据：offline'
    );
  } finally {
    setLocale(null);
  }
});

test('localizeError leaves English text alone under the en locale', () => {
  setLocale('en');
  try {
    assert.equal(localizeError('not signed in'), 'not signed in');
    assert.equal(localizeInstruction('Sign in to WorkBuddy in the browser; this finishes by itself.'),
      'Sign in to WorkBuddy in the browser; this finishes by itself.');
    assert.equal(localizeUsagePlan('Free plan'), 'Free plan');
    assert.equal(localizeWindowName('Credits'), 'Credits');
    assert.equal(localizeCreditDisplay('12.5 credits'), '12.5 credits');
  } finally {
    setLocale(null);
  }
});

test('localizeInstruction / plan / window name / credit display / checkin message map to Chinese', () => {
  setLocale('zh-CN');
  try {
    assert.equal(
      localizeInstruction('Sign in to WorkBuddy in the browser; this finishes by itself.'),
      '请在浏览器中登录 WorkBuddy，完成后会自动结束。'
    );
    assert.equal(
      localizeInstruction('Uses the account WorkBuddy desktop is signed in to.'),
      '将使用本机 WorkBuddy 桌面端当前登录的账号。'
    );

    assert.equal(localizeUsagePlan('Free plan'), '免费套餐');
    assert.equal(localizeUsagePlan('Pro'), '专业版 (Pro)');
    assert.equal(localizeUsagePlan('Enterprise'), '企业版');
    assert.equal(localizeUsagePlan('Custom plan'), 'Custom plan');

    assert.equal(localizeWindowName('Credits'), '套餐基础积分');
    assert.equal(localizeWindowName('Extra credits'), '额外积分');
    assert.equal(localizeWindowName('Total credits'), '总积分');
    assert.equal(localizeWindowName('Prepaid credits'), '预付积分');
    assert.equal(localizeWindowName('deepseek-v4.1-flash tokens (est.)'), 'deepseek-v4.1-flash token 额度（估算）');
    assert.equal(localizeWindowName('kimi-k3.2-flash tokens'), 'kimi-k3.2-flash token 额度');
    assert.equal(localizeWindowName('something else (est.)'), 'something else（估算）');

    assert.equal(localizeCreditDisplay('12.5 credits'), '12.5 积分');
    assert.equal(localizeCreditDisplay('1,000 / 2,000'), '1,000 / 2,000');

    assert.equal(localizeCheckinMessage('not signed in'), '未登录');
    assert.equal(
      localizeCheckinMessage('check-in needs a signed-in account, not an API key'),
      '签到需要已登录的账号，API 密钥不支持签到'
    );
    assert.equal(
      localizeCheckinMessage("WorkBuddy's check-in takes WorkBuddy's own app"),
      '签到需要使用 WorkBuddy 官方客户端'
    );
  } finally {
    setLocale(null);
  }
});

test('localizeError covers upstream/manager sign-in, usage, check-in, upstream and network errors', () => {
  setLocale('zh-CN');
  try {
    assert.equal(
      localizeError("WorkBuddy refused this account's sign-in (401); refresh refused. Sign in to it again in magpie: Providers → WorkBuddy → this account's Sign in again."),
      'WorkBuddy 拒绝了该账号的登录（401，刷新令牌被拒）。请在 MIR 的 WorkBuddy 面板重新登录该账号'
    );
    assert.equal(
      localizeError("WorkBuddy refused this account's sign-in (401) without an invalid_token challenge. Sign in to WorkBuddy desktop again; magpie reads its sign-in on the next request."),
      'WorkBuddy 拒绝了该账号的登录（401，无 invalid_token 质询）。请在 WorkBuddy 桌面端重新登录（MIR 会在下一次请求时读取桌面端的登录状态）'
    );
    const heldSignedOut = localizeError(
      "WorkBuddy refused this account's sign-in (401); it refused the refresh token too (12153: invalid_grant: refresh token revoked), first at 2027-01-01 09:49:28 +08:00; not sent to WorkBuddy: this account is held signed out until it is signed in again. Sign in to it again in magpie: Providers → WorkBuddy → this account's Sign in again."
    );
    assert.equal(
      heldSignedOut,
      'WorkBuddy 拒绝了该账号的登录（401，刷新令牌已被吊销）。该账号已被暂停使用，请在 MIR 的 WorkBuddy 面板重新登录。'
    );
    assert.ok(!/magpie/i.test(heldSignedOut), 'held-signed-out message must not point at magpie');
    assert.equal(localizeError('refresh token revoked'), '刷新令牌已被吊销，请在 MIR 的 WorkBuddy 面板重新登录');
    assert.equal(
      localizeError('this account is held signed out until it is signed in again'),
      '该账号已被暂停使用，请在 MIR 的 WorkBuddy 面板重新登录'
    );
    assert.equal(
      localizeError('WorkBuddy answered the usage read with a 401 without an invalid_token challenge; no refresh was spent on this read and the sign-in is kept'),
      'WorkBuddy 读取额度时返回 401（无 invalid_token 质询）；本次没有消耗刷新令牌，登录状态保持'
    );
    assert.equal(
      localizeError('WorkBuddy answered the usage read with a 401 on the already-saved token too; the sign-in is kept'),
      'WorkBuddy 读取额度时返回 401（已保存的令牌也同样被拒）；登录状态保持'
    );
    assert.equal(
      localizeError('This check-in was blocked for security reasons. Please try again later.'),
      '本次签到被安全风控拦截，请稍后再试'
    );
    assert.equal(
      localizeCheckinMessage('check-in: unreadable reply <html>garbage'),
      '签到：无法解析的回复：<html>garbage'
    );
    assert.equal(localizeError('error 10001: uid or enterpriseID is empty'), '错误 10001：uid 或 enterpriseID 为空');
    assert.equal(localizeError('error 10086'), '错误 10086');
    assert.equal(
      localizeError('WorkBuddy refused this API key (401). Check the key at https://www.workbuddy.cn/keys, then add it again in magpie: Providers → WorkBuddy.'),
      'WorkBuddy 拒绝了该 API 密钥（401）。请在 https://www.workbuddy.cn/keys 检查密钥，然后在 MIR 的 WorkBuddy 面板重新添加 API 密钥。'
    );

    // upstream / manager
    assert.equal(localizeError('tarball download failed: HTTP 503'), 'tarball 下载失败（HTTP 503）');
    assert.equal(localizeError('tarball integrity check failed (sha512-abc)'), 'tarball 完整性校验失败（sha512-abc）');
    assert.equal(
      localizeError('upstream 0.2.105 failed instantiation check: upstream hooks incomplete (upstream contract changed?): missing config, chat.headers'),
      '上游 0.2.105 实例化自检失败：上游 hook 不完整（上游契约可能已变更）：缺少 config, chat.headers'
    );
    assert.equal(localizeError('registry returned 0.2.104, expected 0.2.105'), 'registry 返回版本 0.2.104，期望 0.2.105');
    assert.equal(localizeError('snapshot 0.2.105 is not installed'), '快照 0.2.105 未安装');
    assert.equal(localizeError('https://registry.npmjs.org answered HTTP 503'), 'https://registry.npmjs.org 返回 HTTP 503');
    assert.equal(localizeError('invalid upstream version: "bad"'), '无效的上游版本："bad"');
    assert.equal(localizeError('upstream index.mjs not found: /tmp/x/index.mjs'), '未找到上游 index.mjs：/tmp/x/index.mjs');
    assert.equal(
      localizeError('upstream hooks incomplete (upstream contract changed?): missing config, auth.methods'),
      '上游 hook 不完整（上游契约可能已变更）：缺少 config, auth.methods'
    );
    assert.equal(localizeError('upstream module does not export WorkBuddyAuthPlugin()'), '上游模块未导出 WorkBuddyAuthPlugin()');
    assert.equal(localizeError('version is required'), '缺少版本号');

    // login
    assert.equal(localizeError('upstream authorize() returned no callback'), '上游 authorize() 未返回回调信息');
    assert.equal(localizeError('login method index is required'), '缺少登录方式序号');
    assert.equal(
      localizeError('this is an API-key method; use workbuddy:login:api'),
      '这是 API 密钥登录方式，请改用 workbuddy:login:api'
    );

    // network
    assert.equal(localizeError('fetch failed'), '网络请求失败');
    assert.equal(localizeError('timeout of 15000ms exceeded'), '请求超时（15000ms）');
    assert.equal(localizeError('This operation was aborted.'), '操作已中止');

    // unknown still falls back to the original text
    assert.equal(localizeError('completely unknown failure'), 'completely unknown failure');
  } finally {
    setLocale(null);
  }
});

test('localizeError keeps new upstream/network messages in English under the en locale', () => {
  setLocale('en');
  try {
    assert.equal(localizeError('tarball download failed: HTTP 503'), 'tarball download failed: HTTP 503');
    assert.equal(localizeError('fetch failed'), 'fetch failed');
    assert.equal(localizeError('timeout of 15000ms exceeded'), 'timeout of 15000ms exceeded');
    assert.equal(localizeError('error 10001: uid or enterpriseID is empty'), 'error 10001: uid or enterpriseID is empty');
  } finally {
    setLocale(null);
  }
});

test('modelsGroupHintKey picks the right hint by sign-in / live / liveError state', () => {
  assert.equal(modelsGroupHintKey({ grouped: true, signedIn: true, live: true }), '');
  assert.equal(modelsGroupHintKey({ grouped: false, signedIn: false, live: false }), 'modelsGroupHint');
  assert.equal(modelsGroupHintKey({ grouped: false, signedIn: true, live: false, liveError: null }), 'modelsGroupNoPrice');
  assert.equal(modelsGroupHintKey({ grouped: false, signedIn: true, live: true, liveError: null }), 'modelsGroupLiveNoPrice');
  assert.equal(modelsGroupHintKey({ grouped: false, signedIn: true, live: false, liveError: 'boom' }), '');
});
