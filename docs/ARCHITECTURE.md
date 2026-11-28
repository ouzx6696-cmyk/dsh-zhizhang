# 系统架构与工程基线

本文档是织章（Zhizhang）的**权威项目基线与技术架构规范**，定义 Monorepo 分层边界、共享基元、双宿主运行架构、存储与并发安全、后端性能与缓存策略、柔和纸面视觉令牌、测试体系及静态守卫规则。

---

## 1. Monorepo 分层与依赖边界

织章采用单向依赖的 npm workspace 分层架构，所有跨包导入必须经 `package.json` `exports` 门面，严禁深层引用 `packages/*/src/*`：

```text
L3   apps/desktop (@zhizhang/desktop)
       ├── main/       宿主无关组合根（app-runtime）、宿主抽象（platform）、56 条命令处理器、IPC/RPC 与后台服务
       ├── server/     Web 预览宿主（0.0.0.0:3000 HTTP RPC + SSE + 示例工作区初始化）
       ├── session/    PI 只读会话引擎（仅 pi-adapter.ts 与 pi-messages.ts 导入 @earendil-works/pi-*）
       └── renderer/   柔和纸面 C2 React 渲染层（IPC / HTTP-SSE 自动桥接）
          │
L2.5 packages/workbench (@zhizhang/workbench)
       └── 单一真源 56 条命令注册表（COMMAND_SPECS 自动派生类型、输入解析与权限策略）、稿纸阅读与源码编辑器、原子草稿暂存
          │
L2   packages/fanqie (@zhizhang/fanqie)     packages/toutiao (@zhizhang/toutiao)
       └── 番茄长篇领域、卷-幕-章三级纲要、      └── 头条图文领域、纯 TypeScript 规则引擎、
           双层记忆库、动静分层上下文引擎、          四阶段文章流水线、原文逐字证据核验、
           单轨/多路线流水线、命令与只读工具         反刷分监测、发稿台账与只读工具
       （两业务模式严格隔离，严禁互相依赖；唯一资产真源为各自 profiles/default/）
          │                                        │
L1   packages/ui (@zhizhang/ui)
       └── 三层 CSS 令牌（palette / semantic / component）、纯 React 无障碍原语、
           状态词语义与收口后的唯一中文文案门面（@zhizhang/ui/copy）（严禁依赖业务模式或应用包）
          │
L0   packages/core (@zhizhang/core)
       └── 纯机制层：零外部依赖，仅允许 node:* 与包内相对导入，严禁出现业务模式词汇
           （clock / errors / schema / fs / lock / journal / text / tool / pipeline /
             model / methods / paths / version）
```

---

## 2. 核心工程机制与单一公共基元

### 2.1 同核公共基元与单源命令注册表
为消除跨包重复实现并保证双模式内核同构，所有公共机制统一收口在 `@zhizhang/core` 与 `@zhizhang/workbench/contract`：
- **`@zhizhang/core/schema`**：提供 `Parser` 组合子（`obj()` 原生支持可选字段推导与 `undefined` 键裁剪）、单源 `toJsonSchema()` 与规范类型守卫 `isRecord(value)`，磁盘文件、IPC/RPC 参数与模型结构化响应全部走 Schema 校验，严禁裸 `JSON.parse(...) as T`。
- **`@zhizhang/core/fs`**：提供 `atomicWrite`、`readJson`、`readTextIfExists`、`resolveInsideAsync`、`sha256`、`shortHash`、规范文件错误守卫 `isEnoent(err)`，以及双模式共享乐观锁基元 `contentRevision` / `assertRevisionMatch`。
- **`@zhizhang/core/text`**：提供引文定位与文本归一原语 `clipText`、`extractCjkCore`、`normalizeQuoteWhitespace`、`hasNormalizedQuote`、`locateQuote`，统一驱动拆书引文验证、番茄审读定位过滤与头条逐字证据核验。
- **`@zhizhang/core/methods`**：提供 `loadProfile()` 并行/缓存加载器、`methodFor()` 安全切片器，以及双模式只读助手共享的 `createReadMethodTool()` 工厂。
- **`@zhizhang/core/journal` & `@zhizhang/core/lock`**：提供 `makeIntentWrite`、`commitIntent`、`replayIntents`、`createLockService`、`createSerialRunner`、`inspectStaleLocks`、`clearStaleLock` 与唯一进程存活探针 `isPidAlive`。
- **单源命令注册表（`@zhizhang/workbench/contract`）**：56 条跨模式命令通过 `defineCommand<Result>()({ input, access, refresh })` 在 `contract/{fanqie,library,toutiao,profiles}.ts` 一次声明，自动派生 `WorkbenchCommand`、`CommandInput<K>`、`CommandResult<K>`、`COMMAND_POLICY` 与 `parseCommandInput()`，彻底消除主进程与契约层多份平行表漂移。
- **`@zhizhang/fanqie` 领域基元**：中文正文统计统一收口于 `packages/fanqie/src/domain/chapter.ts` 的 `countChineseWords`；三级纲要规范化与章纲合并统一收口于 `domain/plan.ts`。

