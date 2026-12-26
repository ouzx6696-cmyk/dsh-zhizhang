# 系统架构

> 导航：[项目总览](../README.md) ｜ [使用指南](USER-GUIDE.md) ｜ [写作方法论](WRITING.md) ｜ [项目状态](STATUS.md) ｜ [更新日志](../CHANGELOG.md)

本文描述 `v7.1.0` 代码的真实结构：分层边界、源码地图、核心契约、运行时不变量、存储布局、安全边界、静墨书案前端规范，以及日常开发与扩展方法。规模数字对应当前 `7.1.0` 源码，详细快照见 [项目状态](STATUS.md)。

---

## 1. 分层与依赖边界

```text
apps/desktop（组合根：Electron、Web、PI、React）
  ├── @zhizhang/agent    ───┐  会话与编排
  ├── @zhizhang/fanqie   ───┤  番茄长篇
  ├── @zhizhang/toutiao  ───┤  头条图文
  ├── @zhizhang/ui       ───┤  令牌与原语
  └─────────────────────────┴──→ @zhizhang/core  机制层
```

依赖规则由 [guard.mjs](../scripts/guard.mjs) 与 [guard-ast.mjs](../scripts/guard-ast.mjs) 机械执行：

| 守卫 | 规则 |
| --- | --- |
| `[G-core]` | `core` 只允许 `node:*` 与包内相对导入 |
| `[G-agent]` | `agent` 只允许 `node:*` 与 `@zhizhang/core`，禁止出现模式业务词 |
| `[G-exports]` `[G-facade]` | 跨包只能经 `package.json` `exports` 声明的子路径导入，禁止深入 `src/` |
| `[G-layer]` | 上图四个并列包之间无依赖，只能引用 `core`。宿主组合各包，外部依赖须在本工作区声明；UI 禁用 `node:*`。同时校验清单声明方向及 TS/TSX 字面量导入 |
| `[G-app]` | `session/` 与 `renderer/` 不得导入 `main/` |
| `[G-pi]` | `@earendil-works/pi-*` 只允许出现在 `apps/desktop/src/session/pi-{adapter,messages}.ts` |
| `[G-browser-safe]` | 6 个浏览器入口的传递依赖中禁止 `node:*`（见 §5） |

> [!NOTE]
> 守卫只扫描 `packages/**` 与 `apps/desktop/src/**`。`scripts/` 与 `test/` 中的基准脚本会直接导入 `packages/*/src`，不受门面约束。

---

## 2. 源码地图

### 2.1 `@zhizhang/core`（57 个 TS 文件）

`exports` 共 15 个子路径。根入口 **不导出** `index-db`，SQLite 能力需从 `@zhizhang/core/index-db` 引入。

| 目录 / 文件 | 职责 |
| --- | --- |
| `paths.ts` `version.ts` `clock.ts` | `FORMAT_VERSION="zhizhang/6.0"`、`WORKSPACE_META_DIR=".zhizhang"`、状态根解析；`APP_VERSION`；可注入时钟 |
| `errors/` | 20 个错误码（`codes.ts`）、`AppError`、errno/HTTP 状态分类 |
| `schema/` | 零依赖解析器（`obj/str/int/arr/lit/opt`…）与 JSON Schema 输出 |
| `fs/` | 原子写（`.<base>.<pid>.<uuid>.tmp` + rename）、哈希、路径沙箱 `isPathInside`/`resolveInside*`、内容版本号、`mapFiles` 限并发 |
| `text/` | `decodeTextBytes`（UTF-16 BOM / UTF-8 / UTF-8 稀疏恢复 / GB18030，Big5 默认拒绝）、不可见字符清理、逐字引文定位 |
| `lock/` | 工作区租约（`WORKSPACE_LOCK_KIND = "workspace"`）、模式无关通用资源写锁（校验 `ResourceKind` 格式）、串行执行器、遗留锁检查 |
| `journal/` | 意图日志写入、提交、回放（冲突文件隔离到 `conflicts/`） |
| `tool/` | `defineTool`/`executeTool`、写入前租约检查；`roles.ts` 定义 `ModelTier` 与 5 种 `SubagentKind` |
| `agent/` | `ModeAgentSpec`、`CognitivePhasePolicy`、`SubagentRoleConfig`、缓存遥测、共享前缀构建 |
| `model/` | 并发限流、CJK 加权 token 估算、费用计算、重试（2/6/15 s）、看门狗（首事件 6 min / 空闲 150 s） |
| `skills/` | 多根技能发现、能力槽解析、渐进披露、外部技能兼容层、风格包、用户技能增删与派生 |
| `index-db/` | `node:sqlite` 连接池、CJK 2-gram FTS5、领域无关通用文档索引（Schema v4，`doc_meta` / `docs_fts` 与 `DocumentCollectionSpec`）、会话库 `state.sqlite` |

