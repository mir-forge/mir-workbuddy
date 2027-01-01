/**
 * 极简 zh-CN / en 文案表（MIR 插件 API 没有 i18n 注册表，插件自带字符串）。
 * 跟随 MIR 的界面语言（`ctx.app.stores.settings.settings.language`，每次 `t()` 实时读取），
 * 取不到时回退 `navigator.language`。
 */

export const MESSAGES = {
  'zh-CN': {
    title: 'WorkBuddy',
    subtitle: '大模型接入',
    refresh: '刷新',
    refreshing: '刷新中…',
    riskBanner:
      '非官方第三方客户端：基于 @magpie-community/opencode-workbuddy-auth（MIT）复用，模拟 WorkBuddy 客户端行为，可能违反服务方条款、存在账号被限流/封禁风险；仅供个人学习研究，风险自负，推荐优先使用官方 API 密钥。',

    connSection: '连接',
    signedIn: '已登录',
    notSignedIn: '未登录',
    authExpired: '登录已失效，请重新登录',
    authExpiredHint: 'WorkBuddy 已吊销该账号的登录状态，请使用下面的登录方式重新登录。',
    signInHint: '尚未登录 WorkBuddy。选一种方式登录后即可拉取模型。',
    loginBrowser: '浏览器登录',
    loginDesktop: '桌面端签入',
    loginApi: 'API 密钥',
    loginEnterprise: '企业版',
    loginApiPlaceholder: '粘贴 WorkBuddy API 密钥',
    loginApiSave: '保存密钥',
    loginEnterprisePlaceholder: '企业版登录域名，如 acme.sso.copilot.tencent.com',
    loginEnterpriseStart: '企业版登录',
    loginPending: '等待浏览器完成登录…（最多 5 分钟）',
    loginInstructionBrowser: '请在浏览器中登录 WorkBuddy，完成后会自动结束。',
    loginInstructionDesktop: '将使用本机 WorkBuddy 桌面端当前登录的账号。',
    loginOpenAgain: '重新打开登录页',
    loginCancel: '取消',
    loginDesktopHint: '使用本机 WorkBuddy 桌面端的签入状态；需要本机已安装并登录桌面端（5.6+ 加密保存则读不到，请改用浏览器登录）。',
    logout: '登出',
    loginFailed: '登录失败：{error}',
    loginSameAccount: '该账号已登录（未重复添加）',
    desktopMissingDesktop: '未检测到 WorkBuddy 桌面端签入（或桌面端加密保存了 token），请改用浏览器登录或 API 密钥。',

    accountSourceBrowser: '浏览器登录',
    accountSourceDesktop: '桌面端签入',
    accountSourceKey: 'API 密钥',
    accountExpires: '过期于 {time}',
    accountUid: 'UID 尾号 {tail}',

    accountsSection: '账号',
    accountsEmpty: '还没有登录任何账号',
    accountCurrentTag: '当前',
    accountExpiredTag: '已失效',
    accountUse: '设为当前',
    accountRemove: '移除',
    accountRemoveConfirm: '再点一次确认移除',
    accountRename: '重命名',
    accountRenameSave: '保存',
    accountRenameCancel: '取消',
    accountRenamePlaceholder: '账号名称（仅本地显示）',
    accountAddHint: '用下面的登录方式登录新账号会自动加入账号列表；同一账号不会重复添加（会覆盖原账号）。',
    accountDesktopSingleton: '桌面端签入是单例：只读本机桌面端当前账号，无法与浏览器登录的多账号并存。',
    accountUsageNever: '还没有读取过额度',
    accountUsageAt: '额度读取于 {time}',
    accountUsageStale: '上次读取 {time}（已失效）',
    accountUsageDetail: '额度明细',
    accountUsageHide: '收起明细',
    accountUsageApiKey: 'API Key 无法查询额度',
    accountUsageRemovedSnapshot: '已移除凭据，下面是上次读取的额度快照（{time}）',
    accountUsageExpired: '登录已失效，请重新登录后再查额度',

    optionsSection: '开关',
    modelsSection: '模型',
    modelsSelected: '已选 {selected} / 共 {total}',
    selectAll: '全选',
    selectNone: '清空',
    refreshModels: '刷新模型',
    liveModels: '实时',
    staticModels: '内置表',
    freeTag: '免费',
    modelContext: '上下文 {n}',
    modelOutput: '输出 {n}',
    modelReasoning: '深度思考',
    modelVision: '支持图片',
    modelsFreeGroup: '免费模型（{count}）',
    modelsPaidGroup: '收费模型（{count}）',
    modelsGroupHint: '登录后显示免费 / 收费分组',
    modelsGroupNoPrice: '当前账号未返回价格信息，暂无法区分免费 / 收费',
    modelsGroupLiveNoPrice: '实时模型表未返回价格信息，暂无法区分免费 / 收费',
    modelsFreeOnlyFiltered: '已开启「仅免费模型」，收费模型已隐藏',
    modelUnsupported: '暂不支持',
    claudeNote: 'Claude 系模型走 Anthropic /v1/messages 协议，MIR Harness 只支持 OpenAI 兼容接口 → 暂不支持（待协议翻译）。',
    speechNote: '语音类模型（TTS / 转写）不是 chat 模型，未列入。',
    liveErrorLine: '实时模型表读取失败（用内置表）：{error}',
    noModels: '没有可用模型',

    wireSection: '接入 MIR',
    wireButton: '一键接入 MIR Harness',
    wireDefaultLabel: '同时设为默认模型：',
    wireDefaultNone: '不修改',
    wiredOk: '已接入 {count} 个模型（workbuddy/*），到 设置 → 模型与密钥 里可见',
    wiredRemoved: '（已从 Harness 配置移除 {count} 个旧条目）',
    wiredNeedLogin: '请先登录或填写 API 密钥',
    wiredNeedSelection: '请至少勾选一个模型',
    wiredNeedGateway: '网关未启动，无法接入',
    wiredError: '接入失败：{error}',
    wiredCurrent: '当前已接入：{count} 个模型 → {apiBase}',
    wiredNone: '尚未接入 MIR Harness',
    gatewayLine: '本地网关：{apiBase}（仅 127.0.0.1）',
    gatewayDown: '本地网关未启动',
    unwireButton: '取消接入（移除 workbuddy/* 模型）',

    usageSection: '额度',
    usageRefresh: '查额度',
    usageLoading: '查询中…',
    usagePlan: '套餐：{plan}',
    usagePlanFree: '免费套餐',
    usagePlanPro: '专业版 (Pro)',
    usagePlanEnterprise: '企业版',
    usageEmpty: '没有额度窗口信息',
    usageWindowFallback: '暂无额度明细',
    usageRunsOut: '用完',
    usageRefreshNeedAccount: '没有可查询的账号（未登录）',
    usageRefreshApiKey: 'API Key 无法查询额度',
    usageRefreshExpired: '登录已失效，请重新登录后再查',
    usageSnapshotNote: '退出登录 / 移除账号后仍可查看上次读取的额度快照（会标注时间）。',
    usageOrphanTitle: '已退出账号的额度快照',
    usageSnapshotAt: '读取于 {time}',
    usageSnapshotStale: '已失效',
    checkinButton: '每日签到',
    checkinRunning: '签到中…',
    checkinClaimedDetail: '签到成功（+{credit} 积分，连续 {streak} 天）',
    checkinClaimedCredit: '签到成功（+{credit} 积分）',
    checkinClaimedStreak: '签到成功（连续 {streak} 天）',
    checkinClaimedPlain: '签到成功',
    checkinDone: '今日已签到',
    checkinIneligible: '当前账号不符合签到条件',
    checkinInactive: '签到活动未开启',
    checkinWithDetail: '{label}：{message}',
    checkinFailed: '签到失败：{message}',
    checkinFailedUnknown: '未知错误',
    errorLine: '错误：{error}',

    statsSection: 'Token 统计',
    statsRefresh: '刷新统计',
    statsNote: '两块来源各自独立，不要相加（同一次请求在两边都会出现）。',
    statsGatewayTitle: '网关自记（本插件，含按账号归因）',
    statsLedgerTitle: 'MIR 用量账本（只读对照）',
    statsEmpty: '还没有记录',
    statsTotals: '调用 {calls} 次 · 输入 {in} · 输出 {out} · 缓存读 {cacheRead} · 合计 {total}',
    statsByDay: '按天',
    statsByModel: '按模型',
    statsByAccount: '按账号',
    statsBySource: '按来源',
    statsAccountUnknown: '未知账号',
    statsLedgerUnavailable: '未找到 MIR 用量账本（{file}）或其中没有 WorkBuddy 记录',
    statsLedgerMatched: '匹配 {count} 条 WorkBuddy 记录',
    statsLedgerExcluded: '已排除 {count} 条 error 记录',

    upstreamSection: '上游版本',
    upstreamActive: '当前使用：{version}（{source}）',
    upstreamSourceVendor: '内置',
    upstreamSourceSnapshot: '快照',
    upstreamVendor: '随插件内置版：{version}',
    upstreamCheck: '检查更新',
    upstreamChecking: '检查中…',
    upstreamLatestNone: '尚未检查更新',
    upstreamLatestSame: '已是最新（npm latest {version}）',
    upstreamLatestNew: 'npm 上有新版本 {version}',
    upstreamUpgrade: '升级到 {version}',
    upstreamUpgrading: '下载校验中…',
    upstreamUpgraded: '已升级到 {version}（已重载上游）',
    upstreamSnapshots: '已下载快照',
    upstreamNoSnapshots: '还没有下载过快照',
    upstreamUse: '启用',
    upstreamUseVendor: '回到内置版',
    upstreamRemove: '删除',
    upstreamActiveTag: '使用中',
    snapshotLines: '{lines} 行',
    upstreamInstallError: '升级失败（保持原版本）：{error}',
    upstreamNote: '升级会下载 npm tarball 并校验 sha512，再实例化自检（hook 完整 + config 产出模型）后才切换；任一步失败保持旧版本。',

    footerNote: '非官方插件 · 仅供个人学习 · 账号风险自负'
  },

  en: {
    title: 'WorkBuddy',
    subtitle: 'Model provider',
    refresh: 'Refresh',
    refreshing: 'Refreshing…',
    riskBanner:
      'Unofficial third-party client: reuses @magpie-community/opencode-workbuddy-auth (MIT) and imitates the WorkBuddy client. It may violate the service terms and put your account at risk (rate limits / bans). For personal study only, use at your own risk; prefer an official API key.',

    connSection: 'Connection',
    signedIn: 'Signed in',
    notSignedIn: 'Not signed in',
    authExpired: 'Sign-in expired — sign in again',
    authExpiredHint: 'WorkBuddy revoked this account\'s sign-in. Sign in again with one of the methods below.',
    signInHint: 'Not signed in to WorkBuddy yet. Pick a method to sign in and load models.',
    loginBrowser: 'Browser sign-in',
    loginDesktop: 'Desktop sign-in',
    loginApi: 'API key',
    loginEnterprise: 'Enterprise',
    loginApiPlaceholder: 'Paste a WorkBuddy API key',
    loginApiSave: 'Save key',
    loginEnterprisePlaceholder: 'Enterprise WorkBuddy domain, e.g. acme.sso.copilot.tencent.com',
    loginEnterpriseStart: 'Enterprise sign-in',
    loginPending: 'Waiting for the browser sign-in to finish… (up to 5 minutes)',
    loginInstructionBrowser: 'Sign in to WorkBuddy in the browser; this finishes by itself.',
    loginInstructionDesktop: 'Uses the account WorkBuddy desktop is signed in to.',
    loginOpenAgain: 'Reopen sign-in page',
    loginCancel: 'Cancel',
    loginDesktopHint: 'Uses the sign-in of the WorkBuddy desktop app installed on this machine (5.6+ encrypts its tokens — use browser sign-in then).',
    logout: 'Sign out',
    loginFailed: 'Sign-in failed: {error}',
    loginSameAccount: 'Same account is already signed in (not added twice)',
    desktopMissingDesktop: 'No WorkBuddy desktop sign-in found (or its tokens are encrypted); use browser sign-in or an API key.',

    accountSourceBrowser: 'browser',
    accountSourceDesktop: 'desktop',
    accountSourceKey: 'API key',
    accountExpires: 'expires {time}',
    accountUid: 'uid {tail}',

    accountsSection: 'Accounts',
    accountsEmpty: 'No account signed in yet',
    accountCurrentTag: 'current',
    accountExpiredTag: 'expired',
    accountUse: 'Make current',
    accountRemove: 'Remove',
    accountRemoveConfirm: 'Click again to remove',
    accountRename: 'Rename',
    accountRenameSave: 'Save',
    accountRenameCancel: 'Cancel',
    accountRenamePlaceholder: 'Account name (local only)',
    accountAddHint: 'Signing in with any method below adds the account to this list; the same account is never added twice (it overwrites the existing entry).',
    accountDesktopSingleton: 'Desktop sign-in is a singleton: it reads whatever account the local desktop app is signed in to and cannot coexist with browser multi-account sign-ins.',
    accountUsageNever: 'No usage read yet',
    accountUsageAt: 'Usage read at {time}',
    accountUsageStale: 'Last read {time} (stale)',
    accountUsageDetail: 'Usage details',
    accountUsageHide: 'Hide details',
    accountUsageApiKey: 'API key accounts cannot read usage',
    accountUsageRemovedSnapshot: 'Credentials removed — this is the last usage snapshot ({time})',
    accountUsageExpired: 'Sign-in expired; sign in again to read usage',

    optionsSection: 'Options',
    modelsSection: 'Models',
    modelsSelected: '{selected} of {total} selected',
    selectAll: 'Select all',
    selectNone: 'Clear',
    refreshModels: 'Refresh models',
    liveModels: 'live',
    staticModels: 'bundled list',
    freeTag: 'free',
    modelContext: 'context {n}',
    modelOutput: 'output {n}',
    modelReasoning: 'reasoning',
    modelVision: 'vision',
    modelsFreeGroup: 'Free models ({count})',
    modelsPaidGroup: 'Paid models ({count})',
    modelsGroupHint: 'Sign in to see free / paid model groups',
    modelsGroupNoPrice: 'This account returned no price information, so free / paid cannot be told apart',
    modelsGroupLiveNoPrice: 'The live model list returned no price information, so free / paid cannot be told apart',
    modelsFreeOnlyFiltered: '"Free models only" is on — paid models are hidden',
    modelUnsupported: 'not supported yet',
    claudeNote: 'Claude models are served on the Anthropic Messages API (/v1/messages); MIR Harness only speaks OpenAI-compatible endpoints, so they are not supported yet.',
    speechNote: 'Speech models (TTS / transcription) are not chat models and are not listed.',
    liveErrorLine: 'Live model list failed (using bundled list): {error}',
    noModels: 'No models available',

    wireSection: 'Wire into MIR',
    wireButton: 'Wire into MIR Harness',
    wireDefaultLabel: 'Also set as default model:',
    wireDefaultNone: 'Leave unchanged',
    wiredOk: 'Wired {count} model(s) (workbuddy/*) — see Settings → AI & Engine → Models & Keys',
    wiredRemoved: ' (removed {count} previous entries)',
    wiredNeedLogin: 'Sign in or provide an API key first',
    wiredNeedSelection: 'Select at least one model',
    wiredNeedGateway: 'Gateway is not running',
    wiredError: 'Wiring failed: {error}',
    wiredCurrent: 'Wired: {count} model(s) → {apiBase}',
    wiredNone: 'Not wired into MIR Harness yet',
    gatewayLine: 'Local gateway: {apiBase} (127.0.0.1 only)',
    gatewayDown: 'Local gateway is not running',
    unwireButton: 'Unwire (remove workbuddy/* models)',

    usageSection: 'Usage',
    usageRefresh: 'Load usage',
    usageLoading: 'Loading…',
    usagePlan: 'Plan: {plan}',
    usagePlanFree: 'Free plan',
    usagePlanPro: 'Pro',
    usagePlanEnterprise: 'Enterprise',
    usageEmpty: 'No credit windows reported',
    usageWindowFallback: 'No credit details',
    usageRunsOut: 'runs out',
    usageRefreshNeedAccount: 'No account to query (not signed in)',
    usageRefreshApiKey: 'API key accounts cannot read usage',
    usageRefreshExpired: 'Sign-in expired; sign in again to read usage',
    usageSnapshotNote: 'After signing out / removing an account, its last usage snapshot stays visible (with its read time).',
    usageOrphanTitle: 'Usage snapshots of removed accounts',
    usageSnapshotAt: 'read {time}',
    usageSnapshotStale: 'stale',
    checkinButton: 'Daily check-in',
    checkinRunning: 'Checking in…',
    checkinClaimedDetail: 'Checked in (+{credit} credits, {streak}-day streak)',
    checkinClaimedCredit: 'Checked in (+{credit} credits)',
    checkinClaimedStreak: 'Checked in ({streak}-day streak)',
    checkinClaimedPlain: 'Checked in',
    checkinDone: 'Already checked in today',
    checkinIneligible: 'This account is not eligible for check-in',
    checkinInactive: 'Check-in is not active',
    checkinWithDetail: '{label}: {message}',
    checkinFailed: 'Check-in failed: {message}',
    checkinFailedUnknown: 'Unknown error',
    errorLine: 'Error: {error}',

    statsSection: 'Token stats',
    statsRefresh: 'Refresh stats',
    statsNote: 'The two sources are independent — never add them up (the same request shows up in both).',
    statsGatewayTitle: 'Gateway-recorded (this plugin, with per-account attribution)',
    statsLedgerTitle: 'MIR usage ledger (read-only cross-check)',
    statsEmpty: 'Nothing recorded yet',
    statsTotals: '{calls} calls · in {in} · out {out} · cache read {cacheRead} · total {total}',
    statsByDay: 'By day',
    statsByModel: 'By model',
    statsByAccount: 'By account',
    statsBySource: 'By source',
    statsAccountUnknown: 'Unknown account',
    statsLedgerUnavailable: 'MIR usage ledger ({file}) not found or has no WorkBuddy records',
    statsLedgerMatched: '{count} WorkBuddy record(s) matched',
    statsLedgerExcluded: '{count} error record(s) excluded',

    upstreamSection: 'Upstream',
    upstreamActive: 'Active: {version} ({source})',
    upstreamSourceVendor: 'bundled',
    upstreamSourceSnapshot: 'snapshot',
    upstreamVendor: 'Bundled with plugin: {version}',
    upstreamCheck: 'Check for updates',
    upstreamChecking: 'Checking…',
    upstreamLatestNone: 'Not checked yet',
    upstreamLatestSame: 'Up to date (npm latest {version})',
    upstreamLatestNew: 'New version on npm: {version}',
    upstreamUpgrade: 'Upgrade to {version}',
    upstreamUpgrading: 'Downloading & verifying…',
    upstreamUpgraded: 'Upgraded to {version} (upstream reloaded)',
    upstreamSnapshots: 'Downloaded snapshots',
    upstreamNoSnapshots: 'No snapshots downloaded yet',
    upstreamUse: 'Use',
    upstreamUseVendor: 'Use bundled version',
    upstreamRemove: 'Remove',
    upstreamActiveTag: 'active',
    snapshotLines: '{lines} lines',
    upstreamInstallError: 'Upgrade failed (kept previous version): {error}',
    upstreamNote: 'Upgrades download the npm tarball, verify sha512 and run an instantiation smoke check (hooks present + config yields models) before switching; any failure keeps the old version.',

    footerNote: 'Unofficial plugin · personal study only · use at your own risk'
  }
};

