# 系统架构与工程基线

> 导航：[项目总览](../README.md) ｜ [使用指南](USER-GUIDE.md) ｜ [写作方法论与创作内核](WRITING.md) ｜ [项目状态](STATUS.md) ｜ [更新日志](../CHANGELOG.md)

本文档定义织章的 **Monorepo 分层依赖边界、统一 PI Agent-Native 运行时、4 层 KV-Cache 前缀引擎、多会话独立运行槽与分支纪元压缩、安全边界矩阵及测试/守卫工程基线**。

---

## 1. Monorepo 分层与依赖边界

全仓采用单向依赖的 npm workspace 分层架构，所有跨包引用必须通过 `package.json` `exports` 门面，严禁深层导入 `packages/*/src/*`：

```text
L3   apps/desktop (@zhizhang/desktop)
       ├── main/       宿主无关组合根（app-runtime）、宿主抽象（platform）、50 条命令实现、IPC/RPC 与后台服务
       ├── server/     Web 预览宿主（127.0.0.1 HTTP RPC + SSE 单调重放环/鉴权撤销/背压 + gzip/ETag + Cookie 鉴权）
       ├── session/    PI Agent 内核（多会话运行槽、4 层前缀引擎、按分支结构化纪元压缩与 Handoff、PI Tree、
       │               Mid-Stream Steer、专家子代理与 Shared-Prefix Fan-Out；仅 pi-{adapter,messages}.ts 导入 pi-ai）
       └── renderer/   纸感极简 3.0 React 渲染层（380px 统一指挥舱、按幕连读、解耦双稿纸对照与按需分包）
          │
L2.5 packages/workbench (@zhizhang/workbench)
       └── 50 条单源命令注册表（COMMAND_SPECS 自动派生类型、校验与策略）、无缝稿纸阅读与源码编辑器、原子草稿暂存
          │
L2   packages/fanqie (@zhizhang/fanqie)            packages/toutiao (@zhizhang/toutiao)
       ├── 9 Skill + 3 风格包 + 10 原子工具         └── 4 Skill + 7 原子工具 + 纯 TS 内存规则引擎与台账
       ├── @zhizhang/fanqie/schemas（零 node:*）
       ├── @zhizhang/fanqie/studio（零 node:*）
       └── @zhizhang/fanqie/mcp（只读 stdio MCP）
       （两业务模式严格隔离、禁止互相依赖；内置技能真源位于各自 skills/ 目录）
          │                                               │
L1   packages/ui (@zhizhang/ui)
       └── 三层 CSS 令牌（palette / semantic / component）、无障碍原语、状态语义与唯一中文文案门面（@zhizhang/ui/copy）
          │
L0   packages/core (@zhizhang/core)
       └── 零外部依赖纯机制层（skills/ 三级加载器、agent/ 共享前缀与缓存遥测、tool/、schema/、fs/、index-db/、
           lock/、journal/、model/；禁止任何 fanqie/toutiao 业务词）
```

---

## 2. PI Agent-Native 核心运行时

### 2.1 4 层字节稳定 KV-Cache 前缀引擎（`session/prefix-engine.ts`）
为在多轮工具调用、按需加载技能与长对话中最大化 Prompt Caching 命中率，上下文严格划分为 4 个稳定度层级：

| 层级 | 位置 | 变更频率 | 核心不变量 |
| --- | --- | --- | --- |
| **Tier 0（全局静态）** | `system` 首部 + `tools[]` | 永不变更 | `toolSpecs()` 严格按工具名排序；Lead Agent 宪法 + 模式静态规则 + Level-1 轻量 Skill 目录索引 |
| **Tier 1（会话冻结锚点）** | `system` 尾部 | 单会话永不变更 | 建会话时由 `modeSpec.buildWorkAnchor()` 冻结作品基础锚点与长期偏好至 `conversation.frozenAnchor`，中途绝不原地重写 |
| **Tier 2（增量追加）** | `messages[]` 历史流 | 按轮追加 | `skill_load` 返回的 Level-2/3 正文、子代理回执，以及磁盘状态变动时按活跃分支追踪的 `<workspace_delta>` 增量块 |
| **Tier 3（易变尾注）** | 最新 `user` 消息尾部 | 每轮变化 | `/skill` 指令、当前章节焦点、划词选区与 `@` 引用列表，永不污染 `system` 前缀 |

- **长驻缓存与收尾轮保护**：默认启用 `cacheRetention: "long"`（1 小时窗口）；工具轮次达上限（`MAX_TOOL_ROUNDS = 24`）进入收尾总结轮时，严禁清空 `tools`（始终传入同一份排序 `ToolSpec[]`，改以尾部文本指令收束）。
- **实时遥测**：`computeCacheTelemetry()` 持续累计 `inputTokens`、`cachedTokens`、`cacheWriteTokens` 与 `hitRate`，通过 `cache_stats` 推送至指挥舱胶囊。

