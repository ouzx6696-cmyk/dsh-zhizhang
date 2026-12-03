# 系统架构与工程基线

> 导航：[项目总览](../README.md) ｜ [使用指南](USER-GUIDE.md) ｜ [写作方法论与创作内核](WRITING.md) ｜ [项目状态](STATUS.md) ｜ [更新日志](../CHANGELOG.md)

本文档定义织章（Zhizhang）的 **Monorepo 分层依赖边界、核心工程机制、安全边界矩阵、纸感极简与前端性能纪律、测试分层架构及静态守卫/CI 发布流水线**。

---

## 1. Monorepo 分层与依赖边界

全仓采用单向依赖的 npm workspace 分层架构，所有跨包引用必须通过 `package.json` `exports` 门面，严禁深层导入 `packages/*/src/*`：

```text
L3   apps/desktop (@zhizhang/desktop)
       ├── main/       宿主无关组合根（app-runtime）、宿主抽象（platform）、58 条命令实现、IPC/RPC 与后台服务
       ├── server/     Web 预览宿主（127.0.0.1 HTTP RPC + SSE 单调重放环/背压 + gzip/ETag + Cookie 鉴权）
       ├── session/    PI 会话引擎（仅 pi-adapter.ts / pi-messages.ts 导入 @earendil-works/pi-ai）
       └── renderer/   纸感极简 2.0 React 渲染层（Electron IPC / Web HTTP-SSE 自动桥接 + 按需懒加载）
          │
L2.5 packages/workbench (@zhizhang/workbench)
       └── 58 条单源命令注册表（COMMAND_SPECS 自动派生类型、校验与策略）、无缝稿纸阅读与源码编辑器、原子草稿暂存
          │
L2   packages/fanqie (@zhizhang/fanqie)     packages/toutiao (@zhizhang/toutiao)
       └── 番茄长篇领域、方法引擎、提案工具与只读 MCP   └── 头条图文领域、提案工具与纯 TS 规则引擎
       （两业务模式严格隔离、禁止互相依赖；内置资产真源位于各自 profiles/ 目录）
          │                                        │
L1   packages/ui (@zhizhang/ui)
       └── 三层 CSS 令牌（palette / semantic / component）、无障碍原语、状态语义与唯一中文文案门面（@zhizhang/ui/copy）
          │
L0   packages/core (@zhizhang/core)
       └── 零外部依赖纯机制层（含基于 node:sqlite 的 index-db 侧车索引，禁止任何 fanqie/toutiao 业务词）
```

---

## 2. 核心工程机制

### 2.1 同核公共基元与单源命令契约
- **`@zhizhang/core/schema`**：提供严格类型推导的 `Parser` 组合子（`obj()` 自动区分必填与 `opt()` 可选字段并裁剪 `undefined` 键）、单源 `toJsonSchema()` 及 `isRecord(value)` 守卫，彻底消除裸 `JSON.parse(...) as T`。
- **`@zhizhang/core/fs`**：提供 `atomicWrite`（临时文件写 → 刷盘 → 原子重命名）、`retryFsOp`（可注入 `sleep` 的统一 Windows `EBUSY/EPERM/EACCES` 退避重试原语）、`readJson`、`readTextIfExists`、`normalizePathKey`（全仓统一 Windows 大小写比较键）、`resolveInsideAsync`、`sha256`、`shortHash`、`isEnoent(err)` 与跨模式共享乐观锁 `contentRevision` / `assertRevisionMatch`。
- **`@zhizhang/core/text`**：提供 `clipText`、`extractCjkCore`、`normalizeQuoteWhitespace`、`hasNormalizedQuote` 与 `locateQuote`，统一驱动拆书引文验证、番茄审读定位过滤与头条原文证据核验。
- **`@zhizhang/core/methods`**：提供 `loadProfile()` 多级 `extends` 叠加与 `append` 阶段合并（`MAX_EXTENDS_DEPTH = 4`）、签名 LRU 缓存、`validateStageMapJson()`、`methodFor()` 段落边界裁剪器，以及双模式共享 `createReadMethodTool()` 工厂。
- **`@zhizhang/core/index-db`**：基于 Node `22.13+` 原生 `node:sqlite` 与 CJK 2-gram FTS5 提供工作区章节侧车（`.zhizhang/index.sqlite`）与状态元数据索引（`state.sqlite`）；采用同路径重入句柄复用（嵌套/批量查询共享句柄，最外层退出即刻关闭以防 Windows 文件锁）、损库自动重建与只读目录自动回退全量扫描。
- **`@zhizhang/core/journal` & `@zhizhang/core/lock`**：提供 `makeIntentWrite`、`commitIntent`（写锁内校验 `beforeHash`、全意图 ID 附随机 nonce 防同毫秒碰撞）、`replayIntents`（沙箱回放，复用 `retryFsOp`）、`createLockService`（可重入 + 租约 + 支持清理同 PID 泄漏锁 `samePidLeaked`）、`createSerialRunner` 与唯一进程探测 `isPidAlive`。
- **`ModeModule` 模式解耦与 58 条单源命令注册表**：各领域包通过 `ModeModule` 统一声明流水线、助手工具、默认方案、`assistantPromptRules`（助手模式规则段）与 `resolveProfileId`（目标方案解析），消除宿主与会话层业务硬编码；在 `@zhizhang/workbench/contract` 中以 `defineCommand<Result>()({ input, access, refresh, extraRefresh })` 声明全部 58 条命令（`fanqie: 32`、`toutiao: 12`、`profiles: 9`、`library: 5`），自动派生类型、策略与校验，头条台账写入经 `ctx.locks.serial()` 串行保护。