import { getPluginContext } from './api.js';

let localeOverride = null;

function readCtxLocale(ctx) {
  try {
    const lang = ctx?.app?.stores?.settings?.settings?.language;
    if (lang === 'en' || lang === 'zh-CN') return lang;
  } catch {
    // ignore
  }
  return null;
}

export function detectLocale(ctx = getPluginContext()) {
  const fromCtx = readCtxLocale(ctx);
  if (fromCtx) return fromCtx;
  const nav = typeof navigator !== 'undefined' ? String(navigator.language || '') : '';
  return nav.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
}

export function setLocale(next) {
  localeOverride = next === 'en' ? 'en' : next === 'zh-CN' ? 'zh-CN' : null;
}

export function currentLocale() {
  return localeOverride || detectLocale();
}

export function t(key, params) {
  const table = MESSAGES[currentLocale()] || MESSAGES['zh-CN'];
  let text = table[key];
  if (text == null) text = MESSAGES['zh-CN'][key] ?? key;
  if (params && typeof params === 'object') {
    text = text.replace(/\{(\w+)\}/g, (_, name) => (params[name] == null ? '' : String(params[name])));
  }
  return text;
}

export function useI18n() {
  return { t, currentLocale };
}

// ---- 上游英文文案 → 中文（只在渲染层做，绝不改上游返回对象的字段值） ----------------------