### 2.2 `@zhizhang/agent`（27 个 TS 文件，仅导出 `.`）

| 文件 | 职责 |
| --- | --- |
| `manager.ts` `manager-slots.ts` `manager-ops.ts` | `createSessionManager`：14 个方法（view/send/steer/fork/stop/list/newConversation/manage/handoff/usage/compact/running/idle/dispose），按 `(target, conversationId)` 隔离运行槽 |
| `turn-runner.ts` `loop.ts` `round.ts` | 主对话一轮的执行；主对话与子代理共用 `runAgentLoop` |
| `prefix-engine.ts` `prompt.ts` | 4 层前缀构建、每轮用户消息拼装 |
| `phase.ts` `task-skill.ts` | 认知阶段解析、任务路由技能与资料白名单、修稿止损 |
| `compact.ts` `compaction-state.ts` | 结构化压缩、技能再注入、交接胶囊 |
| `history.ts` `history-parse.ts` `tree.ts` `projection.ts` `transcript.ts` | 会话持久化、PI 树分支、UI 投影、转录修复 |
| `subagent-runner.ts` `subagent-branch.ts` | 子代理执行与共享前缀扇出 |
| `tools.ts` `universal-tools.ts` | 工具规格排序、批量执行、4 个通用工具 |
| `contracts.ts` `types.ts` | 宿主端口与类型 |

### 2.3 `@zhizhang/ui`（23 个 TS/TSX + 8 个 CSS）

- 静墨书案令牌三层：`tokens/palette.css`（83 个 `--zz-raw-*`，唯一允许写色值的文件）→ `semantic.css`（201 处 `--zz-*` 声明，119 个独立变量）→ `component.css`（40 处声明，35 个独立变量）。
- 19 个原语组件，分布在 `primitives/{actions,controls,display,feedback}.tsx`；另有 `Markdown`、`notify`、`useRequestGuard`、`status.ts`。
- 文案门面 `@zhizhang/ui/copy`：`COMMON_COPY`、`DESKTOP_COPY`（6 个模块展开合并）、`WORKBENCH_COPY`、`ERROR_COPY`（覆盖全部 20 个错误码）等。

### 2.4 `@zhizhang/fanqie`（118 个 TS 文件 + `skills/` 30 份 Markdown）

| 目录 | 职责 |
| --- | --- |
| `index.ts` | `fanqieModule`：番茄系统规则、三态策略、修稿信号判定、对齐 `resolveWorkPace` 与 `writingProfile` 的工作锚点、增量快照、风格包解析 |
| `routes.ts` | 10 项任务路由（立意、单书风味、结构、场景、开篇、续写、连载、诊断、修订、作品管理）：角色、阶段、必读/选读、工具、交付与停止条件 |
| `bible/` | 单文件设定集 `bible/bible.json`，8 种 BibleOp（变更区段使用语义化的 `BibleSection`），审计、追溯、`as_of` 视图、热态账 |
| `commands/` | 落盘命令：作品、章节（保存/重开/审读/定稿）、候选稿、历史、规划与提案、导入、导出、检查、拆书库、合章及恢复 |
| `context/` | 章节上下文装配（11 个块、层号 0–6）：`snapshot.ts` 边界快照、`boundary.ts` 事实筛选、`sources.ts` 来源说明、`proof.ts` 版本凭证、`trial.ts` 多章试读谱系、`pace-resolve.ts`、`early-retrieval.ts` |
| `domain/` | 纯规则（零 `node:*`）：`writing-profile.ts` 独立创作基因与六维风味、20 码双轨诊断、节奏指标、声线基准卡、章节状态、试写开局 `opening.ts`、技法库 |
| `serial/` | 分支连写状态、候选断点恢复、幕/卷结算与卷末历史快照；只生成试读候选，不自动定稿 |
| `exchange/` | 番茄工作台技能书库的双向快照、Markdown/YAML 映射、补充包、损失报告与读回校验 |
| `learning/` | 编辑 diff 分类与个人风格学习 |
| `tools/` | 10 个 Agent 工具与上下文票据 `context-ticket.ts` |
| `mcp/server.ts` | 零依赖 stdio JSON-RPC 只读 MCP |
| `storage/` `view/` | 作品元数据与布局（含可选 `writing`）、`chapter-index.ts`（对接 `@zhizhang/core/index-db` 通用文档索引）、存稿续航计算 |
| `studio.ts` `schemas.ts` | 浏览器安全出口 |

