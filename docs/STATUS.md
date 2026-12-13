# 项目状态

> 导航：[项目总览](../README.md) ｜ [使用指南](USER-GUIDE.md) ｜ [写作方法论](WRITING.md) ｜ [系统架构](ARCHITECTURE.md) ｜ [更新日志](../CHANGELOG.md)

本文记录项目的 **当前真实基线**，供后续开发对照。每次发布或较大重构后整体刷新本页；历史数字只保留在 [更新日志](../CHANGELOG.md) 中。

| 项 | 值 |
| --- | --- |
| 当前版本 | `6.0.0`（`work` 分支，整合番茄 V6 工作流、静墨书案前端与 P1 数据安全修复） |
| 基线日期 | 2026-12-13 |
| 实测环境 | Windows，Node `24.15.0` |

---

## 1. 版本标识

项目里同时存在几套版本号，含义各不相同：

| 标识 | 值 | 含义 |
| --- | --- | --- |
| 包版本 | `6.0.0` | 7 份 `package.json`、`package-lock.json` 与 `APP_VERSION`，由 `[G-version]` 保持一致 |
| 界面与工作流 | 静墨书案 / 番茄 V6.0.0 | 平铺三区 1280px 工作台 + 独立 `writingProfile` + 9 套 V6 技能（61 份资产） |
| 磁盘格式 | `zhizhang/5.0` | `packages/core/src/paths.ts`，严格校验 |
| 会话库 / 章节索引 | Schema v5 / v2 | `state.sqlite` / `index.sqlite` |
| 技能清单 | `schemaVersion: 4` | `assets/manifest.json`（61 份） |
| 头条规则 | `RULES_VERSION = "4.0.0"` | `packages/toutiao/src/rules/constants.ts` |
| 验收快照前缀 | `v6-` | 头条验收与番茄章节版本号（`rev-v6-`） |

---

## 2. 规模快照

统计方法：`git -c core.quotepath=off ls-files` 列出受版本控制的文件，按 `split("\n")` 计行（含空行与注释）。

| 范围 | 文件 | 行数 |
| --- | --- | --- |
| `packages/core/src` | 56 TS | 5,005 |
| `packages/agent/src` | 23 TS | 6,493 |
| `packages/ui/src` | 23 TS/TSX + 8 CSS | 2,969 + 1,822 |
| `packages/fanqie/src` | 88 TS + 1 JSON（技法库） | 17,959 + 1,325 |
| `packages/toutiao/src` | 31 TS | 4,915 |
| `apps/desktop/src` | 175 TS/TSX + 17 CSS | 31,752 + 6,564 |
| **源码合计** | **396 TS/TSX + 25 CSS** | **69,093 + 8,386** |
| `test/` | 34 `.mjs` | 13,459 |
| `scripts/` | 21 `.mjs` + `any-baseline.json` | 3,044 |
| 内置技能 | 番茄 28 + 头条 33 份 Markdown | 1,497 + 1,431 |

- 单文件最大：TS 593 行（`packages/fanqie/src/domain/inspect.ts`），CSS 580 行（`apps/desktop/src/renderer/styles/agent-cards.css`）。没有文件超过 600 行。
- 业务规模：54 条工作台命令（读 22 / 写 32）、38 个 IPC 通道、13 类提案卡；番茄 10 个工具 / 9 套 V6 技能（含 11 份 `_shared/` 与 4 篇黄金样本） / 3 个风格包 / 8 类故事 × 5 种风格 × 4 档节奏 / 70 张技法卡；头条 7 个工具 / 4 套技能；4 个通用 Agent 工具；5 类子代理；20 个错误码。

---

## 3. 验证结果

### 3.1 v6.0.0 合并后实测（2026-12-13，Windows，Node 24.15.0）

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 静态门禁 | `npm run check` | 通过；guard 扫描 396 TS/TSX、25 CSS、6 份文档，`any / ! / !: / doubleCast / as` 全为 0，`[G-version]` 6.0.0 一致 |
| 技能资产 | `npm run assets -- check` | 通过（61 份：番茄 28 + 头条 33） |
| 单元 / 契约 / 集成 | `npm test` | **131 / 131 通过**（24 个套件：unit 11 + contract 2 + integration 11） |
| Web 与 MCP 构建 | `npm run build` | 通过 |
| 桌面构建 | `npm run desktop:build` | 通过 |
| 构建不变量 | `npm run maintain -- invariants` | **0 错误 0 警告** |
| Web E2E + 无障碍 | `npm run test:e2e:web` | **7 / 7 通过**（含静墨书案 1280×800 日/夜主题视觉巡检） |
| Electron E2E + 无障碍 | `npm run test:e2e` | **6 / 6 通过** |

