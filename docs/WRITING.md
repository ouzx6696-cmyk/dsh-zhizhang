# 写作方法论与创作内核

> 导航：[项目总览](../README.md) ｜ [使用指南](USER-GUIDE.md) ｜ [系统架构与工程基线](ARCHITECTURE.md) ｜ [项目状态](STATUS.md) ｜ [更新日志](../CHANGELOG.md)

本文档定义织章的**创作第一性原则、标准 `SKILL.md` 三级渐进披露体系、番茄长篇与今日头条原子工具/工艺协议、单源质量规则表以及内置技能资产维护规范**。

---

## 1. 顶层创作哲学与四大第一性原则

1. **读者体验密度优先（人在现场，不看仪表盘写小说）**
   - 一切结构、章长与句式服务于让读者自然滑向下一屏；章长服从戏剧呼吸而非死板字数盒，设定是底色而非每章打卡清单。
2. **AI 起草与暂存，作者裁决落盘**
   - Lead Agent 与专家子代理负责检索、规划、单轨/多路线起稿、机械质检、事实核验、红笔审读与提案生成；**正文采纳、逐段合并、定稿、提案卡确认入库、规划晋升与头条交稿始终由作者显式确认**。
3. **单轨轻快为主，关键节点扇出多路线**
   - 日常章节与文章默认单轨高效推进；仅在黄金三章、大高潮、重大转折或头条双切角场景触发 **Shared-Prefix Fan-Out**，并行产出 2–3 条差异化路线供双稿纸对照择优。
4. **反套路、反刷分与活人语感**
   - 根治「脱离现场报告腔 / 精装镜头水肿腔 / 合规反噬应试腔」三源出戏；严禁切逗号伪造短段、批量替感叹号或堆叠口语词凑分，头条内置 `evaluateAntiGaming` 监测刷分异常。

---

## 2. 标准 `SKILL.md` 三级渐进披露体系

系统采用行业标准的三级按需披露（Progressive Disclosure），兼顾方法深度与 KV-Cache 字节稳定：

1. **Level 1（常驻轻量索引 · Tier 0）**：启动时按内置（`packages/<mode>/skills/`）→ 外部挂载目录（`extraDirs`）→ 随书技能（`.zhizhang/skills/`）→ 用户目录（`~/.zhizhang/skills/`）四层顺序发现并遵循单技能启停开关，生成严格按 `id` 字典序排列的目录（每条约 30 tokens），常驻系统提示词永不扰动缓存。
2. **Level 2（按需操作手册 · Tier 2）**：触发 `/command` 或自主判断需要时，经 `skill_load({ skillId })` 将完整 `SKILL.md` 正文追加进对话流；支持 `styleOverlay: true` 自动叠加当前作品绑定的垂直风格包；通过 `compat.ts` 通用兼容层支持 YAML 块标量、无头 Markdown 自动推断及外部技能的织章沙箱原子工具映射桥。
3. **Level 3（按需参考切片 · Tier 2）**：细分参考文档支持 `references/*.md` 及技能根目录任意相对 `.md`（兼容正文 Markdown 链接），仅按需经 `skill_load({ skillId, reference, sections })` 精准加载。

### 内置技能与风格包清单