function isZh() {
  return currentLocale() === 'zh-CN';
}

function keptLabel(value) {
  const v = String(value ?? '').trim();
  if (!v) return '';
  if (v === 'vendor') return '内置版';
  if (v === 'previous') return '上一版本';
  return v;
}

/** 把错误信息里 `: detail` 的后缀也一并中文化。 */
function localizeSuffix(suffix) {
  const raw = String(suffix ?? '');
  const m = /^\s*[:：]\s*(.*)$/.exec(raw);
  if (!m) return raw;
  return `：${localizeError(m[1])}`;
}

/**
 * 高频英文错误 → 中文（按当前语言：en 保留原文，zh-CN 映射成中文）。
 * 新增映射时把更具体的规则放前面。
 */
const ERROR_RULES = [
  { re: /^not signed in$/i, zh: () => '未登录' },
  { re: /^API key is empty$/i, zh: () => 'API 密钥为空' },
  { re: /^sign-in failed$/i, zh: () => '登录失败' },
  { re: /a WorkBuddy sign-in is already in progress/i, zh: () => '已有登录进行中，请稍候' },
  {
    re: /desktop keeps (?:its|this) sign-in encrypted/i,
    zh: () => 'WorkBuddy 桌面端（5.6+）登录信息已加密，本插件无法读取，请改用「浏览器登录」'
  },
  { re: /WorkBuddy desktop isn't signed in/i, zh: () => '未检测到 WorkBuddy 桌面端的登录状态' },
  {
    re: /credits unknown with an API key/i,
    zh: () => 'API 密钥无法查询积分额度，请前往 www.workbuddy.cn 查看'
  },
  {
    re: /lists no prices for this key, and "Free models only" is on/i,
    zh: () => '当前账号无模型价格信息，且已开启「仅免费模型」'
  },
  {
    re: /lists no free model, and "Free models only" is on/i,
    zh: () => '当前账号没有免费模型，且已开启「仅免费模型」'
  },
  {
    re: /WorkBuddy's config:\s*HTTP\s*(\d+)/i,
    zh: (m) => `读取 WorkBuddy 模型配置失败（HTTP ${m[1]}）`
  },
  {
    re: /Not a cloud-hosted enterprise's address/i,
    zh: () => '不是云托管企业的域名（应以 .sso.copilot.tencent.com、.copilot.qq.com 或 .sso.codebuddy.cn 结尾）'
  },
  { re: /^mir-workbuddy plugin context not initialized$/i, zh: () => '插件上下文未就绪' },
  { re: /^operation failed$/i, zh: () => '操作失败' },
  {
    re: /does not expose acpGetHarnessConfig\s*\/\s*acpSetHarnessConfig/i,
    zh: () => '当前 MIR 版本不支持模型配置接口'
  },
  {
    re: /didn't confirm the sign-in within (\d+) minutes/i,
    zh: (m) => `WorkBuddy 在 ${m[1]} 分钟内未确认登录，请重新登录`
  },
  {
    re: /answered "not finished yet" for (\d+) minutes(?: \((\d+) checks\))?/i,
    zh: (m) =>
      `WorkBuddy 在 ${m[1]} 分钟内一直回答「尚未完成登录」${m[2] ? `（共检查 ${m[2]} 次）` : ''}：登录页未完成本次登录。请重新登录并用隐私窗口打开登录页。`
  },
  { re: /the sign-in was cancelled/i, zh: () => '登录已取消' },
  {
    re: /^installed\s+(\S+)\s+but activating it failed \(kept ([^)]+)\)(.*)$/i,
    zh: (m) => `已安装 ${m[1]}，但启用失败（当前保持：${keptLabel(m[2])}）${localizeSuffix(m[3])}`
  },
  {
    re: /^activating\s+(\S+)\s+failed \(kept ([^)]+)\)(.*)$/i,
    zh: (m) => `启用 ${m[1]} 失败（当前保持：${keptLabel(m[2])}）${localizeSuffix(m[3])}`
  },
  {
    re: /^snapshot\s+(\S+)\s+is not usable(.*)$/i,
    zh: (m) => `快照 ${m[1]} 不可用${localizeSuffix(m[2])}`
  },
  {
    re: /^cannot read\s+(.+?)\s+metadata from any registry(.*)$/i,
    zh: (m) => `无法从任何 registry 读取 ${m[1]} 的元数据${localizeSuffix(m[2])}`
  },
  { re: /WorkBuddy upstream is not loaded yet/i, zh: () => 'WorkBuddy 上游尚未加载，请稍候' },
  { re: /WorkBuddy upstream is not loaded/i, zh: () => 'WorkBuddy 上游未加载' },
  { re: /^upstream not loaded$/i, zh: () => '上游未加载' },
  { re: /^upstream has no usage hook$/i, zh: () => '上游没有额度查询接口' },
  { re: /^upstream has no checkin hook$/i, zh: () => '上游没有签到接口' },
  { re: /^unknown option:\s*(.+)$/i, zh: (m) => `未知开关：${m[1]}` },
  { re: /^unknown login method index:\s*(.+)$/i, zh: (m) => `未知的登录方式：${m[1]}` },
  { re: /WorkBuddy sent back no token/i, zh: () => 'WorkBuddy 未返回登录凭证' },
  { re: /sign-in page isn't https/i, zh: () => 'WorkBuddy 登录页不是 https 地址' },
  { re: /^gateway apiBase \/ apiKey is required$/i, zh: () => '缺少本地网关的 apiBase / apiKey' },
  { re: /^request body too large$/i, zh: () => '请求体过大' },
  {
    // 账号级吊销 / 被 held signed out：整段话转中文，并明确指向 MIR 的 WorkBuddy 面板
    re: /^(.+?) refused this account's sign-in \(401\)[\s\S]*held signed out/i,
    zh: (m, text) => {
      const site = m[1];
      const whyZh = /refresh token revoked|invalid_grant/i.test(text)
        ? '刷新令牌已被吊销'
        : /refused the refresh token/i.test(text)
          ? '刷新令牌被拒'
          : /renewed refused/i.test(text)
            ? '续期后的令牌被拒'
            : '';
      const actionZh = /desktop again/i.test(text)
        ? `请在 ${site} 桌面端重新登录（MIR 会在下一次请求时读取桌面端的登录状态）`
        : '请在 MIR 的 WorkBuddy 面板重新登录';
      return `${site} 拒绝了该账号的登录（401${whyZh ? `，${whyZh}` : ''}）。该账号已被暂停使用，${actionZh}。`;
    }
  },
  {
    re: /^(.+?) refused this account's sign-in \(401\)\s*(.*)$/i,
    zh: (m) => {
      const site = m[1];
      let rest = String(m[2] || '').trim();
      let whyRaw = '';
      if (/^;/.test(rest)) {
        const mm = /^;\s*([^.]*)\.\s*(.*)$/.exec(rest);
        if (mm) {
          whyRaw = mm[1].trim();
          rest = mm[2].trim();
        }
      } else if (/^\./.test(rest)) {
        rest = rest.replace(/^\.\s*/, '');
      } else {
        const mm = /^([^.]*)\.\s*(.*)$/.exec(rest);
        if (mm) {
          whyRaw = mm[1].trim();
          rest = mm[2].trim();
        }
      }
      const whyZh = /without an invalid_token challenge/i.test(whyRaw)
        ? '无 invalid_token 质询'
        : /refresh token revoked|invalid_grant/i.test(whyRaw)
          ? '刷新令牌已被吊销'
          : /refresh refused/i.test(whyRaw)
            ? '刷新令牌被拒'
            : /renewed refused/i.test(whyRaw)
              ? '续期后的令牌被拒'
              : /nothing to renew/i.test(whyRaw)
                ? '没有可用于续期的刷新令牌'
                : whyRaw;
      const actionMatch = /^(.*?)(Sign in to .*)$/i.exec(rest);
      const noteRaw = (actionMatch ? actionMatch[1] : rest).trim();
      const actionRaw = (actionMatch ? actionMatch[2] : '').trim();
      let actionZh = '';
      if (/desktop again/i.test(actionRaw)) {
        actionZh = `请在 ${site} 桌面端重新登录（MIR 会在下一次请求时读取桌面端的登录状态）`;
      } else if (/sign in to it again in magpie/i.test(actionRaw)) {
        actionZh = '请在 MIR 的 WorkBuddy 面板重新登录该账号';
      } else if (/sign in to .+ again in magpie/i.test(actionRaw)) {
        actionZh = `请在 MIR 的 WorkBuddy 面板重新登录 ${site}`;
      } else if (actionRaw) {
        actionZh = actionRaw;
      }
      const noteZh = noteRaw
        ? /the refresh token was not spent again/i.test(noteRaw)
          ? '未再次消耗刷新令牌'
          : /no refresh token was spent/i.test(noteRaw)
            ? '未消耗刷新令牌'
            : /the sign-in is kept/i.test(noteRaw)
              ? '登录状态保持'
              : /held signed out/i.test(noteRaw)
                ? '该账号已被暂停使用'
                : noteRaw
        : '';
      return `${site} 拒绝了该账号的登录（401${whyZh ? `，${whyZh}` : ''}）。${noteZh ? `${noteZh}。` : ''}${actionZh}`;
    }
  },
  {
    re: /^(.+?) refused this API key \(401\)\.?\s*(.*)$/i,
    zh: (m) => {
      const site = m[1];
      const tail = String(m[2] || '');
      const at = /Check the key at ([^,\s]+)/i.exec(tail);
      return `${site} 拒绝了该 API 密钥（401）。${at ? `请在 ${at[1]} 检查密钥，` : '请检查密钥，'}然后在 MIR 的 WorkBuddy 面板重新添加 API 密钥。`;
    }
  },
  {
    re: /^(.+?) answered the usage read with a 401(.*)$/i,
    zh: (m) => {
      const site = m[1];
      const tail = String(m[2] || '');
      if (/without an invalid_token challenge/i.test(tail)) {
        return `${site} 读取额度时返回 401（无 invalid_token 质询）；本次没有消耗刷新令牌，登录状态保持`;
      }
      if (/on the already-saved token too/i.test(tail)) {
        return `${site} 读取额度时返回 401（已保存的令牌也同样被拒）；登录状态保持`;
      }
      return `${site} 读取额度时返回 401${/sign-in is kept/i.test(tail) ? '；登录状态保持' : ''}`;
    }
  },
  { re: /^This check-in was blocked for security reasons/i, zh: () => '本次签到被安全风控拦截，请稍后再试' },
  { re: /^unreadable reply\s*(.*)$/i, zh: (m) => (m[1] ? `无法解析的回复：${m[1]}` : '无法解析的回复') },
  { re: /^uid or enterpriseID is empty$/i, zh: () => 'uid 或 enterpriseID 为空' },
  { re: /^error (\d+):\s*(.+)$/i, zh: (m) => `错误 ${m[1]}：${localizeError(m[2])}` },
  { re: /^error (\d+)$/i, zh: (m) => `错误 ${m[1]}` },
  { re: /^tarball download failed:\s*HTTP\s*(\S+)$/i, zh: (m) => `tarball 下载失败（HTTP ${m[1]}）` },
  { re: /^tarball integrity check failed\s*\((.*)\)$/i, zh: (m) => `tarball 完整性校验失败（${m[1]}）` },
  { re: /^tarball package\.json says (.+?), expected (.+)$/i, zh: (m) => `tarball 内 package.json 版本为 ${m[1]}，期望 ${m[2]}` },
  {
    re: /^upstream (\S+) failed instantiation check:\s*(.*)$/i,
    zh: (m) => `上游 ${m[1]} 实例化自检失败：${localizeError(m[2])}`
  },
  { re: /^registry returned (.+?), expected (.+)$/i, zh: (m) => `registry 返回版本 ${m[1]}，期望 ${m[2]}` },
  { re: /^snapshot (\S+) is not installed$/i, zh: (m) => `快照 ${m[1]} 未安装` },
  {
    re: /^snapshot (\S+) is active; switch away before removing it$/i,
    zh: (m) => `快照 ${m[1]} 正在使用中，请先切换到其他版本再删除`
  },
  { re: /^(.+?) answered HTTP (\S+)$/i, zh: (m) => `${m[1]} 返回 HTTP ${m[2]}` },
  { re: /^invalid upstream version:\s*(.*)$/i, zh: (m) => `无效的上游版本：${m[1]}` },
  { re: /^upstream index\.mjs not found:\s*(.*)$/i, zh: (m) => `未找到上游 index.mjs：${m[1]}` },
  {
    re: /^upstream hooks incomplete \(upstream contract changed\?\):\s*missing\s*(.*)$/i,
    zh: (m) => `上游 hook 不完整（上游契约可能已变更）：缺少 ${m[1]}`
  },
  { re: /^upstream module does not export\s+(.+)$/i, zh: (m) => `上游模块未导出 ${m[1]}` },
  { re: /^version is required$/i, zh: () => '缺少版本号' },
  { re: /^upstream authorize\(\) returned no callback$/i, zh: () => '上游 authorize() 未返回回调信息' },
  { re: /^login method index is required$/i, zh: () => '缺少登录方式序号' },
  { re: /^this is an API-key method;\s*use (.+)$/i, zh: (m) => `这是 API 密钥登录方式，请改用 ${m[1]}` },
  { re: /^fetch failed\b/i, zh: () => '网络请求失败' },
  { re: /^timeout of (\d+)ms exceeded\.?$/i, zh: (m) => `请求超时（${m[1]}ms）` },
  { re: /^this operation was aborted\.?$/i, zh: () => '操作已中止' },
  {
    re: /upstream config\(\) produced no OpenAI-compatible models/i,
    zh: () => '上游配置未产出任何 OpenAI 兼容模型'
  },
  {
    re: /held signed out/i,
    zh: () => '该账号已被暂停使用，请在 MIR 的 WorkBuddy 面板重新登录'
  },
  {
    re: /refresh token revoked|invalid_grant/i,
    zh: () => '刷新令牌已被吊销，请在 MIR 的 WorkBuddy 面板重新登录'
  },
  {
    re: /refused this account's sign-in \(401\)/i,
    zh: () => 'WorkBuddy 拒绝了该账号的登录（401），请在 MIR 的 WorkBuddy 面板重新登录'
  }
];

