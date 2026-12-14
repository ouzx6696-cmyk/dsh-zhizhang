# 项目状态

> 导航：[项目总览](../README.md) ｜ [使用指南](USER-GUIDE.md) ｜ [写作方法论](WRITING.md) ｜ [系统架构](ARCHITECTURE.md) ｜ [更新日志](../CHANGELOG.md)

本文记录项目的 **当前真实基线**，供后续开发对照。每次发布或较大重构后整体刷新本页；历史数字只保留在 [更新日志](../CHANGELOG.md) 中。

| 项 | 值 |
| --- | --- |
| 当前版本 | `6.2.1`（静墨书案界面、目录检索和键盘操作） |
| 基线日期 | 2026-12-14 |
| 实测环境 | Linux，Node `24.22.3` |

---

## 1. 版本标识

项目里同时存在几套版本号，含义各不相同：

| 标识 | 值 | 含义 |
| --- | --- | --- |
| 包版本 | `6.2.1` | 7 份 `package.json`、`package-lock.json` 与 `APP_VERSION`，由 `[G-version]` 保持一致 |
| 界面与工作流 | 静墨书案 / 番茄 V6.0.0 | 平铺三区 1280px 工作台 + 独立 `writingProfile` + 9 套 V6 技能（61 份资产） |
| 磁盘格式 | `zhizhang/5.0` | `packages/core/src/paths.ts`，严格校验 |
| 会话库 / 章节索引 | Schema v5 / v3 | `state.sqlite` / `index.sqlite` |
| 技能清单 | `schemaVersion: 4` | `assets/manifest.json`（61 份） |
| 头条规则 | `RULES_VERSION = "4.0.0"` | `packages/toutiao/src/rules/constants.ts` |
| 验收快照前缀 | `v6-` | 头条验收与番茄章节版本号（`rev-v6-`） |

---

## 2. 规模快照

统计方法：`git -c core.quotepath=off ls-files` 列出受版本控制的文件，按 `split("\n")` 计行（含空行与注释）。

| 范围 | 文件 | 行数 |
| --- | --- | --- |
| `packages/core/src` | 57 TS | 5,120 |
| `packages/agent/src` | 26 TS | 6,853 |
| `packages/ui/src` | 23 TS/TSX + 8 CSS | 3,091 + 1,828 |
| `packages/fanqie/src` | 94 TS + 1 JSON（技法库） | 18,787 + 1,325 |
| `packages/toutiao/src` | 31 TS | 5,212 |
| `apps/desktop/src` | 181 TS/TSX + 18 CSS | 32,960 + 7,272 |
| **源码合计** | **412 TS/TSX + 26 CSS** | **72,023 + 9,100** |
| `test/` | 44 `.mjs` | 17,182 |
| `scripts/` | 22 `.mjs` + `any-baseline.json` | 3,559 + 7 |
| 内置技能 | 番茄 28 + 头条 33 份 Markdown | 1,497 + 1,431 |

- 单文件最大：TS 598 行（`packages/fanqie/src/context/prepare.ts`），CSS 584 行（`apps/desktop/src/renderer/styles/agent-cards.css`）。上述源码目录内没有文件超过 600 行。
- 业务规模：56 条工作台命令（读 23 / 写 33）、38 个 IPC 通道、13 类提案卡；番茄 10 个工具 / 9 套 V6 技能（含 11 份 `_shared/` 与 4 篇黄金样本） / 3 个风格包 / 8 类故事 × 5 种风格 × 4 档节奏 / 70 张技法卡；头条 7 个工具 / 4 套技能；4 个通用 Agent 工具；5 类子代理；20 个错误码。

---

## 3. 验证结果

