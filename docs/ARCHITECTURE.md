# 系统架构与工程基线

> 导航：[项目总览](../README.md) ｜ [使用指南](USER-GUIDE.md) ｜ [写作方法论与创作内核](WRITING.md) ｜ [项目状态](STATUS.md) ｜ [更新日志](../CHANGELOG.md)

本文档定义织章（Zhizhang）的 **Monorepo 分层依赖边界、核心工程机制、安全边界矩阵、纸感极简令牌规范、测试分层架构及静态守卫/CI 发布流水线**。

---

## 1. Monorepo 分层与依赖边界

全仓采用单向依赖的 npm workspace 分层架构，所有跨包引用必须通过 `package.json` `exports` 门面，严禁深层导入 `packages/*/src/*`：

```text
L3   apps/desktop (@zhizhang/desktop)
       ├── main/       宿主无关组合根（app-runtime）、宿主抽象（platform）、58 条命令实现、IPC/RPC 与后台服务
       ├── server/     Web 预览宿主（127.0.0.1 HTTP RPC + SSE 背压 + gzip/ETag + Cookie 鉴权）
       ├── session/    PI 只读会话引擎（仅 pi-adapter.ts / pi-messages.ts 导入 @earendil-works/pi-ai）
       └── renderer/   纸感极简 2.0 React 渲染层（Electron IPC / Web HTTP-SSE 自动桥接）
          │
L2.5 packages/workbench (@zhizhang/workbench)
       └── 58 条单源命令注册表（COMMAND_SPECS 自动派生类型、校验与策略）、无缝稿纸阅读与源码编辑器、原子草稿暂存
          │
L2   packages/fanqie (@zhizhang/fanqie)     packages/toutiao (@zhizhang/toutiao)
       └── 番茄长篇领域、方法引擎与只读 MCP      └── 头条图文领域与纯 TS 规则引擎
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
- **`@zhizhang/core/fs`**：提供 `atomicWrite`（临时文件写 → 刷盘 → 原子重命名）、`readJson`、`readTextIfExists`、`resolveInsideAsync`、`sha256`、`shortHash`、`isEnoent(err)` 与跨模式共享乐观锁 `contentRevision` / `assertRevisionMatch`。
- **`@zhizhang/core/text`**：提供 `clipText`、`extractCjkCore`、`normalizeQuoteWhitespace`、`hasNormalizedQuote` 与 `locateQuote`，统一驱动拆书引文验证、番茄审读定位过滤与头条原文证据核验。
- **`@zhizhang/core/methods`**：提供 `loadProfile()` 多级 `extends` 叠加与 `append` 阶段合并（`MAX_EXTENDS_DEPTH = 4`）、签名 LRU 缓存、`validateStageMapJson()`、`methodFor()` 段落边界裁剪器，以及双模式共享 `createReadMethodTool()` 工厂。
- **`@zhizhang/core/index-db`**：基于 Node `22.13+` 原生 `node:sqlite` 与 CJK 2-gram FTS5 提供工作区章节侧车（`.zhizhang/index.sqlite`）与状态元数据索引（`runs/index.sqlite`）；短期事务即开即关防 Windows 文件锁、损库自动重建、只读目录自动回退全量扫描。
- **`@zhizhang/core/journal` & `@zhizhang/core/lock`**：提供 `makeIntentWrite`、`commitIntent`（写锁内校验 `beforeHash`）、`replayIntents`（沙箱回放）、`createLockService`（可重入 + 租约）、`createSerialRunner` 与唯一进程探测 `isPidAlive`。
- **58 条单源命令注册表（`@zhizhang/workbench/contract`）**：在 `contract/{fanqie,toutiao,library,profiles}.ts` 中以 `defineCommand<Result>()({ input, access, refresh, extraRefresh })` 声明全部 58 条命令（`fanqie: 32`、`toutiao: 12`、`profiles: 9`、`library: 5`），自动派生 `WorkbenchCommand`、`CommandInput<K>`、`CommandResult<K>`、`COMMAND_POLICY` 与 `parseCommandInput()`；主进程 `ipc/parsers.ts` 对参数个数执行严格校验（拒绝多余尾参）。

### 2.2 错误规范、流水线与双宿主传输机制
- **结构化 `AppError`**：全仓统一通过 `AppError`（`packages/core/src/errors/codes.ts`）与 `classify()`（基于错误属性/Errno/HTTP 状态码，禁匹配中文文案）传播错误；`packages/` 与 `apps/desktop/src/{main,server}/` 禁止裸 `throw new Error(`。
- **阶段隔离、多阶段重跑与非阻塞打包**：`StageRunner` 按阶段装配上下文、`fanOut` / `fanOutEntries` 透传 `branchIndex` 并发起稿并串行合并，完整落盘检查点、精确 `RunRecord.usage`（含真实 `contextTokens`）与交付回执 `RunRecord.delivery`；新增 `workflow.rerunFrom` 支持从任意阶段切分复用前序已完成步骤并发起带附言重跑；桌面端 `workflow-stream.ts` 以 120ms 节流聚合 `run.delta`；DOCX 导出优先走 `worker_threads` 并在 `.asar` 打包态或 worker 异常时回退主线程打包（`apps/desktop/src/exports.ts`）；Web 预览具备 SSE 256KB 背压断连与静态资源 gzip / `W/` ETag `304` 协商。

### 2.3 缓存与只读交互内核
- **方法与设定缓存**：`loadProfile()` 维护 LRU 缓存（上限 32，写操作后 `invalidateProfileCache()` 主动失效）；`bible.read()` 基于目录签名维护共享 LRU 缓存；L5 检索结合 SQLite FTS5 与关联伏笔按需拉取早章正文；`RunStore.listAll()` 与 `recentTargets()` 由 `index-db` 增量加速。
- **PI 只读会话内核与只读 MCP**：SDK 严格收敛至 `@earendil-works/pi-ai`（移除未使用的 `pi-coding-agent`）并隔离于 `apps/desktop/src/session/pi-{adapter,messages}.ts`；`SessionManager` 对 `readonly: true` 工具并发执行并支持 `fanqie_read_planning`/`fanqie_prefill_brief`/`fanqie_suggest_patch` 非破坏性协同；`@zhizhang/fanqie/mcp` 提供零外部依赖 stdio 只读 MCP Server（17 工具 + `zhizhang://work/*` 资源）。

---

## 3. 安全边界矩阵

| 防护域 | 实现位置 | 核心安全不变量 |
| --- | --- | --- |
| **Web 预览监听与鉴权** | `apps/desktop/src/server/web-server.ts`<br>`server/auth.ts`、`server/http-io.ts` | 默认仅绑定 `127.0.0.1`；非回环地址强校验 `ZHIZHANG_WEB_PASSCODE`；登录签发 `HttpOnly; SameSite=Strict` 会话 Cookie（禁止 URL `?token=`），内置口令爆破限流、登出吊销、`Origin` 同源校验、`application/json` 校验、`WEB_CONTENT_SECURITY_POLICY` 与 `X-Frame-Options: DENY` |
| **SSRF 防护** | `packages/workbench/` / `apps/desktop/src/network.ts` | `assertPublicEndpoint` 拦截私有网段、回环、Teredo、ORCHID、IPv4 兼容 IPv6 与 TEST-NET 地址，仅放行公网且拦截非安全重定向 |
| **路径沙箱与设备名拦截** | `packages/core/src/fs/sandbox.ts`<br>`apps/desktop/src/main/commands-shared.ts`<br>`ipc/handlers.ts` | `resolveInsideAsync` 与 `isContained`/`assertInside` 处理 Windows 大小写与边界分隔符并防护符号链接穿越；建书/命名拦截 Windows 保留设备名（`CON`/`PRN`/`AUX`/`NUL`/`COM1-9`/`LPT1-9`） |
| **密钥与诊断脱敏** | `apps/desktop/src/main/services/config.ts`<br>`services/diagnostics.ts` | `secrets.bin` 强制 `0600` 权限，Electron 使用系统密钥库 `safeStorage`、Web 仅驻内存；修改连接端点自动清空旧密钥；诊断包经 `toDiagnosticFields` / `scrubUnknown` 去敏；移除已淘汰的 `Token Budget` 阻塞配置并自动兼容裁剪旧配置键 |
| **离线备份与 Electron 加固** | `scripts/backup.mjs`<br>`apps/desktop/electron-builder.yml` | 仅备份至写作文件夹外部，清单记录符号链接元数据而不落盘创建符号链接；打包产物启用 Electron Fuses（禁用 `RunAsNode` / `EnableNodeCliInspectArguments` 等，启用 `OnlyLoadAppFromAsar`）与 `scripts/check-desktop-package.mjs` 启动烟雾验证 |

---

## 4. 纸感极简（Paper-Minimal）视觉与前端纪律

- **三层 CSS 令牌**（`packages/ui/src/tokens/`）：色值字面量仅允许写在 `palette.css`（`Day` 暖白石纸 `#fbfaf7`/`#f4f2ee`/`#ffffff`，`Night` 深暖咖炭 `#171614`/`#1d1c19`/`#211f1c`）；`semantic.css` 映射 `--zz-*`；`component.css` 定义组件令牌；外壳风格覆盖集中于 `apps/desktop/src/renderer/styles/studio-refresh*.css`。
- **一色一意**：
  - **主操作色（墨 `--zz-accent`）**：主按钮胶囊、导航选中态与柔和双色焦点环（深色自动反白）；
  - **裁决色（赭橙 `--zz-decide`）**：严格仅用于「需要作者裁决」决策卡、待裁决圆点、主裁决按钮及当前章节/导航点睛；
  - **状态色（降饱和）**：`--zz-run`（蓝）表机器运行、`--zz-ok` / `--zz-bad`（绿/红）表增删差异与通过/失败、`--zz-warn`（琥珀）表存稿缺口、过时衍生枝与健康提醒。
- **前端工程纪律**：`.tsx` 零 JSX 中文硬编码（唯一文案门面 `@zhizhang/ui/copy`）；思源宋体由 `@fontsource/noto-serif-sc` 离线打包；`Dialog` 使用内部 `.zz-dialog__surface` 承接遮罩点击；`useShortcuts` 遵守 IME 组合态保护。

---

## 5. 测试架构

测试统一由 `scripts/run-tests.mjs` 自动发现执行（禁止真实 `sleep` 轮询，统一注入 `test/support/clock.mjs` 与 `test/support/fake-port.mjs`）：

| 层级 | 文件组织 | 校验范围 |
| --- | --- | --- |
| **单元测试** | `test/unit/*.test.mjs`（8 份） | `core`（错误/Schema/基元/流水线/门禁）、`index-db`（`node:sqlite`/CJK 2-gram FTS5/损库重建/状态索引）、`fanqie`（上下文引擎/设定集/L5 检索/L3 排序/MCP/机械质检/合章）、`toutiao`（状态机/CSV/纯 TS 规则/事实核验）、`workbench-and-editor`（契约/状态/编辑器/快捷键/diff/仪表盘/技法编辑器）、`ui-and-tokens`（令牌/原语/文案）、`network-and-drafts`（编码/可读抽取/SSRF/草稿暂存/离线备份）、`agent-and-pi`（助手提示词/PI 会话与压缩） |
| **引擎集成测试** | `test/engine/*.test.mjs`（6 份） | `core-storage-and-locks`（原子意图/写锁/RPC/并发）、`fanqie-engine`（规划/写章/接缝体检/合并/导出/旧书导入/时间线）、`toutiao-engine`（规则桥/四阶段流水线/台账/交稿幂等）、`assistant-tools`（双模式只读工具边界、`read_planning`/`prefill_brief`/`suggest_patch` 与推荐/巡检工具）、`desktop-app`（设置迁移/去敏/58 条命令/风格包继承/端到端流水线）、`web-and-security`（Web 预览鉴权/CSRF/CORS/gzip-ETag/SSE 背压/导出/备份与更新器状态机） |
| **桌面端 E2E** | `test/desktop/ui.spec.mjs` | Electron 冷启动引导、番茄建书写章、流水线对照采纳、助手对话与打断、头条新建与流转，以及 `@axe-core/playwright` 主工作区无障碍审计（零 critical/serious 违规） |

---

## 6. 静态守卫与远端 CI / 发布链路

### 6.1 静态守卫（`npm run check` + `npm run assets -- check`）
- `[G-core]` `@zhizhang/core` 仅导入 `node:*` 与包内相对路径，零业务词；
- `[G-layer]` / `[G-facade]` 严格隔离 `fanqie` 与 `toutiao`、`ui` 不依赖业务/应用、禁用深层 `src/` 导入；
- `[G-app]` / `[G-pi]` / `[G-runtime]` `session`/`renderer` 禁导 `main`、`pi-*` 仅限指定适配器、`writer_bridge.py`/Python 零残留；
- `[G-type]` / `[G-error]` / `[G-exports]` `any = 0`、`! = 0`、`!: = 0`，`scripts/guard.mjs` 基于 **TypeScript AST** 统计真实非 `const` `as` 断言并由 `scripts/any-baseline.json` 锁紧只减不增；核心/服务端零裸 `throw new Error(`；非 barrel 死导出 `unusedExports = 0`；
- `[G-size]` 单文件保持 `≤ 400` 行；
- `[G-copy]` / `[G-css]` / `[G-rules]` / `[G-assets]` / `[G-docs]` / `[G-brand]` 零 JSX 中文、非令牌 CSS 零十六进制色、头条常量单源、禁旧版 `skill/` 与 `.py`、`docs` + 根目录 `.md` 严格 `≤ 6` 份。

### 6.2 GitHub Actions CI/CD 与发版（`.github/workflows/`）
- **持续集成（`ci.yml`）**：`check`（Ubuntu Node 24：静态守卫 + 资产 + 构建 + 安全审计）→ `test`（Ubuntu + Windows Node 24 矩阵全量单测与集成测）→ `e2e`（Windows：Playwright + Electron + axe-core）→ `package`（Windows：`electron-builder` NSIS/ZIP、`latest.yml` 与 ZIP 内文件校验、`check-desktop-package.mjs` 启动烟雾验证、汇总产物与源码包并生成 `SHA256SUMS`）。
- **版本发布（`release.yml`）**：推送 `v*` 标签或手动调度后，只读复用 `ci.yml` 全套门禁；验证 `package.json` 版本号、`SHA256SUMS` 与 `CHANGELOG.md` 内对应 `## <version>` 节选后，自动上传安装包/校验和并发布 GitHub Release。
