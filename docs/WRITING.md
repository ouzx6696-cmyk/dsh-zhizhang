# 写作方法论与创作内核

> 导航：[项目总览](../README.md) ｜ [使用指南](USER-GUIDE.md) ｜ [系统架构与工程基线](ARCHITECTURE.md) ｜ [项目状态](STATUS.md) ｜ [更新日志](../CHANGELOG.md)

本文档是织章（Zhizhang）V4.0 的**创作哲学、标准 `SKILL.md` 三级渐进披露体系、双模式原子工具与专家子代理协作流，以及单源质量底线**规范。

---

## 1. 顶层创作哲学与四大第一性原则

织章的所有内置 Skill、专家子代理分工、上下文装配、原子工具与规则质检均从以下四条原则推导：

1. **读者体验密度优先（Reader Attention Economy）**
   - 一切结构、节奏与句式只服务于一个目标：让读者顺畅滑向下一屏，并在关键处产生情绪共鸣或信息获得感。规则是体验规律的归纳，不可本末倒置。
2. **AI 起草与暂存，作者裁决落盘**
   - Lead Agent 与专家子代理负责调研检索、纲要筹划、单轨/多路线起稿、机械巡检、事实核验、红笔诊断，以及通过 `propose_mutation` / `tt_propose_mutation` 生成结构化提案卡；**正文采纳、逐段合并、章节定稿、提案卡确认入库、设定铁律修改、全书规划晋升与头条交稿确认始终由作者显式拍板**。
3. **单轨轻快为主，关键节点扇出多路线**
   - 日常章节与文章默认由 Lead Agent 或单路 `drafter` 高效完成；仅在黄金三章、大高潮、重大转折或头条双切角场景触发 **Shared-Prefix Fan-Out**，并行产出 2–3 条差异化路线供作者在双稿纸对照中择优或逐段拼装。
4. **反刷分与真实人味**
   - 坚决清除一阶 AI 腔与二阶结构僵化；禁止通过堆砌口语标记或乱拆小标题凑分，头条精修内置 `evaluateAntiGaming` 监测刷分异常。

---

## 2. 标准 `SKILL.md` 三级渐进披露体系

V4.0 彻底摒弃了旧版静态 `stage-map.json` 拼接方案，全面拥抱行业标准 **Skill 渐进式按需披露（Progressive Disclosure）**，兼顾方法深度与 KV-Cache 前缀稳定：

1. **Level 1（常驻轻量索引 · Tier 0）**：`listSkills()` 在启动时扫描内置 `packages/<mode>/skills/` 与用户目录 `~/.zhizhang/skills/`，生成严格按 `id` 字典序排列的轻量目录（每条仅含 `/command (id)`、一句话描述、推荐子代理与参考文件清单，约 30 tokens），常驻系统提示词 Tier 0，永不破坏缓存前缀。
2. **Level 2（按需加载操作手册 · Tier 2）**：当作者键入 `/write` 等斜杠命令或 Lead Agent 自主判断需要某项技法时，调用通用工具 `skill_load({ skillId })` 将完整 `SKILL.md` 正文以工具回执追加进历史流（Tier 2）。若作品绑定了垂直风格包（`styleOverlay: true`），加载器自动在手册末尾叠加对应风格包的专属文风细则。
3. **Level 3（按需加载参考切片 · Tier 2）**：`SKILL.md` 附带的细分参考文档（如节奏档位对照、反 AI 腔清单、头条 S3 标题母体、垂类语料）存于 `references/*.md`，仅在需要时通过 `skill_load({ skillId, reference, sections })` 精准读取，杜绝无关规则污染上下文。

### 内置技能与风格包总览