### 3.1 v6.1.0 合并后实测（2026-12-13，Windows，Node 24.15.0）

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 静态门禁 | `tsc -b` + `eslint` + `prettier` + `node scripts/guard.mjs` | 通过；guard 扫描 410 TS/TSX、26 CSS、6 份文档，`any / ! / !: / doubleCast / as` 全为 0，`[G-version]` 6.1.0 一致 |
| 技能资产 | `npm run assets -- check` | 通过（61 份：番茄 28 + 头条 33） |
| 单元 / 契约 / 集成 | `npm test` | **192 / 192 通过**（31 个套件：unit 11 + contract 2 + integration 18） |
| Web 与 MCP 构建 | `npm run build` | 通过 |
| 桌面构建 | `npm run desktop:build` | 通过 |
| 构建不变量 | `npm run maintain -- invariants` | **0 错误 0 警告**（`web+desktop`） |
| Web E2E + 无障碍 | `npm run test:e2e:web` | **7 / 7 通过** |
| 交互与候选身份 E2E | `npm run test:e2e:interaction` | **9 / 9 通过** |
| 双主题响应式视觉 | `npm run test:visual` | 通过（12 档视口、版心误差 ≤ 1px、日/夜对比度 ≥ 6.23） |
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
  - `check`（Ubuntu，Node 24）：`npm ci` → `check` → PR 类型基线防放宽 → `assets check` → `build` → `invariants --target web` → Web E2E → `test:e2e:interaction` → `test:visual` → `npm audit --omit=dev --audit-level=high`（只告警）。
  - `test`：Ubuntu / Windows × Node 22.19.0 / 24，`npm ci --engine-strict` 后 `npm test`。
  - `e2e`（Windows，Node 24）：Electron E2E。
  - `package`（仅 `master`、标签、手动或被复用时）：桌面构建、`invariants --target desktop`、NSIS/ZIP 打包、签名核对、`check-desktop-package.mjs` 冒烟、`SHA256SUMS`。
- **[release.yml](../.github/workflows/release.yml)**：标签 `v*` 或手动触发，复用 `ci.yml`；校验标签与包版本一致和校验和，从 `CHANGELOG.md` 的 `## <版本>` 段生成发布说明。
- **Dependabot**：npm 与 GitHub Actions 每周检查。

---

## 5. 技术债与待办

以下条目来自本次对代码的逐区审计，均附代码位置。优先级：**P1** 可能导致数据或行为错误，**P2** 一致性与可维护性，**P3** 工具链与文档卫生。

### P1

当前 `v6.0.0` 已清零原 7 项 P1 缺陷（头条 `tt_plan_stage`/`tt_draft_stage` 门禁与写锁、全量台账命令锁统一、`applyProposal` 未知类型显式抛错、Windows 作品模型策略路径归一化、番茄锚点与 `resolveWorkPace` 对齐、`early-retrieval` 兼容旧书导入 `CNNN` 章号）。

### P2

> `v6.1.0` 已清零原 P2 中的 7 项：子代理角色单源化（`SUBAGENT_KINDS` / `AGENT_ROLES` / `isSubagentKind` 收敛至 `packages/core/src/tool/roles.ts`）、工具码点排序、`buildHandoffSummary` 注释与技能再注入过滤顺序、`ArticleMetaSchema` 单源复用 `ARTICLE_STATUSES`、头条 `draft-state.json` 显式版本身份、`reopenChapter` 时钟注入，以及 `EngineTab` / `TrialDraft` / `WorkspaceTab` / `ProposalCard` / `BibleVoiceCard` 文案全量收口至 `@zhizhang/ui/copy`。

- **上下文层号不一致**：系统提示、drafter 提示、`context_build` 参数描述写「L0–L4」，实际为 11 个块、层号 0–6；`layers.ts` 注释写「L2 本幕正文」，块 id 是 `l1-continuity`。
- **头条 `SKILL.md` 硬写 34 / 84**，与单源插值的约定不符。
- **参数校验错误文案残留**：`proposal-apply.ts` 内部参数缺省报错信息仍直接写中文字符串（仅在提案载荷非法时抛出）。
- **头条状态集合差异**：台账支持「已发」，文章工作流状态与 UI 映射不含「已发」。
- **疑似死代码**：`resolveDraftTrack`、`parseMotifsFromS3`（仅单测引用）、`FIRST_ORDER_CLICHES`；core/agent 中 `closeIndexDb`、`shortHash`、`previewSystemPrompt` 等导出无外部引用。
- **遗留命名**：`BibleDataFile` 仍使用拆分前的 9 个文件名作变更标签（`packages/fanqie/src/bible/view.ts`）。
- **导入快照**只存内存（最多 4 个），文件夹导入不使用快照（`apps/desktop/src/main/services/import-snapshot.ts`、`packages/fanqie/src/commands/import.ts`）。
- **core 含模式痕迹**：`workspace-index.ts` 写死 `chapters/*.md`，写锁 `kind` 带业务语义。
- **`modelPolicies` 不清理**：作品移动或删除后旧条目保留，上限 2000。

