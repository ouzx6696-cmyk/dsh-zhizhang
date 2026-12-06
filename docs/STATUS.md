# 项目状态

> 导航：[项目总览](../README.md) ｜ [使用指南](USER-GUIDE.md) ｜ [写作方法论与创作内核](WRITING.md) ｜ [系统架构与工程基线](ARCHITECTURE.md) ｜ [更新日志](../CHANGELOG.md)

当前包版本：`5.2.0` ｜ 界面体系：**浮岛工坊 5.0** ｜ 磁盘格式：`zhizhang/5.0`（自动无损兼容 `zhizhang/4.0`）

## 1. 本地验证矩阵

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 静态门禁 | `npm run check` | 通过（`tsc -b` + `eslint --max-warnings=0` + `prettier` + [guard.mjs](../scripts/guard.mjs) 含 `[G-agent]` / `[G-version]` / `!important` / 5 入口浏览器安全图 / 本地链接检查） |
| 技能资产清单 | `npm run assets -- check` | 通过（`schemaVersion: 4`，番茄 `39` 份含 `5` 共享参考 + 头条 `33` 份，零重复 `[G-assets-dedupe]`、零孤儿 `[G-assets-orphan]` 与显式参考触发 `[G-assets-trigger]`） |
| 自动化测试 | `npm test` | 通过（`17` 份套件：单测 `11` 份 + 集成 `6` 份，含插件化 `ModeAgentSpec`、`stopReason: "length"` 分流、4 层技能覆盖、`<injected_skill>`/`<reinjected_skills>`、WCAG AA 对比度与 `compactPremise`） |
| 构建与桌面暂存 | `npm run build` / `npm run desktop:build` | 通过（全仓包 + Web/MCP/桌面产物 + 统一内联 `out/worker/docx-worker.js`） |
| 维护体检与不变量 | `npm run maintain -- doctor --build` | 通过（全阶段零错误零警告，含 Web/Desktop 编译产物 CSS `@layer` 层序验证与 `.cache/maintain/report.json`） |
| 双端 E2E + 无障碍 | `npm run test:e2e:web` / `npm run test:e2e` | 通过（Web `5/5` + Electron `6/6`，`@axe-core/playwright` + `assertNoDuplicateTestIds`） |
| 原生发行验证 | `npm run release:verify` | Windows 本地发行前总检（静态门禁 + 测试 + 双端 E2E + `invariants` + NSIS/ZIP 打包与 [check-desktop-package.mjs](../scripts/check-desktop-package.mjs)） |

## 2. 守卫基线与 CI 边界

- **静态基线与规则真源**：见 [any-baseline.json](../scripts/any-baseline.json)、[guard.mjs](../scripts/guard.mjs)（`[G-core]` / `[G-agent]` / `[G-facade]` / `[G-layer]` / `[G-app]` / `[G-pi]` / `[G-copy]` / `[G-type]` / `[G-error]` / `[G-size]` / `[G-css]` / `[G-css-bp]` / `[G-browser-safe]` / `[G-version]` / `[G-links]` / `[G-pack]` / `[G-docs]`）与 [assets.mjs](../scripts/assets.mjs)（`[G-assets-dedupe]` / `[G-assets-orphan]` / `[G-assets-trigger]`）；已清理历史 `[G-runtime]` / `[G-brand]` / `[G-rules]` / `[G-assets]` 与废弃基线键 `unusedExports`。
- **远端 CI（[ci.yml](../.github/workflows/ci.yml)）**：`check`（Ubuntu Node 24，含 PR 基线防放宽校验 + `maintain invariants` + Web E2E）→ `test`（Ubuntu + Windows Node 24）→ `e2e`（Windows Electron）→ `package`（master/tag `desktop:build` + `maintain invariants` + NSIS/ZIP 打包、`check-desktop-package.mjs` 冒烟与 `SHA256SUMS`）。
- **外部边界**：自动化测试全程使用本地确定性桩（`fake-port.mjs` / `fake-model.mjs` / `clock.mjs`），不含真实付费模型实测评分基准。
