# 织章（Zhizhang）

> 基于 PI 内核的本地优先中文长篇小说与资讯图文写作工作室 · **v5.2.0** · **浮岛工坊 5.0** 界面体系 · 磁盘格式：`zhizhang/5.0`（自动无损兼容 `zhizhang/4.0`）

织章以 **Lead Agent + 标准渐进式 `SKILL.md` + 5 类专家子代理 + 正交原子工具集** 为统一创作内核，围绕 **4 层字节稳定 KV-Cache 前缀引擎**、**同书多会话并发运行槽** 与 **以「幕」为单元的长篇呼吸节奏** 构建低摩擦本地协作工作台；同时严守 **「AI 起草与暂存，作者裁决落盘」** 原则——所有沙箱候选稿采纳、逐段合并、规划晋升、定稿、合章与 13 类结构化提案卡写入均由作者显式确认。

---

## 核心模块

| 模块 | 工作区包 | 职责定位 |
| --- | --- | --- |
| **基础机制与协议层** | `@zhizhang/core` | 零外部依赖机制层：`ModeAgentSpec` 与技能四层发现/能力槽解析（`user > workspace > external > builtin`）、5 类专家子代理契约、`CacheTelemetry` 缓存遥测、SQLite/FTS5 侧车与温连接池、路径沙箱与安全文本解码 |
| **独立 Agent 运行时** | `@zhizhang/agent` | 零第三方依赖统一会话内核：`SessionManager`、统一 `runAgentLoop`（主对话与子代理共用）、4 层字节稳定 KV-Cache 前缀引擎、结构化纪元压缩 + `<reinjected_skills>`、`stopReason: "length"` 输出截断与上下文溢出严格分流 |
| **番茄长篇写作工作室** | `@zhizhang/fanqie` | 9 套内置长篇 Skill + 3 套垂直风格包 + 6 份冷启动样稿 + 70 张只读技法库；注入 `fanqieModule`（`ModeAgentSpec`）、10 个正交原子工具、自然呼吸窗口、四层知情边界、60 行热态新陈代谢、事务安全合章与只读 MCP |
| **今日头条图文引擎** | `@zhizhang/toutiao` | 4 套内置图文 Skill + 7 个正交原子工具；注入 `toutiaoModule`（`ModeAgentSpec`）、纯 TypeScript 内存规则质检、原文逐字证据核验、反刷分监测、验收修订锁、`交稿单.md` 与 `ledger.csv` 发稿台账 |
| **浮岛工坊 5.0 工作台** | `@zhizhang/ui`<br>`@zhizhang/workbench`<br>`apps/desktop` | 日间宣纸书案（朱砂印泥）/ 夜间松烟暗房（古金砂）双主题浮岛工作台：统一 Studio 五视图 + 全局「技能与技法库 / 项目工作台」浮层、PI 适配器（`pi-{adapter,messages,helpers}.ts`）、统一独立线程 `out/worker/docx-worker.js` `.docx` 导出；桌面端与同源 Web 预览共享 **51 条**单源命令契约 |

> 各模式内置技能、工具清单与创作协议见 [写作方法论与创作内核](docs/WRITING.md)；界面布局、快捷键与操作流见 [使用指南](docs/USER-GUIDE.md)。

---

## 快速开始

### 环境要求

- **Node.js**：`≥ 22.13.0`（支持原生 `node:sqlite`，CI 使用 Node `24`）
- **轻依赖纯 TypeScript 内核**：`@zhizhang/core`、`@zhizhang/agent`、`@zhizhang/fanqie`、`@zhizhang/toutiao` 零外部运行时依赖；桌面端 `.docx` 导出使用 `docx`，界面与客户端依赖 React / Electron

### 常用命令