### 2.2 统一错误模型
- 全仓统一使用 `AppError` 与结构化错误码表（`packages/core/src/errors/codes.ts`），`packages/*/src/`、`apps/desktop/src/main/` 与 `apps/desktop/src/server/` 严禁裸 `throw new Error(`。
- 错误分类通过结构化状态码与 `classify()` 完成，禁止正则匹配中文错误文案推导错误码。

### 2.3 双宿主共享组合根
- **宿主抽象**（`apps/desktop/src/main/platform.ts`）：收敛文件选择、打开路径、剪贴板与密钥加解密能力；Electron 宿主使用原生对话框与 `safeStorage`，Web 宿主降级为沙箱导出与内存态密钥（绝不落盘明文）。
- **传输无关 RPC**（`apps/desktop/src/main/ipc/handlers.ts`）：统一承载全部通道分发、只读模式写命令门禁与 Schema 参数解析。Electron 经 `ipcMain.handle("zhizhang:<channel>")` 暴露，Web 经 `POST /api/rpc/<channel>` + `GET /api/events`（SSE）暴露；渲染层通过 `apps/desktop/src/renderer/state/desktop.ts` 自动识别宿主。
- **Web 预览安全边界**（`apps/desktop/src/server/{web-server,http-io}.ts`）：监听 `0.0.0.0:3000`；所有 `POST /api/rpc/*` 校验同源 `Origin` 与 `application/json`；静态文件与 `/api/exports/:file` 全部走 `resolveInsideAsync` 路径沙箱；输出基础安全响应头且不阻断 iframe 预览。

### 2.4 磁盘格式、并发锁与原子意图
- 统一磁盘格式为 `FORMAT_VERSION = "zhizhang/3.0"`（`packages/core/src/paths.ts`），无法识别的格式统一抛出 `storage.format_unsupported`。
- **单文件写入**：全部经 `atomicWrite`（写临时文件 → 刷盘 → 原子重命名），密钥文件强制 `0o600` 权限。
- **跨文件变更**：设定集提交、三级纲要保存、全书规划晋升、候选采纳、旧书批量导入与头条交稿均经 `LockService` 加锁并走 `commitIntent` 意图日志：写锁内校验 `beforeHash` 防静默覆盖，启动或恢复时经 `replayIntents` 在 `allowedRoots` 沙箱与写锁保护下安全回放。
- **工作区单写者保护**：跨进程租约（`.zhizhang/lease.json`）防止多实例同时写入同一写作文件夹；只读窗口允许查阅并拦截全部写操作，作者确认后可显式接管。

### 2.5 流水线引擎、预算保护与纯 TypeScript 规则内核
- **阶段隔离、差异化扇出与实时流式预览**（`packages/core/src/pipeline/`、`apps/desktop/src/main/services/workflow-stream.ts`）：每次模型调用只看当前阶段必需的预算化 `ContextPacket`；`StageRunner` 的 `fanOut` 向每条分支透传 `branchIndex` 以支持差异化路线起稿，并串行合并状态、落盘检查点与发射 `PipelineEvent`（含实时 `stage.delta` 文本增量，经桌面端 120ms 节流聚合为 `run.delta` 推送至右侧流程视图），支持暂停、取消与中断恢复。
- **并发预算保护**（`BudgetGuard`）：同时守卫单阶段输入上限（`inputBudget`）、单任务总 token 上限（`runBudget`）与金额上限（`moneyCap`），对在途并发请求预留预估 token 与金额并在结算或失败时精确回退。
- **纯 TypeScript 头条规则引擎**（`packages/toutiao/src/rules/`）：字数上限、立项卡校验（`qa-card.ts` + `qa-card-schema.ts`）、规则评分（`qa-score.ts` + `qa-report.ts`）与发稿台账全部由应用内纯 TypeScript 模块执行，零 Python 运行时依赖。