### 2.5 `@zhizhang/toutiao`（30 个 TS 文件 + `skills/` 33 份 Markdown）

| 目录 | 职责 |
| --- | --- |
| `index.ts` | `toutiaoModule`（工作区目录名 `头条`） |
| `tools/` | 7 个 Agent 工具（`tt_read` 接入 `resolveDraftTrack` 输出 `recommendedTrack`；`tt_plan_stage` / `tt_draft_stage` 接入 `guardDelivery` 与写锁） |
| `domain/` | 统一状态机（含「已发」终态、`isArticleLockedStatus`）与固定末句、标题矩阵、反刷分、来源核验 |
| `rules/` | 纯 TS 规则引擎；`constants.ts` 是单一规则源（`RULES_VERSION="4.0.0"`，`LEDGER_STATUSES` 直接派生自 `ARTICLE_STATUSES`）；根导出只暴露 `createRulesBridge` |
| `storage/articles.ts` | 文章读写、来源登记、草稿列表、交稿单（经日志提交） |
| `commands/` | 文章与台账命令（`已交稿 → 已发` 联动同步 `ledger.csv`；全部台账命令支持注入宿主 `LockService`） |

### 2.6 `@zhizhang/desktop`（189 个 TS/TSX + 18 个 CSS）

| 目录 | 职责 |
| --- | --- |
| `src/main/` | 宿主无关组合根 `app-runtime.ts`、`ModeRegistry`、命令实现 `commands-{fanqie,serial,exchange,toutiao,skills,library}.ts`（共享类型与工具在 `commands-shared.ts`）、IPC、服务（备份、配置含 `pruneModelPolicies`、诊断、导出、持久化导入暂存 `import-snapshot.ts`、存储健康、作品列表、工作区）、窗口与 CSP、自动更新 |
| `src/server/` | Web 预览宿主：`web-server.ts`、`auth.ts`、`http-io.ts`、`sse.ts`、`seed.ts`（首启写入示例数据） |
| `src/session/` | PI 模型适配，仅 3 个文件：`pi-adapter.ts`、`pi-messages.ts`、`pi-helpers.ts`（含上下文溢出判定与系统代理） |
| `src/shared/` | 命令契约 `contract/`（单一真源）、IPC 类型、事件、设置 Schema、视图与角色（含浏览器安全 `normalizePathCompareKey`） |
| `src/renderer/` | 静墨书案 React 渲染层：`app/`、`features/`（含 `StudioInspector`、`WritingProfileDialog`、`WritingProfileFields`）、`state/`、`styles/` |
| 根文件 | `preload.ts`、`network.ts`（SSRF 防护）、`exports.ts` + `docx-worker.ts`（`.docx` 导出线程） |

**命令契约**：`COMMAND_SPECS` 共 **73 条**（读 35 / 写 38），定义在 `src/shared/contract/`：

| 命名空间 | 条数 | 命令 |
| --- | --- | --- |
| `fanqie.*` | 51 | 既有快照、章节、规划、候选、设定与引用命令；新增 chapter.previewMerge、work.protection、work.metadata、serial.{list,preview,run,cancel,impact,settlementPreview,settlementConfirm,archives,history,archivePreview}、exchange.{previewImport,import,previewExport,export} |
| `toutiao.*` | 13 | articles；article.{create,transition,deliver}；draft.{get,save,choices,select}；source.register；ledger.{show,add,status}；metrics.import |
| `skills.*` | 5 | list、get、save、fork、delete |
| `library.*` | 4 | import、list、cards、cards.save |

**IPC**：38 个通道，全部复用 `zhizhang:rpc` 一条通道，主进程只接受主窗口主帧的调用；推送统一走 `zhizhang:event`。

---

## 3. 核心契约与运行时不变量

### 3.1 `ModeAgentSpec`（`packages/core/src/agent/types.ts`）

模式插件契约共 17 个成员。

- **必填 5 个**：`mode`、`tools(role, target)`、`subagents(target)`、`systemRules`、`buildWorkAnchor(target, lock?)`。
- **可选 12 个**：`label`、`workspaceDirName`、`compatToolMap`、`stagingToolNames`、`proposalKinds`、`canvasFocusParams`、`phases`、`inspectToolResult`、`inferConversationKind`、`buildDeltaSnapshot`、`resolveStylePack`、`resolveTask`。

子代理角色固定 5 种：`researcher`、`reviewer`、`drafter`、`extractor`、`planner`（`core/src/tool/roles.ts`）。

