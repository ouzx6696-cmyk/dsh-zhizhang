# 系统架构与工程基线

> 导航：[项目总览](../README.md) ｜ [使用指南](USER-GUIDE.md) ｜ [写作方法论与创作内核](WRITING.md) ｜ [项目状态](STATUS.md) ｜ [更新日志](../CHANGELOG.md)

本文档记录**架构分层边界、KV-Cache 与多会话运行时不变量、安全边界矩阵、浮岛工坊 5.0 前端工程架构及测试/维护体系入口**（已被 [guard.mjs](../scripts/guard.mjs) 与 TypeScript 类型系统机械强制的细则不在此重复铺陈）。

---

## 1. Monorepo 分层与依赖边界

所有跨包引用必须通过 `package.json` `exports` 门面（由 `[G-facade]` / `[G-layer]` / `[G-core]` / `[G-app]` / `[G-pi]` AST 守卫强制）：

```text
L3   apps/desktop (@zhizhang/desktop)
       ├── main/       宿主无关组合根（app-runtime）、宿主抽象、51 条命令实现、作品简介聚合（targets.ts）、单一复用 zhizhang:rpc 通道与 diagnostics.report 闭环
       ├── server/     Web 预览宿主（127.0.0.1 HTTP RPC + SSE 单调重放/撤销/背压 + Cookie 鉴权）
       ├── session/    PI Agent 内核（多会话运行槽、4 层前缀引擎、分支纪元压缩与 Handoff、PI Tree、周期-1/2 死循环熔断与 TTFT Fan-Out）
       └── renderer/   浮岛工坊 5.0 React 渲染层（56px 图标轨 + 236px 纯净书架、共享 ManuscriptPane、浅对比 Store 订阅、分段流式 Markdown、CSS @layer 三层治理）
          │
L2.5 packages/workbench (@zhizhang/workbench)
       └── 纯无头契约与编辑内核：51 条单源命令契约（COMMAND_SPECS 含 idField 防穿越）、稿纸编辑器内核与原子草稿暂存（零 React/CSS 依赖）
          │
L2   packages/fanqie (@zhizhang/fanqie)            packages/toutiao (@zhizhang/toutiao)
       （两业务模式严格隔离；内置技能真源位于各自 skills/，跨技能公共切片位于 _shared/）
          │                                               │
L1   packages/ui (@zhizhang/ui)
       └── 浮岛工坊 5.0 三层 CSS 令牌（全表面 WCAG AA 对比度单测门禁）、几何品牌 SVG 与无障碍原语、唯一中文文案门面（@zhizhang/ui/copy）
          │
L0   packages/core (@zhizhang/core)
       └── 零外部依赖纯机制层（skills/、agent/、tool/、schema/、fs/ 含 isPathInside、text/ 含浏览器安全 safety.ts、index-db/、lock/、journal/、model/）
```

---

## 2. PI Agent-Native 核心运行时不变量

### 2.1 4 层字节稳定 KV-Cache 前缀引擎（`session/prefix-engine.ts`）

| 层级 | 位置 | 变更频率 | 核心不变量 |
| --- | --- | --- | --- |
| **Tier 0（全局静态）** | `system` 首部 + `tools[]` | 永不变更 | `toolSpecs()` 严格按工具名排序；Lead Agent 宪法 + 模式静态规则 + Level-1 轻量 Skill 目录索引 |
| **Tier 1（会话冻结锚点）** | `system` 尾部 | 单会话永不变更 | 首次发消息由 `modeSpec.buildWorkAnchor()` 冻结至 `conversation.frozenAnchor`，中途绝不原地重写 |
| **Tier 2（增量追加）** | `messages[]` 历史流 | 按轮追加 | `skill_load` 正文、子代理回执与按活跃分支追踪的 `<workspace_delta>` 增量块 |
| **Tier 3（易变尾注）** | 最新 `user` 消息尾部 | 每轮变化 | `/skill` 指令、当前章节焦点、划词选区与 `@` 引用列表，永不污染 `system` 前缀 |

- **收尾轮保护**：工具轮达上限或熔断收束时**严禁清空 `tools`**（必须继续传入同一份排序 `ToolSpec[]`，仅在消息尾部指示停止调用工具），默认启用 `cacheRetention: "long"`。

### 2.2 多会话隔离、分支纪元压缩与 Fan-Out（`session/{manager,compact,subagent-runner,tree}.ts`）
- **运行槽隔离**：按 `(target, conversationId)` 隔离执行槽与网关键（`${targetKey}#${conv.id}`），前端流缓冲键控 `${scope}#${conversationId}` 防串台。
- **结构化纪元压缩 + CoW**：先确定性抽取 `loadedSkills`（并集保活）、沙箱产物 ID、提案 ID 与 `session_checkpoint`，按 `fast` 档位合并至分支元数据（`ConversationBranchMeta`），`replaceActiveBranchWithSummary` 保留未共享尾部原节点 ID 且严守 Tool Pair 边界；`session.handoff` 纯只读提炼 `≤ 400` 字胶囊。
- **Shared-Prefix Fan-Out & 并发规则**：多路线起稿使用 `buildSharedPrefixSystem()` 共享逐字节一致的 `system + tools` 前缀，分支 0 在首包到达（TTFT，`onFirstActivity`）即释放兄弟分支并发；主循环与子代理统一启用周期-1/周期-2 工具死循环检测与并发限流器（`ConcurrencyLimiter`）；`executeToolBatch()` 并发 `readonly: true` 工具并严格串行写/暂存工具。

### 2.3 浏览器安全边界与 `zhizhang/5.0` 存储侧车
- **零 `node:*` 浏览器入口**：`@zhizhang/core/text`、`@zhizhang/fanqie/schemas`、`@zhizhang/fanqie/studio` 与 `@zhizhang/workbench/editor` 的传递依赖图由 `[G-browser-safe]` 守卫禁止出现任何 `node:*` 运行时导入；Node 草稿后端物理隔离在 `@zhizhang/workbench/editor/node`。
- **2-Tier 路由与原生 SQLite 存储**：`MODEL_TIERS = ["primary", "fast"]`（`fast` 缺省回落 `primary`）；基于 `node:sqlite` 温连接池（5s 空闲回收）与 CJK 2-gram FTS5 提供可重建章节侧车（`.zhizhang/index.sqlite`）与 SQLite-first Schema v5 会话库（`state.sqlite`，自动无损迁移 v4 `sessions/` JSON）；番茄设定集收敛为单文件原子 `bible/bible.json`（自动迁移并归档旧版 9 文件至 `bible/.legacy-v4/`）；Electron 经 `asarUnpack` 解包 `docx-worker.js` 支持真多线程 `.docx` 导出且失败不再回退阻塞主线程。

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
