# 写作方法论与创作内核

> 导航：[项目总览](../README.md) ｜ [使用指南](USER-GUIDE.md) ｜ [系统架构与工程基线](ARCHITECTURE.md) ｜ [项目状态](STATUS.md) ｜ [更新日志](../CHANGELOG.md)

本文档定义织章的**创作第一性原则、标准 `SKILL.md` 三级渐进披露体系、番茄长篇与今日头条原子工具/工艺协议、单源质量规则表以及内置技能资产维护规范**。

---

## 1. 顶层创作哲学与四大第一性原则

1. **先定交付范围**。脑洞、起笔、诊断、接管各有停止处。试写可以直接交文字。整章重写或改动超过三成先留旧版，原件、参考稿和锁稿段保持原样。
2. **沿用本书写法**。作者新决定管后续，过去事实以采用稿为准。卡账按出处与生效章校正，未落稿计划排在最后。混合题材明确主线与辅助作用。
3. **依次构盘、写作与审改**。主笔只带基座、选定写法、必要事实和当章材料。明确疑点才交审改，轨一先读语境，轨二用于幕末比较。误报可保留。
4. **采用后再续**。作者确认提案与正文采纳。候选不入账，连续正稿逐章承接采用版本，授权跨幕先结算。独立助手只在授权后分派。

---

## 2. 标准 `SKILL.md` 三级渐进披露体系

系统采用行业标准的三级按需披露（Progressive Disclosure），兼顾方法深度与 KV-Cache 字节稳定：

1. **Level 1（常驻轻量索引 · Tier 0）**：启动时按用户目录（`~/.zhizhang/skills/`，优先级 3）→ 随书技能（`.zhizhang/skills/`，优先级 2）→ 外部挂载目录（`extraDirs`，优先级 1）→ 内置（`packages/<mode>/skills/`，优先级 0）四层发现与能力槽覆盖解析，遵循单技能启停开关，生成严格按 `id` 字典序排列的目录（每条约 30 tokens），常驻系统提示词永不扰动缓存。
2. **Level 2（宿主预加载与按需操作手册 · Tier 2 / Tier 3）**：触发 `/command` 时由宿主直接预加载激活技能正文注入当前用户轮尾注（`<injected_skill>`），并在纪元压缩时以限额形式保留核心技能指引；子代理未显式传 `skillIds` 时按 `defaultSubagent` 自动挂载默认技能；自主判断需要扩展技能时经 `skill_load({ skillId })` 按需追加；外部通用技能经 `compat.ts` 兼容层映射 `SkillRoots.nativeToolNames`。
3. **Level 3（按需参考切片 · Tier 2）**：细分参考文档支持 `references/*.md` 及技能根目录任意相对 `.md`（兼容正文 Markdown 链接），内置核心 `SKILL.md` 均声明显式参考加载触发时机与正态工艺规则（受 `[G-assets-trigger]` 门禁保护），按需经 `skill_load({ skillId, reference, sections })` 精准加载。

### 内置技能与风格包清单

- **番茄工作台 V6.0.0** 继续使用 9 个技能命令。每次只读当前步骤需要的参考。
  - 构盘用 `/plan-book` 与 `/plan-outline`。按需读取 `plan.md`、`types.md`、`voice.md`、`pace.md`。长期约定存入 `work.json` 的可选 `writing` 对象。故事类型、叙述风格、兑现节奏和作者约定分别使用 `story`、`voice`、`pace`、`agreement`。通过 `work.settings` 提案更新时，省略的维度保持原值，空字符串恢复沿用。统计推导的节奏不作为写作指令。
  - 写作用 `/write` 和 [写作基座](../packages/fanqie/skills/_shared/base.md)。仅首章或起笔加读 [首章起笔](../packages/fanqie/skills/_shared/opening.md)。临时技法从 `scene.md` 选一条放进 `context_build.note`。正式起稿不附下章预览。检查 `warnings.continuity`，多章试读用 `previousChapterId` 和 `previousCandidateId` 选上章候选，沿元数据回溯本幕内同一分支。暂存续稿时将 `context_build` 返回的 `previousSource` 传给 `draft_stage`，校验来源内容哈希并记录版本。连续交接见 `dispatch.md`。
  - 审改用 `/review` 和 `/revise`。按 [审改](../packages/fanqie/skills/_shared/edit.md) 判断可改范围。首章问题另看起笔，必要时选一篇异题材样章借鉴处理方式。追读复盘缺可比数据时只做文本判断。
  - `/dissect` 提取可迁移机制，`/takeover` 复原旧书，`/ledger` 从定稿结算，`/health` 核查接缝、声线、引用和交付范围。平台规则以当期官方说明及作者合同为准。
