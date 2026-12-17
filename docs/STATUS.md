# 项目状态

> 导航：[项目总览](../README.md) ｜ [使用指南](USER-GUIDE.md) ｜ [写作方法论](WRITING.md) ｜ [系统架构](ARCHITECTURE.md) ｜ [更新日志](../CHANGELOG.md)

本文记录项目的 **当前真实基线**，供后续开发对照。每次发布或较大重构后整体刷新本页；历史数字只保留在 [更新日志](../CHANGELOG.md) 中。

| 项 | 值 |
| --- | --- |
| 当前版本 | `7.0.0`（架构解耦、双引擎闭环对齐、安全加固与技术债清零） |
| 基线日期 | 2026-12-17 |
| 实测环境 | Linux，Node `22.24.0` |

---

## 1. 版本标识

项目里同时存在几套版本号，含义各不相同：

| 标识 | 值 | 含义 |
| --- | --- | --- |
| 包版本 | `7.0.0` | 7 份 `package.json` 与 `APP_VERSION`，由 `[G-version]` 保持一致（存在 `package-lock.json` 时同步校验） |
| 界面与工作流 | 静墨书案 / 番茄工作台 | 平铺三区 1280px 工作台 + 独立 `writingProfile` + 9 套技能（61 份资产） |
| 磁盘格式 | `zhizhang/6.0` | `packages/core/src/paths.ts`，严格校验，不兼容更早格式 |
| 会话库 / 文档索引 | Schema v5 / v4 | `state.sqlite` / `index.sqlite`（`doc_meta` + `docs_fts`） |
| 技能清单 | `schemaVersion: 4` | `assets/manifest.json`（61 份） |
| 头条规则 | `RULES_VERSION = "4.0.0"` | `packages/toutiao/src/rules/constants.ts` |
| 验收与版本前缀 | `rev-` / `cand-` / `snap-` | 番茄章节版本（`rev-`）、候选版本（`cand-`）与头条验收快照（`snap-`） |

---

## 2. 规模快照

统计方法：扫描源码、测试、脚本与内置技能文件，按 `split("\n")` 计行（含空行与注释）。

| 范围 | 文件 | 行数 |
| --- | --- | --- |
| `packages/core/src` | 57 TS | 5,136 |
| `packages/agent/src` | 26 TS | 6,851 |
| `packages/ui/src` | 23 TS/TSX + 8 CSS | 3,106 + 1,822 |
| `packages/fanqie/src` | 95 TS + 1 JSON（技法库） | 18,827 + 1,325 |
| `packages/toutiao/src` | 30 TS | 5,226 |
| `apps/desktop/src` | 181 TS/TSX + 18 CSS | 33,249 + 7,272 |
| **源码合计** | **412 TS/TSX + 26 CSS** | **72,395 + 9,094** |
| `test/` | 44 `.mjs` | 17,454 |
| `scripts/` | 22 `.mjs` + `any-baseline.json` | 3,591 + 7 |
| 内置技能 | 番茄 28 + 头条 33 份 Markdown | 1,497 + 1,431 |

- 单文件最大：TS 598 行（`packages/fanqie/src/context/prepare.ts`），CSS 584 行（`apps/desktop/src/renderer/styles/agent-cards.css`）。上述源码目录内没有文件超过 600 行。
- 业务规模：56 条工作台命令（读 23 / 写 33）、38 个 IPC 通道、13 类提案卡；番茄 10 个工具 / 9 套技能（含 11 份 `_shared/` 与 4 篇黄金样本） / 3 个风格包 / 8 类故事 × 5 种风格 × 4 档节奏 / 70 张技法卡；头条 7 个工具 / 4 套技能（确定性三赛道路由 + 6 状态含「已发」闭环）；4 个通用 Agent 工具；5 类子代理；20 个错误码。

---

## 3. 验证结果

### 3.1 v7.0.0 全量优化实测（2026-12-17，Linux，Node 22.24.0）

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 静态门禁 | `npm run check`（`tsc -b` + `eslint --max-warnings=0` + `prettier --check` + `guard.mjs`） | 通过；guard 扫描 412 TS/TSX、26 CSS、6 份文档，`any / ! / !: / doubleCast / as / mainRawError` 全为 0，`[G-version]` 7.0.0 一致 |
| 技能资产与阈值单源 | `node scripts/assets.mjs check` | 通过（61 份：番茄 28 + 头条 33，含 `[G-assets-thresholds]`） |
| 单元 / 契约 / 集成 | `npm test` | **195 / 195 通过**（31 个套件：unit 11 + contract 2 + integration 18） |
| Web 与 MCP 构建 | `npm run build` | 通过 |

构建时 Vite 对 `lucide-react` 的 `"use client"` 指令给出提示，不影响产物。

### 3.2 尚未验证

