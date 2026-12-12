# 系统架构与工程基线

> 导航：[项目总览](../README.md) ｜ [使用指南](USER-GUIDE.md) ｜ [写作方法论与创作内核](WRITING.md) ｜ [项目状态](STATUS.md) ｜ [更新日志](../CHANGELOG.md)

本文档记录**架构分层边界、源码目录地图、PI Agent 与多会话运行时不变量、安全边界矩阵、浮岛工坊 5.0 前端工程规范，以及后续开发扩展指引**。

---

## 1. Monorepo 分层、依赖边界与源码地图

所有跨包引用必须通过 `package.json` `exports` 门面（由 [guard.mjs](../scripts/guard.mjs) 与 [guard-ast.mjs](../scripts/guard-ast.mjs) 的 `[G-exports]` / `[G-facade]` / `[G-layer]` / `[G-core]` / `[G-agent]` / `[G-app]` / `[G-pi]` AST 守卫强制）：

```text
L3   apps/desktop (@zhizhang/desktop)
       ├── main/       宿主无关组合根（app-runtime）、宿主抽象、52 条命令实现、模式插件分发（ModeRegistry）与单一复用 zhizhang:rpc 通道
       ├── server/     Web 预览宿主（127.0.0.1 HTTP RPC + SSE 单调重放/撤销/背压 + Cookie 鉴权）
       ├── session/    PI 模型适配薄壳（仅保留 pi-{adapter,messages,helpers}.ts 适配 @earendil-works/pi-*）
       ├── renderer/   浮岛工坊 5.0 React 渲染层（56px 图标轨 + 236px 书架、Studio 五视图、三态驾驶舱、双轨自检/按幕漂移雷达、Hub/Library 浮层、writing/editor 内核、CSS @layer）
       └── shared/     单源 52 条工作台命令契约（contract/）、IPC/RPC 类型、浏览器安全事件守卫（events.ts）与设置 Schema
          │
L2   packages/fanqie (@zhizhang/fanqie)            packages/toutiao (@zhizhang/toutiao)
       （两业务模式严格隔离；各自导出 ModeAgentSpec + 内置技能真源 skills/ 与命令映射表）
          │                                               │
L1.5 packages/agent (@zhizhang/agent)
       └── 零第三方依赖 Agent 会话核心：SessionManager（泛型 target）、统一 runAgentLoop、4 层前缀引擎、模式无关三态隔离与一轮止损（phase.ts）、分支纪元压缩、PI Tree 与子代理扇出（[G-agent] 严禁模式业务词）
          │
L1   packages/ui (@zhizhang/ui)
       └── 浮岛工坊 5.0 三层 CSS 令牌（全表面 WCAG AA 对比度单测门禁）、几何品牌 SVG 与无障碍原语、唯一中文文案门面（@zhizhang/ui/copy）
          │
L0   packages/core (@zhizhang/core)
       └── 零外部依赖纯机制层（skills/、agent/ 含 ModeAgentSpec 与 CognitivePhaseSpec 契约、tool/、schema/、fs/ 含 isPathInside、text/ 含安全编码与 Big5 守卫、index-db/、lock/、journal/、model/）
```

### 包与子目录定位