构建时 Vite 对 `lucide-react` 的 `"use client"` 指令给出提示，不影响产物。

### 3.2 尚未验证

- Node `22.19.0` 未在本地实测（CI 的 test 矩阵覆盖 Ubuntu / Windows × Node 22.19.0 / 24）。
- `npm run release:verify`：NSIS / ZIP 打包、代码签名、安装包冒烟、双窗口升级与跨版本回退。
- 跨进程断电矩阵、完整三方冲突预览、重复决策的跨客户端幂等。
- 真实模型下的生成质量、采纳率、返工率、首字延迟与费用。所有自动化测试都使用本地确定性桩（`test/support/harness.mjs`、`test/desktop/fake-model.mjs`）。

---

## 4. 工程门禁

### 4.1 守卫（共 25 个）

| 分组 | 守卫 | 来源 |
| --- | --- | --- |
| 分层与导出（7） | `[G-exports]` `[G-facade]` `[G-layer]` `[G-core]` `[G-agent]` `[G-app]` `[G-pi]` | `guard.mjs`、`guard-ast.mjs` |
| 类型、异常、常量、体量（4） | `[G-type]` `[G-error]` `[G-copy]` `[G-size]`（仅警告） | `guard.mjs`、`guard-ast.mjs` |
| 样式与浏览器安全（7） | `[G-css]` `[G-css-type]` `[G-css-radius]` `[G-css-motion]` `[G-css-bp]` `[G-css-layer]` `[G-browser-safe]` | `guard.mjs` |
| 打包、版本、文档（4） | `[G-pack]` `[G-version]` `[G-docs]` `[G-links]` | `guard.mjs` |
| 技能资产（3） | `[G-assets-dedupe]` `[G-assets-orphan]` `[G-assets-trigger]` | `assets.mjs` |

类型基线 [any-baseline.json](../scripts/any-baseline.json) 全为 0；`!:` 与 `as unknown as` 硬性归零；`packages/` 内裸 `throw new Error` 直接报错。另有 `maintain invariants` 的 9 个发现码（CSS 层序与构建外置检查）。

### 4.2 CI 与发布

- **[ci.yml](../.github/workflows/ci.yml)**（任意分支 push、PR、手动、被复用）：
  - `check`（Ubuntu，Node 24）：`npm ci` → `check` → PR 类型基线防放宽 → `assets check` → `build` → `invariants` → Web E2E → `npm audit --omit=dev --audit-level=high`（只告警）。
  - `test`：Ubuntu / Windows × Node 22.19.0 / 24，`npm ci --engine-strict` 后 `npm test`。
  - `e2e`（Windows，Node 24）：Electron E2E。
  - `package`（仅 `master`、标签、手动或被复用时）：桌面构建、NSIS/ZIP 打包、签名核对、`check-desktop-package.mjs` 冒烟、`SHA256SUMS`。
- **[release.yml](../.github/workflows/release.yml)**：标签 `v*` 或手动触发，复用 `ci.yml`；校验标签与包版本一致和校验和，从 `CHANGELOG.md` 的 `## <版本>` 段生成发布说明。
- **Dependabot**：npm 与 GitHub Actions 每周检查。

---

## 5. 技术债与待办

以下条目来自本次对代码的逐区审计，均附代码位置。优先级：**P1** 可能导致数据或行为错误，**P2** 一致性与可维护性，**P3** 工具链与文档卫生。

### P1

当前 `v6.0.0` 已清零原 7 项 P1 缺陷（头条 `tt_plan_stage`/`tt_draft_stage` 门禁与写锁、全量台账命令锁统一、`applyProposal` 未知类型显式抛错、Windows 作品模型策略路径归一化、番茄锚点与 `resolveWorkPace` 对齐、`early-retrieval` 兼容旧书导入 `CNNN` 章号）。

### P2