- **番茄 3 套内置垂直风格包**（`packages/fanqie/skills/styles/`）：`urban-fast`（都市快爽）、`mystery-noir`（悬疑诡秘）、`ancient-female`（古言大女主）
- **今日头条 4 套内置 Skill**（`packages/toutiao/skills/`）：`/tt-plan`（立项与标题矩阵）、`/tt-write`（`news`/`story`/`micro` 三赛道起稿与双切角）、`/tt-polish`（内存 QA + 逐字证据核验 + 反刷分精修）、`/tt-deliver`（终稿复核与交稿台账同步）

---

## 3. 番茄长篇创作引擎（`@zhizhang/fanqie`）

### 3.1 10 个正交原子工具

| 类别 | 工具名 | 职责与边界 |
| --- | --- | --- |
| **只读观测（6 个，可并发，MCP 可用）** | `work_read` / `chapter_read` / `bible_query` / `work_search` / `context_build` / `quality_gate` | 作品概览（含 `lifecyclePulse`、`hotStateHealth`、`voiceSamplesCount`、`voiceBaseline`、`overdueForeshadowingCount`）、章节与候选 Diff、设定集 `asOf`/审计/全库 `trace`、FTS5 与 70 技法库检索、单调 L0–L4 上下文装配、纯 TS 双轨 16 码/接缝同质/声线漂移/面板/溢出引用/按幕门禁 |
| **沙箱暂存（3 个）** | `draft_stage` / `plan_stage` / `patch_propose` | 写入 `candidates/<chapterId>/`（附 `sourceConversationId` 与呼吸窗口门禁）、写入 `plan/proposals/`、推送逐字锚定行内补丁（`hostOnly`） |
| **统一高权提案（1 个）** | `propose_mutation` | `readonly: true, hostOnly: true`；零直接写盘，生成 10 类结构化提案卡（`bible.upsert` / `outline.upsert` / `chapter.create` / `work.settings` / `plan.promote` / `chapter.review` / `chapter.finalize` / `chapter.merge` / `library.bind` / `library.save`） |

### 3.2 核心工艺机制
- **双轨 16 码确定性诊断与 18 项节奏指标**（`packages/fanqie/src/domain/{rules,inspect,voice-baseline}.ts`，零 `node:*` 浏览器安全）：
  - **轨 1 硬卫生红线（8 码，带行号，触发每章一轮微创上限）**：`first_order_cliche`、`ai_tone_density`（20 条 AI 腔句式）、`second_order_density`（23 项加权二阶套话）、`symmetric_cliche`、`dash_dense`、`para_brick_wall`、`ai_collapsed_name`（18 组塌缩名 + 8 条经典典故豁免）、`fourth_wall`（含古籍/律法卷次豁免）。
  - **轨 2 非阻断生命力雷达（8 码，仅入幕末漂移复盘）**：`para_thick`（支持历史/古风/古言/世情与稳推/慢燃宽段白名单）、`colloq_dehydration`、`modal_flat`、`semi_classical_hardening`（现代 `15` / 混合 `40` / 古风 `80` 三档阈值）、`low_dialogue_share`（兼容 `“”`/`「」`/`『』`/`"` 与 `【...】` UI 交互模态）、`dash_overuse`、`cliche_cross_repeat`（10 章窗口复现）、`excl_overuse`。
  - **声线基准卡与接缝同质雷达**：满 10 章且 `>= 3,000` 纯汉字自动输出近 10 章 **声线基准卡（`VoiceBaselineCard`）**（仅作漂移对照，绝不凌驾 `L0` 创作基因）与字数加权漂移趋势；`inspectRangeSeams` 同步监测连 3 章时间跳转开篇与章尾模板套句同质告警。