| 包 / 模块 | 核心目录与入口文件 | 主要职责 |
| --- | --- | --- |
| `@zhizhang/core` | `packages/core/src/{agent,errors,fs,index-db,journal,lock,model,schema,skills,text,tool}/`、`{clock,paths,version}.ts` | `ModeAgentSpec`（含 `phases` / `inspectToolResult`）插件契约、4 层技能发现与 `phase:` 解析、SQLite 温连接池与 FTS5、原子写/意图日志/租约写锁、路径沙箱与安全文本解码（UTF-8 稀疏恢复 + Big5 保护） |
| `@zhizhang/ui` | `packages/ui/src/{tokens,styles,primitives,copy}/`、`{components.css,markdown.tsx,notify.tsx,status.ts,use-request-guard.ts}` | 三层 CSS 令牌（日夜级联单测门禁）、无障碍 UI 原语、单源中文文案、Markdown 安全渲染与请求防重入守卫 |
| `@zhizhang/agent` | `packages/agent/src/{loop,turn-runner,phase,prefix-engine,manager,manager-slots,manager-ops,compact,compaction-state,history,history-parse,tree,projection,prompt,round,subagent-runner,subagent-branch,tools,transcript,universal-tools,contracts,types}.ts` | `SessionManager` 并发槽、4 层字节稳定 KV-Cache 前缀引擎、模式无关认知阶段隔离与一轮修稿止损、通用技能加载、纪元压缩与写手态清场 `<reinjected_skills>`、PI Tree 分叉与 Fan-Out |
| `@zhizhang/fanqie` | `packages/fanqie/src/{bible,commands,context,domain,learning,mcp,storage,tools,view}/`、`{index,schemas,studio,subagents}.ts`、`skills/` | `fanqieModule`（`ModeAgentSpec` 含三态策略）、10 工具、9 技能 + 4 黄金样本 + 3 风格包 + 70 技法库、双轨 16 码与声线基准卡、单调 L0–L4 装配、两遍切章、单文件 `bible.json`、安全合章、只读 MCP |
| `@zhizhang/toutiao` | `packages/toutiao/src/{commands,domain,rules,storage,tools,view}/`、`{index,subagents}.ts`、`skills/` | `toutiaoModule`（`ModeAgentSpec`）、7 工具、4 技能、纯 TS 规则质检与逐字证据核验、反刷分与 `ledger.csv` 台账 |
| `@zhizhang/desktop` | `apps/desktop/src/{main,server,session,renderer,shared}/` + `shared/contract/`、`writing/editor/` 与根入口 | 组合根（`app-runtime.ts`）、52 条单源命令契约（`COMMAND_SPECS`，含 `fanqie.work.inspect`）、模式注册表、Web 预览服务、PI 适配、React 渲染器与稿纸编辑内核 |

---

## 2. 领域术语表

| 术语 | 定义与代码锚点 |
| --- | --- |
| **Mode（创作模式）** | 由 `packages/{fanqie,toutiao}` 插件化注入的创作领域（如 `fanqie` 长篇 / `toutiao` 头条），通过 `ModeAgentSpec` 向 `@zhizhang/agent` 与宿主提供工具、上下文锚点、能力槽映射与提案校验，禁止在基础层硬编码或静默回退 |
| **View（工作台视图）** | Studio 主区五视图（`writing` 正文、`act-read` 按幕连读、`compare` 双稿纸对照、`board` 大纲看板、`bible` 设定集）与跨模式全屏浮层（`hub` 项目工作台、`library` 技能与技法库） |
| **Conversation（会话与运行槽）** | 保存在 `state.sqlite` 的 PI 树状对话记录，支持按 `(target, conversationId)` 隔离并发运行槽、同树多分支（Fork）、纪元压缩（Compact）与跨会话交接（Handoff） |
| **Skill / Slot（技能与能力槽）** | 标准 `SKILL.md` 三级渐进披露单元；内置高优先级入口绑定能力槽位（如 `/write`、`/revise`），支持 `user > workspace > external > builtin` 4 层覆盖、`/` 首轮宿主直接预加载（`<injected_skill>`）与子代理 `defaultSubagent` 默认挂载 |
| **Artifact（沙箱产物卡）** | 暂存工具（如 `draft_stage`、`tt_draft_stage`、`plan_stage`）写入 `candidates/` 或 `plan/proposals/` 的可对照结果；不修改正式真源 |
| **Proposal（高权提案卡）** | `propose_mutation` / `tt_propose_mutation` 生成的待作者显式确认操作卡（设定写入、建章、定稿、合章、交稿等），决定持久化于会话节点 |
| **Candidate（沙箱候选稿）** | 存于 `candidates/<chapterId>/` 或备选稿文件里的 AI 起草版本，携带来源分支与谱系（`derivedFrom`），经双稿纸对照后由作者采纳或逐段合并落盘 |
| **Bible（设定集）** | 番茄长篇的单文件原子真相源 `bible/bible.json`（含角色、世界观、伏笔与 `<= 60` 行动态热态账） |

---

## 3. PI Agent-Native 核心运行时不变量与存储架构

### 3.1 4 层字节稳定 KV-Cache 前缀引擎（`packages/agent/src/prefix-engine.ts`）

| 层级 | 位置 | 变更频率 | 核心不变量 |
| --- | --- | --- | --- |
| **Tier 0（全局静态）** | `system` 首部 + `tools[]` | 永不变更 | `toolSpecs()` 严格按工具名排序；Lead Agent 宪法 + `modeSpec` 静态规则 + Level-1 轻量 Skill 目录索引 |
| **Tier 1（会话冻结锚点）** | `system` 尾部 | 单会话永不变更 | 首次发消息由 `modeSpec.buildWorkAnchor()` 冻结至 `conversation.frozenAnchor`，中途绝不原地重写 |
| **Tier 2（增量追加）** | `messages[]` 历史流 | 按轮追加 | `skill_load` 正文、子代理回执与按活跃分支追踪的 `<workspace_delta>` 增量块 |
| **Tier 3（易变尾注）** | 最新 `user` 消息尾部 | 每轮变化 | `<cognitive_phase>` 当前态指令、宿主直接预加载的 `<injected_skill>` 正文、当前章节焦点、划词选区与 `@` 引用列表，永不污染 `system` 前缀；UI 投影与二次压缩文本自动剥离注入标签 |

