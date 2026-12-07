# 项目状态基线（v5.2.0）

> 导航：[项目总览](../README.md) ｜ [使用指南](USER-GUIDE.md) ｜ [写作方法论与创作内核](WRITING.md) ｜ [系统架构与工程基线](ARCHITECTURE.md) ｜ [更新日志](../CHANGELOG.md)

当前包版本：`5.2.0` ｜ 基线基准提交：`f650354` ｜ 界面体系：**浮岛工坊 5.0** ｜ 磁盘格式：`zhizhang/5.0`（严格校验，不兼容旧版格式）｜ Node 基线：`>= 22.13.0`（CI Node `24`）

---

## 1. 代码库与资产量化基线

以下数据基于 `v5.2.0` 仓库源码实测统计，作为后续重构与演进的对照基线：

| 作用域 | 文件数 | 代码行数 | 说明 |
| --- | --- | --- | --- |
| `packages/core/src` | `55` TS | `4,560` | L0 零外部依赖基础机制层 |
| `packages/agent/src` | `22` TS | `5,573` | L1.5 独立 Agent 会话与 KV-Cache 内核 |
| `packages/ui/src` | `23` TS/TSX + `8` CSS | `2,746` + `1,819` | L1 令牌、原语与单源中文文案 |
| `packages/fanqie/src` | `77` TS | `13,569` | L2 番茄长篇写作引擎 |
| `packages/toutiao/src` | `31` TS | `4,677` | L2 今日头条图文引擎 |
| `apps/desktop/src` | `165` TS/TSX + `17` CSS | `28,709` + `6,127` | L3 桌面端与 Web 宿主（已合并原 `workbench` 51 命令契约与编辑内核） |
| **全仓源码汇总** | **`373` TS/TSX + `25` CSS** | **`59,834` + `7,946`** | **全仓单文件 `<= 512` 行（CSS 最大 `512` 行，TS 最大 `471` 行）** |

- **业务与技能资产规模**：`51` 条单源命令（`COMMAND_SPECS`）、`5` 类子代理角色（`researcher`/`reviewer`/`drafter`/`extractor`/`planner`）、番茄 `10` 工具 / `9` Skill / `3` 风格包 / `6` 冷启动样稿 / `9` 类 `70` 张内置技法卡、头条 `7` 工具 / `4` Skill（`TITLE_MAX = 34`、`PASS_SCORE = 84`）；[manifest.json](../assets/manifest.json) `schemaVersion: 4`（共 `72` 份技能文件：番茄 `39` 份含 `5` 共享参考 + 头条 `33` 份）；工程脚本 `scripts/` 共 `19` 份（含 [clean.mjs](../scripts/clean.mjs)）。

---

## 2. 静态守卫与质量基线矩阵

### 2.1 类型与异常静态基线（[any-baseline.json](../scripts/any-baseline.json)）

| 指标 | 当前实测值 | 基线上限 | 约束来源 |
| --- | --- | --- | --- |
| `any` 出现次数 | `0` | `0` | `[G-type]`（PR 禁止放宽） |
| 非空断言（`!`） | `0` | `0` | `[G-type]`（PR 禁止放宽） |
| 明确赋值（`!:`） | `0` | `0`（硬归零） | `[G-type]` |
| 双重断言（`as unknown as`） | `0` | `0`（硬归零） | `[G-type]` |
| 非常量 `as` / 尖括号断言 | `7` | `7` | `[G-type]`（目标逐步收敛归零） |
| `packages/` 内裸 `throw new Error` | `0` | `0`（硬禁止） | `[G-error]` |
| `main`/`server`/`session` 裸 `throw new Error` | `0` | `0` | `[G-error]` |

### 2.2 全量 25 项现役守卫清单

由 [guard.mjs](../scripts/guard.mjs)、[guard-ast.mjs](../scripts/guard-ast.mjs) 与 [assets.mjs](../scripts/assets.mjs) 机械执行（已清理历史 `[G-runtime]` / `[G-brand]` / `[G-rules]` / `[G-assets]` 与废弃键 `unusedExports`）：

