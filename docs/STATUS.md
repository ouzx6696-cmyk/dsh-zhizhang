# 项目状态（v5.5.0）

> 导航：[项目总览](../README.md) ｜ [使用指南](USER-GUIDE.md) ｜ [写作方法论与创作内核](WRITING.md) ｜ [系统架构与工程基线](ARCHITECTURE.md) ｜ [更新日志](../CHANGELOG.md)

当前包版本：`5.5.0` ｜ 对照提交：`9ca2fc5` ｜ 界面体系：**浮岛工坊 5.0** ｜ 磁盘格式：`zhizhang/5.0`（严格校验，不兼容旧版格式）｜ Node 基线：`>= 22.19.0`（CI 测试 Node `22.19.0` 和 `24`）

---

## V6.0 内部候选验证

基线为 `9ca2fc5` 加本地 V5.5 改动，保留原包版本和磁盘格式。以下 V5.4、V5.5 章节为历史数据。当前状态不满足稳定发布条件。

- **作品保护**　清理保留 Web 工作区，接管和写入互斥，后台暂存与学习捕获租约代次。章节摘要覆盖正文、标题和状态。合章续尾发现目标或旧源变化时停止。采纳撤销校验采纳后的版本。
- **交稿与恢复**　验收记录绑定稿件、来源、规则、立项卡及质检报告。正式交稿校验立项卡，台账、状态和交稿单共用可恢复事务。故障注入覆盖部分中断点。跨进程断电矩阵、完整三方冲突预览及重复决策的跨客户端幂等仍待补齐。
- **AI 与产品**　模型去向按作品路径控制。工具回执分离完整数据和预算内摘要。写作区分首段、首章、前三章与续写，过期摘要会跳过。离线三组固定样本均召回匹配摘要，修改后均排除旧摘要，均未带入后期证据。实际生成质量、采纳率、返工、模型首字延迟及费用尚未验证。
- **复测入口**　`npm run bench:context` 只做离线装包，`npm run bench:chapters` 和 `npm run bench:workflows` 覆盖 100 与 1000 规模。关键回归位于 `test/integration/agent/v6-runtime.test.mjs`、`test/integration/storage/manuscript-safety.test.mjs`、`test/integration/storage/backup-cli.test.mjs` 和 `test/desktop/web.spec.mjs`。
- **发行边界**　Linux 可构建 Web、MCP 及桌面前端和主进程。Windows 签名安装、便携包、双窗口升级回退和六项原生桌面测试未在本次环境执行。

## 1. V5.4 代码库与资产量化基线

以下数据基于 `v5.4.0` 仓库源码实测统计，作为后续重构与演进的对照基线：

| 作用域 | 文件数 | 代码行数 | 说明 |
| --- | --- | --- | --- |
| `packages/core/src` | `55` TS | `4,811` | L0 零外部依赖基础机制层（含三态契约、Big5 安全解码与零 `as` Schema） |
| `packages/agent/src` | `23` TS | `6,324` | L1.5 独立 Agent 会话、三态认知隔离与 KV-Cache 内核 |
| `packages/ui/src` | `23` TS/TSX + `8` CSS | `2,934` + `1,827` | L1 令牌（日夜双主题级联校验）、原语与单源中文文案 |
| `packages/fanqie/src` | `83` TS | `17,163` | L2 番茄长篇写作引擎（双轨 16 码、声线基准卡、单调 L0–L4 与两遍切章） |
| `packages/toutiao/src` | `31` TS | `4,708` | L2 今日头条图文引擎 |
| `apps/desktop/src` | `168` TS/TSX + `17` CSS | `30,249` + `6,518` | L3 桌面端与 Web 宿主（52 条单源命令契约、三态驾驶舱与稿纸编辑内核） |
| **全仓源码汇总** | **`383` TS/TSX + `25` CSS** | **`66,189` + `8,345`** | **全仓单文件 `< 600` 行（TS 最大 `593` 行，CSS 最大 `580` 行）** |