### 2.2 同书多会话独立运行槽与按分支纪元压缩（`session/{manager,compact,compaction-state,tree}.ts`）
- **多运行槽隔离**：`SessionManager` 按 `(target, conversationId)` 独立管理运行槽与网关并发键（`${targetKey}#${conv.id}`），同书多会话并发执行互不阻塞；全链路 `session.*` IPC 显式绑定 `conversationId`，`session.manage` 受只读模式与运行态双重门禁守护；删除当前会话自动维护 `current.json` 指针一致性；候选稿元数据记录 `sourceConversationId` 溯源；渲染层流缓冲以 `${scope}#${conversationId}` 键控并配合异步游标锁防止串台。
- **结构化纪元压缩 + CoW ID 保留**：压缩前零模型确定性抽取 `loadedSkills`（并集保活）、番茄/头条双模沙箱产物 ID、待决提案 ID 与最新 `session_checkpoint`，折叠 `> 1200` 字只读工具载荷后按 `fast` 档位增量合并为 `StructuredCompactionState`（附安全 Markdown 回退）；压缩状态绑定至分支元数据（`ConversationBranchMeta`），`replaceActiveBranchWithSummary` 保留未共享尾部原节点 ID，严守 Tool Pair 切分边界。
- **非破坏性跨会话交接（`session.handoff`）**：只读提炼 `≤ 400` 字交接胶囊并开启带 `handoffFrom` 的新会话，绝不篡改源会话纪元。

### 2.3 专家子代理、Shared-Prefix Fan-Out 与 PI Tree（`session/{subagent-runner,turn-runner}.ts`）
- **5 类专家子代理**：`researcher`（快模型检索）、`reviewer`（主模型红笔审读）、`drafter`（主模型起稿暂存）、`extractor`（快模型设定记账）与 `planner`（主模型规划滚纲），仅授白名单 `allowedTools` 且禁止递归调用 `subagent_run`。
- **Shared-Prefix Fan-Out**：多路线并行起稿时，通过 `buildSharedPrefixSystem()` 拼装逐字节一致的 `system + tools` 共享前缀；分支 0 先行预热缓存，其余分支错峰并发且仅在 `user` 尾部注入差异化路线指令。
- **PI Tree 与 Mid-Stream Steering**：消息以树节点（`nodes` / `activeLeafId` / `branches`）存储，支持任意节点分叉；工具多轮执行期间支持 `session.steer` 注入实时纠偏；`executeToolBatch()` 自动并发 `readonly: true` 工具并严格串行写/暂存工具，超限输出执行边界截断。

### 2.4 单一真源契约、浏览器安全出口与存储侧车
- **50 条单源命令契约**：`@zhizhang/workbench/contract` 以 `COMMAND_SPECS` 统一声明 `fanqie: 30`、`toutiao: 11`、`skills: 5`、`library: 4`，自动派生入参 Schema、只读/写策略与前端刷新域。
- **零 `node:*` 浏览器安全领域出口**：`@zhizhang/fanqie/schemas` 导出单一真源 `BIBLE_OP_TYPES` 与卷/幕/章纲输入 Schema（供 `workbench` 与 `proposal-apply.ts` 复用，杜绝双写白名单）；`@zhizhang/fanqie/studio` 导出 `inspectSeam`、`seamTimeJumpWarning`、`assessHotStateHealth`、`computeWorkLifecyclePulse` 与 `RHYTHM_INTENTS`，支撑渲染层 1ms 本地计算与零新增 `node:*` 外部化告警。
- **2-Tier 模型路由与 SQLite/FTS5 侧车**：`MODEL_TIERS = ["primary", "fast"]`（`fast` 缺省自动回落 `primary`）；`@zhizhang/core/index-db` 基于原生 `node:sqlite` 与 CJK 2-gram FTS5 提供只读隔离的章节检索侧车（`.zhizhang/index.sqlite`）与 Schema v4 会话元数据索引（`state.sqlite`）；Electron 经 `asarUnpack` 解包 `docx-worker.js` 支持真多线程 `.docx` 打包。

---

## 3. 安全边界矩阵