| 分组 | 现役守卫码 | 核心检查内容 |
| --- | --- | --- |
| **分层与导出（7）** | `[G-exports]` `[G-facade]` `[G-layer]` `[G-core]` `[G-agent]` `[G-app]` `[G-pi]` | 包 `exports` 源存在性与子路径白名单、跨包相对导入隔离、`core` 仅用 `node:`、`agent` 禁模式词与外部包、`ui` 隔离模式/宿主、`session`/`renderer` 禁导 `main/`、`@earendil-works/pi-*` 隔离在 `session/pi-{adapter,messages}.ts` |
| **类型、异常与常量（4）** | `[G-type]` `[G-error]` `[G-copy]` `[G-size]` | AST 级别类型逃逸门禁、裸 `Error` 拦截、头条常量/状态单源防重复、TS/CSS 超过 600 行提示（当前全仓 0 超限） |
| **样式与浏览器安全（7）** | `[G-css]` `[G-css-type]` `[G-css-radius]` `[G-css-motion]` `[G-css-bp]` `[G-css-layer]` `[G-browser-safe]` | 禁 `--ui-`/`--wb-` 与 `!important`、禁令牌外 hex/px 字号/非令牌圆角/动效时长、允许响应式断点白名单、禁 `overrides` 层、5 个浏览器入口传递依赖图禁 `node:*` |
| **打包、版本与文档（4）** | `[G-pack]` `[G-version]` `[G-docs]` `[G-links]` | 桌面包禁打入 `out/web` 与 `out/server`、全仓 7 个 `package.json` + `APP_VERSION` 版本一致、核心文档严格 `<= 6` 份、文档与 `SKILL.md` 本地链接零失效 |
| **技能资产（3）** | `[G-assets-dedupe]` `[G-assets-orphan]` `[G-assets-trigger]` | 技能哈希一致性、零重复参考、零孤儿文件、显式 `references` 按需加载触发与正态规则声明 |

---

## 3. 本地验证矩阵与远端 CI / Release 流水线

### 3.1 本地验证命令矩阵

| 检查项 | 命令 | 覆盖与通过标准 |
| --- | --- | --- |
| 静态门禁 | `npm run check` | `tsc -b` + `eslint --max-warnings=0 .` + `prettier --check .` + `guard.mjs`（零错误零警告） |
| 技能资产清单 | `npm run assets -- check` | `schemaVersion: 4`（72 份文件哈希、Frontmatter、链接、触发与零重复/孤儿） |
| 自动化测试 | `npm test` | `22` 份套件（`unit` 11 + `contract` 2 + `integration` 9，共 `87` 条用例） |
| 增量闭环 | `npm run maintain:changed` | 基于 Git 改动精确执行受影响 lint / prettier / guard / 单测 / invariants |
| 构建与桌面暂存 | `npm run build` / `npm run desktop:build` | 全仓包 + Web/MCP/桌面产物 + 统一内联 `out/worker/docx-worker.js` |
| 维护体检与不变量 | `npm run maintain -- doctor --build` | 全阶段零错误零警告，校验编译产物 CSS `@layer` 层序并输出 `.cache/maintain/report.json` |
| 双端 E2E + 无障碍 | `npm run test:e2e:web` / `npm run test:e2e` | Web `5/5` + Electron `6/6`（`@axe-core/playwright` + `assertNoDuplicateTestIds`） |
| 产物与缓存清理 | `npm run clean` | 清理 `.cache` / `dist` / `out` / `test-results` / `tsbuildinfo`（默认保留 `release/`，`--release` 全清） |
| 原生发行验证 | `npm run release:verify` | Windows 本地发行前总检（静态门禁 + 资产 + 单测 + 双端 E2E + `invariants` + NSIS/ZIP 打包与 [check-desktop-package.mjs](../scripts/check-desktop-package.mjs)） |

### 3.2 远端 CI / Release 流水线与测试边界

- **远端 CI（[ci.yml](../.github/workflows/ci.yml)）**：`check`（Ubuntu Node 24，含 PR `any-baseline.json` 防放宽校验 + `assets check` + `build` + `maintain invariants` + Web E2E）→ `test`（Ubuntu + Windows Node 24）→ `e2e`（Windows Electron）→ `package`（master/tag `desktop:build` + `maintain invariants` + NSIS/ZIP 打包、`check-desktop-package.mjs` 冒烟与 `SHA256SUMS`）。
- **自动发行（[release.yml](../.github/workflows/release.yml)）**：Tag `v*` 或手动触发，复用 `ci.yml` 全量验证后从 [CHANGELOG.md](../CHANGELOG.md) 提取对应版本章节并发布校验后的 Windows 产物。
- **外部边界**：自动化测试全程使用本地确定性桩（[harness.mjs](../test/support/harness.mjs) / [fake-model.mjs](../test/desktop/fake-model.mjs) / [clock.mjs](../test/support/clock.mjs)），不含真实付费模型实测评分基准。

---

## 4. 已盘点工程待办与后续迭代优先级

以下待办均为 `v5.2.0` 基线静态审计确认的真实存量项，供后续开发按优先级认领（当前不影响运行与门禁通过）：

| 优先级 | 类别 | 具体项与代码位置 |
| --- | --- | --- |
| **P2** | `as` 断言基线继续收紧（7 → 0） | 收敛剩余 `7` 处非 `const` `as` 断言：[parse.ts](../packages/core/src/schema/parse.ts)、[parsers.ts](../apps/desktop/src/main/ipc/parsers.ts)、[ipc.ts](../apps/desktop/src/shared/ipc.ts)、[web-bridge.ts](../apps/desktop/src/renderer/state/web-bridge.ts) |
| **P2** | Git 仓库分支整理 | 清理已合并本地分支（`chore/doc-skill-audit`、`refactor/v5-architecture`），并按需归档远端 `origin` 上的历史旧分支 |