- **业务与技能资产规模**：`52` 条单源命令（`COMMAND_SPECS`，含 `fanqie.work.inspect`）、`5` 类子代理角色（`researcher`/`reviewer`/`drafter`/`extractor`/`planner`）、番茄 `10` 工具 / `9` 三态 Skill / `4` 篇跨题材审改黄金样本 / `3` 风格包 / `6` 冷启动样稿 / `9` 类 `70` 张内置技法卡、头条 `7` 工具 / `4` Skill（`TITLE_MAX = 34`、`PASS_SCORE = 84`）；[manifest.json](../assets/manifest.json) `schemaVersion: 4`（共 `78` 份技能文件：番茄 `45` 份含 `6` 共享参考与 `7` 样本 + 头条 `33` 份）；工程脚本 `scripts/` 共 `19` 份（`18` 份 `.mjs` + `any-baseline.json`）。

---

## 2. 静态守卫与质量基线矩阵

### 2.1 类型与异常静态基线（[any-baseline.json](../scripts/any-baseline.json)）

| 指标 | 当前实测值 | 基线上限 | 约束来源 |
| --- | --- | --- | --- |
| `any` 出现次数 | `0` | `0` | `[G-type]`（PR 禁止放宽） |
| 非空断言（`!`） | `0` | `0` | `[G-type]`（PR 禁止放宽） |
| 明确赋值（`!:`） | `0` | `0`（硬归零） | `[G-type]` |
| 双重断言（`as unknown as`） | `0` | `0`（硬归零） | `[G-type]` |
| 非常量 `as` / 尖括号断言 | `0` | `0`（硬归零） | `[G-type]`（`v5.4.0` 已全面清零并锁定） |
| `packages/` 内裸 `throw new Error` | `0` | `0`（硬禁止） | `[G-error]` |
| `main`/`server`/`session` 裸 `throw new Error` | `0` | `0` | `[G-error]` |

### 2.2 全量 25 项现役守卫清单

由 [guard.mjs](../scripts/guard.mjs)、[guard-ast.mjs](../scripts/guard-ast.mjs) 与 [assets.mjs](../scripts/assets.mjs) 机械执行（已清理历史 `[G-runtime]` / `[G-brand]` / `[G-rules]` / `[G-assets]` 与废弃键 `unusedExports`）：

| 分组 | 现役守卫码 | 核心检查内容 |
| --- | --- | --- |
| **分层与导出（7）** | `[G-exports]` `[G-facade]` `[G-layer]` `[G-core]` `[G-agent]` `[G-app]` `[G-pi]` | 包 `exports` 源存在性与子路径白名单、跨包相对导入隔离、`core` 仅用 `node:`、`agent` 禁模式词与外部包、`ui` 隔离模式/宿主、`session`/`renderer` 禁导 `main/`、`@earendil-works/pi-*` 隔离在 `session/pi-{adapter,messages}.ts` |
| **类型、异常与常量（4）** | `[G-type]` `[G-error]` `[G-copy]` `[G-size]` | AST 级别类型逃逸门禁、裸 `Error` 拦截、头条常量/状态单源防重复、TS/CSS 超过 600 行提示（当前全仓 0 超限） |
| **样式与浏览器安全（7）** | `[G-css]` `[G-css-type]` `[G-css-radius]` `[G-css-motion]` `[G-css-bp]` `[G-css-layer]` `[G-browser-safe]` | 禁 `--ui-`/`--wb-` 与 `!important`、禁令牌外 hex/px 字号/非令牌圆角/动效时长、允许响应式断点白名单、禁 `overrides` 层、6 个浏览器入口（含 `shared/events.ts`）传递依赖图禁 `node:*` |
| **打包、版本与文档（4）** | `[G-pack]` `[G-version]` `[G-docs]` `[G-links]` | 桌面包禁打入 `out/web` 与 `out/server`、全仓 7 个 `package.json` + `APP_VERSION` 版本一致、核心文档严格 `<= 6` 份、文档与 `SKILL.md` 本地链接零失效 |
| **技能资产（3）** | `[G-assets-dedupe]` `[G-assets-orphan]` `[G-assets-trigger]` | 技能哈希一致性、零重复参考、零孤儿文件、显式 `references` 按需加载触发与正态规则声明 |