- **单调 5 层 L0–L4 上下文装配（`context_build`）**：严格按前缀稳定性排序编译 **L0 创作基因**（立项硬核/铁律/世界刻度/原生样段/近 10 章声线漂移对照卡 + `L0` 自检与 `published >= 20` 旧书豁免）→ **L1 幕态总账**（幕合同/热态/最近 15 条章节摘要/已完成阶段记忆）→ **L2 本幕正文**（支持 `budgetTokens` / `maxActHan` 从幕首逐章渐进降级为正文末段摘录 `extractMeaningfulTail`，永不以旧纲覆盖既成事实，支持 `noProse`）→ **L3 本场召唤**（实体/规则/四层知情边界/伏笔，修复单字子串误配并输出 `overdueForeshadowing` 逾期提醒）→ **L4 本章轻纲**（附悬空引用 Lint）。
- **自然呼吸窗口与记忆新陈代谢**：章纲支持 `short_cliff` / `steady` / `buildup` / `climax` 四档自然呼吸窗口；`assessHotStateHealth` 守住热态 60 行红线与三向沉降；`mergeChapters` 硬拦截 `publishedThrough` 已发区并原子重映射关联索引。
- **两遍序号连续性 TXT 切章与导出预检**：`import-parse.ts` 与 `import-numerals.ts` 支持全角/财务/口语中文数字、卷内重编号偏移、序言/番外无损落盘、`onDuplicate: "refuse" | "suffix" | "sequential"`、`prefaceMode`、`stripNotes`、UTF-8 稀疏恢复与 Big5 误解保护；导出支持单次读盘双轨预检、`strictHygiene` 与 `includeExtras`。

---

## 4. 今日头条图文引擎（`@zhizhang/toutiao`）

全部规则与评分 100% 运行于 `packages/toutiao/src/rules/` 纯 TypeScript 内存引擎，由 **7 个正交原子工具**驱动：

- **只读与质检（3 个）**：`tt_read`（统一忽略 `-alt-` 备选稿）、`tt_search_ledger`（台账历史与同赛道开头/结尾式轮换推荐）、`tt_quality_gate`（纯内存 `bridge.qa({ text })` + `verifyClaimsAgainstSources` 原文逐字核验 + `evaluateAntiGaming` 反刷分增量）。
- **暂存与提案（4 个）**：`tt_plan_stage`（校验 `card.json` 与标题矩阵）、`tt_draft_stage`（带写锁版本化落盘并保存 `qa-report.json`）、`tt_patch_propose` 与 `tt_propose_mutation`（`source.register` / `article.transition` / `article.deliver`）。

---

## 5. 质量底线真源指针

规则常量与状态流转由 TypeScript 单源导入与契约测试强制，修改后依次运行 `npm run maintain:changed`（或全量 `npm run check` 与 `npm test`）校验：

| 规则域 | 真源位置 |
| --- | --- |
| 番茄双轨 16 码规则与状态机 | [fanqie/rules.ts](../packages/fanqie/src/domain/rules.ts)、[fanqie/status.ts](../packages/fanqie/src/domain/status.ts) |
| 头条标题上限（`34`）、及格分（`84`）与状态机 | [constants.ts](../packages/toutiao/src/rules/constants.ts)、[toutiao/status.ts](../packages/toutiao/src/domain/status.ts) |
| 番茄作品管理与交付 | [production.md](../packages/fanqie/skills/_shared/production.md) |

---

## 6. 内置技能资产维护与扩展规范

- **唯一真源目录**：`packages/fanqie/skills/`（9 套 Skill + `references/` + `_shared/` 共享参考 + 3 套 `styles/`）与 `packages/toutiao/skills/`（4 套 Skill + `references/`），由 [assets.mjs](../scripts/assets.mjs) 校验哈希、`[G-assets-dedupe]`（禁重复）、`[G-assets-orphan]`（禁孤儿参考）与 `[G-assets-trigger]`（显式参考加载触发与正态规则）；`DEFAULT_TARGET_WORDS`（番茄）与 `TITLE_MAX`/`PASS_SCORE`（头条）均从单源导出插值。
- **修改或新增内置技能清单**：
  1. 确保 `SKILL.md` 的 YAML Frontmatter 完整、`references/*.md` 全部由 `SKILL.md` 引用且写明按需加载触发时机（满足 `[G-assets-trigger]`），避免硬编码单源常量；
  2. 运行 `npm run assets -- manifest` 刷新 [assets/manifest.json](../assets/manifest.json) 与 SHA-256 哈希；
  3. 运行 `npm run assets -- check` 与 `npm test` 验证资产清单、Markdown 本地链接（`[G-links]`）以及 `SKILL.md` 工具/范围契约防漂移测试全部通过。