export function localizeError(message) {
  const text = String(message ?? '').trim();
  if (!text) return '';
  if (!isZh()) return text;
  for (const rule of ERROR_RULES) {
    const m = rule.re.exec(text);
    if (m) return rule.zh(m, text);
  }
  return text;
}

/** 登录方式自带的英文说明（上游 `authorize()` 的 instructions）→ 中文。 */
/**
 * 模型分组提示的文案 key（分组成功时为空串）。
 * 按登录态 / 实时表失败 / 实时表是否命中区分，避免已登录还提示「登录后显示」。
 */
export function modelsGroupHintKey({ signedIn, live, liveError, grouped } = {}) {
  if (grouped) return '';
  if (!signedIn) return 'modelsGroupHint';
  if (liveError) return '';
  if (live) return 'modelsGroupLiveNoPrice';
  return 'modelsGroupNoPrice';
}

export function localizeInstruction(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return '';
  if (!isZh()) return raw;
  if (/^Sign in to WorkBuddy in the browser/i.test(raw)) return t('loginInstructionBrowser');
  if (/^Uses the account WorkBuddy desktop is signed in to/i.test(raw)) return t('loginInstructionDesktop');
  return raw;
}

/** 额度套餐名（上游 usage.plan）：Free plan / Pro / Enterprise → 中文。 */
export function localizeUsagePlan(plan) {
  const raw = String(plan ?? '').trim();
  if (!raw) return '';
  if (!isZh()) return raw;
  if (/^free plan$/i.test(raw)) return t('usagePlanFree');
  if (/^pro$/i.test(raw)) return t('usagePlanPro');
  if (/^enterprise$/i.test(raw)) return t('usagePlanEnterprise');
  return raw;
}

