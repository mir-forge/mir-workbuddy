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
    assert.equal(t('modelsFreeOnlyFiltered'), '已开启「仅免费模型」，收费模型已隐藏');
    assert.equal(t('modelContext', { n: '1M' }), '上下文 1M');
    assert.equal(t('modelOutput', { n: '128K' }), '输出 128K');
    assert.equal(t('modelReasoning'), '深度思考');
    assert.equal(t('modelVision'), '支持图片');
    assert.equal(t('checkinDone'), '今日已签到');
    assert.equal(t('usageWindowFallback'), '暂无额度明细');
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