- **番茄长篇 8 套内置 Skill**（`packages/fanqie/skills/`）：
  - `/write` (`write-chapter`)：单轨起稿、半章锁定续写与黄金三章多路线扇出（支持风格包叠加）
  - `/review` (`review-chapter`)：按四档节奏（`fast`/`steady`/`slow`/`layered`）融合机械软线索与遗漏透镜执行红笔审读
  - `/revise` (`revise-chapter`)：问题定向修订、专项去一至四阶 AI 腔（`deai`）与轻润色（`polish`）
  - `/plan-book` (`plan-book`)：全书概念立项、创作基石、按体量（`short`/`medium`/`long`）裁剪卷幕结构与前序章纲（暂存 `plan/proposals/`）
  - `/plan-outline` (`plan-outline`)：选定卷/幕滚动生成后续细纲与冲突钩子
  - `/ledger` (`extract-ledger`)：从正文抽提人物/状态/伏笔/知情增量与卷幕阶段摘要（`rollups`），经提案卡写入设定集
  - `/health` (`book-health`)：跨章机械质检、相邻章/跨卷接缝体检与伏笔超期预警
  - `/dissect` (`dissect-source`)：对导入拆书库的长篇样章执行分层抽样、原文逐字引文核验与防抄袭技法卡提炼
- **番茄 3 套内置垂直风格包**（`packages/fanqie/skills/styles/`）：
  - `urban-fast`（都市快爽）、`mystery-noir`（悬疑诡秘）、`ancient-female`（古言大女主）
- **今日头条 4 套内置 Skill**（`packages/toutiao/skills/`）：
  - `/tt-plan` (`tt-plan`)：读取来源与近期台账，产出立项卡、≤ 34 字标题矩阵（≥ 5 条、≥ 3 母体）与轮换结构蓝图
  - `/tt-write` (`tt-write`)：按 `news` / `story` / `micro` 赛道起稿（支持双切角 `drafter` 扇出）
  - `/tt-polish` (`tt-polish`)：基于纯 TS 内存 QA、原文逐字证据核验与反刷分监测执行定向精修
  - `/tt-deliver` (`tt-deliver`)：核验终稿与立项卡，生成状态流转与交稿确认卡

---

## 3. 番茄长篇 Agent 引擎（`@zhizhang/fanqie`）

### 3.1 10 个正交原子工具
| 类别 | 工具名 | 权限与职责 |
| --- | --- | --- |
| **只读观测（6 个，可并发，MCP 可用）** | `work_read` / `chapter_read` / `bible_query` / `work_search` / `context_build` / `quality_gate` | 读作品概览/规划/学习/技法库、章节与候选 Diff、设定集 `asOf`/审计/时间线、FTS5 全书与 70 技法库检索、零模型装配 L0–L6 上下文、零模型机械质检与导出预检 |
| **沙箱暂存（3 个）** | `draft_stage` / `plan_stage` / `patch_propose` | 写入 `candidates/<chapterId>/` 候选稿（附机械质检与谱系）、写入 `plan/proposals/` 规划草案、推送逐字锚定红删绿增行内补丁（`hostOnly`） |
| **统一高权提案（1 个）** | `propose_mutation` | `readonly: true, hostOnly: true`；零直接写盘，统一生成 10 类结构化提案卡（`bible.upsert` / `outline.upsert` / `chapter.create` / `work.settings` / `plan.promote` / `chapter.review` / `chapter.finalize` / `chapter.merge` / `library.bind` / `library.save`） |

### 3.2 L0–L6 动静分层上下文与双层记忆
- `context_build` 延续并强化了动静分层装配能力：将文风契约、`voiceSamples`、全局铁律、当前卷幕目标、`rollups` 阶段摘要与作品级技法卡放在静态前缀；将 FTS5 L5 远期检索、近 10 章摘要、在场实体与 1 跳关联角色（含 `voiceAnchor` 声线锚点）、场景技法卡、知情边界与到期伏笔、前章交接与正文（42% 配额上限）、下章预告与本章细纲按「远 → 近」排布在动态后缀，供 `drafter` 子代理作为共享前缀复用于单轨或多路线并行起稿。
- **内置 9 类 70 张只读技法库**：全部 `70/70` 张卡片具完整症状索引（`symptomIndex`），支持 `work_search({ scope: "techniques" })` 瞬时推荐与作品/章节级绑定；禁止对内置源执行写操作。
- **正文机械质检与安全合章**：`quality_gate` 零成本拦截空稿、HTML 注释、代码围栏、TODO 占位符与裸露 Markdown 粗体，并输出残废标点、隔离对话引号后的全知越界线索与对话/感叹号密度提示；`mergeChapters` 硬拦截已发布章节、无损备份并原子重映射大纲、设定集、技法绑定与候选稿。

