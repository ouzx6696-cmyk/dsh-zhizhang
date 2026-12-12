# 写作方法论与创作内核

> 导航：[项目总览](../README.md) ｜ [使用指南](USER-GUIDE.md) ｜ [系统架构与工程基线](ARCHITECTURE.md) ｜ [项目状态](STATUS.md) ｜ [更新日志](../CHANGELOG.md)

本文档定义织章的**创作第一性原则、标准 `SKILL.md` 三级渐进披露体系、番茄长篇与今日头条原子工具/工艺协议、单源质量规则表以及内置技能资产维护规范**。

---

## 1. 顶层创作哲学与四大第一性原则

1. **读者体验密度优先（人在现场，不看仪表盘写小说）**
   - 遵循严格**裁决序**：**不可逆底线 > 已采用叙事事实 > 本书立项硬核与 `L0` 创作基因 > 默认赛道策略**；章长服从戏剧呼吸而非死板字数盒，设定是底色而非每章打卡清单。
2. **三态正交认知隔离与跨态回跳（`构盘` / `写手` / `审改`）**
   - 每次只加载当前阶段规则手册，严禁写手态混载审改清单或案例导致合规反噬；写手可自补生活细节，涉因果、能力边界或既成事实缺口须停笔回构盘态改设定并重装上下文，再回写手态继续；仅当轨 1 卫生红线亮红时切审改态执行**每章一轮微创**（误报说明止损，轨 2 生命力指标仅入幕末漂移复盘）。
3. **AI 起草与暂存，作者裁决落盘**
   - Lead Agent 与专家子代理负责检索、规划、单轨/多路线起稿、双轨机械质检、事实核验、红笔审读与提案生成；**正文采纳、逐段合并、定稿、提案卡确认入库、规划晋升与头条交稿始终由作者显式确认**。
4. **单轨轻快为主，关键节点扇出多路线与反套路活人语感**
   - 日常章节与文章默认单轨高效推进，仅在黄金三章、大高潮、重大转折或头条双切角触发 **Shared-Prefix Fan-Out**；根治「脱离现场报告腔 / 精装镜头水肿腔 / 合规反噬应试腔」，严禁切逗号伪造短段、批量替感叹号或堆叠口语词凑分，头条内置 `evaluateAntiGaming` 监测刷分异常。

---

## 2. 标准 `SKILL.md` 三级渐进披露体系

系统采用行业标准的三级按需披露（Progressive Disclosure），兼顾方法深度与 KV-Cache 字节稳定：

1. **Level 1（常驻轻量索引 · Tier 0）**：启动时按用户目录（`~/.zhizhang/skills/`，优先级 3）→ 随书技能（`.zhizhang/skills/`，优先级 2）→ 外部挂载目录（`extraDirs`，优先级 1）→ 内置（`packages/<mode>/skills/`，优先级 0）四层发现与能力槽覆盖解析，遵循单技能启停开关，生成严格按 `id` 字典序排列的目录（每条约 30 tokens），常驻系统提示词永不扰动缓存。
2. **Level 2（宿主预加载与按需操作手册 · Tier 2 / Tier 3）**：触发 `/command` 时由宿主直接预加载激活技能正文注入当前用户轮尾注（`<injected_skill>`），并在纪元压缩时以限额形式保留核心技能指引；子代理未显式传 `skillIds` 时按 `defaultSubagent` 自动挂载默认技能；自主判断需要扩展技能时经 `skill_load({ skillId })` 按需追加；外部通用技能经 `compat.ts` 兼容层映射 `SkillRoots.nativeToolNames`。
3. **Level 3（按需参考切片 · Tier 2）**：细分参考文档支持 `references/*.md` 及技能根目录任意相对 `.md`（兼容正文 Markdown 链接），内置核心 `SKILL.md` 均声明显式参考加载触发时机与正态工艺规则（受 `[G-assets-trigger]` 门禁保护），按需经 `skill_load({ skillId, reference, sections })` 精准加载。

### 内置技能与风格包清单

