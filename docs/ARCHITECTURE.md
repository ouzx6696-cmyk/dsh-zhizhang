# 系统架构与工程基线

> 导航：[项目总览](../README.md) ｜ [使用指南](USER-GUIDE.md) ｜ [写作方法论与创作内核](WRITING.md) ｜ [项目状态](STATUS.md) ｜ [更新日志](../CHANGELOG.md)

本文档定义织章（Zhizhang）V4.0 的 **Monorepo 分层依赖边界、统一 PI Agent-Native 写作内核、4 层 KV-Cache 字节稳定前缀引擎、PI Tree 会话与子代理运行时、安全边界矩阵及测试/CI 发布基线**。

---

## 1. Monorepo 分层与依赖边界

全仓采用单向依赖的 npm workspace 分层架构，所有跨包引用必须通过 `package.json` `exports` 门面，严禁深层导入 `packages/*/src/*`：

```text
L3   apps/desktop (@zhizhang/desktop)
       ├── main/       宿主无关组合根（app-runtime）、宿主抽象（platform）、50 条命令实现、IPC/RPC 与后台服务
       ├── server/     Web 预览宿主（127.0.0.1 HTTP RPC + SSE 单调重放环/鉴权撤销/背压 + gzip/ETag + Cookie 鉴权）
       ├── session/    PI Agent 内核（4 层前缀引擎、PI Tree 会话、Mid-Stream Steer、专家子代理与 Fan-Out；
       │               仅 pi-adapter.ts / pi-messages.ts 导入 @earendil-works/pi-ai）
       └── renderer/   纸感极简 3.0 React 渲染层（统一 Agent 指挥舱 + 解耦画布对照 + 按需懒加载）
          │
L2.5 packages/workbench (@zhizhang/workbench)
       └── 50 条单源命令注册表（COMMAND_SPECS 自动派生类型、校验与策略）、无缝稿纸阅读与源码编辑器、原子草稿暂存
          │
L2   packages/fanqie (@zhizhang/fanqie)     packages/toutiao (@zhizhang/toutiao)
       └── 番茄领域、8 Skill + 3 风格包、      └── 头条领域、4 Skill、7 正交原子工具、
           10 正交原子工具与只读 MCP               纯 TS 内存规则引擎与台账
       （两业务模式严格隔离、禁止互相依赖；内置技能资产真源位于各自 skills/ 目录）
          │                                        │
L1   packages/ui (@zhizhang/ui)
       └── 三层 CSS 令牌（palette / semantic / component）、无障碍原语、状态语义与唯一中文文案门面（@zhizhang/ui/copy）
          │
L0   packages/core (@zhizhang/core)
       └── 零外部依赖纯机制层（skills/ 三级加载器、agent/ 共享前缀与缓存遥测、tool/、schema/、fs/、index-db/、
           lock/、journal/、model/；禁止任何 fanqie/toutiao 业务词）
```

---

## 2. V4.0 PI Agent-Native 核心架构

### 2.1 4 层字节稳定 KV-Cache 前缀引擎（`session/prefix-engine.ts`）
为在多轮工具调用、技能按需切换与长对话中最大化大模型 Prompt Caching（KV-Cache）命中率，系统严格将上下文划分为 4 个稳定度层级：

| 层级 | 位置 | 变更频率 | 核心不变量 |
| --- | --- | --- | --- |
| **Tier 0（全局静态）** | `system` 首部 + `tools[]` | 永不变更 | `toolSpecs()` 按工具名严格字典序排序；Lead Agent 宪法 + 模式静态规则 + Level-1 轻量 Skill 目录索引（每条约 30 tokens） |
| **Tier 1（会话冻结锚点）** | `system` 尾部 | 单会话永不变更 | 首次创建会话时由 `modeSpec.buildWorkAnchor()` 捕获作品基础锚点与作者长期偏好，持久化到 `conversation.frozenAnchor`，会话中途绝不原地重写 |
| **Tier 2（增量追加）** | `messages[]` 历史流 | 按轮追加 | `skill_load` 返回的 Level-2/3 技法正文、专家子代理回执，以及磁盘状态变动时仅在用户消息前注入的 `<workspace_delta>` 增量块 |
| **Tier 3（易变尾注）** | 最新 `user` 消息尾部 | 每轮变化 | `/skill` 指令、当前章节焦点、划词选区与 `@` 引用列表，永不污染 `system` 前缀 |