---

## 4. 今日头条图文 Agent 引擎（`@zhizhang/toutiao`）

头条引擎 100% 运行在 `packages/toutiao/src/rules/` 纯 TypeScript 内存规则引擎上，由 **7 个正交原子工具**支撑全流程：

- **只读与质检（3 个）**：`tt_read`（状态/立项卡/最新正稿/来源/反馈/QA/Diff，统一忽略 `-alt-` 备选稿）、`tt_search_ledger`（台账历史与同赛道开头/结尾式轮换推荐）、`tt_quality_gate`（纯内存 `bridge.qa({ text })` + 原文逐字证据初检 `verifyClaimsAgainstSources` + 反刷分增量 `evaluateAntiGaming`）。
- **暂存与提案（4 个）**：`tt_plan_stage`（写入并校验 `card.json` 与标题矩阵）、`tt_draft_stage`（版本化写入 `drafts/` 草稿并自动保存 `qa-report.json`）、`tt_patch_propose`（逐字锚定行内补丁）与 `tt_propose_mutation`（零直写提案卡：`source.register` / `article.transition` / `article.deliver`）。

---

## 5. 质量底线与单一真源规则表

以下常量与规则全仓单一真源，由 `scripts/guard.mjs` `[G-rules]` 持续静态校验：

| 规则项 | 真源位置 | 约束口径 |
| --- | --- | --- |
| 头条标题长度上限 | `packages/toutiao/src/rules/constants.ts` (`TITLE_MAX`) | 严格 ≤ 34 字 |
| 头条质检及格线 | `packages/toutiao/src/rules/constants.ts` (`PASS_SCORE`) | ≥ 84 分、零 `fail` 项且零硬闸 |
| 开头/结尾式词表 | `packages/toutiao/src/rules/constants.ts` (`OPENING_STYLES` / `ENDING_STYLES`) | 由 `limits()` 统一下发至规划轮换与核验 |
| 番茄/头条修订约束 | 内置 `review-chapter` / `tt-polish` `SKILL.md` | 严格基于原文定位引文修订，禁全局盲替与凑分刷分 |
| 头条交稿固定末句 | `packages/toutiao/src/domain/status.ts` (`FIXED_DELIVERY_ENDING`) | `——AI 到此止步。是否采用、何时发布由你决定。`（幂等追加） |
| 番茄章节状态流转 | `packages/fanqie/src/domain/status.ts` (`CHAPTER_STATUSES`) | `planned` → `drafting` → `drafted` → `reviewed` → `final` |
| 头条文章/台账状态 | `packages/toutiao/src/domain/status.ts` & `rules/constants.ts` | 文章：`初稿待改` → `待验收` → `已验收` / `验收退回` → `已交稿`；台账另含 `已发` |

---

## 6. 内置技能资产维护规范

- **唯一真源目录**：`packages/fanqie/skills/`（8 套 `SKILL.md` + 细分 `references/*.md` + 3 套 `styles/*.md`）与 `packages/toutiao/skills/`（4 套 `SKILL.md` + `references/*.md`）。旧版 `profiles/`、`skill/` 与 `.py` 文件已彻底清除，由 `[G-assets]` 门禁永久拦截。
- **清单与校验**：`assets/sources.json`（`schemaVersion: 4`）登记技能源版本，`assets/manifest.json` 登记全部文件 SHA-256 校验和。
- **变更必跑命令**：修改任意内置 `SKILL.md`、`references/` 或 `styles/` 文件后，依次执行：
  1. `npm run assets -- manifest`（更新清单与校验和）
  2. `npm run assets -- check`（校验文件哈希、Frontmatter 合法性、正文非空及全部 `references/` 引用完整性）
