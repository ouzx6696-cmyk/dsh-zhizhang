# 织章（Zhizhang）

> 基于 PI 内核的本地优先中文长篇小说与资讯图文写作工作室 · **v5.5.0** · **浮岛工坊 5.0** 界面体系 · 磁盘格式：`zhizhang/5.0`

**V6.0 内部候选** · 保留 5.5.0 包版本。试写入口在作品首页，作品级模型去向在引擎设置。旧作品请先复制并备份，操作见[使用指南](docs/USER-GUIDE.md)，验证范围见[项目状态](docs/STATUS.md)。

织章以 **Lead Agent + 三态认知隔离（`构盘`/`写手`/`审改`）+ 标准渐进式 `SKILL.md` + 5 类专家子代理 + 正交原子工具集** 为统一创作内核，围绕 **4 层字节稳定 KV-Cache 前缀引擎**、**双轨 16 码确定性诊断**、**单调 L0–L4 上下文装配与近 10 章声线基准卡**、**同书多会话并发运行槽** 与 **以「幕」为单元的长篇呼吸节奏** 构建低摩擦本地协作工作台；同时严守 **「AI 起草与暂存，作者裁决落盘」** 原则——所有沙箱候选稿采纳、逐段合并、规划晋升、定稿、合章与 13 类结构化提案卡写入均由作者显式确认。

---

## 核心模块

| 层级 | 工作区包 | 职责定位 |
| --- | --- | --- |
| L0 | `@zhizhang/core` | 零外部依赖机制层：`ModeAgentSpec`（含三态隔离与修稿信号契约）、4 层技能发现与能力槽解析（`user > workspace > external > builtin`）、5 类专家子代理契约、`CacheTelemetry`、SQLite/FTS5 侧车与温连接池、路径沙箱与安全文本解码（UTF-8 稀疏恢复 + Big5 误解保护） |
| L1 | `@zhizhang/ui` | 浮岛工坊 5.0 三层 CSS 令牌（日夜双主题全表面 WCAG AA 对比度单测门禁）、几何品牌 SVG、无障碍原语与唯一中文文案门面（`@zhizhang/ui/copy`） |
| L1.5 | `@zhizhang/agent` | 零第三方依赖统一会话内核：`SessionManager`、统一 `runAgentLoop`、4 层字节稳定 KV-Cache 前缀引擎、模式无关三态认知隔离与一轮止损守卫（`phase.ts`）、分支纪元压缩 + 写手态清场 `<reinjected_skills>`、PI Tree 分叉与输出截断/上下文溢出严格分流 |
| L2 | `@zhizhang/fanqie` | 番茄长篇写作引擎：9 套三态隔离长篇 Skill + 4 篇跨题材黄金样本 + 3 套垂直风格包 + 6 份冷启动样稿 + 9 类 70 张只读技法库；注入 `fanqieModule`（`ModeAgentSpec`）、10 个正交原子工具、双轨 16 码诊断与 18 项节奏指标、单调 L0–L4 装配、近 10 章声线基准卡、两遍序号连续切章、事务安全合章与只读 MCP |
| L2 | `@zhizhang/toutiao` | 今日头条图文引擎：4 套内置图文 Skill + 7 个正交原子工具；注入 `toutiaoModule`（`ModeAgentSpec`）、纯 TypeScript 内存规则质检、原文逐字证据核验、反刷分监测、验收修订锁、`交稿单.md` 与 `ledger.csv` 发稿台账 |
| L3 | `@zhizhang/desktop` | 日间宣纸书案 / 夜间松烟暗房双主题浮岛工作台（`56px` 图标轨 + `236px` 书架 + Studio 五视图 + 全局 `Hub`/`Library` 浮层）、`52 条`单源命令契约与稿纸编辑内核、PI 适配薄壳与独立线程 `docx-worker` |

> 各模式内置技能、工具清单与创作协议见 [写作方法论与创作内核](docs/WRITING.md)；界面布局、快捷键与操作流见 [使用指南](docs/USER-GUIDE.md)。

---

## 快速开始

### 环境要求

- **Node.js**：`>= 22.19.0`（支持原生 `node:sqlite`，CI 测试 Node `22.19.0` 和 `24`）
- **轻依赖纯 TypeScript 内核**：`@zhizhang/core`、`@zhizhang/agent`、`@zhizhang/fanqie`、`@zhizhang/toutiao` 零外部运行时依赖；桌面端 `.docx` 导出使用 `docx`，界面与客户端依赖 React / Electron

### 常用命令