- **长驻缓存与收尾轮保护**：主会话与子代理默认传递 `cacheRetention: "long"`（1 小时缓存窗口）；工具轮次达上限（`MAX_TOOL_ROUNDS = 24`）进入收尾总结轮时，**严禁清空 `tools`**（始终传入同一份字典序 `ToolSpec[]`，改在尾部追加文本收束指令），避免破坏缓存前缀。
- **实时遥测**：`computeCacheTelemetry()` 持续累计 `inputTokens`、`cachedTokens`、`cacheWriteTokens` 与 `hitRate`（百分比），通过 `cache_stats` 事件实时推送至指挥舱顶部胶囊。

### 2.2 专家子代理与 Shared-Prefix Fan-Out（`session/subagent-runner.ts`）
- **5 类专家子代理**：`researcher`（快模型调研检索）、`reviewer`（主模型红笔审读）、`drafter`（主模型正文起稿与沙箱暂存）、`extractor`（快模型设定集抽取提议）与 `planner`（主模型全书规划与滚纲）。每个子代理仅获授白名单 `allowedTools`，绝不继承 `subagent_run` 防止无限递归。
- **Shared-Prefix Fan-Out**：当 Lead Agent 调用 `subagent_run` 并传入 `branches[]`（如黄金三章多路线起稿或头条双切角）时，运行器通过 `buildSharedPrefixSystem()` 将子代理系统规则、冻结锚点、预加载技能与 `sharedContext` 拼装为**完全字节一致的共享 `system` + `tools` 前缀**；分支 0 率先起跑预热 KV-Cache，其余分支在首轮回包或错峰窗口（默认 1200ms）后并发启动，仅在各自的 `user` 尾部注入差异化路线指令，兼顾多方案创意分叉与高缓存命中率。

### 2.3 PI Tree 会话与 Mid-Stream Steering（`session/{tree,history,turn-runner}.ts`）
- **PI 树状会话（`zhizhang/4.0`）**：`ConversationFile` 以 `nodes: Record<string, AgentMessage>`、`activeLeafId` 与 `branches[]` 组织消息树；`forkAtMessage()` 允许作者从任意历史节点分叉出新剧情路线并保留原分支完整可切换；`compactConversation()` 优先调用 `fast` 档位模型将过长前缀摘要压缩，且仅替换当前活跃路径前缀、不破坏其他分支。
- **执行中实时纠偏（`session.steer`）**：Lead Agent 运行多轮工具调用期间，作者可在输入框直接发送纠偏指令进入 `steeringQueue`，执行器在每批工具调用结束后立即将纠偏内容注入对话流，引导后续轮次即时转向。
- **工具并发批处理与截断**：`executeToolBatch()` 自动并发执行连续 `readonly: true` 工具，其余写/暂存工具严格串行；输出超出 `maxResultChars`（默认 24,000 字符）时执行 Manus 边界截断并附带窄化重试提示。

