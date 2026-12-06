# 系统架构与工程基线

> 导航：[项目总览](../README.md) ｜ [使用指南](USER-GUIDE.md) ｜ [写作方法论与创作内核](WRITING.md) ｜ [项目状态](STATUS.md) ｜ [更新日志](../CHANGELOG.md)

本文档记录**架构分层边界、KV-Cache 与多会话运行时不变量、安全边界矩阵、浮岛工坊 5.0 前端工程架构及测试/维护体系入口**（已被 [guard.mjs](../scripts/guard.mjs) 与 TypeScript 类型系统机械强制的细则不在此重复铺陈）。

---

## 1. Monorepo 分层与依赖边界

所有跨包引用必须通过 `package.json` `exports` 门面（由 `[G-facade]` / `[G-layer]` / `[G-core]` / `[G-agent]` / `[G-app]` / `[G-pi]` AST 守卫强制）：

```text
L3   apps/desktop (@zhizhang/desktop)
       ├── main/       宿主无关组合根（app-runtime）、宿主抽象、51 条命令实现、模式插件分发（ModeRegistry，无模式字面量硬编码）、单一复用 zhizhang:rpc 通道与 diagnostics.report 闭环
       ├── server/     Web 预览宿主（127.0.0.1 HTTP RPC + SSE 单调重放/撤销/背压 + Cookie 鉴权）
       ├── session/    PI 模型适配薄壳（仅保留 pi-{adapter,messages,helpers}.ts 适配 @earendil-works/pi-*）
       └── renderer/   浮岛工坊 5.0 React 渲染层（56px 图标轨 + 236px 纯净书架、Studio 五视图与全局 Hub/Library 抽屉、浅对比 Store 订阅、CSS @layer 三层治理）
          │
L2.5 packages/workbench (@zhizhang/workbench)
       └── 纯无头契约与编辑内核：51 条单源命令契约（COMMAND_SPECS 含 idField 防穿越）、稿纸编辑器内核与原子草稿暂存（零 React/CSS 依赖）
          │
L2   packages/fanqie (@zhizhang/fanqie)            packages/toutiao (@zhizhang/toutiao)
       （两业务模式严格隔离；各自导出 ModeAgentSpec + 内置技能真源 skills/ 与命令映射表）
          │                                               │
L1.5 packages/agent (@zhizhang/agent)
       └── 零第三方依赖 Agent 会话核心：SessionManager（泛型 target）、统一 runAgentLoop、4 层前缀引擎、分支纪元压缩（<reinjected_skills>）、PI Tree、子代理扇出与规则调度（[G-agent] 严禁模式业务词硬编码）
          │
L1   packages/ui (@zhizhang/ui)
       └── 浮岛工坊 5.0 三层 CSS 令牌（全表面 WCAG AA 对比度单测门禁）、几何品牌 SVG 与无障碍原语、唯一中文文案门面（@zhizhang/ui/copy）
          │
L0   packages/core (@zhizhang/core)
       └── 零外部依赖纯机制层（skills/ 含 4 层发现与能力槽解析、agent/ 含 ModeAgentSpec 契约、tool/、schema/、fs/ 含 isPathInside、text/ 含浏览器安全 safety.ts、index-db/、lock/、journal/、model/）
```

---

## 1b. 领域术语表

| 术语 | 定义与代码锚点 |
| --- | --- |
| **Mode（创作模式）** | 由 `packages/{fanqie,toutiao}` 插件化注入的创作领域（如 `fanqie` 长篇 / `toutiao` 头条），通过 `ModeAgentSpec` 向 `@zhizhang/agent` 与宿主提供工具、上下文锚点、能力槽映射与提案校验，禁止在基础层硬编码或静默回退 |
| **View（工作台视图）** | Studio 主区五视图（`writing` 正文、`act-read` 按幕连读、`compare` 双稿纸对照、`board` 大纲看板、`bible` 设定集）与跨模式全屏浮层（`hub` 项目工作台、`library` 技能与技法库） |
| **Conversation（会话与运行槽）** | 保存在 `state.sqlite` 的 PI 树状对话记录，支持按 `(target, conversationId)` 隔离并发运行槽、同树多分支（Fork）、纪元压缩（Compact）与跨会话交接（Handoff） |
| **Skill / Slot（技能与能力槽）** | 标准 `SKILL.md` 三级渐进披露单元；内置高优先级入口绑定能力槽位（如 `/write`、`/revise`），支持 `user > workspace > external > builtin` 4 层覆盖、`/` 首轮宿主直接预加载（`<injected_skill>`）与子代理 `defaultSubagent` 默认挂载 |
| **Artifact（沙箱产物卡）** | 暂存工具（如 `draft_stage`、`tt_draft_stage`、`plan_stage`）写入 `candidates/` 或 `plan/proposals/` 的可对照结果；不修改正式真源 |
| **Proposal（高权提案卡）** | `propose_mutation` / `tt_propose_mutation` 生成的待作者显式确认操作卡（设定写入、建章、定稿、合章、交稿等），决定持久化于会话节点 |
| **Candidate（沙箱候选稿）** | 存于 `candidates/<chapterId>/` 或备选稿文件里的 AI 起草版本，携带来源分支与谱系（`derivedFrom`），经双稿纸对照后由作者采纳或逐段合并落盘 |
| **Bible（设定集）** | 番茄长篇的单文件原子真相源 `bible/bible.json`（含角色、世界观、伏笔与 `<= 60` 行动态热态账，自动无损迁移归档旧版 `v4` 9 文件） |