### 3.2 4 层前缀引擎（`packages/agent/src/prefix-engine.ts`）

| 层 | 位置 | 内容 | 不变量 |
| --- | --- | --- | --- |
| Tier 0 | `system` 开头 + `tools[]` | 宪法 `LEAD_AGENT_CONSTITUTION`、模式 `systemRules`、技能目录索引 | 工具按名称排序；技能目录在会话首轮冻结到 `frozenSkillIndex` |
| Tier 1 | `system` 结尾 | `buildWorkAnchor()` + 作者长期偏好 | 首轮冻结到 `frozenAnchor`，会话中不重写 |
| Tier 2 | `messages[]` | 每轮用户消息开头的 `<workspace_delta>`、`skill_load` 正文、子代理回执 | 只追加；技能目录变化也通过 delta 下发，不改 `system` |
| Tier 3 | 最新用户消息 | `<cognitive_phase>` → `<injected_skill>` → 焦点 / `@` 引用 / 选区 → 作者原话 | 注入块排在作者原话 **之前**；UI 投影与压缩会剥离这些标签 |

拼接顺序见 `packages/agent/src/prompt.ts` 的 `buildUserTurnText`。

### 3.3 Agent 循环

| 常量 / 行为 | 值 | 位置 |
| --- | --- | --- |
| 单轮最多工具轮次 `MAX_TOOL_ROUNDS` | 24 | `turn-runner.ts` |
| 收尾轮 | 继续传入同一份排序后的 `tools`，只提示停止调用，**不清空** | `loop.ts` |
| 默认 `cacheRetention` | `"long"` | `turn-runner.ts`、`subagent-branch.ts` |
| 死循环熔断 | 同一指纹连续 3 次，或 A→B→A→B 震荡 | `tools.ts` |
| 批量执行 | `readonly` 工具并发（上限 8），其余串行 | `tools.ts` |
| 工具输出上限 | 默认 24,000 字符；`skill_load` 28,000；`subagent_run` 16,000 | `tools.ts` |
| 输出截断 | 普通 `stopReason="length"` 保留正文并追加续写提示；显式上下文溢出由 `apps/desktop/src/session/pi-helpers.ts` 的 `isLengthContextOverflow` 判定 | — |

通用工具 4 个（`universal-tools.ts`）：`skill_load`（全部角色、只读，按任务路由限制必读/选读资料与跨阶段切换）、`subagent_run`（仅 lead、hostOnly，1–16 轮）、`canvas_focus`（仅 lead、hostOnly）、`session_checkpoint`（仅 lead、只读）。

### 3.4 认知阶段与修稿止损（`phase.ts`）

- 阶段解析优先级：显式传入 > 技能绑定（技能自声明 `phase` > 模式解析 > `skillIds` 匹配）> 活跃分支已保存阶段 > 默认阶段。
- `skill_load` 默认拦截当前阶段禁用的技能，需显式 `switchPhase: true` 切换；子代理锁定阶段时不能切换。
- `turn-runner.ts` 通过 `modeSpec.inspectToolResult` 统计分支级修订轮次，达到 `maxRevisionRounds` 时发出 `revision_guard`。修订轮次存在分支元数据中（`tree.ts`），不在压缩状态里。

### 3.5 压缩、交接与扇出

- **压缩**（`compact.ts`、`compaction-state.ts`）：确定性抽取已加载技能、认知阶段、产物 ID、提案 ID、检查点与待决定卡片；摘要后附 `<reinjected_skills>`，最多 3 项、总计 ≤ 12,000 字符，并过滤当前阶段禁用的技能；摘要调用不带工具，输出 ≤ 2,048 token。
- **交接**（`session.handoff`）：调用模型生成 ≤ 400 字的胶囊（超长截为 396 字 + `…`）并透传阶段；会累加用量并保存源会话，**不是纯只读操作**。
- **扇出**（`subagent-runner.ts`）：多路线起稿共享逐字节一致的 `system + tools` 前缀；兄弟分支在分支 0 首次活动或 8 秒错峰（取先到者）后并发。子代理按 `roleCfg.phase` 继承并锁定阶段。

### 3.6 其他运行时上限

运行槽缓存 32；修订作用域 16；子代理工具结果软上限 12,000 字符；写锁默认等待 10 s、轮询 50 ms，孤儿锁宽限 15 s。

---

## 4. 存储布局

### 4.1 应用状态目录

| 宿主 | 位置 |
| --- | --- |
| Electron | `~/.zhizhang/`，可用 `ZHIZHANG_STATE_ROOT` 覆盖；开发态（未打包）下 `ZHIZHANG_USER_DATA` 也会被当作状态根 |
| Web 预览 | 固定为仓库内 `.cache/web-preview/{state,workspace}`，首启由 `seed.ts` 写入示例 |