- **番茄长篇 9 套三态隔离内置 Skill**（`packages/fanqie/skills/`，每份均声明 `phase: plan | write | edit`）：
  - **写手态（`write`）**：
    - `/write` (`write-chapter`)：加载纯正向高电压写作内核（`references/craft.md` 四引擎与四条叙事真实律），支持单轨起稿、半章锁定续写、黄金三章多路线扇出与风格包叠加；附 **6 份流派冷启动样稿** `references/samples-{urban,system,fast,steady,slow,firstperson}.md`（硬约束仅 `voiceSamplesCount < 2` 时校准语感，严禁写手态混读审改手册与案例）
  - **审改态（`edit`）**：
    - `/review` (`review-chapter`)：融合双轨 16 码诊断（`references/edit.md`）、三源出戏诊所与按幕验收四问执行红笔审读
    - `/revise` (`revise-chapter`)：按 **16 码微创手术表** 与 **每章一轮轨 1 止损上限** 精准去 AI 腔、Ⅰ–Ⅳ 级手术面控创面与 Retcon 四步清查；附 **4 篇跨题材黄金呼吸样本**（`references/examples-{suspense-game,wild-comedy,epic-spark,history-intrigue}.md`，仅审改态按需抽读 1 篇对照）
  - **构盘态（`plan`，共享 `_shared/serial-engineering.md` 长篇工程手册与 `2026-12` 平台基线）**：
    - `/plan-book` (`plan-book`)：概念立项、情绪商品契约、作品简介（`plan/premise.md`）、活设定悖论三问与卷幕承重墙规划
    - `/plan-outline` (`plan-outline`)：选定卷/幕滚动生成带 `rhythmIntent` 呼吸意图、多方私心矩阵与长线伏笔三拍的轻量细纲
    - `/ledger` (`extract-ledger`)：按已定稿事实结算实体、四层知情边界、伏笔核销（部分兑现只记部分）、单一动态热态账（60 行三向沉降）与幕/卷阶段记忆（`rollups`）
    - `/health` (`book-health`)：跨章双轨质检、接缝同质（连 3 章时间跳转开篇与章尾模板套句）、声线漂移趋势、面板数值单调性、溢出引用审计与平台验证前全检
    - `/dissect` (`dissect-source`)：分层抽样、四层机制拆解、原文逐字核验与防抄袭技法卡沉淀
    - `/takeover` (`takeover-book`)：旧书与生肉 TXT 接管闭环（两遍序号连续切分 + `onDuplicate: suffix` 已发保护 + 满 20 章旧书 `L0` 样段二阶词豁免 + 反推四卡与热态配平）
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
- **单调 5 层 L0–L4 上下文装配（`context_build`）**：严格按前缀稳定性排序编译 **L0 创作基因**（立项硬核/铁律/世界刻度/原生样段/近 10 章声线漂移对照卡 + `L0` 自检与 `published >= 20` 旧书豁免）→ **L1 幕态总账**（幕合同/热态/不可逆台账）→ **L2 本幕正文**（支持 `budgetTokens` / `maxActHan` 从幕首逐章渐进降级为正文末段摘录 `extractMeaningfulTail`，永不以旧纲覆盖既成事实，支持 `noProse`）→ **L3 本场召唤**（实体/规则/四层知情边界/伏笔，修复单字子串误配并输出 `overdueForeshadowing` 逾期提醒）→ **L4 本章轻纲**（附悬空引用 Lint）。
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
| 番茄平台创作基线 | [platform.md](../packages/fanqie/skills/_shared/platform.md) |

---

## 6. 内置技能资产维护与扩展规范

- **唯一真源目录**：`packages/fanqie/skills/`（9 套 Skill + `references/` + `_shared/` 共享参考 + 3 套 `styles/`）与 `packages/toutiao/skills/`（4 套 Skill + `references/`），由 [assets.mjs](../scripts/assets.mjs) 校验哈希、`[G-assets-dedupe]`（禁重复）、`[G-assets-orphan]`（禁孤儿参考）与 `[G-assets-trigger]`（显式参考加载触发与正态规则）；`DEFAULT_TARGET_WORDS`（番茄）与 `TITLE_MAX`/`PASS_SCORE`（头条）均从单源导出插值。
- **修改或新增内置技能清单**：
  1. 确保 `SKILL.md` 的 YAML Frontmatter 完整、`references/*.md` 全部由 `SKILL.md` 引用且写明按需加载触发时机（满足 `[G-assets-trigger]`），避免硬编码单源常量；
  2. 运行 `npm run assets -- manifest` 刷新 [assets/manifest.json](../assets/manifest.json) 与 SHA-256 哈希；
  3. 运行 `npm run assets -- check` 与 `npm test` 验证资产清单、Markdown 本地链接（`[G-links]`）以及 `SKILL.md` 工具/范围契约防漂移测试全部通过。