- **收尾轮与溢出分流**：主对话（`packages/agent/src/turn-runner.ts`，定义 `MAX_TOOL_ROUNDS = 24`）与子代理共用 `runAgentLoop`（`packages/agent/src/loop.ts`），工具轮达上限或死循环熔断收束时**严禁清空 `tools`**（继续传入同一份排序 `ToolSpec[]`，仅提示停止调用工具），默认 `cacheRetention: "long"`；`apps/desktop/src/session/pi-helpers.ts` 中的 `isLengthContextOverflow` 严格区分显式上下文超限与普通 `stopReason === "length"` 输出截断（普通截断保留已生成正文并追加续写提示）。

### 3.2 多会话隔离、认知阶段守卫、分支纪元压缩与 Fan-Out
- **运行槽隔离与三态认知守卫**（`packages/agent/src/{manager,manager-slots,phase,universal-tools,turn-runner}.ts`）：按 `(target, conversationId)` 隔离执行槽与网关键（`${targetKey}#${conv.id}`）；`phase.ts` 按 `显式传入 > 技能绑定 > 活跃分支持久化阶段 > 默认阶段` 解析当前态并在 Tier 3 注入指令，不扰动 Tier 0/1 缓存；`skill_load` 默认拦阻跨态受禁技能（需显式 `switchPhase: true` 串行切换）；`turn-runner.ts` 通过 `modeSpec.inspectToolResult` 追踪分支级 `revisionRounds` 并在达上限时发出 `revision_guard` 止损信号。
- **结构化纪元压缩 + 写手态清场 `<reinjected_skills>` + CoW**（`packages/agent/src/{compact,compaction-state,tree}.ts`）：确定性抽取 `loadedSkills`、`cognitivePhase`、`revisionRounds`、沙箱产物 ID、提案 ID 与 `session_checkpoint`；压缩摘要后附带受上限保护的 `<reinjected_skills>`（`<= 3` 项且总计 `<= 12,000` 字符，自动过滤当前态 `blockedSkillIds` 防止审改手册泄漏回写手态）并严格保护 Tool Pair 边界；`session.handoff` 纯只读提炼 `<= 400` 字胶囊并透传阶段。
- **Shared-Prefix Fan-Out & 并发规则**（`packages/agent/src/{subagent-runner,subagent-branch,tools}.ts`）：子代理按 `roleCfg.phase` 继承认知阶段并锁死跨态加载；多路线起稿使用 `buildSharedPrefixSystem()` 共享逐字节一致的 `system + tools` 前缀，分支 0 在 TTFT（`onFirstActivity`）即释放兄弟分支并发；`executeToolBatch()` 并发 `readonly: true` 工具并严格串行写/暂存工具。

### 3.3 浏览器安全边界与 `zhizhang/5.0` 存储侧车
- **6 个零 `node:*` 浏览器安全入口**：`packages/fanqie/src/schemas.ts`、`packages/fanqie/src/studio.ts`、`apps/desktop/src/renderer/features/writing/editor/index.ts`、`packages/core/src/text/index.ts`、`apps/desktop/src/shared/contract/index.ts` 与 `apps/desktop/src/shared/events.ts` 的传递运行时依赖图由 `[G-browser-safe]` 守卫禁止出现任何 `node:*` 导入；Node 侧持久化分别位于领域 `storage/` 与 `apps/desktop/src/main/services/`。
- **2-Tier 路由、SQLite 与统一 `docx-worker`**：`MODEL_TIERS = ["primary", "fast"]`（`fast` 缺省回落 `primary`）；基于 `node:sqlite` 温连接池（5s 空闲回收）与 CJK 2-gram FTS5 提供章节侧车（`.zhizhang/index.sqlite`）与 SQLite-first Schema v5 会话库（`state.sqlite`）；番茄设定集使用单文件原子 `bible/bible.json`；Web 与 Desktop 共用 [build-shared.mjs](../scripts/build-shared.mjs) 中的 `buildDocxWorker()`，内联打包 `docx` 至单一 `apps/desktop/out/worker/docx-worker.js`（Electron 经 `asarUnpack` 解包）实现多线程 `.docx` 导出。