内容：`settings.json`（POSIX `0600`）、`secrets.bin`（系统密钥库加密，POSIX `0600`；Web 预览不落盘，密钥只在内存）、`state.sqlite`（会话库，Schema v5，`synchronous=FULL`，损坏时隔离为 `.corrupt.<stamp>`）、`skills/`（用户技能）、`logs/`（去敏诊断日志）、`recent.json`。

### 4.2 写作文件夹（`zhizhang/6.0`）

```text
<写作文件夹>/
├── .zhizhang/
│   ├── root.json          工作区标识
│   ├── lease.json         跨进程租约 {format, owner, pid, host, acquiredAt}
│   ├── index.sqlite       通用文档索引侧车（Schema v4，doc_meta / docs_fts，可重建）
│   ├── import-staging/    旧稿导入预览持久化暂存（SHA-256 验真、15 分钟过期、上限 8 份）
│   ├── skills/            随书技能
│   └── trash/             回收站
├── 长篇/<作品>/
│   ├── work.json  plan/（premise.md、opening.json、history-slots.json、proposals/）  bible/bible.json
│   ├── chapters/*.md  candidates/<chapterId>/  history/  extras/  drafts/  serial/{runs,archives,history}/  .cache/
│   ├── sources/legacy-import/  sources/skill-library/  plan/skill-mapping.json
│   └── .journal/          意图日志
├── 头条/
│   ├── <文章>/ meta.json  card.json  titles.json  sources/  drafts/  draft-state.json  qa-report.json  交稿单.md  .journal/
│   ├── ledger.csv         发稿台账（UTF-8 BOM + CRLF）
│   └── feedback.md
└── 拆书库/                用户拆书来源与技法卡（内置 70 张随引擎只读提供）
```

- 写锁目录建在被锁资源的同级：`.zhizhang-lock-<kind>-<basename>/owner.json`。`core/lock` 接受任意符合 `/^[a-z][a-z0-9-]{0,31}$/` 的领域命名空间（工作区租约使用 `WORKSPACE_LOCK_KIND = "workspace"`，各引擎按需使用 `work`、`article`、`library`、`ledger` 等）。
- 作品 `work.json` 的 `publishedThrough` 与 `scheduledLocks` 分别记录已发边界与定时锁章（章节 ID）；`fanqie.work.protection` 要求显式确认并按 `expectedProtection` 乐观核对后写入，保存、重开、采用、合章与恢复回放统一经 `commands/chapter-protection.ts` 拦截。作品内 `.cache/` 为可重建缓存。
- 所有正式写入走原子写；跨文件写入（合章、交稿、设定提交）走 `.journal/` 意图日志，可回放。
- 章节 ID 有两种规范：原生建章为 `ch-NNN`，旧书导入为 `CNNN`（序言 `C000`）。
- `plan/proposals/<id>/active.json` 引用按内容摘要命名的暂存版本。确认时在作品锁内同时校验暂存版本与正式规划（含 `premise.md`）；写前票与候选绑定按章粒度规划版本（`chapterPlanRevision`），修改无关后续章节纲要不误杀当章候选。`history-slots.json` 使历史归属独立于合章重排后的章号。
- 头条 `draft-state.json` 记录活动稿和已验收、已交稿版本的文件名及摘要，随草稿、验收或交稿写入同一意图日志；旧库存在歧义时不按 mtime 猜测，由作者在正文页显式选稿。两种侧车随作品备份，不属于可删索引缓存。
- 编辑器里尚未保存的内容按标签页编辑实例分槽存在渲染层 `localStorage`（停顿 800 ms 写入，见 `renderer/features/writing/editor/useDraftStash.ts`），不在写作文件夹内；死窗口孤儿暂存支持二次确认后按精确字节核对永久清理。

### 4.3 SQLite

- 会话库与派生的章节索引是不同的持久性边界。`app-runtime.ts` 将相同的 `state.sqlite` 路径传给 `ConversationStore` 与备份服务；桌面端勾选会话时，子进程通过 SQLite online backup 读取含已提交 WAL 的一致性快照以单文件打包，绝不复制整个应用状态目录。v2 备份清单记录快照状态、Schema 版本、字节数、SHA-256 与会话/指针行数；`--restore-sessions` 只向新目录发布经核验副本，保留原目标路径。
- 以下是索引侧车的约定：

