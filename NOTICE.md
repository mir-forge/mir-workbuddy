# NOTICE — 第三方组件归属与许可

本插件（`mir-workbuddy`）包含并再分发下列第三方作品：

## @magpie-community/opencode-workbuddy-auth

- **项目**：`magpie-community/plugins` → `packages/workbuddy`
- **仓库**：https://github.com/magpie-community/plugins
- **npm 包**：`@magpie-community/opencode-workbuddy-auth`
- **当前随插件内置的版本**：见 `vendor/upstream/UPSTREAM.json`（`version` / `tarball` / `integrity` / `sha256` / `fetchedAt`）
- **许可**：MIT（原文见 `vendor/upstream/LICENSE`，`Copyright (c) 2026 magpie-community contributors`）
- **使用方式**：上游 `index.mjs` 以**未修改**的原始文件形式随插件分发（`vendor/upstream/index.mjs`），由 `src/main/shim.js` 提供最小 magpie / OpenCode 宿主面把它实例化；`src/shared/upstream.js` 与 `scripts/sync-upstream.mjs` 负责校验 integrity（sha512）后跟进新版本。
  - 说明：npm tarball 内不含 LICENSE 文件，因此我们把上游仓库根目录的 MIT LICENSE 原文拷贝到 `vendor/upstream/LICENSE` 以履行 MIT 的署名与许可附带义务。
- **未做修改**：`vendor/upstream/index.mjs` 与 npm tarball 内的 `package/index.mjs` 字节一致（sha256 见 `UPSTREAM.json`）。
- **免责**：上游作者未对本插件作出任何背书；本插件与本项目并非上游官方发行版。

## 行为与风险提示（非版权）

上游实现（以及本插件对它的复用）会**模拟 WorkBuddy 官方客户端**的行为（伪装 User-Agent / 请求头、按客户端版本对齐、改写部分发送内容等），并读取 WorkBuddy 桌面端签入文件、代每日签到、向 AI 站上报部分遥测。这些行为**可能违反 WorkBuddy / 腾讯的服务条款，并可能导致账号被限流或封禁**。

**本插件与上游作者均不对账号风险负责；仅供个人学习研究使用，风险自负；请优先使用官方 API Key。**

## 本插件自身

- **许可**：MIT（见 `LICENSE`），`Copyright (c) 2026 mir-forge contributors`
- **仓库**：https://github.com/mir-forge/mir-workbuddy