| 防护域 | 实现位置 | 核心安全不变量 |
| --- | --- | --- |
| **工具权限与 MCP 隔离** | `packages/core/src/tool/`<br>`packages/fanqie/src/mcp/server.ts` | 正式真源严禁工具静默改写；暂存工具仅写沙箱目录；高权操作仅由 `propose_mutation` / `tt_propose_mutation`（`readonly: true, hostOnly: true`）生成提案卡；只读 MCP 严格过滤所有写工具与 `hostOnly` 工具 |
| **Web 预览监听与鉴权** | `apps/desktop/src/server/{web-server,auth,http-io,sse}.ts` | 默认绑定 `127.0.0.1`；非回环强校验 `ZHIZHANG_WEB_PASSCODE`；`HttpOnly; SameSite=Strict` 会话 Cookie、登出实时撤销 SSE 通道、最右代理头防伪造、限流缓存上界保护、`Origin` 同源校验、强制 `application/json` 与严格 CSP |
| **SSRF 与路径沙箱** | `apps/desktop/src/network.ts`<br>`packages/core/src/fs/sandbox.ts` | `assertPublicEndpoint` + `createPinnedPublicFetch` 拦截内网/回环/IPv4-mapped IPv6/Teredo/ORCHID/TEST-NET 地址并固定解析 IP；`resolveInsideAsync` 防符号链接与穿越；拦截 Windows 保留设备名；`openExternal` 仅放行 `http:`/`https:` |
| **密钥与 Electron 加固** | `apps/desktop/src/main/services/{config,diagnostics}.ts`<br>`apps/desktop/electron-builder.yml` | `secrets.bin` 强制 `0600` 权限，改端点自动清密；诊断包全自动去敏；Electron Fuses 禁用 `RunAsNode` / `EnableNodeCliInspectArguments` 并启用 `OnlyLoadAppFromAsar`；`[G-pack]` 禁止安装包带入 `out/web` 与 `out/server` |

---

## 4. 纸感极简 3.0 前端架构

- **三层 CSS 令牌与一色一意**（`packages/ui/src/tokens/`）：色值仅写于 `palette.css`（晨纸 `#fbfaf7` / 暗纸 `#171614`），零 `!important`，非令牌 CSS 零十六进制色；墨色 `--zz-accent` 表主操作，赭橙 `--zz-decide` 专用于「待作者裁决」与导航点睛。
- **高频流式隔离与按需分包**：`chatStore` 独立于 `desktopStore`，经 RAF 批处理隔离 60fps 文本/思考/子代理流；`ActContinuousReader`、`DraftCompare`、`OutlineBoard`、`BibleCenter`、`TechniqueWarehouse`、`SkillsPanel`、`ToutiaoLedger` 与 `paper-fonts` CSS 全面懒加载；`.tsx` 零 JSX 中文硬编码（统一 `@zhizhang/ui/copy`）。

---

## 5. 测试架构与静态守卫

测试由 `scripts/run-tests.mjs` 驱动（缓存落于 `.cache/zhizhang-test`，支持 `npm run test:coverage` 输出 TS 源码级 V8 覆盖率）：

| 层级 | 文件组织 | 校验范围 |
| --- | --- | --- |
| **单元测试** | `test/unit/*.test.mjs`（9 份） | `core`（错误/Schema/`core/skills`/`core/agent`）、`index-db`（1000 章 FTS5 + `state.sqlite`）、`fanqie`（格式门禁、呼吸窗口、被动不变量、四层知情、原生样段锁、热态 60 行健康、生命周期脉搏、`@zhizhang/fanqie/{schemas,studio}`、纯 TS 诊断、MCP 隔离与 70 技法库）、`toutiao`（状态机/CSV/纯 TS 规则/证据核验/反刷分）、`workbench-and-editor`（内置全套 `SKILL.md` 与风格包校验、IPC 契约、diff 与快捷键）、`ui-and-tokens`、`network-and-drafts`、`agent-and-pi`（4 层 KV-Cache 稳定、Shared-Prefix Fan-Out、同书多会话隔离、分支纪元压缩/Handoff、PI Tree 与 Steer）、`renderer-state-and-blindspots` |
| **引擎集成测试** | `test/engine/*.test.mjs`（6 份） | `core-storage-and-locks`、`fanqie-engine`、`toutiao-engine`、`assistant-tools`（番茄 10 工具含 `overview` 脉搏与 `work.settings` 提案 + 头条 7 工具 + Agent 持久化闭环）、`desktop-app`（设置/50 条命令全覆盖/2-Tier 路由）、`web-and-security`（Web 鉴权/SSE 撤销与重放/SSRF/备份与更新器） |
| **Web 预览端 E2E** | `test/desktop/web.spec.mjs`（5 项） | 口令门禁、2-Tier 模型连接、番茄建书 + 提案卡入库、SSE `Last-Event-ID` 断线重放、`@axe-core/playwright` 零违规 |
| **Electron 桌面端 E2E** | `test/desktop/ui.spec.mjs`（6 项） | 首启 2-Tier 引导、番茄建书写章看板、Agent `draft_stage` → 对照采纳 + KV-Cache 胶囊、`/` 技能面板 + 停止 + 提案入库、头条流转、`@axe-core/playwright` 零违规 |

- **静态守卫（`npm run check` + `npm run assets -- check`）**：强制 `any = 0`、`! = 0`、`!: = 0`、AST 非 `const` `as ≤ 14`、`mainRawError = 0`、`unusedExports = 0`、`[G-size] ≤ 400` 行零提示、`[G-pack]`、`[G-assets]`、零 JSX 中文、非令牌 CSS 零十六进制色、`docs` + 根目录 `.md` 严格 `≤ 6` 份。