- 连接池挂在 `globalThis.__zhizhangIndexDbPool`，空闲 5 s 回收，进程退出时统一关闭。
- 打开时设置 `busy_timeout=5000`、WAL；`meta_info.schema_version` 不一致即重建。
- FTS5 使用 CJK 2-gram；查询中出现单个汉字时退回全量扫描。
- `node:sqlite` 在 Node 22 上仍是实验特性，运行时会打印 ExperimentalWarning。

---

## 5. 安全边界

| 防护域 | 实现 | 规则 |
| --- | --- | --- |
| 工具权限 | `packages/core/src/tool/`、各模式 `tools/` | 正式文件不被工具静默改写；番茄暂存工具只写 `candidates/` 与 `plan/proposals/`；高权变更只能经 `propose_mutation` / `tt_propose_mutation`（`readonly + hostOnly`）生成提案卡，由作者确认 |
| 只读 MCP | `packages/fanqie/src/mcp/server.ts` | 只暴露 `readonly && !hostOnly` 的 6 个工具，上下文固定只读 |
| Web 监听与鉴权 | `apps/desktop/src/server/` | 默认 `127.0.0.1:3000`；非回环监听时必须设口令（或显式 `ZHIZHANG_ALLOW_UNAUTHENTICATED_LAN=1`）；口令 SHA-256 + 定时比较；Cookie `zhizhang_session`（`HttpOnly; SameSite=Strict`，HTTPS 下加 `Secure`），TTL 24 h，最多 64 个会话，兼容 Bearer；登录失败 15 分钟 10 次限流 |
| Web 请求 | `http-io.ts`、`sse.ts` | `/api/*` 校验 Host（回环绑定只认 127.0.0.1 / localhost / ::1；`ZHIZHANG_ALLOWED_HOSTS` 仅在 `ZHIZHANG_TRUST_PROXY=1` 时生效）与同源；请求体 ≤ 25 MB；SSE ≤ 32 连接、单连接积压 > 256,000 字节即断开、128 条重放环、缺口或重启时发 `resync` |
| SSRF 与路径 | `apps/desktop/src/network.ts`、`core/src/fs/sandbox.ts`、`core/src/text/safety.ts` | 拦截内网、回环、IPv4 映射 IPv6、Teredo 等地址并固定解析 IP；路径沙箱防符号链接与穿越；拦截 Windows 保留设备名；`openExternal` 只放行 http(s) |
| 模型去向 | `apps/desktop/src/main/models.ts`、`apps/desktop/src/shared/roles.ts`、`main/services/config.ts` | 按作品路径的 `modelPolicies`（`local` / `primary` / `allowed`，主进程与渲染层统一使用 `normalizePathCompareKey` 归一化 Windows 盘符与斜杠）；打开工作区时自动执行 `pruneModelPolicies()` 清理已删除路径（仅对 `ENOENT` 保守清理）；未配置时，主模型在本机则快模型不会落到远端 |
| Electron | `main/window.ts`、`electron-builder.yml` | `contextIsolation`、`sandbox` 开启，禁止新窗口与跨源导航；Fuses：禁用 `RunAsNode`、`NODE_OPTIONS`、CLI inspect，启用 `OnlyLoadAppFromAsar`、`enableEmbeddedAsarIntegrityValidation` 与 `enableCookieEncryption`；`[G-pack]` 禁止把 `out/web`、`out/server` 打进安装包 |
| 浏览器安全入口 | `[G-browser-safe]` | `fanqie/src/schemas.ts`、`fanqie/src/studio.ts`、`core/src/text/index.ts`、`desktop/src/shared/contract/index.ts`、`desktop/src/shared/events.ts`、`desktop/src/renderer/features/writing/editor/index.ts` 的传递依赖禁止 `node:*` |

---

## 6. 前端规范（静墨书案）

