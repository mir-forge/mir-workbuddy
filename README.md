# mir-workbuddy — WorkBuddy 大模型接入（MIR 插件）

> ⚠️ **非官方第三方客户端 · 风险声明**
> 本插件基于开源项目 [`magpie-community/plugins`](https://github.com/magpie-community/plugins)（`packages/workbuddy`，npm `@magpie-community/opencode-workbuddy-auth`，**MIT**）复用其客户端实现，**与腾讯 / WorkBuddy / CodeBuddy 官方无关**。
> 它通过模拟 WorkBuddy 官方客户端的行为接入账号（伪装客户端 User-Agent / header、改写 system prompt 等），**可能违反服务方条款，存在账号被限流或封禁的风险**；
> **仅供个人学习研究使用，风险自负**；请优先使用官方 API Key。使用本插件即表示你理解并自担上述风险。

---

## 它做什么

把 WorkBuddy（腾讯 CodeBuddy 系：国内站 `copilot.tencent.com`）的模型接到 **MIR Harness**，让用户在 MIR 的「设置 → AI 与引擎 → 模型与密钥」里直接选用：

```
MIR 插件主进程（Electron 主进程内）
 ├─ 加载 vendor/upstream/index.mjs（上游原文件，零改动）
 ├─ 宿主垫片：client.auth.set/lock、app.log、magpie.option、getAuth（最小 magpie/OpenCode 宿主面）
 ├─ 起本地 OpenAI 兼容网关 http://127.0.0.1:<port>/v1（只绑回环）
 │    GET  /v1/models            → 当前可用的 OpenAI 兼容模型（/v2 端点）
 │    POST /v1/chat/completions  → 交给上游 auth.loader(getAuth).fetch 转发（签名 / 伪装 / gzip / 401 续签 / 重试都在上游里）
 │    只暴露 OpenAI 兼容模型（api.url 以 /v2 结尾）；Claude 系走 Anthropic /v1/messages → 暂不支持
 └─ 侧栏面板（WorkBuddy）：多账号登录 / 模型勾选 / 一键接入 MIR / 各账号额度与快照 / Token 统计 / 签到 / 上游版本跟进与回滚
```

- 登录方式：**浏览器 OAuth**、**桌面端签入**、**API Key**、**企业版（带登录域名）**（上游 `auth.methods` 四种）。
- **多账号**：`auth.json` 是 v2 多账号结构（`{version:2, currentId, accounts:{<accountKey>:{...}}}`，`accountKey` 是账号指纹，绝不用 accountId 明文）；旧单账号文件读取时自动迁移。上游所有 hook 通过 `AsyncLocalStorage` 账号 scope 运行（`shim.runAsAccount`），续期锁按账号分文件（`auth.<accountKey>.lock`），不同账号绝不串号。
- 凭据只存在 `<MIR userData>/plugin-data/mir-workbuddy/auth.json`，文件权限 **0600**；`refresh` token（rotating、一次性）不进日志、不进面板、不进任何导出。
- 「一键接入」把选中的模型**合并**写进 MIR Harness 配置（`~/.mir-harness/config.json`，经 `window.electronAPI.acpGetHarnessConfig / acpSetHarnessConfig`，保留你已有的 provider / 模型）：注入条目的 id 带 `workbuddy/` 前缀（避免与用户同名 id 撞车）、apiKey 带固定标记 `mir-workbuddy-gateway-…`，端口变了会自动改写。
  - MIR Harness 会把配置里的 `id` **原样**发到 `POST {apiBase}/chat/completions` 的 `body.model`，所以本地网关在查表前会把 `workbuddy/` 前缀剥掉（裸 id 也照样接受，直连网关的外部客户端不受影响）。
  - 识别「哪些条目是本插件注入的」以 **apiKey 标记为主判据**（id 前缀只作辅助），用户自建的 `workbuddy/xxx` 模型不会被误删或改写。

---

## 安装（MIR 插件）

开发期（本地目录安装）：

1. 构建（若仓库里没有 `main.js` / `main-main.js` / `mir.css`，MIR 安装时也会自动 `npm install && npm run build`）：
   ```bash
   npm install
   npm run build
   ```
2. 安装到 MIR（三选一）：
   - **插件市场**：左栏 **插件与市场** → 「插件市场」→ 搜 `WorkBuddy` → 安装；
   - **从 Git 仓库安装**：左栏 **插件与市场** → 「从 Git 仓库安装」→ `https://github.com/mir-forge/mir-workbuddy`；
   - **从文件夹安装**（开发期）：左栏 **插件与市场** → 「从文件夹安装」→ 选本仓库目录。

   仓库地址：<https://github.com/mir-forge/mir-workbuddy>
3. 启用插件后，左侧栏出现 **WorkBuddy** 面板。

> 运行环境：**MIR ≥ 0.3.37**；插件主进程跑在 Electron 主进程（Node 22），**零运行时 npm 依赖**（上游 `index.mjs` 只用 `node:crypto/fs/os/path/zlib`）。
>
> 下限依据（在 MIR 仓用 `git log -S` / `git tag --contains` 复核，2026-12-31）：
> - 我们硬依赖的特性：`acp:get/set-harness-config` IPC + 每模型 `apiBase/apiKey` 覆盖 + `normalizeHarnessConfig`（按 id 去重）→ 引入于 commit `08d7ed4`（`package.json` 版本 `0.2.11-dev.0`，当时未打 tag）；渲染层插件 `panels.registerGlobal`、主进程插件 `shell.openExternal` / `authWindow` → 引入于 commit `643e0a9`（`0.3.31`）；`pluginInvoke` / `paths.pluginDir` 更早（`0.2.2-dev.0`）。
> - MIR 仓在 **v0.3.37 之前没有任何 git tag**，`v0.3.37` 是第一个包含上述全部特性的可安装发行版，所以下限取 `>=0.3.37`（刻意保守）。
> - 唯一比它晚的**体验增强**是「保存 Harness 配置后自动热刷已开会话」：`refreshHarnessSessionConfig`，commit `f330a4f`（`package.json` `0.3.130`，首个 tag **v0.3.132**）。低于 `v0.3.132` 时接入照样生效，只是已开的会话需要重开/切一次会话才会看到新模型。

---

## 从 0 到可用（装完插件后的完整步骤）

### 1）登录 WorkBuddy

打开左侧栏 **WorkBuddy** 面板 → 「连接」区 → 四选一：

| 方式 | 做法 | 说明 |
|---|---|---|
| **浏览器登录** | 点「浏览器登录」→ MIR 打开系统默认浏览器到 WorkBuddy 登录页 → 在浏览器里完成登录 | 面板轮询等待（最长 5 分钟），完成后自动落盘 auth；中途关掉浏览器可点「重新打开登录页」 |
| **桌面端签入** | 点「桌面端签入」 | 用本机 WorkBuddy 桌面端已登录的账号（只读桌面端签入文件，不复制 token）。**未安装桌面端、或桌面端 5.6+ 加密保存 token → 会提示改用浏览器登录** |
| **API Key** | 在输入框粘贴 key（在 `https://www.workbuddy.cn/profile/keys` 生成）→ 点「保存 Key」 | 最稳、最合规；但 API Key 账号读不到额度、也不能签到 |
| **企业版** | 填企业版登录域名（如 `acme.sso.copilot.tencent.com`）→ 点「企业版登录」 | 走与浏览器登录相同的 OAuth 流程，登录地址换到企业域名 |

登录成功后面板显示「已登录 · 账号标识 · 登录方式 · 过期时间（如有）」。

**多账号**（「连接」区的账号列表）：

- 再用任意方式登录一个新账号 → 自动加入列表并成为「当前」账号；**同一账号不会重复添加**（按上游 `same()` 语义判重：uid + enterpriseId 相同即同账号，API Key 按 key 判重），命中就覆盖原账号。
- 每行可「设为当前」（切换，不删凭据）、「重命名」（仅本地显示名，当前账号也能改名）、「移除」（删该账号凭据；还有别的账号时自动切到最近使用过的那个）。
- 「登出」= 移除当前账号的凭据（`auth.json` 里其他账号保留，全部移除才删文件）。
- **桌面端签入是单例**：它只读本机桌面端当前账号，无法与浏览器登录的多账号并存。
- 本地网关永远使用「当前账号」。

### 2）勾选模型 & 一键接入 MIR

1. 「模型」区会列出账号可用的模型（已登录时优先用账号的实时模型表 `provider.models`，失败回落上游内置表；可通过「刷新模型」手动刷新）。默认全选，按需勾掉不要的。
2. 「接入 MIR」区点 **「一键接入 MIR Harness」**（可先在旁边下拉里选「同时设为默认模型」）。
3. 面板提示「已接入 N 个模型（workbuddy/*），到 设置 → 模型与密钥 里可见」。
4. 打开 **MIR → 设置 → AI 与引擎 → 模型与密钥**，在模型下拉里就能看到 `WorkBuddy · DeepSeek-V4.1-Flash (workbuddy/deepseek-v4.1-flash)` 之类的条目，选中即可用；已开的会话无需重启（MIR ≥ 0.3.132 会在保存配置后自动热刷已开会话；更老的版本需重开或切换一次会话）。
5. 想撤销：面板里点「取消接入（移除 workbuddy/* 模型）」——只会移除本插件注入的条目，你自己的模型不动。

> **Claude 系模型为什么不在列表里**：WorkBuddy 的 Claude 模型只在 Anthropic Messages 协议（`/v1/messages`）上服务，而 MIR Harness 写死了 `api: 'openai-completions'`（只会发 `/chat/completions`）。面板里 Claude 模型会显示为「暂不支持」（灰色）；其余模型（deepseek-v4.1-flash / glm-5.3 / kimi-k3.1-pro / minimax-m3 等，含免费额度）都可用。语音类模型（TTS / 转写）不是 chat 模型，也不列入。

### 3）额度与签到

- 「额度」区点 **「查额度」** → 用**当前账号**的凭据调上游 `auth.usage`，显示套餐与各额度窗口（`已用 / 总额`、重置时间、预计用尽时间）。
- 账号列表每行也直接显示该账号上次读取的额度摘要，可点「额度明细」展开窗口。
- **每次成功读取都会写一份快照**（`usage-cache.json`，0600，只存套餐 / 窗口展示字段，绝不存 token）。**退出登录或移除账号后，快照仍保留**：面板「已退出账号的额度快照」里能看到账号名、上次读取时间与「已失效」标记；读取失败不会覆盖已有快照。
- 「查额度」按钮在没有可查询凭据时禁用并说明原因：未登录 / API Key 账号（如实标注「API Key 无法查询额度」）/ 该账号登录已失效。
- 点 **「每日签到」** → 调上游 `auth.checkin`（当前账号），返回「签到成功 / 今日已签到 / 不可签到（原因）/ 失败（原因）」。
- API Key 账号上游会回「credits unknown with an API key」/「check-in needs a signed-in account」——这是预期行为，面板会原样显示。

### 4）Token 统计

面板「Token 统计」区给两块**互相独立、绝不相加**的数据（同一次请求两边都会出现）：

| 来源 | 说明 |
|---|---|
| **网关自记（本插件）** | 网关转发每次 chat 请求时旁路解析 SSE / JSON 里的 `usage`（流式只保留未结束的一行 + 最后一个 usage 对象，不缓存全文），按天聚合落 `<dataDir>/usage-stats.json`（0600，保留最近 90 天）。**只记数字**（调用次数 / 输入 / 输出 / 缓存读 / 缓存写），绝不记 prompt / 回答内容。带 `model` 与 `accountKey`，所以**能按天 / 按模型 / 按账号**看——按账号归因只有这里能做到（MIR 账本没有账号维度）。 |
| **MIR 用量账本（只读对照）** | 读 `<MIR userData>/acp-usage-ledger.json`（**只读，绝不写**），过滤 `modelId` 以 `workbuddy/`、`workbuddy-ai/` 开头的记录，**排除 `error === true` 的异常记录**（实测存在 `inputTokens:0 / outputTokens:4452277` 这类脏数据），并按 `usageSource`（response / usage_update / legacy）分开列。文件不存在或格式异常时静默降级。 |

### 5）选装：前置开关

「连接」区的 3 个上游开关（`auth.options`）：

| 开关 | 默认 | 作用 |
|---|---|---|
| 仅免费模型 (`free_only`) | 关 | 只列免费模型，付费模型的请求在发出去之前就被上游拒绝（不消耗积分） |
| 隐去 DeepSeek Harness 的名字 (`hide_dsh`) | 开 | 把发给 WorkBuddy 的 prompt 里 DeepSeek Harness 的名字抹掉 |
| deepseek-v4.1-flash 免费窗口估算 (`cn_flash_estimate`) | 关 | 从本机 magpie 台账估算免费额度窗口（需本机有 `~/.config/magpie/usage.jsonl`） |

---

## 上游跟进升级（本项目硬要求）

上游发布节奏很快（3 个月 149 个版本、一天 3~5 个），我们把「跟进」做成三层：

### 1. 仓库内置的 vendored 版本（锁版本）

```
vendor/upstream/
  index.mjs        上游原文件（整文件拷贝，零改动）
  package.json     上游 package.json（版本 / 许可）
  UPSTREAM.json    name / version / tarball / integrity(sha512) / sha256 / sha512 / lines / bytes / fetchedAt
  LICENSE          上游仓库根 LICENSE（MIT，Copyright (c) 2026 magpie-community contributors）
```

> npm tarball 里**不含 LICENSE**，所以我们必须自己把上游仓库根的 MIT 原文放进 `vendor/upstream/LICENSE`，并在 `NOTICE.md` 里署名（见下）。

### 2. 开发期同步脚本（`npm run sync-upstream`）

```bash
npm run sync-upstream                       # 升到 npm latest
npm run sync-upstream -- --version 0.2.104  # 指定版本
npm run sync-upstream -- --check            # 只检查是否有新版本（不进 CI 门禁也可）
npm run sync-upstream -- --force            # 版本相同也重写 vendor
# 内网 / 需要代理时（Node ≥22 的 fetch 认 HTTPS_PROXY）：
HTTPS_PROXY=http://127.0.0.1:7899 npm run sync-upstream
```

脚本做的事（`scripts/sync-upstream.mjs`）：
1. 读 registry metadata：`https://registry.npmjs.org/@magpie-community%2Fopencode-workbuddy-auth/latest`，失败回退 `https://registry.npmmirror.com/...`；
2. 比版本（semver），决定是否升级；
3. 下载 tarball → **校验 `dist.integrity`（sha512）** → 解包 `index.mjs` / `package.json`（内置极简 tar.gz 解析，无第三方依赖）；
4. 覆盖 `vendor/upstream/` 并更新 `UPSTREAM.json`（含 sha256 / sha512 / 行数 / 字节数 / fetchedAt）；缺 LICENSE 时自动从上游仓库根补回；
5. 跑**冒烟自检** `scripts/smoke-upstream.mjs`（shim 实例化 → 断言导出两个插件函数、hook 集合完整、`config()` 产出模型、未登录 `loader()` 返回 `{}`）；
6. 打印新旧版本与行数差异（如 `0.2.103 → 0.2.104 · index.mjs 9191 → 9217 行（+26）`）；**任一步失败自动回滚 vendor 到同步前**并退出非 0。

跟进流程：`npm run sync-upstream` → 看 diff / 跑 `npm test` → 升 `plugin.json`/`package.json` 小版本 → commit。

### 3. 用户侧运行时升级（面板按钮，无需等插件新版）

面板「上游版本」区：

- **检查更新** → 读 npm latest，与当前激活版本、vendor 版本比较；
- **升级到 x.y.z** → 主进程下载 tarball → 校验 sha512 → 写快照 `<dataDir>/upstream-snapshots/<version>/{index.mjs,package.json,meta.json}` → **实例化自检**（hooks 齐全 + `config()` 产出模型）→ 原子切换激活指针 → 重载上游模块（`?v=<version>&t=<ts>` 绕过 ESM 缓存）；
- **已下载快照列表** → 每个快照可「启用」/「删除」，也可「回到内置版」= 回滚；
- **失败保护**：下载 / 校验 / 实例化 / 重载任一步失败 → 保持旧版本、快照不落盘（临时目录清理）、错误原文显示在面板。

> 说明：运行时升级默认是**手动点按钮**（不自动拉最新），因为「把 npm 最新代码直接塞进主进程执行」需要用户明确知情；每次切换都先跑实例化自检。

---

## 数据与隐私

| 路径 | 内容 | 权限 / 备注 |
|---|---|---|
| `<MIR userData>/plugin-data/mir-workbuddy/auth.json` | WorkBuddy 多账号登录凭据（v2：`currentId` + `accounts{<accountKey>}`；oauth / desktop 标记 / api key） | **0600**；绝不进日志、面板、导出 |
| `<MIR userData>/plugin-data/mir-workbuddy/auth.<accountKey>.lock` | 按账号的续期跨进程锁（无账号时是 `auth.lock`） | 瞬时文件，用完即删 |
| `<MIR userData>/plugin-data/mir-workbuddy/usage-cache.json` | 各账号上次读取的额度快照（`{accountKey: {at, plan, windows, signIn, label?}}`） | **0600**；只存展示字段，不含 token；删凭据**不**删快照 |
| `<MIR userData>/plugin-data/mir-workbuddy/usage-stats.json` | 网关自记的 token 用量（按天 / 模型 / 账号聚合，保留 90 天） | **0600**；只有数字，不含 prompt 内容 |
| `<MIR userData>/plugin-data/mir-workbuddy/gateway.json` | 本地网关端口 + 本地访问令牌 `mir-workbuddy-gateway-<hex>` | 仅本机；令牌同时写进 Harness 配置的模型 `apiKey` 里 |
| `<MIR userData>/plugin-data/mir-workbuddy/upstream-active.json` | 当前激活的上游快照版本 | 缺省 = vendor 内置版 |
| `<MIR userData>/plugin-data/mir-workbuddy/upstream-snapshots/<ver>/` | 运行时下载的上游快照 | 可删除 |
| MIR `ctx.store`（插件 kv） | `options` / `selectedModels` / `injected` | 小状态 |

- 网关**只绑 `127.0.0.1`**，并校验 `socket.remoteAddress` 必须是回环；`POST /v1/chat/completions` 必须带本地 `apiKey`。
- 日志脱敏：`authLogLine()` 只输出 `type/source/accountId(头尾)/fp(sha256 前 8 位)`；`redactLogText()` 会把 JWT / Bearer / `sk-…` 串换成 `***`；上游 `client.app.log` 也经同一层脱敏。
- 上游自身会在 `$XDG_DATA_HOME/opencode-workbuddy-auth/state.json`（macOS 默认 `~/.local/share/...`）写一份脱敏状态（被拒过的 system prompt 摘要、离线模型、会话 id 的 salt），只读桌面端签入文件，不改任何 WorkBuddy 客户端文件。

---

## 开发与门禁

```bash
npm run check          # 逐文件 node --check 语法门禁（js/mjs 各起一次；.vue 抽 <script> 块校验），输出被校验文件数
npm test               # node --test test/*.test.mjs（全部离线，不依赖真实网络 / 真实账号）
npm run build          # vite 打渲染层 main.js + mir.css（先到 .build-tmp 再搬到仓库根）；esbuild 打 main-main.js
npm run smoke:upstream # 用 shim 实例化 vendor 上游并打印模型数
npm run sync-upstream  # 跟进上游（见上）
```

> `node --check a.js b.js c.js` 在 Node 里只校验**第一个**文件（后面的全被忽略），所以门禁不是拼一串文件名，而是 `scripts/check.mjs` 逐文件起 `node --check`；`.js/.mjs` 会复制成临时 `.mjs` 再校验（Node 22 在无 `type:module` 的目录里对 `.js` 即使有语法错也会 exit 0）。`test/checkGate.test.mjs` 用「最后一个文件是坏的」反例自证门禁会拦。`node scripts/check.mjs --json` 输出 `{ok, files, units, vue, checked:[{file, units}], failures}` —— `checked` 是**逐文件清单**（相对仓库根、`/` 分隔），`test/checkGate.test.mjs` 用它和独立遍历结果做**集合比对**，确保每个源文件都被逐个校验到。目标路径一律相对**脚本所属仓库根**解析（不随 cwd 漂移）。

构建产物 `main.js` / `mir.css` / `main-main.js` 与 `node_modules/` 不进 git（与 `mir-adblock` 等插件一致），MIR 安装时自动 `npm install && npm run build`。

### 测试清单（`test/`）

| 文件 | 覆盖 |
|---|---|
| `test/shim.test.mjs` | shim 实例化上游 → hook 集合完整、`config()` 产出模型、`chat.headers`、未登录 `loader() === {}`、`client.auth.set/lock` 落盘、日志不泄漏 token、`validateHooks` 拒绝契约变更；**未登录时锁文件仍是 legacy `auth.lock`** |
| `test/models.test.mjs` | 只放行 OpenAI 兼容（`/v2`）模型；Claude（`/v1`）被排除并标记 `reason:'claude'`；语音模型标记 `speech`；用真实 vendor 上游校验全部模型 |
| `test/authStore.test.mjs` | `auth.json` 0600 写入 / 读回 / 清除；api / desktop 形状；日志与面板描述不含 token |
| `test/accounts.test.mjs` | **v1 → v2 迁移**（只读路径不写盘、显式 `load()` 才落盘 v2、两账号并存、按账号写入不抢当前账号、select / rename / clear）；shim 账号 scope（`runAsAccount` 的 `getAuth` / `client.auth.set` / `lock` 不串号、锁文件按账号分、两个账号的锁互不阻塞、**带身份的续期按 body 指纹落槽不写进别的账号**）；登录判重（API Key 按 key、OAuth 按上游 `same()`）；**退出 / 移除账号后额度快照仍可读**；`authExpired` 按账号（**移除账号不清掉新当前账号的失效标记**）；**`getUsage` 在账号 scope 内调用上游 hook**；**state 不含任何 token** |
| `test/usageStats.test.mjs` | `normalizeUsage` 字段映射；SSE usage 嗅探（跨 chunk 切断）；网关 `onUsage`（流式 + 聚合）；`usage-stats.json` 按天 / 模型 / 账号聚合、0600、不含 prompt、保留窗口裁剪、坏文件容错；**MIR 账本过滤 `workbuddy/`+`workbuddy-ai/` 且排除 `error === true`**；账本只读（size/mtime/内容不变）；`usage-cache.json` 只存白名单字段 + 快照上限；controller 两块统计分开且不相加 |
| `test/gateway.test.mjs` | `/v1/models`；`/v1/chat/completions` 流式**逐块透传**（用「门闩」流证明不是整包缓冲）；非流式聚合；`workbuddy/<id>` 与裸 `<id>` 两种模型 id 都被接受且上游收到原始 id；错 key / 未知模型 / Claude（含带前缀）/ 未登录 / 上游非 2xx 透传；非回环拒绝；`aggregateSse` |
| `test/contract.test.mjs` | **跨模块契约**：真实 vendored 上游模型 → `mergeHarnessConfig` 注入的 `workbuddy/<raw>` id → 按 MIR 的方式发 `POST {model.apiBase}/chat/completions`（`body.model = model.id`、`Bearer model.apiKey`）→ 网关归一化 → 上游收到 `<raw>` 且 200 |
| `test/upstream.test.mjs` | semver 比较与升级决策；registry 元数据解析；sha512 / sha256 integrity 校验与篡改检测；tar.gz 解包；`UPSTREAM.json` 字段 |
| `test/snapshot.test.mjs` | 快照激活 / 回滚到 vendor / 切旧版本；损坏快照被拒且保留旧版本；删除保护；`checkLatest`；`install`（下载 + 校验 + 冒烟 + 切换）与 integrity 失败 / tarball 失败 / 冒烟失败时保持旧版本；ESM 缓存按版本失效 |
| `test/syncUpstream.test.mjs` | `scripts/sync-upstream.mjs` 的 `runSync`：**篡改 tarball 被 sha512 拦下且 vendor 一字节不动**；package.json 版本不一致被拒；正常升级写 vendor + UPSTREAM.json provenance + 跑冒烟；冒烟失败回滚；`--check` / 已是最新不写盘；`--no-test` 跳过冒烟；registry 全挂 / 缺 index.mjs 的报错 |
| `test/controller.test.mjs` | 控制器启动（上游加载 / 网关回环 / 模型 17 个 / 状态不含 token / `gateway.json` 0600）；API Key 登录 0600；登出；选项与勾选持久化；额度 / 签到未登录文案；端口复用与端口被占换新端口并落盘；**取消登录不写 error**；**启动时激活快照坏了自动回落 vendor 并复位指针**；切坏快照保持原版本；**「自检通过但真实加载抛错」的快照必须报失败且保留上一个快照（不是静默降级 vendor）**；上一个快照也坏时恢复链强制落回 vendor |
| `test/harnessMerge.test.mjs` | Harness 配置合并：保留用户模型、替换本插件条目、端口漂移改写、取消接入；**用户自建 `workbuddy/xxx` 不被认领 / 删除 / 改写默认模型**（apiKey 标记为主判据） |
| `test/checkGate.test.mjs` | `npm run check` 门禁自证：`--json` 的 `checked` 清单与独立遍历**集合相等**（覆盖 `src/`+`scripts/`+`test/` 全部源码）；「最后一个文件语法错」反例必须 exit 1（对照 `node --check a b` 只看第一个）；`.vue` `<script>` 块语法错会被拦；不存在的目标显式报错；相对目标按仓库根解析（cwd 里同名 `src/` 不会串台）；跳过规则在临时目录里验证 |

---

## 审计过的上游行为（如实告知）

上游 `index.mjs` 里的这些行为不是我们加的，但会在你用本插件时生效（详见 `NOTICE.md` 与上游 README）：

- 伪装 WorkBuddy 官方客户端（`User-Agent: WorkBuddy/5.13.2 …`、`X-IDE-*` 等 header、gzip body）；
- 对 WorkBuddy 的 system prompt 拒绝（11128 unapproved channel）做改写 / 搬移 / 加逗号重试，隐去 DeepSeek Harness 的名字；
- 读取本机 WorkBuddy 桌面端的签入文件（只读）、代签到（checkin）、AI 站 `/v2/report` 遥测上报；
- 关闭 `cn_flash_estimate` 时不会读本机 magpie 台账。

我们**没有**修改上游代码（`vendor/upstream/index.mjs` 是原文件精确拷贝，sha256 记录在 `UPSTREAM.json`）。

---

## 版本记录

- **未发布（工作区改动，未改版本号）**：**多账号登录**（`auth.json` v2 + 自动迁移 v1、账号切换 / 新增 / 移除 / 重命名、按账号的 shim scope 与续期锁文件）；**按账号看额度**（`usage-cache.json` 额度快照，退出 / 移除后仍可看并标注时间与已失效，API Key 如实标注查不到额度）；**插件内 Token 统计**（网关自记 `usage-stats.json` 按天 / 模型 / 账号 + MIR 账本只读对照，排除 error 记录，两者不相加）。
- **0.1.1**：面板文案中文化（英文文案补全中文/本地化错误与额度文案）；模型按**免费 / 收费分组**展示（`free_only` 生效时隐藏收费组并提示）；refresh token 吊销加固（跨进程 `auth.lock`、renewal 串行化、状态隔离）；登录失效在面板上明确提示。
- **0.1.0**：首个公开版本。

---

## 许可

- 本插件自身：MIT（见 `LICENSE`）。
- 上游 `@magpie-community/opencode-workbuddy-auth`：MIT，`Copyright (c) 2026 magpie-community contributors`，原文见 `vendor/upstream/LICENSE`，归属与再分发说明见 `NOTICE.md`。