### P3

> `v6.1.0` 已清零原 P3 中的 2 项：根目录显式声明 `@electron/fuses` 与 `@playwright/test` 并与锁文件对齐；`packages/ui/src/tokens/{tokens.ts,component.css}` 注释已同步。

- `assets/sources.json` 与 `manifest.json` 写「16 垂类语料」，实际 12 份垂类 + 4 份通用/故事。
- Electron Fuses 可增加 `enableEmbeddedAsarIntegrityValidation` 与 `enableCookieEncryption`。
- 远端待评估的 Dependabot 依赖更新分支计划在发布后单开 PR 处理。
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

---

## 7. V6.1.0 迭代交付与验收

`v6.1.0` 基于 `work` 分支 `e0a183f7`（`v6.0.0`），围绕“版本一致性、防丢稿/防误覆盖、静墨书案交互与工程门禁”完成四阶段迭代，并在合并优化方向时落地以下 V6.1 精炼决策：

1. **读者承诺 4 字段 Opt-in 激活**：`promiseChoice` / `promiseConsequence` / `deferUntil` / `deferReason` 随规划确认卡落盘，但 `checkpointPrompt` 仅在作品显式填写 `card.readerPromise` 或章纲承诺/延期字段时注入，不对普通 `premise.md` 作品强加额外约束。
2. **番茄导出双轨区分**：正式导出保持 `finalOnly: true, strict: true`（拒绝过期预览与正文未清理批注，保留公式/下划线代号，自动跳过空 `extras/*.md`）；草稿预览支持 TXT 与 Word（`finalOnly: false, strict: false, preview: true`），修复 `finalOnly && preview` 误判。
3. **按章粒度规划版本（`chapterPlanRevision`）**：`plan.save` / `plan.promote` 仍校验全书 `planRevision`，而单章写前票与候选仅绑定书卡/前提/所属卷幕/当章纲要及落入本位置的延期纲要，调整其他章节纲要不再误杀已写好的当章候选。
4. **死窗口孤儿暂存清理**：在按窗口实例隔离 `localStorage` 暂存的基础上，为关闭或崩溃窗口遗留的 `own=false` 槽位提供二次确认后的「永久丢弃暂存」操作（强制按快照字节核对，防并发误删），同时保留无损「本次暂不处理」。

完整 Windows（Node `24.15.0`）实测结果见 [第 3.1 节](#31-v610-合并后实测2026-12-13windowsnode-24150)。

### 复验命令

```sh
npm run assets -- check
npm test
npm run build
npm run desktop:build
npm run maintain -- invariants
npm run test:e2e:web
npm run test:e2e:interaction
npm run test:visual
```

## 8. V6.2.1 迭代交付与验收

本次更新集中于桌面端和 Web 共用的渲染层。作品、会话和索引格式沿用 6.1.0。上方 3.1 保留上一版本的 Windows 验证记录。

- 项目工作台优先打开当前作品，定稿进度取自作品统计。关键词筛选无结果时可直接清除条件。
- 目录按真实章号、章名或状态搜索。筛选不改变原始顺序、缺章判断和计数。头条文章支持按标题、体裁和状态查找。
- 长章题自动折行，回车转入正文。状态栏按选区显示非空白字数。设置、助手、设定集和技能库同步调整。
- 6.2.0 标签的双窗口测试暴露同步时序问题。6.2.1 在同步前后校验编辑器状态、章键和版本，保留其他窗口的未保存内容。
- Linux 本地复验通过 192 项单元与集成测试、7 项 Web 端到端测试、11 项交互测试和双主题视觉脚本。Web 与桌面产物一致性检查均为零错误、零警告。
- 回归入口为 `npm run check`、`npm test`、`npm run test:e2e:web`、`npm run test:e2e:interaction`、`npm run test:visual`。Windows 桌面回归与签名状态以本次发布工作流为准。