- **空间骨架**：去除常驻 56px 图标轨（全局入口收入顶栏品牌菜单），将「伴写侧屉」与「Agent 指挥舱」统一为单右栏 `StudioInspector`（`助手` / `资料` / `出稿` / `版本` 四签），Standard 档位（`1200–1439 px`）下左侧目录（`232 px`）+ 中央稿纸 + 右侧伴写栏（`328 px`）三区共存。
- **CSS 级联**：`renderer/styles/index.css` 声明 `@layer primitives, layout, features;`。样式无 `!important`；色值、px 字号、圆角、动效时长只能来自令牌（`[G-css*]` 守卫）。`maintain invariants` 同时检查源码与 Web/桌面构建产物的层序。
- **断点**：Fluid ≥ 1680 / Wide ≥ 1440 / Standard 1200–1439 / Compact 960–1199 / Narrow < 960（`renderer/state/breakpoints.ts`）；媒体查询只允许 `959/960/1199/1200/1439/1440/1680`（`[G-css-bp]`）。
- **对比度**：[tokens-and-contrast.test.mjs](../test/unit/ui/tokens-and-contrast.test.mjs) 要求日/夜主题 7 种表面上的 3 级文字与 5 种语义色对比度 ≥ 4.5（且 `text2`/`text3` 层次比 ≥ 1.45），夜间主题块排在日间之后。
- **状态订阅**：`desktopStore` / `chatStore` 使用 `useDesktopShallow` / `useChatShallow`；流式输出 55 ms 节流（`STREAM_FLUSH_MS`）后再 rAF 刷新；只读查询经 `resourceCache`，按 `workspace.changed` 失效。
- **文案**：全部界面与提案校验文案统一收敛至 `packages/ui/src/copy/`（含 `proposal-apply.ts`）。
- **测试标识**：交互元素提供唯一 `data-testid`，E2E 用 `assertNoDuplicateTestIds` 检查。

---

## 7. 开发流程

### 7.1 日常闭环

1. 改代码时运行 `npm run maintain:changed`（或常驻 `maintain:watch`）。它按 [scope.mjs](../scripts/maintain/scope.mjs) 的 21 条规则把改动映射到 lint、prettier、guard 和相关测试。
2. 提交前运行 `npm run check`、`npm run assets -- check`、`npm test`。
3. 改动界面或打包时，再运行 `npm run build` / `npm run desktop:build`、`npm run maintain -- invariants`、`npm run test:e2e:web` / `npm run test:e2e`。也可以直接运行 `npm run verify` 一次跑完（不含 Electron E2E）。
4. Windows 发行前运行 `npm run release:verify`：完整体检、NSIS/ZIP 打包，并用 [check-desktop-package.mjs](../scripts/check-desktop-package.mjs) 冒烟。
5. 发布：创建并推送 `v<版本>` 标签，或手动触发 [release.yml](../.github/workflows/release.yml)。CI 会重新执行完整体检与打包，校验标签与根 `package.json` 版本一致、发布资产校验和，并按 `CHANGELOG.md` 的 `## <版本>` 段生成 Release 说明。发布资产包含 NSIS 安装包、免安装 ZIP、`zhizhang-<版本>-src.zip`、`latest.yml`、`.blockmap`、`RELEASE-CONDITIONS.json`、`SHA256SUMS` 与文档副本；版本号带 `-` 时按预发行发布且不占 latest。

`maintain doctor` 的阶段依次为：tsc → eslint / prettier / guard / assets（并行）→ test →（可选）build-web、build-desktop → invariants →（可选）e2e-web、e2e-desktop，报告写入 `.cache/maintain/report.json`。

- `doctor` 未要求构建时与 `changed` 仅验证源码不变量。独立运行 `npm run maintain -- invariants` 默认验证双端构建；按目标验证可用 `--target web`、`--target desktop` 或 `--target source`。校验 HTML 实际引用的 CSS/JS、层序与共用 worker；Web 另查服务与 MCP，桌面另查主进程、预加载、脚本/清单及逐项技能摘要。
- `changed --base <ref>` 比对指定基线到 HEAD；无 Git、无效基线或测试映射零命中均显式报错。清单、构建脚本或 E2E 变更回退全量 Node 并提示额外 E2E。
- 版本由 [guard-project.mjs](../scripts/guard-project.mjs) 统一比对根包、工作区、锁文件、运行时与首条更新日志，不联动技能版本和磁盘格式。

### 7.2 扩展清单