const WINDOW_NAME_ZH = {
  Credits: '套餐基础积分',
  'Extra credits': '额外积分',
  'Total credits': '总积分',
  'Prepaid credits': '预付积分'
};

/** 额度窗口名（上游 window.name）→ 中文（不动上游对象，只在渲染层映射）。 */
export function localizeWindowName(name) {
  const raw = String(name ?? '').trim();
  if (!raw) return '';
  if (!isZh()) return raw;
  if (WINDOW_NAME_ZH[raw]) return WINDOW_NAME_ZH[raw];
  const est = /^(.*?)\s*tokens\s*\(est\.\)$/i.exec(raw);
  if (est) return `${est[1]} token 额度（估算）`;
  const tok = /^(.*?)\s*tokens$/i.exec(raw);
  if (tok) return `${tok[1]} token 额度`;
  return raw.replace(/\s*\(est\.\)$/i, '（估算）');
}

/** 额度 `display` 里的 ` credits` → ` 积分`。 */
export function localizeCreditDisplay(display) {
  const raw = String(display ?? '');
  if (!raw) return '';
  if (!isZh()) return raw;
  return raw.replace(/\s+credits?\b/gi, ' 积分');
}

/** 签到结果里的上游 message → 中文。 */
export function localizeCheckinMessage(message) {
  const raw = String(message ?? '').trim();
  if (!raw) return '';
  if (!isZh()) return raw;
  if (/check-in needs a signed-in account, not an API key/i.test(raw)) {
    return '签到需要已登录的账号，API 密钥不支持签到';
  }
  if (/check-in takes WorkBuddy's own app/i.test(raw)) return '签到需要使用 WorkBuddy 官方客户端';
  if (/^not signed in$/i.test(raw)) return '未登录';
  const prefix = /^check-in:\s*(.+)$/i.exec(raw);
  if (prefix) return `签到：${localizeError(prefix[1])}`;
  return localizeError(raw);
}