---

## 3. 本地验证矩阵与远端 CI / Release 流水线

### 3.1 本地验证命令矩阵

统一收尾使用 `npm run verify`。静态检查、技能校验、自动化测试、Web/MCP 与桌面构建、构建不变量和浏览器回归各运行一次。结果写入 `.cache/maintain/report.json`。Windows 原生验收使用 `npm run maintain -- doctor --build --e2e`，另含 Electron 测试。两种入口按环境任选一种，下面的单项命令供定位失败时使用。

| 检查项 | 命令 | 覆盖与通过标准 |
| --- | --- | --- |
| 静态门禁 | `npm run check` | `tsc -b` + `eslint --max-warnings=0 .` + `prettier --check .` + `guard.mjs`（零错误零警告） |
| 技能资产清单 | `npm run assets -- check` | `schemaVersion: 4`（78 份文件哈希、Frontmatter、链接、触发与零重复/孤儿） |
| 自动化测试 | `npm test` | `24` 份套件（`unit` 11 + `contract` 2 + `integration` 11，共 `124` 条用例） |
| 增量闭环 | `npm run maintain:changed` | 基于 Git 改动精确执行受影响 lint / prettier / guard / 单测 / invariants |
| 构建与桌面暂存 | `npm run build` / `npm run desktop:build` | 全仓包 + Web/MCP/桌面产物 + 统一内联 `out/worker/docx-worker.js` |
| 维护体检与不变量 | `npm run maintain -- doctor --build` | 全阶段零错误零警告，校验编译产物 CSS `@layer` 层序并输出 `.cache/maintain/report.json` |
| 双端 E2E + 无障碍 | `npm run test:e2e:web` / `npm run test:e2e` | Web `7/7` 已通过，Electron 6 项待验（`@axe-core/playwright` + `assertNoDuplicateTestIds`） |
| 产物与缓存清理 | `npm run clean` | 保留 Web 工作区，清理 `.cache/maintain` / `dist` / `out` / `test-results` / `tsbuildinfo`（默认保留 `release/`，`--release` 全清） |
| 原生发行验证 | `npm run release:verify` | Windows 本地发行前总检（静态门禁 + 资产 + 单测 + 双端 E2E + `invariants` + NSIS/ZIP 打包与 [check-desktop-package.mjs](../scripts/check-desktop-package.mjs)） |

### 3.2 远端 CI / Release 流水线与测试边界

- **远端 CI（[ci.yml](../.github/workflows/ci.yml)）**：`check`（Ubuntu Node 24，含 PR `any-baseline.json` 防放宽校验 + `assets check` + `build` + `maintain invariants` + Web E2E）→ `test`（Ubuntu + Windows Node 22.19.0 / 24）→ `e2e`（Windows Electron）→ `package`（master/tag `desktop:build` + `maintain invariants` + NSIS/ZIP 打包、`check-desktop-package.mjs` 冒烟与 `SHA256SUMS`）。
- **自动发行（[release.yml](../.github/workflows/release.yml)）**：Tag `v*` 或手动触发，复用 `ci.yml` 全量验证后从 [CHANGELOG.md](../CHANGELOG.md) 提取对应版本章节并发布校验后的 Windows 产物。
- **外部边界**：自动化测试全程使用本地确定性桩（[harness.mjs](../test/support/harness.mjs) / [fake-model.mjs](../test/desktop/fake-model.mjs) / [clock.mjs](../test/support/clock.mjs)），不含真实付费模型实测评分基准。

---

## 4. 已盘点工程待办与后续迭代优先级

以下待办均为 `v5.4.0` 基线静态审计确认的真实存量项，供后续开发按优先级认领（当前不影响运行与门禁通过）：