### 2.2 错误规范、流水线与双宿主传输机制
- **结构化 `AppError`**：全仓统一通过 `AppError`（`packages/core/src/errors/codes.ts` 单源 `CODES` 与 `isErrorCode()`）与 `classify()`（基于错误属性/Errno/HTTP 状态码，禁匹配中文文案）传播错误；`packages/` 与 `apps/desktop/src/{main,server}/` 禁止裸 `throw new Error(`。
- **阶段隔离、多阶段重跑与真多线程打包**：`StageRunner` 按阶段装配上下文、`fanOut` / `fanOutEntries` 透传 `branchIndex` 并发起稿并串行合并，完整落盘检查点、精确 `RunRecord.usage` 与交付回执 `RunRecord.delivery`；`workflow.rerunFrom` 支持从任意阶段切分复用前序步骤并发起带附言重跑；`workflow-stream.ts` 以 120ms 节流聚合 `run.delta`；Electron `electron-builder.yml` 通过 `asarUnpack` 解包 `out/main/docx-worker.js` 与 `out/main/chunks/**`，使 `apps/desktop/src/exports.ts` 在打包态亦能真正通过 `worker_threads` 非阻塞打包 DOCX（异常自动回退主线程）。
- **配置与工作区原子一致性**：`ConfigService` 严格先原子写盘（`secrets.bin` + `settings.json`）再提交内存状态；`WorkspaceService.takeOver()` 接管后自动补跑 `ensureLayout()` 完成目录创建与 `zhizhang/2.0 → 3.0` 升级；`web-server.ts` CLI 入口注册 `SIGINT`/`SIGTERM` 优雅关闭释放租约。
- **Web SSE 重放环与背压防护**：`apps/desktop/src/server/sse.ts` 为广播事件分配单调递增 `id:` 并维护 128 条有界重放环，重连携带 `Last-Event-ID` 时仅精准补发丢失事件（不重发启动通知）；结合含当前帧字节数的 256 KB 背压断连与静态资源 gzip / `W/` ETag `304` 协商。