---

## 2. PI Agent-Native 核心运行时不变量

### 2.1 4 层字节稳定 KV-Cache 前缀引擎（`packages/agent/src/prefix-engine.ts`）

| 层级 | 位置 | 变更频率 | 核心不变量 |
| --- | --- | --- | --- |
| **Tier 0（全局静态）** | `system` 首部 + `tools[]` | 永不变更 | `toolSpecs()` 严格按工具名排序；Lead Agent 宪法 + `modeSpec` 静态规则 + Level-1 轻量 Skill 目录索引 |
| **Tier 1（会话冻结锚点）** | `system` 尾部 | 单会话永不变更 | 首次发消息由 `modeSpec.buildWorkAnchor()` 冻结至 `conversation.frozenAnchor`，中途绝不原地重写 |
| **Tier 2（增量追加）** | `messages[]` 历史流 | 按轮追加 | `skill_load` 正文、子代理回执与按活跃分支追踪的 `<workspace_delta>` 增量块 |
| **Tier 3（易变尾注）** | 最新 `user` 消息尾部 | 每轮变化 | 宿主直接预加载的 `<injected_skill>` 指令正文、当前章节焦点、划词选区与 `@` 引用列表，永不污染 `system` 前缀；UI 投影与二次压缩文本自动剥离注入标签 |

- **收尾轮与溢出分流**：`main` 与 `subagent` 共用 `runAgentLoop`（`packages/agent/src/loop.ts`），工具轮达上限（`MAX_TOOL_ROUNDS = 24`）或死循环熔断收束时**严禁清空 `tools`**（继续传入同一份排序 `ToolSpec[]`，仅提示停止调用工具），默认 `cacheRetention: "long"`；`pi-helpers.ts` 严格区分 `stopReason === "length"`（`isLengthContextOverflow` 仅对显式上下文超限错误触发紧凑恢复，普通输出长度截断保留已生成正文并追加续写提示）。

### 2.2 多会话隔离、分支纪元压缩与 Fan-Out（`packages/agent/src/{manager,compact,subagent-runner,tree}.ts`）
- **运行槽隔离与技能能力槽**：按 `(target, conversationId)` 隔离执行槽与网关键（`${targetKey}#${conv.id}`）；`SkillRoots` 支持 `user > workspace > external > builtin` 4 层发现与 `pickSkillFromSlot` 能力槽优先解析；子代理未显式指定 `skillIds` 时按 `defaultSubagent` 自动挂载默认技能（遵循四层优先级并去重）。
- **结构化纪元压缩 + `<reinjected_skills>` + CoW**：先确定性抽取 `loadedSkills`（含宿主预加载 `<injected_skill>` ID）、沙箱产物 ID、提案 ID 与 `session_checkpoint`；压缩摘要后附带受上限保护的 `<reinjected_skills>`（`≤ 3` 项且总计 `≤ 12,000` 字符，跳过保留尾部已有技能）并严格保护 Tool Pair 边界；`session.handoff` 纯只读提炼 `≤ 400` 字胶囊。
- **Shared-Prefix Fan-Out & 并发规则**：多路线起稿使用 `buildSharedPrefixSystem()` 共享逐字节一致的 `system + tools` 前缀，分支 0 在 TTFT（`onFirstActivity`）即释放兄弟分支并发；`executeToolBatch()` 并发 `readonly: true` 工具并严格串行写/暂存工具。

### 2.3 浏览器安全边界与 `zhizhang/5.0` 存储侧车
- **零 `node:*` 浏览器入口**：`@zhizhang/core/text`、`@zhizhang/fanqie/schemas`、`@zhizhang/fanqie/studio`、`@zhizhang/workbench/contract` 与 `@zhizhang/workbench/editor` 的传递依赖图由 `[G-browser-safe]` 守卫禁止出现任何 `node:*` 运行时导入；Node 草稿后端物理隔离在 `@zhizhang/workbench/editor/node`。
- **2-Tier 路由、SQLite 与统一 `docx-worker`**：`MODEL_TIERS = ["primary", "fast"]`（`fast` 缺省回落 `primary`）；基于 `node:sqlite` 温连接池（5s 空闲回收）与 CJK 2-gram FTS5 提供章节侧车（`.zhizhang/index.sqlite`）与 SQLite-first Schema v5 会话库（`state.sqlite`）；番茄设定集使用单文件原子 `bible/bible.json`；Web 与 Desktop 共用 `scripts/build-shared.mjs` 中的 `buildDocxWorker()`，内联打包 `docx` 至单一 `apps/desktop/out/worker/docx-worker.js`（Electron 经 `asarUnpack` 解包）实现多线程 `.docx` 导出。