| 变更 | 需要改的地方 | 校验 |
| --- | --- | --- |
| 新增工作台命令 | `apps/desktop/src/shared/contract/{fanqie,toutiao,skills,library}.ts` 声明 → `src/main/commands-*.ts` 实现 → `src/main/commands.ts` 汇总 | [workbench-commands.test.mjs](../test/contract/workbench-commands.test.mjs) 要求契约全覆盖 |
| 新增 Agent 工具 | `packages/<mode>/src/tools/` → 模式 `index.ts` 注入 | [skills-and-tools.test.mjs](../test/contract/skills-and-tools.test.mjs)、[tools-and-mcp.test.mjs](../test/integration/fanqie/tools-and-mcp.test.mjs) |
| 新增提案类型 | 工具生成 → 模式 `proposalKinds` → `apps/desktop/src/renderer/features/agent/proposal-apply.ts` 与 `ProposalCard.tsx` | 同上；`applyProposal` 的 `default` 分支对未知类型显式抛错 |
| 修改内置技能 | `packages/<mode>/skills/<id>/SKILL.md` 与 `references/` → `npm run assets -- manifest` | `npm run assets -- check`、`npm run check`（链接）、`npm test` |
| 新增创作模式 | 新建 `packages/<mode>/` 导出完整 `ModeAgentSpec` → 在 `apps/desktop/src/main/modes.ts` 注册；不得修改 `core` / `agent` / `ui` 的模式无关性 | `[G-core]` `[G-agent]` `[G-layer]` |
| 新增子代理角色 | 修改单源常量 `SUBAGENT_KINDS`（`packages/core/src/tool/roles.ts`，`frontmatter.ts` / `universal-tools.ts` / `projection.ts` 均从其派生）并在模式 `subagents` 中配置白名单 | `npm test` |
| 新增视图 / 组件 / 样式 | 文案入 `ui/copy`；样式只用 `--zz-*` 令牌并归入 `@layer`；订阅用 `use*Shallow` | `npm run check`、`maintain invariants`、对比度测试、E2E |
| 升级版本号 | 根 `package.json` + 6 个工作区 `package.json` + `package-lock.json` + `packages/core/src/version.ts` + `CHANGELOG.md` 的 `## x.y.z` 段（GitHub Release 说明来源） | `[G-version]`；发布由 [release.yml](../.github/workflows/release.yml) 校验 `vx.y.z` 标签与版本一致并发布 |
| 升级磁盘格式 | `packages/core/src/paths.ts` 与各存储层；必须先设计迁移与兼容策略 | 全量测试 + 备份恢复演练 |

### 7.3 红线

- 类型与异常零退化：`any`、非空断言 `!`、明确赋值 `!:`、`as unknown as`、非常量 `as` 均为 0；`packages/` 与 `main/server/session` 不得裸 `throw new Error`。PR 提高 [any-baseline.json](../scripts/any-baseline.json) 需加 `allow-baseline-increase` 标签。
- `core` / `agent` 不得出现模式词或跨层导入；浏览器安全入口不得引入 `node:*`。
- 任何工具不得绕过提案卡直接改写正式作品文件。
- 根目录与 `docs/` 的 Markdown 总数不得超过 6 份（`[G-docs]`）。新增说明请并入现有文档。
- 单文件超过 600 行时 `[G-size]` 只给警告，不阻断；当前最大 TS 600 行（`context/layers.ts`）、CSS 584 行，新增代码应拆分而不是继续逼近上限。

---

## 8. 番茄工作台技能书库交换

织章保持 `zhizhang/6.0` 为日常主格式，`packages/fanqie/src/exchange/` 提供与 `fanqie-workbench` 目录的副本式双向交换，不把外部目录作为日常读写位置，也不做后台同步。

| 技能书库位置 | 织章映射 |
| --- | --- |
| `book.yaml` | 标题、题材、载体、语域、节奏、章长、日更、已发章号与豁免人名 |
| `设定/风味契约.md`、`设定/人物.md`、`设定/作品设定.md` | 六维风味、破味词、人物角色与隐藏底牌、规则势力和原生样段 |
| `大纲/全书规划.md` 与分卷规划、`大纲/幕次总结.md` | 卷/幕/章纲、状态合同、未结伏笔与各幕总结 |
| `正文/`、`草稿/` | 规范章号的正文与独立草稿副本；草稿不伪造候选谱系 |

- 导入先预演文件、章号、编码、已发范围、字段映射与损失项。已发章强制接管为定稿，其余默认草稿；缺少正文凭证的设定、伏笔、样段与摘要进入待核对状态。目标必须是不存在的新作品目录，源目录只读。
- 导出先写临时目录并读回核对章序、章题、正文与配置，再发布目标目录；默认只输出定稿，可选草稿。候选分支、历史版本与映射元数据可放入独立的 `<目标目录>.zhizhang/` 补充包，由 `manifest.json` 绑定标准书库摘要。会话、密钥、索引与 `serial/runs/` 连写断点不进入交换目录。
- 重号、缺章、空章、楔子/番外、非法路径、符号链接、大小写冲突与损坏编码在预演阶段列出；无法无损映射时停止，不静默重排已发章节。预演指纹在确认时复核，源文件或选项变化会要求重新预演。
- 领域接口为 `previewSkillLibrary`、`importSkillLibrary`、`previewSkillExport`、`exportSkillLibrary`；宿主通过 `fanqie.exchange.*` 命令提供桌面目录选择与 Web 上传/下载。测试见 [skill-exchange.test.mjs](../test/integration/fanqie/skill-exchange.test.mjs)。