### 2.3 缓存、对话提案与能力隔离内核
- **方法、设定与运行摘要缓存**：`loadProfile()` 维护 LRU 缓存（上限 32）；`bible.read()` 在读取 8 份设定 JSON 后执行**二次目录签名校验**杜绝 TOCTOU 缓存污染，命中缓存直接返回**深度冻结的只读快照**（热路径零 `structuredClone`，仅内部写路径 `readMutable()` 按需深拷贝）；L5 检索结合 SQLite FTS5 与关联伏笔按需拉取早章正文；`RunStore` 提供 `listSummaries`、`listRunning`、`listPaused`（供 `storage-health`）与 `listAllSummaries`（供 `diagnostics`），全程由 `state.sqlite` 索引加速，避免扫描完整运行 JSON。
- **PI 会话引擎、提案确认卡与 MCP `hostOnly` 隔离**：
  - SDK 严格收敛至 `@earendil-works/pi-ai` 并隔离于 `apps/desktop/src/session/pi-{adapter,messages}.ts`；
  - `ToolSpec` 引入显式 `hostOnly?: boolean` 能力元数据：桌面/Web UI 专属工具（`fanqie_open_compare`、`fanqie_prefill_brief`、`fanqie_suggest_patch` 以及 5 个零副作用提案工具 `fanqie_propose_{bible,outline,chapter,work_settings}` / `toutiao_propose_source`）均标记 `readonly: true, hostOnly: true`，仅在聊天流内联渲染 `ProposalCard` 待作者确认落盘，**严禁暴露给无头 MCP Server**；
  - `contextTokens()` 将全部工具 Schema 开销计入上下文估算，且 `turn-runner.ts` 在多轮工具循环内持续检查自动压缩阈值；系统提示词按模式严格隔离，杜绝跨模式工具指引泄漏。

---

## 3. 安全边界矩阵

| 防护域 | 实现位置 | 核心安全不变量 |
| --- | --- | --- |
| **Web 预览监听与鉴权** | `apps/desktop/src/server/web-server.ts`<br>`server/auth.ts`、`server/http-io.ts` | 默认仅绑定 `127.0.0.1`；非回环地址强校验 `ZHIZHANG_WEB_PASSCODE`；登录签发 `HttpOnly; SameSite=Strict` 会话 Cookie（禁止 URL `?token=`），支持 `ZHIZHANG_TRUST_PROXY=1` 下的 `X-Forwarded-For` 客户端限流、登出吊销、`Origin` 同源校验、严格强制 `application/json`（含缺失头拦截）、随机 nonce 导出文件名、`WEB_CONTENT_SECURITY_POLICY` 与 `X-Frame-Options: DENY` |
| **SSRF 防护** | `apps/desktop/src/network.ts` | `assertPublicEndpoint` 拦截私有网段、回环、Teredo、ORCHID、IPv4 兼容 IPv6 与 TEST-NET 地址，仅放行公网且拦截非安全重定向 |
| **路径沙箱与设备名拦截** | `packages/core/src/fs/sandbox.ts`<br>`apps/desktop/src/main/commands-shared.ts`<br>`ipc/handlers.ts` | `normalizePathKey` / `resolveInsideAsync` 统一处理 Windows 大小写与边界分隔符并防护符号链接穿越；`app.openExternal` 仅放行 `http:`/`https:`；`app.openPath` 强制工作区边界；建书/命名拦截 Windows 保留设备名；浏览器端 `openTextFile` 强制 20 MB 上限 |
| **密钥与诊断脱敏** | `apps/desktop/src/main/services/config.ts`<br>`services/diagnostics.ts` | `secrets.bin` 强制 `0600` 权限，Electron 使用系统密钥库 `safeStorage`、Web 仅驻内存；修改连接端点自动清空旧密钥且先写盘后切内存；诊断包经 `toDiagnosticFields` / `scrubUnknown` 去敏 |
| **离线备份与 Electron 加固** | `scripts/backup.mjs`<br>`apps/desktop/electron-builder.yml` | 仅备份至写作文件夹外部，清单记录符号链接元数据而不落盘创建符号链接；打包产物启用 Electron Fuses（禁用 `RunAsNode` / `EnableNodeCliInspectArguments`，启用 `OnlyLoadAppFromAsar`）+ `asarUnpack` 精准解包 `docx-worker.js` 与 `scripts/check-desktop-package.mjs` 启动烟雾验证 |

---

## 4. 纸感极简（Paper-Minimal）与前端性能架构

- **三层 CSS 令牌**（`packages/ui/src/tokens/`）：色值字面量仅允许写在 `palette.css`（`Day` 暖白石纸 `#fbfaf7`/`#f4f2ee`/`#ffffff`，`Night` 深暖咖炭 `#171614`/`#1d1c19`/`#211f1c`）；`semantic.css` 映射 `--zz-*` 与 `--zz-z-*` 层级令牌；`component.css` 定义组件令牌；全仓零 `!important`。
- **一色一意**：
  - **主操作色（墨 `--zz-accent`）**：主按钮胶囊、导航选中态与柔和双色焦点环（深色自动反白）；
  - **裁决色（赭橙 `--zz-decide`）**：严格仅用于「需要作者裁决」决策卡、待裁决圆点、主裁决按钮及当前章节/导航点睛；
  - **状态色（降饱和）**：`--zz-run`（蓝）表机器运行、`--zz-ok` / `--zz-bad`（绿/红）表增删差异与通过/失败、`--zz-warn`（琥珀）表存稿缺口、过时衍生枝与健康提醒。