| 优先级 | 类别 | 具体项与代码位置 |
| --- | --- | --- |
| **P2** | Git 仓库分支整理 | 清理已合并本地分支（`chore/doc-skill-audit`、`refactor/v5-architecture`），并按需归档远端 `origin` 上的历史旧分支 |

## 5. V5.5 重构准备与性能基线

远端 `master`、`v5.4.0` 与本次检出均为 `9ca2fc5`，包含 POSIX 设置文件权限修复。相对 `v5.3.0` 共变动 158 个文件，增加 9,563 行、删除 1,088 行。以上第 1 节按发布时统计，本次另增一份基准脚本。先保留 `zhizhang/5.0`、现有命令和事件契约，逐条优化用户操作。

### 5.1 千章列表实测

仓库根目录使用 Node 24 运行以下命令。脚本使用临时作品和正式章节序列化器，结束后关闭索引并清理临时目录。

```sh
node --import ./test/support/register-ts.mjs scripts/bench-chapters.mjs
```

Linux 云机、Node 24.22.3，每章重复文本 2,000 字符，共 1,000 章。以下为两次独立进程结果，单位 ms。只计时 `listChapters`，不含造数、写文件、应用启动与界面渲染。文件系统缓存未清空。

| 场景 | 每进程次数 | 第一轮 | 第二轮 |
| --- | ---: | ---: | ---: |
| 首次列表及建索引 | 1 | 1064.79 | 1175.34 |
| 无修改再次列表，中位数 | 11 | 16.85 | 18.91 |
| 单章等长修改版本号并改变 mtime，中位数 | 11 | 20.76 | 17.94 |
| 只读列表，中位数 | 11 | 93.53 | 81.48 |

只读路径约为热列表的 4.3 至 5.6 倍。单章修改与热列表的时间区间重叠，无法据此判断写入成本。V5.4 千章集成测试（`test/integration/storage/locks-journal-indexdb.test.mjs`）初始数据使用 YAML 头，`packages/fanqie/src/domain/chapter.ts` 仅识别 zhizhang:meta 注释，其他文本按默认元数据读取。V5.5 保留纯文本兼容用例，另用正式格式断言标题、状态、版本与搜索结果。新基准已检查行数、首尾 ID 和首章版本。

### 5.2 按交付顺序拆分

| 顺序 | 路径与现状 | 首次改动及验收建议 |
| --- | --- | --- |
| 1. 章节列表与写作上下文 | `packages/fanqie/src/commands/chapter.ts` 调用 `packages/core/src/index-db/workspace-index.ts`。热读仍分批 stat 全目录，只读分支每次解析全部正文。上下文的 `early-retrieval.ts` 已支持 existingRows。 | 在建书后打开、准备上下文、检查作品、MCP 列表分别统计扫描次数。先复用同一次只读操作内的章节行，写入后作废。独立只读调用再评估只读索引查询，索引缺失或异常时保留扫描。目标为无变更只读中位数下降 30%，验证无新增侧车、外部增删改、等长更新、FTS 与损坏恢复。 |
| 2. 长会话保存 | `packages/agent/src/turn-runner.ts` 在多个阶段保存。`history.ts` 的 toRecord 会遍历消息、清理节点并序列化会话，再交给 core 的 state-index。 | 用固定模型桩回放 100/1,000 节点及多工具回合，记录每轮保存次数、字节与耗时。先消除可证明相同的重复快照，保留中断恢复点。对照重启、分叉、压缩、三态切换和前缀字节稳定性。 |
| 3. 头条文章列表 | `packages/toutiao/src/commands/article.ts` 的 listArticleRowsCommand 对全部目录同时发起读取，各文章再读元数据、卡片与质检结果。 | 用 100/1,000 篇比较当前实现与 8、16、32 路并发，记录峰值在途读取、内存和 p95。输出行、状态排序、时间排序及缺失文件处理须一致。 |
| 4. Web 与桌面交互 | `apps/desktop/src/renderer/state/events.ts` 已按帧合并流式更新，AgentPanel 另有滚动调度。Web 构建入口 gzip 86.21 kB，Markdown 分块 53.38 kB。 | 先采集长会话滚动、切换作品、SSE 重放时的 React 提交次数与长任务，再决定是否缩小订阅范围。复用 packages/ui 的令牌与原语，验证主题、焦点、后台会话隔离及断线重放。分块大小不能直接推算首屏延迟。 |
| 5. 资产与发行 | 技能清单由 assets 脚本校验，桌面、Web 和 MCP 共享领域层。 | 保持技能引用、只读 MCP、导出预检、备份与日志恢复行为。交付前在 Windows 跑 Electron E2E、安装包冒烟及校验和，保持版本与发行说明一致。 |