```bash
# 1. 依赖安装与开发预览
npm install
npm run dev                             # 启动 Web 本地预览（默认 http://127.0.0.1:3000，支持口令鉴权与 SSE 断线补发）
npm run desktop:dev                     # 启动 Electron 桌面开发环境
npm start                               # 直接运行已构建的 Web 预览服务端产物

# 2. 静态门禁、资产校验与维护体检
npm run check                           # 全量静态门禁（tsc -b + eslint --max-warnings=0 + prettier + guard.mjs）
npm run lint                            # 仅运行 ESLint（零告警要求）
npm run assets -- check                 # 校验内置 SKILL.md 资产清单、哈希与引用完整性
npm run maintain:changed                # 基于 Git 改动运行最小闭环静态检查与回归测试
npm run maintain:watch                  # 启动 500ms 防抖增量监听
npm run maintain -- doctor --build --e2e # 全量统合体检（报告写入 .cache/maintain/report.json）
npm run maintain -- invariants          # 校验跨层不变量与编译 CSS @layer 层序
npm run maintain -- logs                # 聚合运行期诊断日志异常事件

# 3. 自动化测试
npm run verify                          # 集中验收，静态检查、测试、双端构建和 Web E2E 各一次
npm run bench:chapters                  # 千章索引与只读列表基准
npm run bench:workflows                 # 长会话保存及文章列表基准
npm test                                # 运行全部 24 份单元、契约与集成测试套件（124 用例）
npm run test:coverage                   # 附带 V8 覆盖率报告
npm run test:e2e:web                    # Web 预览 Playwright E2E + axe-core 无障碍测试
npm run test:e2e                        # Electron 桌面端 Playwright E2E + axe-core 无障碍测试

# 4. 构建、打包与清理
npm run build                           # 构建 Web 预览与 MCP 产物（构建前清理旧 packages/*/dist）
npm run desktop:build                   # 暂存并构建 Electron 桌面端产物
npm run desktop:pack                    # 构建并打包 Windows NSIS 安装包
npm run desktop:portable                # 构建并打包 Windows 便携 ZIP 包
npm run clean                           # 清理本地构建产物、tsbuildinfo 与缓存（始终保留 Web 工作区，默认保留 apps/desktop/release）
npm run clean -- --release              # 连同 apps/desktop/release 与 release-artifacts 一并清理
npm run release:verify                  # Windows 原生发行前总检（门禁 + 资产 + 单测 + 双端 E2E + 打包冒烟）

# 5. 只读本地 MCP
npm run mcp -- --work <番茄作品目录>     # 启动番茄长篇只读 stdio JSON-RPC 2.0 MCP Server
```

---

## 数据目录与隐私边界

- **应用状态目录**：`~/.zhizhang/`（可用 `ZHIZHANG_STATE_ROOT` 覆盖），保存全局设置、系统密钥库加密的 `secrets.bin`（POSIX 强制 `0600` 权限，Windows 依赖用户目录 ACL 继承）、SQLite-first PI 树状会话库（`state.sqlite` Schema v5）、用户自定义技能（`skills/`）与按规则去敏的诊断日志；不随写作文件夹备份或同步。
- **本地写作文件夹（`zhizhang/5.0`）**：
  - `.zhizhang/`：跨进程租约（`lease.json`）、可自动重建的 SQLite/FTS5 检索侧车（`index.sqlite`）、未保存草稿暂存（`drafts/`）与回收站（`trash/`）；写锁目录位于被锁资源同级路径（`.zhizhang-lock-<kind>-<basename>`），原子意图日志位于各作品/文章/拆书库目录的 `.journal/`。
  - `长篇/`：番茄作品目录（`work.json`、`plan/premise.md` 作品简介、`plan/` 卷幕细纲与 `plan/proposals/`、`bible/bible.json` 单文件原子设定集、`chapters/`、`candidates/`、`history/`、`sources/legacy-import/`）。
  - `头条/`：头条文章目录（`meta.json`、`sources/`、`drafts/`、`qa-report.json`、`交稿单.md`）与发稿台账 `ledger.csv`。
  - `拆书库/`：自定义拆书来源与技法参考卡（内置 70 张精选技法卡随引擎只读提供，不混入用户目录）。
- **内置技能真源**：`packages/fanqie/skills/` 与 `packages/toutiao/skills/`，由 [assets/sources.json](assets/sources.json) 与 [assets/manifest.json](assets/manifest.json) 强校验哈希、零重复与零孤儿参考。

---

## 文档体系与阅读路径

全仓文档严格收敛为 **6 份职责单一的核心文档**（受 [guard.mjs](scripts/guard.mjs) `[G-docs]` 与 `[G-links]` 门禁保护，杜绝多处维护与信息漂移）：

| 角色 | 推荐阅读文档 | 核心职责 |
| --- | --- | --- |
| 创作者 / 日常使用者 | [使用指南](docs/USER-GUIDE.md) | 桌面端与 Web 预览部署/环境变量、浮岛工坊 5.0 布局、2-Tier 模型配置、双模式创作流、快捷键与只读 MCP |
| 创作者 / 提示词工程师 | [写作方法论与创作内核](docs/WRITING.md) | 四大创作原则、标准 `SKILL.md` 三级渐进披露、番茄/头条原子工具与工艺协议、单源质量规则与资产维护 |
| 开发者 / 架构师 | [系统架构与工程基线](docs/ARCHITECTURE.md) | Monorepo L0–L3 分层与源码地图、KV-Cache 与多会话运行时不变量、安全边界矩阵、前端规范与**后续开发指引** |
| 维护者 / 发布官 | [项目状态](docs/STATUS.md) | `v5.5.0` **当前状态基线**（代码量/资产快照、25 项守卫与 `as=0` 类型基线、本地/CI 验证矩阵、已盘点待办 Backlog） |
| 全部读者 | [更新日志](CHANGELOG.md) | 按语义版本记录的完整变更历史（同步作为 GitHub Release 自动提取来源） |