- **状态隔离与按需懒加载纪律**：
  - **流式高频状态隔离**：`chatStore` 与 `runStreamStore` 独立于 `desktopStore`，双双采用 `requestAnimationFrame` 批处理；助手流式回复下沉至叶组件 `AgentStreamBubble`，杜绝 60fps 全树重渲染；
  - **异步竞态与稳定性**：`BibleCenter`、`OutlineBoard`、`LibraryPanel`、`useFanqie`、`useToutiao` 全面覆盖请求守卫与并发序号；`BibleCenter` 挂于 `FanqieWorkspace` 内确保切换设定集时左栏章节目录常驻不卸载；头条共享 `<Studio key="toutiao">` 切换文章零重挂载，并复用 `@zhizhang/workbench/client` 的 `useReadingPosition` 与 `useReaderFind` 获得统一滚动记忆与 `Ctrl + F` 查找；`TechniqueEditorPanel` 保护 `dirty` 草稿不被后台刷新覆写；
  - **零外部依赖图表与按需分包**：`dashboard-svg.ts` 采用零依赖原生 DOM SVG 渲染（彻底卸载 `d3` / `@types/d3` 精简 70 个传递依赖）；`StudioDashboard`、`OutlineBoard`、`SplitReferencePane`、`ToutiaoLedger`、`MarkdownPreview` 与 205 KB `paper-fonts` CSS 全面按需延迟加载；
  - **前端工程、无障碍与窄屏响应纪律**：`.tsx` 零 JSX 中文硬编码（唯一文案门面 `@zhizhang/ui/copy`）；全仓 CSS 零硬编码 `z-index` 与零遗留死类，`≤ 960px` 视口自动切换右栏为抽屉浮层；`<Field>` 自动透传 `id`/`aria-describedby`，`Dialog` 具备 `aria-labelledby` 与拖拽防误关保护，`CommandPalette` 自动恢复焦点，`useShortcuts` 遵守 IME 组合态与模态框互斥保护，`ChapterList` 与 `ArticleList` 均支持方向键快速导航。

---

## 5. 测试架构

测试统一由 `scripts/run-tests.mjs` 自动发现执行（编译缓存落于 `.cache/zhizhang-test` 以支持 `--coverage` / `npm run test:coverage` 输出工作区 TS 源码级 V8 覆盖率；`test/support/bundle.mjs` 启用 `sourcemap: "inline"` 精准定位源码行；统一注入 `test/support/clock.mjs` 与 `test/support/fake-port.mjs`）：