- **番茄长篇 9 套内置 Skill**（`packages/fanqie/skills/`）：
  - `/write` (`write-chapter`)：单轨起稿、半章锁定续写、黄金三章多路线扇出（支持风格包叠加；附 **6 份流派冷启动样稿** `references/samples-{urban,system,fast,steady,slow,firstperson}.md`，硬约束仅当 `voiceSamplesCount < 2` 时按需校准语感，本书满 2 段原生样段后严禁读取外部范例）
  - `/review` (`review-chapter`)：按四档节奏融合机械软线索、三源出戏诊所与按幕验收四问执行红笔审读
  - `/revise` (`revise-chapter`)：骨相精修、去 AI 腔、**Ⅰ–Ⅳ 级手术面**精准控创面，以及 **Retcon 中途改设四步清查**（`trace` → 锁 `publishedThrough` 红线 → 顺向修补 → `audit_refs` 清零）
  - `/plan-book` (`plan-book`)：概念立项、35 题材读者契约对齐、按体量（`short`/`medium`/`long`）规划卷幕承重墙与前序章纲
  - `/plan-outline` (`plan-outline`)：选定卷/幕滚动生成带 `rhythmIntent` 呼吸意图的轻量细纲与冲突钩子
  - `/ledger` (`extract-ledger`)：抽提实体、四层知情边界、伏笔、单一动态热态账与幕/卷阶段记忆（`rollups`），并执行热态 60 行**三向沉降**
  - `/health` (`book-health`)：跨章机械质检、接缝直连、面板数值单调性、溢出引用审计、2 万/8 万/10 万/15 万字平台验证前全检（`2026-11-29` 基线：分级签约、推荐评估取消保底 3 次/1 次上限）与 30/80/150 章实读优先回检
  - `/dissect` (`dissect-source`)：对长篇样章执行分层抽样、四层机制拆解、原文逐字核验与防抄袭技法卡沉淀
  - `/takeover` (`takeover-book`)：旧书与生肉 TXT 五步接管闭环（只读摸底锁已发边界 → X 光片体量画像 → 抽取 2–4 段原生品味样段 → 末章事实平滑配平热态账 → 诚实排纲转入连写）
- **番茄 3 套内置垂直风格包**（`packages/fanqie/skills/styles/`）：`urban-fast`（都市快爽）、`mystery-noir`（悬疑诡秘）、`ancient-female`（古言大女主）
- **今日头条 4 套内置 Skill**（`packages/toutiao/skills/`）：`/tt-plan`（立项与标题矩阵）、`/tt-write`（`news`/`story`/`micro` 三赛道起稿与双切角）、`/tt-polish`（内存 QA + 逐字证据核验 + 反刷分精修）、`/tt-deliver`（终稿复核与交稿台账同步）

---

## 3. 番茄长篇创作引擎（`@zhizhang/fanqie`）

### 3.1 10 个正交原子工具

| 类别 | 工具名 | 职责与边界 |
| --- | --- | --- |
| **只读观测（6 个，可并发，MCP 可用）** | `work_read` / `chapter_read` / `bible_query` / `work_search` / `context_build` / `quality_gate` | 作品概览（含 `lifecyclePulse`、`hotStateHealth`、`voiceSamplesCount`）、章节与候选 Diff、设定集 `asOf`/审计/全库 `trace`、FTS5 与 70 技法库检索、意图感知上下文装配、纯 TS 机械/接缝/面板/风格对比/溢出引用/按幕门禁 |
| **沙箱暂存（3 个）** | `draft_stage` / `plan_stage` / `patch_propose` | 写入 `candidates/<chapterId>/`（附 `sourceConversationId` 与呼吸窗口门禁）、写入 `plan/proposals/`、推送逐字锚定行内补丁（`hostOnly`） |
| **统一高权提案（1 个）** | `propose_mutation` | `readonly: true, hostOnly: true`；零直接写盘，生成 10 类结构化提案卡（`bible.upsert` / `outline.upsert` / `chapter.create` / `work.settings` / `plan.promote` / `chapter.review` / `chapter.finalize` / `chapter.merge` / `library.bind` / `library.save`） |

### 3.2 核心工艺机制
- **自然呼吸窗口（`rhythmIntent`）**：章纲支持 `short_cliff`（短切悬停，`0.28x–1.6x`）、`steady`（常规推进，`0.45x–2.0x`）、`buildup`（闲笔蓄势，`0.4x–1.9x`）与 `climax`（重场爆发，`0.55x–2.5x`），`gateDraft` 自动适配，避免把短切悬念章或大高潮长章误拦为异常。
- **意图分层上下文（`context_build`）**：支持 `purpose: "draft" | "review" | "revise" | "plan"`。起稿态直注单一动态热态账与本书原生品味样段（满 2 段显式锁止外部范例），隐藏审改负面禁令清单防止合规反噬，并在 L2 实体块首行声明「**被动不变量**」（仅初登场/更换/相关时不写错，常态直呼简称）与 L3「**四层知情边界**」（客观事实 / `readerSeen` 读者已见 / 角色知情等级 / `provableEvidence` 可核验凭仗）。
- **记忆新陈代谢（热态 60 行红线与三向沉降）**：`assessHotStateHealth` 实时估算 `hotState` 行数与滞后章数；超 60 行或滞后 `≥ 3` 章触发三向沉降——已结短期事务清出、不可逆后果沉入 `rollups`、稳定底色沉淀至实体档案。
- **纯 TS 确定性诊断与安全合章**：`inspectSeam` 检验微倒带、非跨多日气象起手与跨多日误用「昨天」（兼顾正式稿、沙箱候选稿与前端按幕连读）；`tracePanels` 拦截并发子状态倒退；`compareStyleProfile` 仅作实读辅助 X 光片；`auditBookRefs` 清查溢出旧章号；`mergeChapters` 硬拦截 `publishedThrough` 已发布区并无损备份重映射全部关联索引。

