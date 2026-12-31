/**
 * 极简 zh-CN / en 文案表（MIR 插件 API 没有 i18n 注册表，插件自带字符串）。
 * 跟随 MIR 的界面语言（`ctx.app.stores.settings.settings.language`，每次 `t()` 实时读取），
 * 取不到时回退 `navigator.language`。
 */

const MESSAGES = {
  'zh-CN': {
    title: 'WorkBuddy',
    subtitle: '大模型接入',
    refresh: '刷新',
    refreshing: '刷新中…',
    riskBanner:
      '非官方第三方客户端：基于 @magpie-community/opencode-workbuddy-auth（MIT）复用，模拟 WorkBuddy 客户端行为，可能违反服务方条款、存在账号被限流/封禁风险；仅供个人学习研究，风险自负，推荐优先使用官方 API Key。',

    connSection: '连接',
    signedIn: '已登录',
    notSignedIn: '未登录',
    signInHint: '尚未登录 WorkBuddy。选一种方式登录后即可拉取模型。',
    loginBrowser: '浏览器登录',
    loginDesktop: '桌面端签入',
    loginApi: 'API Key',
    loginEnterprise: '企业版',
    loginApiPlaceholder: '粘贴 WorkBuddy API Key',
    loginApiSave: '保存 Key',
    loginEnterprisePlaceholder: '企业版登录域名，如 acme.sso.copilot.tencent.com',
    loginEnterpriseStart: '企业版登录',
    loginPending: '等待浏览器完成登录…（最多 5 分钟）',
    loginOpenAgain: '重新打开登录页',
    loginCancel: '取消',
    loginDesktopHint: '使用本机 WorkBuddy 桌面端的签入状态；需要本机已安装并登录桌面端（5.6+ 加密保存则读不到，请改用浏览器登录）。',
    logout: '登出',
    loginFailed: '登录失败：{error}',
    loginSameAccount: '该账号已登录（未重复添加）',
    desktopMissingDesktop: '未检测到 WorkBuddy 桌面端签入（或桌面端加密保存了 token），请改用浏览器登录或 API Key。',

    accountSourceBrowser: '浏览器登录',
    accountSourceDesktop: '桌面端签入',
    accountSourceKey: 'API Key',
    accountExpires: '过期于 {time}',
    accountUid: 'uid {tail}',

    optionsSection: '开关',
    modelsSection: '模型',
    modelsSelected: '已选 {selected} / 共 {total}',
    selectAll: '全选',
    selectNone: '清空',
    refreshModels: '刷新模型',
    liveModels: '实时',
    staticModels: '内置表',
    freeTag: '免费',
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
    wiredNeedLogin: '请先登录或填写 API Key',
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
    usageEmpty: '没有额度窗口信息',
    usageSignInExpired: '登录已失效，请重新登录',
    checkinButton: '每日签到',
    checkinRunning: '签到中…',
    checkinClaimed: '签到成功：{message}',
    checkinDone: '今天已签到',
    checkinIneligible: '不可签到：{message}',
    checkinFailed: '签到失败：{message}',
    errorLine: '错误：{error}',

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

    optionsSection: 'Options',
    modelsSection: 'Models',
    modelsSelected: '{selected} of {total} selected',
    selectAll: 'Select all',
    selectNone: 'Clear',
    refreshModels: 'Refresh models',
    liveModels: 'live',
    staticModels: 'bundled list',
    freeTag: 'free',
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
    usageEmpty: 'No credit windows reported',
    usageSignInExpired: 'Sign-in expired, please sign in again',
    checkinButton: 'Daily check-in',
    checkinRunning: 'Checking in…',
    checkinClaimed: 'Checked in: {message}',
    checkinDone: 'Already checked in today',
    checkinIneligible: 'Not eligible: {message}',
    checkinFailed: 'Check-in failed: {message}',
    errorLine: 'Error: {error}',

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