---

## 4. 安全边界矩阵与浮岛工坊 5.0 前端工程规范

| 防护域 | 实现位置 | 核心安全不变量 |
| --- | --- | --- |
| **工具权限与 MCP 隔离** | `packages/core/src/tool/`<br>`packages/fanqie/src/mcp/server.ts` | 正式真源严禁工具静默改写；暂存工具仅写沙箱；高权变更由 `propose_mutation` / `tt_propose_mutation`（`readonly: true, hostOnly: true`）产提案卡；只读 MCP 过滤所有写工具与 `hostOnly` 工具 |
| **Web 预览监听与鉴权** | `apps/desktop/src/server/{web-server,auth,http-io,sse}.ts` | 默认绑定 `127.0.0.1` + 回环 `Host` 白名单防 DNS 重绑定；非回环默认强校验 `ZHIZHANG_WEB_PASSCODE`（例外：`ZHIZHANG_ALLOW_UNAUTHENTICATED_LAN=1`）；`HttpOnly; SameSite=Strict` Cookie 兼容 Bearer；Web 下 `skills.extraDirs` 受 `assertInside` 沙箱约束；SSE 支持登出实时撤销、`resync` 事件与背压保护 |
| **SSRF 与路径沙箱** | `apps/desktop/src/network.ts`<br>`packages/core/src/fs/sandbox.ts`<br>`packages/core/src/text/safety.ts` | `assertPublicEndpoint` + `createPinnedPublicFetch` 拦截内网/回环/IPv4-mapped IPv6/Teredo/ORCHID/TEST-NET 地址并固定解析 IP；`isPathInside` / `resolveInsideAsync` 防符号链接与穿越；统一拦截 Windows 保留设备名与控制字符；`openExternal` 仅放行 `http:`/`https:` |
| **密钥与 Electron 加固** | `apps/desktop/src/main/services/{config,diagnostics}.ts`<br>`apps/desktop/electron-builder.yml` | `secrets.bin` POSIX `0600`，改端点清密、双写失败回滚；`diagnostics.report` 接收渲染层 `boundary` / `unhandledrejection` / `window_error` 并与日志共同按规则去敏；Electron Fuses 启用 `OnlyLoadAppFromAsar` 禁用 `RunAsNode`；`[G-pack]` 禁打包 `out/web` 与 `out/server` |

- **原生 3 层 CSS 级联与四档响应式**：
  - `apps/desktop/src/renderer/styles/index.css` 显式声明 `@layer primitives, layout, features;` 并分层导入 `@zhizhang/ui/components.css`，全仓 CSS 收敛至 **25 份**（每份 `< 600` 行，零 `!important`，零令牌文件外原始色值/px 字号/圆角/动效时长）；
  - 全仓遵循 **Wide `>= 1440` / Standard `1200–1439` / Compact `960–1199` / Narrow `< 960`（Fluid `>= 1680`）** 断点契约（允许断点 `959/960/1199/1200/1439/1440/1680`，受 `[G-css-bp]` 强制），`maintain invariants` 同时校验源码与 Web/Desktop 编译产物的层序单调性；
  - [tokens-and-contrast.test.mjs](../test/unit/ui/tokens-and-contrast.test.mjs) 对日夜主题全表面（`bg`/`paper`/`surface`/`desk`/`rail-dock`/`s1`/`s2`）× 3 级文字 × 5 种语义纯色与软底色强制执行 **WCAG AA >= 4.5** 对比度单测，并确保 `[data-theme="night"]` 级联位于 `:root, [data-theme="day"]` 之后且 `WINDOW_BACKGROUND` 与令牌一致。
- **渲染性能与组件收口**：
  - `desktopStore` 与 `chatStore` 通过 `useDesktopShallow` / `useChatShallow` 浅对比选择器降低高频订阅重绘；流式输出采用 55ms 节流（`STREAM_FLUSH_MS`）+ 分块 memo Markdown 渲染；高频只读 IPC 经 `resourceCache` 按 `workspace.changed` 作用域精准去重与失效；
  - 番茄 `ChapterReader` 与头条 `ToutiaoDraftPanel` 共享 `ManuscriptPane` 稿纸壳体，作品列表服务 `targets.ts` 并行解析 `plan/premise.md` 供左栏纯净书架与 `ProjectHub` 复用。

---

## 5. 后续开发指引（Developer Playbook）