除千章列表外，其余性能判断待测。建议每项独立提交，先对同一机器、同一输入交替运行旧版和候选版至少 5 轮，再比较各轮中位数。出现内容不一致、只读写盘或恢复失败立即回退对应改动。未经验证不引入跨请求缓存或磁盘格式迁移。

### 5.3 V5.4 验证范围

Linux 下 `npm run check`、`npm run assets -- check`、`npm test`（92 项）、`npm run test:e2e:web`（含 Web/MCP 构建，5 项）、`npm run desktop:build` 和 `npm run maintain -- invariants` 均通过。Web 使用系统 Chromium 156 与本地模型桩。桌面仅验证构建，未执行 Windows 发行流程或真实模型评测。

## 6. V5.5 实施结果

### 千章列表

同一台 Linux 云机交替运行 V5.4 与 V5.5 各 5 个独立进程，沿用 5.1 的造数方式。每个进程首次建索引 1 次，其余操作各取 11 次中位数。表中报告 5 个进程结果的中位数，单位 ms。用 `npm run bench:chapters` 复测。

| 操作 | V5.4 | V5.5 |
| --- | ---: | ---: |
| 首次列表及建索引 | 1200.50 | 1125.19 |
| 普通热读 | 12.34 | 12.37 |
| 单章等长版本更新后列表 | 12.90 | 13.94 |
| 只读列表 | 58.97 | 8.59 |

重复只读耗时下降约 85%。首次只读仍需解析正文。普通热读基本持平，改一章后列表增加约 1 ms。两组单章测量范围相交，暂不能断言差异稳定。无修改时只查一次有序元数据，有修改时在事务后再次读取以包含并发写入。

只读缓存按解析函数、文件路径隔离，每个解析函数最多保留 4,096 行元数据，不保存正文。每次枚举目录并核对设备号、文件编号、大小、修改和状态变化时间。文件系统若未反映上述属性的变化，重复读取可能沿用旧值。只读缓存不用于可写模式的 SQLite 故障回退。番茄上下文在同一轮列表同步后跳过远期检索的重复同步，独立搜索仍先同步。

### 长会话、文章与交互

`npm run bench:workflows` 生成 100 和 1,000 节点会话及同等数量文章，每项预热 1 次，再取 11 次中位数。单轮同机千节点对比中，更新标题保存由 7.79 ms 降至 5.02 ms，重复保存由 5.08 ms 降至 3.57 ms。仍执行完整 JSON 序列化，数据库仅在负载或任一索引字段改变时更新。回归测试用 SQLite 触发器检查实际更新次数。

千篇文章列表由 111.40 ms 增至 125.11 ms。此样本仅含元数据，缺少卡片与质检文件。限制同时处理的文章数为 16，单篇内部仍可并行读取两个文件。该改动控制并发规模，尚未证实吞吐提升。上述单轮数据只供定位，不能作为发布性能承诺。

消息列表复用章节 ID 和数字后缀索引，保留同号首项、序位和标题回退。尚未采集真实长会话的浏览器帧耗时和内存峰值。后续应在 Windows 及真实作品副本上复测，再决定是否调节并发上限。