### 2.6 后端性能与缓存基线
- **方法方案并行读取与签名缓存**（`packages/core/src/methods/profiles.ts`）：`loadProfile()` 使用 `Promise.all` 并行 `stat` 与读取目录文件，并以全部文件的 `mtimeMs` + `size` 组合签名作为键维护有界 LRU 缓存（`MAX_PROFILE_CACHE = 32`），文件变更自动失效。
- **双层设定、阶段记忆与远期检索缓存**：`bible.read()` 基于目录文件 mtime/size 签名缓存（含 `rollups.json`）；L5 远期检索维护基于 SHA-256 内容键的 2-gram BM25 LRU 缓存并按关键词命中窗口精准摘录；写章上下文包按静态缓存前缀（`prefix` → `system`）与动态章节包（`suffix` → `user`）分层组装以最大化 Prompt Caching 命中率。
- **运行记录与目标并行加载**：`RunStore` 的 `readDir()` / `listAll()` 与 `recentTargets()` 均采用 `Promise.all` 并行 I/O；`pruneTerminal()` 在文件数未超上限时短路返回。

### 2.7 PI 只读助手会话内核
- SDK 严格隔离在 `apps/desktop/src/session/pi-adapter.ts` 与 `pi-messages.ts`（纯辅助逻辑拆分于 `pi-helpers.ts`）。
- `SessionManager` 按目标串行化 `send` / `compact` / `newConversation` / `view`；`turn-runner.ts` 对连续 `readonly: true` 工具自动并发批处理，非只读工具保持串行；单次工具返回超长自动截断至安全上限。
- **作品创作画像预注入**（`apps/desktop/src/main/services/book-profile.ts`）：每轮会话自动把当前作品的紧凑画像（题材、节奏档、核心钩子/承诺、世界观铁律、激活文风规则或头条稿件状态）注入助手系统提示。
- **只读与受控流程发起边界**：助手（`assistant` 角色）严格受限于只读查阅（含 `fanqie_read_method` 短别名与 `pace` 感知、完整 `foundation`/三级大纲统计与 `rollups` 读取、零调用上下文透视 `fanqie_preview_context`）、任务单草拟与受控流程发起（`fanqie_start_chapter`、`fanqie_start_book`、`fanqie_start_outline`、`fanqie_start_ledger` 等，均受工作区写锁门禁保护），严禁直接修改正文或设定集。

---

## 3. 柔和纸面 C2 视觉与前端纪律

- **三层 CSS 令牌**：颜色字面量仅允许出现在 `packages/ui/src/tokens/palette.css`；`semantic.css` 映射 `--zz-*` 语义变量（支持 `[data-theme="day"]` 晨纸与 `[data-theme="night"]` 暗纸）；`component.css` 定义组件级令牌。非令牌 CSS 禁止原始十六进制色。
- **一色一意**：
  - `--zz-decide`（赭橙）：严格仅用于“需要作者裁决”的提示、圆点与主按钮；
  - `--zz-run`（蓝）：仅用于机器运行态；
  - `--zz-ok` / `--zz-bad`（绿 / 红）：用于增删差异与通过/失败；
  - `--zz-warn`（琥珀）：用于存稿缺口、过时分支与存储健康提醒。
- **零硬编码文案与精简文案仓**：全仓 `.tsx` 禁止出现 JSX 中文硬编码；`@zhizhang/ui/copy` 统一收口 `COMMON_COPY`（`COPY`、`API_LABELS`、`UNLOAD_COPY`、`CRASH_COPY`、`formatCost`）、`ERROR_COPY`、`DESKTOP_COPY` 与 `WORKBENCH_COPY` 四组活跃文案源，历史 v1 废弃文案文件已全面清除。
- **离线字体**：思源宋体由 `@fontsource/noto-serif-sc` 本地离线打包，零外链字体请求。