- **上下文层号不一致**：系统提示、drafter 提示、`context_build` 参数描述写「L0–L4」，实际为 11 个块、层号 0–6；`layers.ts` 注释写「L2 本幕正文」，块 id 是 `l1-continuity`。
- **子代理角色分散在 5 处定义**（见 [系统架构 · 扩展清单](ARCHITECTURE.md#72-扩展清单)），应收敛为单一运行时常量。
- **压缩状态上限不一致**：`lockedDecisions` / `continuityFacts` 合并截 12 条、解析允许 16 条；`openNextSteps` 提示写 8 条、代码截 10 条；技能再注入先选 3 个再按阶段过滤，被过滤的名额不补位（`packages/agent/src/compact.ts`、`compaction-state.ts`、`prompt.ts`）。
- **交接被注释为「纯只读」**，实际调用模型并保存源会话（`packages/agent/src/compact.ts`）。
- **工具排序使用 `localeCompare`**，不同 locale 下可能破坏 Tier 0 字节稳定，宜改为码点比较（`packages/fanqie/src/tools/index.ts`、`packages/toutiao/src/tools/index.ts`）。
- **头条 `SKILL.md` 硬写 34 / 84**，与单源插值的约定不符。
- **组件内联中文文案**：`TrialDraft.tsx`、`proposal-apply.ts`、`EngineTab.tsx`、`WorkspaceTab.tsx`、`ProposalCard.tsx`、`BibleVoiceCard.tsx`。
- **头条状态集合不一致**：台账有「已发」，文章状态与 UI 映射没有；`ArticleMetaSchema` 重复列出状态字面量，未引用 `ARTICLE_STATUSES`。
- **头条草稿命名混用**：Agent 写 `draft-NNN.md`，界面写 `rev-NNN.md`，「最新」按 mtime 判定。
- **疑似死代码**：`resolveDraftTrack`、`parseMotifsFromS3`（仅单测引用）、`FIRST_ORDER_CLICHES`；core/agent 中 `closeIndexDb`、`retryFsOp`、`shortHash`、`previewSystemPrompt` 等导出无外部引用。
- **遗留命名**：`BibleDataFile` 仍使用拆分前的 9 个文件名作变更标签（`packages/fanqie/src/bible/view.ts`）。
- **时钟注入**：`reopenChapter` 直接使用 `systemClock`（`packages/fanqie/src/commands/chapter.ts`）。
- **导入快照**只存内存（最多 4 个），文件夹导入不使用快照（`apps/desktop/src/main/services/import-snapshot.ts`、`packages/fanqie/src/commands/import.ts`）。
- **core 含模式痕迹**：`workspace-index.ts` 写死 `chapters/*.md`，写锁 `kind` 带业务语义。
- **`modelPolicies` 不清理**：作品移动或删除后旧条目保留，上限 2000。

### P3

- `check-desktop-package.mjs` 依赖的 `@electron/fuses` 未直接声明；根目录脚本依赖 hoist 才能找到 `@playwright/test`。
- 过时注释：`packages/ui/src/tokens/tokens.ts` 引用不存在的测试文件；`packages/ui/src/tokens/component.css` 部分宽度注释待同步。
- `assets/sources.json` 与 `manifest.json` 写「16 垂类语料」，实际 12 份垂类 + 4 份通用/故事。
- Electron Fuses 可增加 `enableEmbeddedAsarIntegrityValidation` 与 `enableCookieEncryption`。
- 远端待评估的 Dependabot 依赖更新分支计划在 `v6.0.0` 发布后单开 PR 处理。
- 远端遗留旧分支：`feat/INF-01-quality-gates`、`feat/v1.4-complete`、`fix/M0-1-qa-gate`、`integration/v1.4`。
- `[G-docs]` 已到 6 份上限，新增说明须并入现有文档。

---

## 6. 性能基线

以下为 V5.5 在 Linux 云机（Node 24.22.3）上的实测，单位 ms，仅供定位，不构成发布承诺。复测命令：`npm run bench:chapters`、`npm run bench:workflows`、`npm run bench:context`（只做离线装包）。

**千章列表**（每章 2,000 字符；V5.4 / V5.5 各 5 个独立进程交替运行，取中位数）

| 操作 | V5.4 | V5.5 |
| --- | ---: | ---: |
| 首次列表并建索引 | 1200.50 | 1125.19 |
| 普通热读 | 12.34 | 12.37 |
| 单章等长更新后列表 | 12.90 | 13.94 |
| 只读列表 | 58.97 | 8.59 |

**长会话与文章列表**（单轮同机，千节点 / 千篇）

| 操作 | 优化前 | 优化后 |
| --- | ---: | ---: |
| 更新标题后保存会话 | 7.79 | 5.02 |
| 重复保存会话 | 5.08 | 3.57 |
| 千篇文章列表（并发上限 16） | 111.40 | 125.11 |

- 只读缓存按解析函数与路径隔离，每个解析函数最多 4,096 行元数据，不缓存正文。
- 文章列表限并发后未证实吞吐提升；尚未采集真实长会话的浏览器帧耗时与内存峰值。
- 后续应在 Windows 与真实作品副本上复测，同一机器交替运行旧版与候选版至少 5 轮再比较中位数。