---

## 4. 今日头条图文引擎（`@zhizhang/toutiao`）

全部规则与评分 100% 运行于 `packages/toutiao/src/rules/` 纯 TypeScript 内存引擎，由 **7 个正交原子工具**驱动：

- **只读与质检（3 个）**：`tt_read`（统一忽略 `-alt-` 备选稿）、`tt_search_ledger`（台账历史与同赛道开头/结尾式轮换推荐）、`tt_quality_gate`（纯内存 `bridge.qa({ text })` + `verifyClaimsAgainstSources` 原文逐字核验 + `evaluateAntiGaming` 反刷分增量）。
- **暂存与提案（4 个）**：`tt_plan_stage`（校验 `card.json` 与标题矩阵）、`tt_draft_stage`（带写锁版本化落盘并保存 `qa-report.json`）、`tt_patch_propose` 与 `tt_propose_mutation`（`source.register` / `article.transition` / `article.deliver`）。

---

## 5. 质量底线与单一真源规则表

以下常量与规则由 `scripts/guard.mjs` `[G-rules]` 持续校验：

| 规则项 | 真源位置 | 约束口径 |
| --- | --- | --- |
| 头条标题长度上限 | `packages/toutiao/src/rules/constants.ts` (`TITLE_MAX`) | 严格 `≤ 34` 字 |
| 头条质检及格线 | `packages/toutiao/src/rules/constants.ts` (`PASS_SCORE`) | `≥ 84` 分、零 `fail` 项且零硬闸 |
| 开头/结尾式词表 | `packages/toutiao/src/rules/constants.ts` | 由 `limits()` 统一下发至规划轮换与核验 |
| 头条交稿固定末句 | `packages/toutiao/src/domain/status.ts` (`FIXED_DELIVERY_ENDING`) | `——AI 到此止步。是否采用、何时发布由你决定。`（幂等追加） |
| 番茄章节状态流转 | `packages/fanqie/src/domain/status.ts` (`CHAPTER_STATUSES`) | `planned` → `drafting` → `drafted` → `reviewed` → `final` |
| 头条文章/台账状态 | `packages/toutiao/src/domain/status.ts` & `rules/constants.ts` | 文章：`初稿待改` → `待验收` → `已验收` / `验收退回` → `已交稿`；台账另含 `已发` |
| 番茄平台规则基线 | `packages/fanqie/skills/{book-health,plan-book}/references/platform.md` | 核对至 `2026-11-29`（已发章节严禁改号/合章、AI 标识合规、推荐评估 3 次/1 次规则） |

---

## 6. 内置技能资产维护规范

- **唯一真源目录**：`packages/fanqie/skills/`（9 套 Skill + `references/` + 3 套 `styles/`）与 `packages/toutiao/skills/`（4 套 Skill + `references/`）；`[G-assets]` 门禁永久拦截旧 `skill/` 目录与 `.py` 文件。
- **清单校验**：修改任意内置 `SKILL.md`、`references/` 或 `styles/` 文件后，依次运行：
  1. `npm run assets -- manifest`（刷新 [assets/manifest.json](../assets/manifest.json) 与 SHA-256 哈希）
  2. `npm run assets -- check`（校验哈希、Frontmatter 合法性、正文非空与全部 `references/` 引用完整性）