- Node `22.19.0` 未在本地实测（CI 的 test 矩阵覆盖 Ubuntu / Windows × Node 22.19.0 / 24）。
- `npm run release:verify`：NSIS / ZIP 打包、代码签名、安装包冒烟、双窗口升级与跨版本回退。
- 跨进程断电矩阵、完整三方冲突预览、重复决策的跨客户端幂等。
- 真实模型下的生成质量、采纳率、返工率、首字延迟与费用。所有自动化测试都使用本地确定性桩（`test/support/harness.mjs`、`test/desktop/fake-model.mjs`）。

---

## 4. 工程门禁

### 4.1 守卫（共 26 个）

| 分组 | 守卫 | 来源 |
| --- | --- | --- |
| 分层与导出（7） | `[G-exports]` `[G-facade]` `[G-layer]` `[G-core]` `[G-agent]` `[G-app]` `[G-pi]` | `guard.mjs`、`guard-ast.mjs` |
| 类型、异常、常量、体量（4） | `[G-type]` `[G-error]` `[G-copy]` `[G-size]`（仅警告） | `guard.mjs`、`guard-ast.mjs` |
| 样式与浏览器安全（7） | `[G-css]` `[G-css-type]` `[G-css-radius]` `[G-css-motion]` `[G-css-bp]` `[G-css-layer]` `[G-browser-safe]` | `guard.mjs` |
| 打包、版本、文档（4） | `[G-pack]` `[G-version]` `[G-docs]` `[G-links]` | `guard.mjs` |
| 技能资产（4） | `[G-assets-dedupe]` `[G-assets-orphan]` `[G-assets-trigger]` `[G-assets-thresholds]` | `assets.mjs` |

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

以下条目按优先级跟踪：**P1** 可能导致数据或行为错误，**P2** 一致性与可维护性，**P3** 工具链与文档卫生。

### P1

已清零（`v6.0.0` 清零全部 7 项 P1 缺陷，后续无新增）。

### P2

已全部清零：`v6.1.0` 清零 7 项，`v7.0.0` 清零剩余全部 9 项（上下文层号 0–6 统一、头条 `SKILL.md` 阈值单源守卫 `[G-assets-thresholds]`、`proposal-apply.ts` 文案收口、头条「已发」状态全链路统一、接入 `resolveDraftTrack` 并清理 `motifs.ts` / `FIRST_ORDER_CLICHES` / `previewSystemPrompt` 死代码、`BibleSection` 语义重命名、本地/上传旧稿导入统一持久化暂存验真、`core` 写锁与通用文档 FTS5 Schema v4 解耦、`ConfigService.pruneModelPolicies()` 自动清理陈旧路径）。

### P3

> `v7.0.0` 已清零语料计数勘误（`assets/sources.json`）与 Electron Fuses 加固（`enableEmbeddedAsarIntegrityValidation` + `enableCookieEncryption`）。

- 远端待评估的 Dependabot 依赖更新分支计划在发布后单开 PR 处理。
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

## 7. V7.0.0 全量优化交付与验收

`v7.0.0` 在 `v6.2.1` 基线上完成全量架构解耦、双引擎闭环对齐、安全加固与文档同步（磁盘格式升级至 `zhizhang/6.0`，索引升级至 Schema v4）：

1. **机制层解耦**：`core/lock` 泛化 `ResourceKind`（开放合规小写领域命名空间 + `WORKSPACE_LOCK_KIND`）；`core/index-db` 重构为领域无关的通用文档 FTS5 索引（Schema v4 `doc_meta`/`docs_fts`），由 `packages/fanqie/src/storage/chapter-index.ts` 提供章节适配器。
2. **双引擎闭环与语义对齐**：番茄统一 0–6（11 块）上下文描述与 `BibleSection` 命名并移除死代码；头条状态机纳入「已发」终态并联动同步 `ledger.csv` 与 UI 锁定确认，`tt_read` 接入 `resolveDraftTrack` 输出确定性赛道，新增 `[G-assets-thresholds]` 守卫约束头条技能阈值单源。
3. **宿主服务与安全加固**：`import-snapshot.ts` 升级为工作区盘面持久化暂存并覆盖本地 TXT/目录导入；`ConfigService.pruneModelPolicies()` 在打开工作区时自动清理已删除作品路径；`proposal-apply.ts` 全部中文报错收口至 `@zhizhang/ui/copy`；`electron-builder.yml` 补齐 `enableEmbeddedAsarIntegrityValidation` 与 `enableCookieEncryption` Electron Fuses。
4. **迭代痕迹收口与全仓对齐**：统一无版本号的章节/候选/验收前缀（`rev-`、`cand-`、`snap-`），清理技能标题、系统规则、守卫提示与文档中遗留的历史版本标签并同步 `production.md` 的 0–6 层说明，移除未使用的 `formatCost` 与 `executeToolBatch` 公共再导出，并将 7 个按版本号命名的集成测试重构为领域语义文件名。

### 复验命令

```sh
npm run assets -- check
npm run check
npm test
npm run build
```