### 2.4 同核基元、2-Tier 模型路由与 50 条单源契约
- **`@zhizhang/core/skills`**：实现 `SKILL.md` Frontmatter 解析（`parseSkillDocument`）、三级按需加载（`listSkills` / `loadSkill` / `readSkillReference`）、垂直风格包叠加（`styleOverlay`）、用户技能 CRUD/派生与目录完整性校验（`validateSkillDir`）。
- **2-Tier 模型配置与双协作档位**：`MODEL_TIERS = ["primary", "fast"]`，`bindingFor(roles, "fast")` 在未配置轻快模型时自动无感回落至 `primary`；`engine.collaborationMode` 支持 `standard`（标准审慎）与 `flow`（心流流畅）。
- **50 条单源命令契约**：`@zhizhang/workbench/contract` 统一声明 `COMMAND_SPECS`（`fanqie: 30` 含 `fanqie.plan.promote` 与 `fanqie.chapter.review`、`toutiao: 11`、`skills: 5`、`library: 4`），自动派生输入 Schema、只读/写权限策略与前端局部刷新域；旧 `workflow.*`、`profiles.*` 与 5 条冗余导出/列表接口全部清除。
- **SQLite/FTS5 侧车与存储一致性**：`@zhizhang/core/index-db` 基于 Node 原生 `node:sqlite` 与 CJK 2-gram FTS5 提供章节检索侧车（`.zhizhang/index.sqlite`）与会话元数据索引（`state.sqlite`）；`ConfigService` 先原子写盘再提交内存状态；Electron 通过 `asarUnpack` 解包 `docx-worker.js` 支持真多线程 `.docx` 打包；Web 预览维持单调 SSE `id:` + 128 条 `Last-Event-ID` 重放环与 256 KB 背压断连。

---

## 3. 安全边界矩阵

| 防护域 | 实现位置 | 核心安全不变量 |
| --- | --- | --- |
| **工具权限与 MCP 隔离** | `packages/core/src/tool/`<br>`packages/fanqie/src/mcp/server.ts` | 正式真源（`chapters/`、`bible/`、`plan/`、`work.json`、`交稿单.md`）严禁由工具静默改写；暂存工具仅写 `candidates/` / `plan/proposals/` / `drafts/`；高权操作仅由 `propose_mutation` / `tt_propose_mutation`（`readonly: true, hostOnly: true`）生成提案卡；无头 MCP Server 严格过滤所有写工具与 `hostOnly` 工具 |
| **Web 预览监听与鉴权** | `apps/desktop/src/server/{web-server,auth,http-io}.ts` | 默认仅绑定 `127.0.0.1`；非回环地址强校验 `ZHIZHANG_WEB_PASSCODE`；`HttpOnly; SameSite=Strict` 会话 Cookie（禁 URL `?token=`）、登出吊销、爆破限流、`Origin` 同源校验、强制 `application/json` 与严格 CSP |
| **SSRF 与路径沙箱** | `apps/desktop/src/network.ts`<br>`packages/core/src/fs/sandbox.ts` | `assertPublicEndpoint` 拦截私有/回环/Teredo/ORCHID/TEST-NET 地址；`resolveInsideAsync` 防护符号链接与路径穿越；拦截 Windows 保留设备名；`app.openExternal` 仅放行 `http:`/`https:` |
| **密钥与 Electron 加固** | `apps/desktop/src/main/services/{config,diagnostics}.ts`<br>`apps/desktop/electron-builder.yml` | `secrets.bin` 强制 `0600` 权限（Electron `safeStorage` / Web 仅驻内存），改端点自动清密；诊断包全自动去敏；Electron Fuses 禁用 `RunAsNode` 与 `EnableNodeCliInspectArguments`，启用 `OnlyLoadAppFromAsar` |

---

## 4. 纸感极简 3.0 与前端架构

- **三层 CSS 令牌与一色一意**（`packages/ui/src/tokens/`）：色值仅写于 `palette.css`（晨纸 `#fbfaf7` / 暗纸 `#171614`），零 `!important`，零非令牌十六进制色；墨色 `--zz-accent` 表主操作，赭橙 `--zz-decide` 专用于「待作者裁决」与导航点睛。
- **高频流式隔离与按需懒加载**：`chatStore` 独立于 `desktopStore`，经 RAF 批处理隔离 60fps 文本流/思考流/子代理流；`DraftCompare`、`OutlineBoard`、`BibleCenter`、`TechniqueWarehouse`、`SkillsPanel`、`ToutiaoLedger` 与 `paper-fonts` CSS 全面按需分包；`.tsx` 零 JSX 中文硬编码（统一 `@zhizhang/ui/copy`），`≤ 960px` 视口自动切换右栏为抽屉浮层。