---

## 3. 安全边界矩阵

| 防护域 | 实现位置 | 核心安全不变量 |
| --- | --- | --- |
| **工具权限与 MCP 隔离** | `packages/core/src/tool/`<br>`packages/fanqie/src/mcp/server.ts` | 正式真源严禁工具静默改写；暂存工具仅写沙箱；高权变更由 `propose_mutation` / `tt_propose_mutation`（`readonly: true, hostOnly: true`）产提案卡；只读 MCP 过滤所有写工具与 `hostOnly` 工具 |
| **Web 预览监听与鉴权** | `apps/desktop/src/server/{web-server,auth,http-io,sse}.ts` | 默认绑定 `127.0.0.1` + 回环 `Host` 白名单防 DNS 重绑定；非回环默认强校验 `ZHIZHANG_WEB_PASSCODE`（例外：`ZHIZHANG_ALLOW_UNAUTHENTICATED_LAN=1`）；`HttpOnly; SameSite=Strict` Cookie 兼容 Bearer；Web 下 `skills.extraDirs` 受 `assertInside` 沙箱约束；SSE 支持登出实时撤销、`resync` 事件与背压保护 |
| **SSRF 与路径沙箱** | `apps/desktop/src/network.ts`<br>`packages/core/src/fs/sandbox.ts`<br>`packages/core/src/text/safety.ts` | `assertPublicEndpoint` + `createPinnedPublicFetch` 拦截内网/回环/IPv4-mapped IPv6/Teredo/ORCHID/TEST-NET 地址并固定解析 IP；`isPathInside` / `resolveInsideAsync` 防符号链接与穿越；统一拦截 Windows 保留设备名与控制字符；`openExternal` 仅放行 `http:`/`https:` |
| **密钥与 Electron 加固** | `apps/desktop/src/main/services/{config,diagnostics}.ts`<br>`apps/desktop/electron-builder.yml` | `secrets.bin` POSIX `0600`，改端点清密、双写失败回滚；`diagnostics.report` 接收渲染层 `boundary` / `unhandledrejection` / `window_error` 并与日志共同按规则去敏；Electron Fuses 启用 `OnlyLoadAppFromAsar` 禁用 `RunAsNode`；`[G-pack]` 禁打包 `out/web` 与 `out/server` |

---

## 4. 浮岛工坊 5.0 前端与验证体系

- **原生 3 层 CSS 级联与四档响应式**：
  - `apps/desktop/src/renderer/styles/index.css` 显式声明 `@layer primitives, layout, features;` 并分层导入 `@zhizhang/ui/components.css`，全仓 CSS 收敛至 **22 份**（每份 `< 600` 行，零 `!important`，零文件外原始色值）；
  - 全仓遵循 **Wide `≥ 1440` / Standard `1200–1439` / Compact `960–1199` / Narrow `< 960`（Fluid `≥ 1680`）** 断点契约（受 `[G-css-bp]` 门禁约束），`maintain invariants` 同时校验源码与 Web/Desktop 编译产物的层序单调性；
  - `test/unit/ui-and-tokens.test.mjs` 对日夜主题全表面（`bg`/`paper`/`surface`/`desk`/`rail-dock`/`s1`/`s2`）× 3 级文字 × 5 种语义纯色与软底色强制执行 **WCAG AA ≥ 4.5** 对比度单测，并同步校验 `WINDOW_BACKGROUND` 与令牌一致。
- **渲染性能与组件收口**：
  - `desktopStore` 与 `chatStore` 通过 `useDesktopShallow` / `useChatShallow` 浅对比选择器降低高频订阅重绘；流式输出采用 55ms 节流 + 分块 memo Markdown 渲染；高频只读 IPC 经 `resourceCache` 按 `workspace.changed` 作用域精准去重与失效；
  - 番茄 `ChapterReader` 与头条 `ToutiaoDraftPanel` 共享 `ManuscriptPane` 稿纸壳体，作品列表服务 `targets.ts` 并行解析 `plan/premise.md` 供左栏纯净书架与 `ProjectHub` 复用。
- **测试与维护体系**：
  - `npm test`（`scripts/run-tests.mjs`）：`test/unit/*.test.mjs` + `test/engine/*.test.mjs`（支持 `npm run test:coverage`）。
  - `npm run test:e2e:web` / `npm run test:e2e`：Playwright + `@axe-core/playwright` + 每用例 `afterEach` 执行 [invariants.mjs](../test/desktop/invariants.mjs) `assertNoDuplicateTestIds`。
  - **薄统合维护层**（[maintain.mjs](../scripts/maintain.mjs)）：`doctor [--build] [--e2e]`、`changed`、`invariants`、`watch` 与 `logs`。
  - **静态与资产门禁**：`npm run check`（`tsc -b` + `eslint --max-warnings=0` + `prettier --check` + [guard.mjs](../scripts/guard.mjs) 含 `[G-version]` 全仓版本一致与 `[G-type]` `as` / `doubleCast` 基线）与 `npm run assets -- check`。