```bash
# 安装依赖
npm install

# 启动 Web 本地预览（默认 http://127.0.0.1:3000，支持口令鉴权与 SSE 断线补发）
npm run dev

# 启动 Electron 桌面开发环境
npm run desktop:dev

# 全量静态门禁（tsc -b + eslint --max-warnings=0 + prettier + guard.mjs）
npm run check

# 校验内置 SKILL.md 资产清单、哈希与引用完整性
npm run assets -- check

# 运行全部自动化测试（单元测试 + 引擎集成测试；可附带覆盖率报告）
npm test
npm run test:coverage

# 基于当前改动运行最小闭环静态检查与回归测试（或启动增量监听）
npm run maintain:changed
npm run maintain:watch

# 全量统合体检与跨层不变量核查（报告写入 .cache/maintain/report.json）
npm run maintain -- doctor --build --e2e
npm run maintain -- invariants
npm run maintain -- logs

# 运行 Web / Electron 双端 Playwright E2E + axe-core 无障碍测试
npm run test:e2e:web
npm run test:e2e

# 构建产物（Web + MCP / Electron 桌面端）与原生发行全量验证
npm run build
npm run desktop:build
npm run release:verify

# 启动番茄长篇只读本地 MCP Server（stdio JSON-RPC 2.0）
npm run mcp -- --work <番茄作品目录>
```

---

## 数据目录与隐私边界

- **应用状态目录**：`~/.zhizhang/`（可用 `ZHIZHANG_STATE_ROOT` 覆盖），保存全局设置、系统密钥库加密的 `secrets.bin`（POSIX 强制 `0600` 权限，Windows 依赖用户目录 ACL 继承）、SQLite-first PI 树状会话库（`state.sqlite` Schema v5，自动无损迁移历史 `sessions/` JSON）、用户自定义技能（`skills/`）与按规则去敏的诊断日志；不随写作文件夹备份或同步。
- **本地写作文件夹（`zhizhang/5.0`）**：
  - `.zhizhang/`：跨进程租约（`lease.json`）、可自动重建的 SQLite/FTS5 检索侧车（`index.sqlite`）、未保存草稿暂存（`drafts/`）与回收站（`trash/`）；写锁目录位于被锁资源同级路径（`.zhizhang-lock-<kind>-<basename>`），原子意图日志位于各作品/文章/拆书库目录的 `.journal/`。
  - `长篇/`：番茄作品目录（`work.json`、`plan/premise.md` 作品简介、`plan/` 卷幕细纲与 `plan/proposals/`、`bible/bible.json` 单文件原子设定集并自动迁移归档旧版 9 文件、`chapters/`、`candidates/`、`history/`、`sources/legacy-import/`）。
  - `头条/`：头条文章目录（`meta.json`、`sources/`、`drafts/`、`qa-report.json`、`交稿单.md`）与发稿台账 `ledger.csv`。
  - `拆书库/`：自定义拆书来源与技法参考卡（内置 70 张精选技法卡随引擎只读提供，不混入用户目录）。
- **内置技能真源**：`packages/fanqie/skills/` 与 `packages/toutiao/skills/`，由 [assets/sources.json](assets/sources.json) 与 [assets/manifest.json](assets/manifest.json) 强校验哈希、零重复与零孤儿参考。

---

## 文档体系

全仓文档严格收敛为 **6 份职责单一的核心文档**（受 [guard.mjs](scripts/guard.mjs) `[G-docs]` 与 `[G-links]` 门禁保护，杜绝信息漂移）：

| 读者 | 文档 | 核心职责 |
| --- | --- | --- |
| 创作者 | [使用指南](docs/USER-GUIDE.md) | 桌面端与 Web 预览部署/口令鉴权、**浮岛工坊 5.0** 界面结构、2-Tier 模型配置、双模式创作流、快捷键与只读 MCP |
| 创作者 / 提示词工程师 | [写作方法论与创作内核](docs/WRITING.md) | 四大创作原则、标准 `SKILL.md` 三级渐进披露、番茄/头条工具与工艺协议、单源质量规则与内置技能资产维护 |
| 开发者 / 架构师 | [系统架构与工程基线](docs/ARCHITECTURE.md) | Monorepo L0–L3 分层、4 层 KV-Cache 与多会话运行时不变量、安全边界矩阵、浮岛工坊 5.0 前端架构与测试/守卫工具链 |
| 维护者 / 发布官 | [项目状态](docs/STATUS.md) | 当前版本发布验证矩阵、静态守卫基线真源指针、远端 CI 流水线与外部测试边界 |
| 全部读者 | [更新日志](CHANGELOG.md) | 按语义版本记录的完整变更历史（同步作为 GitHub Release 自动提取来源） |