### 5.1 日常开发与验证闭环
1. **增量开发**：运行 `npm run maintain:changed`（或常驻 `npm run maintain:watch`），按 Git 改动自动映射最小 lint、prettier、guard 与必测单测集（映射规则见 [scope.mjs](../scripts/maintain/scope.mjs)）。
2. **提交前全量门禁**：必跑 `npm run check`、`npm run assets -- check` 与 `npm test`（Windows PowerShell 如遇策略禁用 `npm.ps1`，改用 `npm.cmd` 或 `node` 直接调用脚本）。
3. **UI / 打包改动补检**：额外运行 `npm run build`（或 `npm run desktop:build`）→ `npm run maintain -- invariants` → `npm run test:e2e:web` / `npm run test:e2e`；日常清理构建/缓存产物运行 `npm run clean`（需要连同安装包清理时传 `-- --release`）。

### 5.2 按变更类型扩展清单

| 变更类型 | 必经锚点与联动文件 | 对应校验 |
| --- | --- | --- |
| **新增工作台命令** | `apps/desktop/src/shared/contract/{fanqie,toutiao,skills,library}.ts` 注册 Schema 与 `policy` → `apps/desktop/src/main/commands-{fanqie,toutiao,skills,shared}.ts` 实现 → `apps/desktop/src/main/commands.ts` 汇总 | [workbench-commands.test.mjs](../test/contract/workbench-commands.test.mjs) 强制校验全量契约 100% 成功覆盖 |
| **新增 Agent 工具或提案** | `packages/{fanqie,toutiao}/src/tools/` 新增工具 → `packages/{fanqie,toutiao}/src/index.ts` 注入 `ModeAgentSpec` → 若新增提案类型同步更新 `apps/desktop/src/renderer/features/agent/proposal-apply.ts` 与 `ProposalCard` | [tools-and-mcp.test.mjs](../test/integration/fanqie/tools-and-mcp.test.mjs) + [skills-and-tools.test.mjs](../test/contract/skills-and-tools.test.mjs) |
| **新增/修改内置 Skill** | 编辑 `packages/{fanqie,toutiao}/skills/<id>/SKILL.md` 及 `references/*.md`（写明参考加载触发时机） → 运行 `npm run assets -- manifest` | `npm run assets -- check` + `npm test` |
| **新增创作模式（Mode）** | 新建 `packages/<mode>/` 导出完整 `ModeAgentSpec` → 在 `apps/desktop/src/main/modes.ts` 注册 → 严禁侵入 `packages/core` / `packages/agent` / `packages/ui` | `[G-core]` / `[G-agent]` / `[G-layer]` AST 守卫 |
| **新增前端视图 / 组件 / 样式** | 文案入 `packages/ui/src/copy/`；样式仅用 `--zz-*` 令牌、禁止 `!important`、单文件 `< 600` 行并归入 `@layer`；订阅用 `use*Shallow`；只读查询接入 `resourceCache`；交互元素配唯一 `data-testid` | `npm run check` + `npm run maintain -- invariants` + [tokens-and-contrast.test.mjs](../test/unit/ui/tokens-and-contrast.test.mjs) + E2E `assertNoDuplicateTestIds` |
| **升级版本号或磁盘格式** | 同步根 [package.json](../package.json)、6 个工作区 `package.json`（全仓共 7 份）、[version.ts](../packages/core/src/version.ts)（`APP_VERSION`）与 [CHANGELOG.md](../CHANGELOG.md)（`## x.y.z` 供 [release.yml](../.github/workflows/release.yml) 提取）；当前严格校验 `zhizhang/5.0`，未来如升级格式须在 [paths.ts](../packages/core/src/paths.ts) 与存储层显式评估兼容策略 | `[G-version]` + `npm run release:verify` |

### 5.3 不可触碰的工程红线
- **类型与异常零退化**：严格保持 `any = 0`、`! = 0`、`!: = 0`、`doubleCast = 0`、`as = 0`、`packages/` 与 `main`/`server`/`session` 内裸 `throw new Error = 0`，且 PR 不得在无 `allow-baseline-increase` 标签时提高 [any-baseline.json](../scripts/any-baseline.json) 基线值。
- **架构与安全红线**：禁止在 `packages/core` / `packages/agent` 出现模式词或跨层导入；禁止向 6 个浏览器安全入口引入 `node:*`；禁止绕过 `propose_mutation` 直接改写正式作品真源；禁止在根路径或 `docs/` 新增第 7 份 `.md` 文档（`[G-docs] <= 6`）。
