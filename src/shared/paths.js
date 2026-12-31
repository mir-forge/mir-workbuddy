/**
 * 数据目录解析。
 *
 * 插件持久化的一切都在 `<MIR userData>/plugin-data/mir-workbuddy`（覆盖：`MIR_WORKBUDDY_DATA_DIR`）：
 *
 *   auth.json                   WorkBuddy 登录凭据（0600，绝不进备份 / 日志）
 *   gateway.json                本地网关端口与本地 apiKey
 *   upstream-active.json        当前激活的上游快照（缺省 = vendor 内置）
 *   upstream-snapshots/<ver>/   运行时下载的上游版本快照（index.mjs / package.json / meta.json）
 */

import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export const PLUGIN_ID = 'mir-workbuddy';
export const SITE_ID = 'workbuddy';

export function expandHome(targetPath, home = homedir()) {
  const raw = String(targetPath ?? '').trim();
  if (!raw) return '';
  if (raw === '~') return home;
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return join(home, raw.slice(2));
  return raw;
}

/**
 * @param {{ env?: Record<string, string|undefined>, userData?: string, home?: string }} [options]
 */
export function resolveWorkbuddyDataDir({ env = process.env, userData = '', home = homedir() } = {}) {
  const explicit = String(env?.MIR_WORKBUDDY_DATA_DIR ?? '').trim();
  if (explicit && !explicit.includes('${')) {
    const expanded = expandHome(explicit, home);
    if (expanded) return resolve(expanded);
  }
  if (userData) return join(userData, 'plugin-data', PLUGIN_ID);
  return join(home, '.mir', 'plugin-data', PLUGIN_ID);
}