| 层级 | 文件组织 | 校验范围 |
| --- | --- | --- |
| **单元测试** | `test/unit/*.test.mjs`（9 份） | `core`（错误/Schema/基元/流水线/门禁/`createWatchdog`/`withRetry`/`clearStaleLock(samePidLeaked)`）、`index-db`（`node:sqlite`/CJK 2-gram FTS5/损库重建/状态索引）、`fanqie`（上下文引擎/设定集/L5 检索/L3 排序/MCP/机械质检/合章）、`toutiao`（状态机/CSV/纯 TS 规则/事实核验）、`workbench-and-editor`（契约/状态/编辑器/快捷键/diff/仪表盘/技法编辑器）、`ui-and-tokens`（令牌/原语/文案）、`network-and-drafts`（编码/可读抽取/SSRF/草稿暂存/离线备份）、`agent-and-pi`（助手提示词/跨模式隔离/全量提案工具与投影/MCP `hostOnly` 隔离/`contextTokens` 工具计量/Workspace 升级与接管/PI 会话与压缩）、`renderer-state-and-blindspots`（`runStreamStore` 按帧批处理、`user-assets` 读写派生与路径穿越防护、番茄拆书 `dissectPipeline` 正向闭环与幂等交付、头条微头条/故事型 QA 未达标自动返工） |
| **引擎集成测试** | `test/engine/*.test.mjs`（6 份） | `core-storage-and-locks`（原子意图/写锁/RPC 安全通道与沙箱/并发）、`fanqie-engine`（规划/写章/接缝体检/合并/导出/旧书导入/时间线）、`toutiao-engine`（规则桥/四阶段流水线/台账/交稿幂等）、`assistant-tools`（双模式只读与零副作用提案工具边界）、`desktop-app`（设置迁移/去敏/58 条命令/风格包继承/端到端流水线）、`web-and-security`（Web 预览鉴权/缺失 `Content-Type` 拦截/CSRF/CORS/gzip-ETag/SSE 单调 ID 与 `Last-Event-ID` 重放/背压/导出/备份与更新器状态机） |
| **Web 预览端 E2E** | `test/desktop/web.spec.mjs` | 真实浏览器驱动打包后 `web-server.mjs`：LAN 口令门禁拦截与解锁、模型连接、番茄建书写章 + Agent `ProposalCard` 一键入库、真实 SSE `Last-Event-ID` 断线重放，以及 `@axe-core/playwright` 主工作区无障碍审计（`npm run test:e2e:web`） |
| **Electron 桌面端 E2E** | `test/desktop/ui.spec.mjs` | Electron 冷启动引导、番茄建书写章、流水线对照采纳、助手对话打断与 `ProposalCard` 一键落盘校验、头条新建与流转、临时目录自动清理，以及 `@axe-core/playwright` 主工作区无障碍审计（`npm run test:e2e`） |

---

## 6. 静态守卫与远端 CI / 发布链路

### 6.1 静态守卫（`npm run check` + `npm run assets -- check`）
- `[G-core]` `@zhizhang/core` 仅导入 `node:*` 与包内相对路径，零业务词；
- `[G-layer]` / `[G-facade]` 严格隔离 `fanqie` 与 `toutiao`、`ui` 不依赖业务/应用、禁用深层 `src/` 导入；
- `[G-app]` / `[G-pi]` / `[G-runtime]` `session`/`renderer` 禁导 `main`、`pi-*` 仅限指定适配器、`writer_bridge.py`/Python 零残留；
- `[G-type]` / `[G-error]` / `[G-exports]` `any = 0`、`! = 0`、`!: = 0`，`scripts/guard.mjs` 基于 **TypeScript AST** 统计真实非 `const` `as` 断言并由 `scripts/any-baseline.json` 锁紧只减不增；核心/服务端零裸 `throw new Error(`；非 barrel 死导出 `unusedExports = 0`；
- `[G-size]` 全仓所有 TS/TSX 与 CSS 文件严格保持 `≤ 400` 行（零提示）；
- `[G-copy]` / `[G-css]` / `[G-rules]` / `[G-assets]` / `[G-docs]` / `[G-brand]` 零 JSX 中文、非令牌 CSS 零十六进制色、头条常量单源、禁旧版 `skill/` 与 `.py`、`docs` + 根目录 `.md` 严格 `≤ 6` 份。

### 6.2 GitHub Actions CI/CD 与发版（`.github/workflows/`）
- **持续集成（`ci.yml`）**：`paths-ignore` 精确排除 `["docs/**", "README.md", "CHANGELOG.md"]`（修改任意 `packages/*/profiles/**/*.md` 运行时方法论均强制触发 CI）；`check`（Ubuntu Node 24：`npm run check` + `assets -- check` + `build` 含预构建 `zhizhang-mcp.mjs` + Web 预览模式 Playwright E2E）→ `test`（Ubuntu + Windows Node 24 矩阵）→ `e2e`（Windows：Electron 缓存 + Playwright + axe-core）→ `package`（Windows：Electron 缓存 + `electron-builder` NSIS/ZIP + `asarUnpack` + `check-desktop-package.mjs` 启动烟雾验证 + `SHA256SUMS`）；`apps/desktop/tsconfig.json` 开启增量构建加速本地与 CI 校验。
- **版本发布（`release.yml`）**：推送 `v*` 标签或手动调度后，只读复用 `ci.yml` 全套门禁；验证版本号、`SHA256SUMS` 与 `CHANGELOG.md` 对应节选后自动发布 GitHub Release。