---

## 4. 测试架构

测试脚本由 `scripts/run-tests.mjs` 自动发现并按分层执行：

| 测试目录 | 归层职责 | 覆盖范围 |
| --- | --- | --- |
| `test/unit/*.test.mjs` | 纯函数、契约与领域模型单元测试 | 工作区契约与 `stage-map.json` 完整性、Schema/工具/方法路由与 `loadProfile` 缓存失效、Core 公共基元（`isRecord`/`isEnoent`/`makeIntentWrite`）与可靠性、预算与并发金额预留、状态机与门禁、错误分类、内容解码与原子草稿、番茄三级大纲/双层记忆/动静上下文/续写/存稿/旧书解析、头条状态/纯 TS 规则/事实核验/反刷分、段落 diff、仪表盘与阅读状态、PI 辅助逻辑、C2 令牌 |
| `test/engine/*.test.mjs` | 文件系统、并发、流水线与双宿主集成测试 | 原子写入与意图回放、写锁服务、设定集存储与原子提交、流水线 `fanOut` 与 RPC 分发、运行时服务（`RunStore`、`ConfigService`、会话并发、Web 预览安全）、桌面 56 条命令与设置、助手只读工具边界、番茄全流程（规划/按幕滚动章纲/单轨与多路线写作/上下文透视/续写/去 AI 腔/衍生谱系/三分类沉淀/精准记账/回查/旧书导入）、头条纯 TS 规则流水线与交稿幂等 |
| `test/desktop/` | Playwright Electron E2E | 桌面冷启动、引导、三栏工作台、流水线对照采纳、助手会话与可访问性检查 |

测试纪律：禁止真实 `sleep` 轮询（统一注入 `test/support/clock.mjs` 与 `test/support/fake-port.mjs`），所有业务行为通过公开导出或 `executeTool` / `executePipeline` 验证。

---

## 5. 静态守卫与资产校验

`npm run check` 依次执行 `tsc -b`、`eslint .`、`prettier --check .` 与 `node scripts/guard.mjs`；配合 `npm run assets -- check` 构成完整门禁：

- **`[G-core]`**：`@zhizhang/core` 仅导入 `node:*` 与包内相对路径，严禁出现 `fanqie` / `toutiao`。
- **`[G-layer]` / `[G-facade]`**：`fanqie` 与 `toutiao` 严格隔离；`@zhizhang/ui` 不依赖业务模式或应用包；禁止深层 `packages/*/src/*` 导入。
- **`[G-app]` / `[G-pi]`**：`session/` 与 `renderer/` 禁止导入 `main/`；`@earendil-works/pi-*` 仅允许出现在 `session/pi-{adapter,messages}.ts`。
- **`[G-type]` / `[G-error]` / `[G-exports]`**：`any = 0`、`! = 0`、`!: = 0`、`as` 受 `scripts/any-baseline.json` 约束只减不增；核心与服务端裸 `throw new Error(` 为 `0`；非 barrel 死导出 `unusedExports = 0`。
- **`[G-size]`**：单个 `.ts` / `.tsx` / `.css` 文件保持在 400 行以内，超出即报提示，确保模块高内聚、易维护。
- **`[G-copy]` / `[G-css]` / `[G-rules]` / `[G-assets]` / `[G-docs]` / `[G-brand]`**：零 JSX 中文硬编码、非令牌 CSS 禁十六进制色、头条 `PASS_SCORE = 84` 与 `TITLE_MAX = 34` 严格单一真源于 `packages/toutiao/src/rules/constants.ts`、严禁旧版 `packages/*/skill` 目录及任意 `.py` 资产文件、核心文档数 ≤ 6 份、无遗留品牌标识。
- **`npm run assets -- check`**：校验 `assets/sources.json`（`schemaVersion: 3`）、`assets/manifest.json` 全部文件 SHA-256 哈希，以及 `packages/{fanqie,toutiao}/profiles/default/stage-map.json` 中每一个文件引用与 `sections` 二级标题切片均有效存在。