---

## 5. 测试架构与静态守卫

测试统一由 `scripts/run-tests.mjs` 驱动（缓存落于 `.cache/zhizhang-test`，支持 `npm run test:coverage` 输出 TS 源码级 V8 覆盖率）：

| 层级 | 文件组织 | 校验范围 |
| --- | --- | --- |
| **单元测试** | `test/unit/*.test.mjs`（9 份） | `core`（错误/Schema/`core/skills` 三级加载与用户 CRUD/`core/agent` 缓存遥测/门禁/重试）、`index-db`（1000 章 FTS5 + PI Tree `state.sqlite` 索引）、`fanqie`（`zhizhang/4.0` 格式门禁/上下文引擎/L5 检索/双层记忆/MCP 隔离/70 技法库）、`toutiao`（状态机/CSV/纯 TS 规则/证据核验/反刷分）、`workbench-and-editor`（内置全部 `SKILL.md` 与 3 风格包校验/V4.0 IPC 契约/diff/快捷键）、`ui-and-tokens`、`network-and-drafts`、`agent-and-pi`（**4 层 KV-Cache 字节稳定、Shared-Prefix Fan-Out、PI Tree 分叉、Mid-Stream Steer**、压缩、溢出恢复与 `propose_mutation`）、`renderer-state-and-blindspots`（用户技能 CRUD、番茄 `plan_stage`+`promote`、`draft_stage`、`quality_gate` 与头条原子工具） |
| **引擎集成测试** | `test/engine/*.test.mjs`（6 份） | `core-storage-and-locks`（原子意图/写锁/V4.0 RPC 安全边界/readonly 索引隔离与 `state-index` 复合主键）、`fanqie-engine`（规划暂存晋升、候选谱系、定稿门禁、安全合章、导出预检、旧书导入）、`toutiao-engine`（规则桥/S3 母体/台账/交稿幂等/`tt_draft_stage` 状态防护）、`assistant-tools`（番茄 10 工具 + 头条 7 工具 + Agent 会话持久化闭环）、`desktop-app`（设置校验/50 条命令全覆盖/`chapter.review` 定稿门禁/V4.0 `AppRuntime` 2-Tier 路由）、`web-and-security`（Web 鉴权/CORS/SSE 注销断流与重放/最右代理头/SSRF IPv4-mapped IPv6/备份与更新器） |
| **Web 预览端 E2E** | `test/desktop/web.spec.mjs`（5 项） | 口令门禁、2-Tier 模型连接、番茄建书写章 + `propose_mutation` 提案卡一键入库、SSE `Last-Event-ID` 断线重放、`@axe-core/playwright` 零违规 |
| **Electron 桌面端 E2E** | `test/desktop/ui.spec.mjs`（6 项） | 首启引导与 2-Tier 模型连接、番茄建书写章看板、**Agent `draft_stage` → 产物卡跳转对照 → 采纳落盘 + KV-Cache 胶囊**、`/` 技能面板 + 停止 + `propose_mutation` 入库、头条建文流转、`@axe-core/playwright` 零违规 |

- **静态守卫（`npm run check` + `npm run assets -- check`）**：强制 `any = 0`、`! = 0`、`!: = 0`、AST 非 `const` `as ≤ 17`（当前 `14`）、`mainRawError = 0`（覆盖 `main`/`server`/`session`/`network`/`exports`）、`unusedExports = 0`、`[G-size] ≤ 400` 行零提示、`[G-pack]` 禁打包 `out/web` 与 `out/server`、零 JSX 中文、非令牌 CSS 零十六进制色、`docs` + 根目录 `.md` 严格 `≤ 6` 份。
