import WorkBuddyPanel from './components/WorkBuddyPanel.vue';
import { setPluginContext } from './api';
import { t } from './i18n';
import { ensureHarnessWiring, removeHarnessWiring } from './sync';
import './styles.css';

export function activate(ctx) {
  setPluginContext(ctx);

  ctx.panels.registerGlobal({
    id: 'mir-workbuddy',
    label: () => t('title'),
    subtitle: () => t('subtitle'),
    icon: '🤝',
    order: 53,
    component: WorkBuddyPanel
  });

  if (ctx.commands?.register) {
    ctx.commands.register({
      id: 'mir-workbuddy:open',
      label: 'WorkBuddy: 打开面板',
      run: () => {
        ctx.panels.activateGlobal('mir-workbuddy');
      }
    });
  }

  // 启动时对齐一次 Harness 配置（插件重新启用 / 网关端口漂移后自动恢复接入）
  void ensureHarnessWiring().catch((err) => {
    ctx.logger?.warn?.(`[mir-workbuddy] harness auto-sync skipped: ${err?.message || err}`);
  });

  ctx.logger?.info?.('mir-workbuddy renderer plugin activated');
}

export function deactivate() {
  // 尽力摘掉注入到 Harness 配置里的模型，避免模型下拉里留下指向死端口的条目
  void removeHarnessWiring().catch(() => {});
  setPluginContext(null);
}
