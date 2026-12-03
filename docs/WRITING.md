# 写作方法论与创作内核

> 导航：[项目总览](../README.md) ｜ [使用指南](USER-GUIDE.md) ｜ [系统架构与工程基线](ARCHITECTURE.md) ｜ [项目状态](STATUS.md) ｜ [更新日志](../CHANGELOG.md)

本文档是织章（Zhizhang）的**创作哲学、确定性方法论注入体系、双模式创作引擎与单源质量底线**规范。

---

## 1. 顶层创作哲学与四大第一性原则

织章的所有流水线阶段、提示词切片、对话提案机制、上下文策略与规则质检均从以下四条原则推导：

1. **读者体验密度优先（Reader Attention Economy）**
   - 一切结构、节奏与句式只服务于一个目标：让读者顺畅滑向下一屏，并在关键处产生情绪共鸣或信息获得感。规则是体验规律的归纳，不可本末倒置。
2. **AI 起草，作者裁决**
   - 机器负责资料检索、纲要筹划、多路线起稿、机械巡检、事实核验、红笔诊断，以及通过对话帮作者整理结构化表单提案（设定集/章纲/章节/设置/来源）；**正文采纳、逐处合并、定稿、提案卡确认落盘、设定铁律修改、全书规划晋升与交稿确认始终由作者显式触发**。
3. **轻快单轨为主，关键节点开启差异化多方案**
   - 日常章节与文章默认单轨直出，降低等待延迟与同质化审改消耗；仅在黄金三章、大高潮或关键转折开启差异化 2–3 路（或双切角）并行起稿与盲评比选。
4. **反刷分与真实人味**
   - 坚决清除一阶 AI 腔与二阶结构僵化；禁止通过堆砌口语标记或乱拆小标题凑分数，头条精修内置 `evaluateAntiGaming` 监测刷分异常。

---

## 2. 确定性方法论架构（`stage-map.json`）

织章采用**声明式原文直取**替代不可控的模型二次摘要，确保每次模型输入可审计、零静默截断：

- **声明式切片与四档节奏路由**：`packages/<mode>/profiles/default/` 在 `stage-map.json` 中显式声明每个运行阶段引用的 Markdown 文件、二级标题切片（`sections`）、字符上限（`maxChars`）与路由条件（`when`）。
  - 番茄写章与审读根据全书节奏档 `pace`（`fast` 快爽 / `steady` 稳推 / `slow` 慢燃 / `layered` 叠档，定义于 `packages/fanqie/src/domain/pace.ts`）精准注入对应技巧，避免快慢流派规则互殴。
  - 头条起稿与立项根据赛道变量（`news` / `story` / `micro`）与垂类自动路由对应模板与语料。
- **段落边界安全裁剪与可信哈希**：`methodFor()` 触发上限时严格在段落或换行处安全截断并记录 `omitted[]`，同时将拼接后文本的 SHA-256 哈希写入运行记录；`loadProfile()` 基于文件 `mtimeMs + size` 维护有界 LRU 缓存（上限 32 项）。
- **零外部脚本依赖**：全部方法论内容均为纯创作法则与结构化输出规范，不含历史 Python 脚本或外部 CLI 指令；修改任意 `packages/*/profiles/**/*.md` 文件均会触发完整 CI 门禁与测试。
- **用户自定义覆盖与 `extends` / `append` 继承**：作者可在应用状态目录 `profiles/<mode>/<id>/` 创建覆盖式（`overlay`）或完整方案；支持通过 `profile.json` 的 `extends` 字段多级继承父方案并在 `stage-map.json` 使用 `append` 数组向指定阶段追加规则，保存时由 `validateStageMapJson` 自动校验引文文件与标题切片；后台变更自动失效缓存。
- **内置垂直风格包（番茄长篇）**：内置 `urban-fast`（都市快爽）、`mystery-noir`（悬疑诡秘）与 `ancient-female`（古言大女主）3 套开箱风格包，均声明 `extends: "default"` 并在对应阶段通过 `append` 叠加流派文风规范（`style-pack.md`）。

---

## 3. 番茄长篇引擎（`@zhizhang/fanqie`）

番茄引擎围绕「**技法提炼 → 三阶段规划与滚动章纲 → 机械质检/起稿/续写/审改 → 动静分层上下文 → 双层记忆与接缝巡检**」运转。

### 3.1 拆书提炼与内置 9 类 70 张技法库
- **双路径拆书（`fanqie.dissect`）**：支持按章界识别自动执行开篇/中段/收尾分层抽样，走单步 `quick-dissect` 或深度两步 `analyze → cards`；引文经 `@zhizhang/core/text` 做原文逐字验证，卡片必须包含重造条件、失效边界与**防抄袭红线**。
- **内置精选库（`domain/builtin-techniques*.ts`）**：内置 **9 大分类、共 70 张只读精选技法卡**，覆盖开篇黄金勾、冲突升级、节奏切换、视角控制、去水洗稿等场景，全部 `70/70` 卡片具备完整症状索引（`symptomIndex`），支持关键词检索与只读工具 `fanqie_recommend_techniques`，并禁止对内置源 `builtin-fanqie-techniques` 执行写操作。

### 3.2 全书规划与卷-幕-章三级纲要
- **三阶段规划（`fanqie.book`）**：`concept`（合并立项卡与故事根基，输出题材、`pace`、`scale`、`readerPromise`、`locks` 与 `antagonist`）→ `structure`（挂载开篇基准，按 `scale`: `short`/`medium`/`long` 向下裁剪卷幕边界并生成 `entryCondition`/`exitGoal`）→ `outline`（前序章纲与冲突/钩子/涉及实体/伏笔）。全部提案先落 `plan/proposals/<runId>/`，经作者采纳后才晋升。
- **滚动章纲与统一解析（`fanqie.outline` & `resolveChapterPlan`）**：支持选定幕号增量生成后续章纲，通过 `mergeChapterOutlines` 按章号原子并入 `plan/outline.json`；前端大纲树支持同幕拖拽换序与跨幕移动；写章前统一按「章内手写细纲覆写 > 全书章纲 > 无」解析当前章坐标、幕内进度与下一章衔接预告。

### 3.3 正文机械质检与章节流水线
- **纯函数机械质检（`domain/inspect.ts`）**：`inspectChapterText()` 零模型成本统计纯汉字数、引号对话占比与感叹号千字密度，严格区分两类问题：
  - **硬错误（`hardIssues`）**：空稿、HTML 注释 `<!--`、Markdown 代码围栏、TODO/FIXME/施工占位符、裸露 `**粗体**`，在导出预检（`preflightBookExport`）与发稿闸门拦截。
  - **软线索（`softHints`）**：残废标点（`？。`/`！。`/`——。`）、隔离对话引号后暴露的叙述全知越界提示词、高感叹号密度与纯叙述长段提醒，经 `formatInspectHintsForReview` 传给编辑审读/修稿作语境参考（严禁机械盲替）。
- **章节流水线（`fanqie.chapter`）**：
  1. `prepare`：校验 `work.json` 与前文/衍生来源，识别半章已有正文自动开启 `continueFromExisting` 锁定前缀；
  2. `beats`：若写作任务单已确认 `agreedBeats` 则直接跳过该步骤；
  3. `draft`：普通章单轨 1 稿；关键章（`golden = true`）通过 `runner.fanOut` 按档位生成 2–3 条差异路线（快爽强压 / 悬念暗线 / 奇招破局）；
  4. `gate`：`gateDraft` 检查字数区间、元提示泄漏与 `verifyLockedPrefix` 前缀锁；
  5. `select-routes`：关键章多路线过闸 ≥ 2 稿时进行盲评并输出路线特点与首选建议；
  6. `review` / `revise`：最多 2 轮，融合机械软线索、遗漏审查透镜（`omission` 核对任务单与细纲必达项）、连续性问题与可读性审查，`filterLocatedIssues` 过滤无效引文，防退化保护；
  7. `deliver`：幂等写入候选稿、来源谱系 `derivedFrom` 与 `sourceHash` 交由作者裁决（支持 `workflow.rerunFrom` 从任意阶段附加引导附言重跑）。
- **专项精修（`fanqie.review` / `fanqie.revise`）**：复用 `buildContinuityContextPacket` 注入连续性上下文并按 `pace` 匹配审读方法；`deai`（去 AI 腔）与 `polish`（轻润色）单轮直出候选并显式置 `editorPass: false`、`reviewPerformed: false`。

### 3.4 动静分层上下文包引擎（`prefix` + `suffix`）
| 分区 | 层级 | 装载内容与控制策略 |
| --- | --- | --- |
| **静态缓存前缀**（`system`） | `L6-static-core` | 核心文风契约、个人文风规则、作者文风样段 `voiceSamples` 与全局铁律 |
| **静态缓存前缀**（`system`） | `L6-plan-arc` | 全书主线冲突、当前卷幕目标与历史卷幕 `rollups.json` 阶段摘要 |
| **静态缓存前缀**（`system`） | `L6-macro-cards` | 作品级绑定技法卡（附“参考机制、禁止复制”提示） |
| **动态章节包**（`user`，远 → 近） | `L5-retrieval` | 基于 `.zhizhang/index.sqlite` CJK 2-gram FTS5 索引（兼容自定义非 `ch-NNN` 章 ID）与未回收伏笔关联章按需拉取早期章节正文，按关键词命中窗口精准摘录 |
| **动态章节包**（`user`，远 → 近） | `L4-recent` | 最近 10 章摘要 |
| **动态章节包**（`user`，远 → 近） | `L2-entities` / `L2-craft` | 命中实体与 1 跳 `Entity.related` 关联角色、`[铁律]` 标记、人物声线锚点 `voiceAnchor` 与场景级技法卡 |
| **动态章节包**（`user`，远 → 近） | `L3-constraints` | 角色知情边界（`knows`）与按 L3/L6 预算优先级排序的到期紧迫伏笔 |
| **动态章节包**（`user`，远 → 近） | `L1-continuity` | 自然语言前章交接与前文正文（高预算受 **42% 配额上限** 防止饿死设定约束） |
| **动态章节包**（`user`，远 → 近） | `L0-lookahead` | 下一章细纲衔接预告（限伏笔铺垫，禁抢写） |
| **动态章节包**（最末近因焦点） | `L0-task` | 本章细纲、写作任务单、续写锚点与作者附言 |

### 3.5 双层记忆、对话提案、全书体检与存稿安全
- **双层设定库（`bible/`）**：静态 `locked[]` 铁律、`voiceAnchor` 声线锚点与 `style.json` 不可被模型静默覆盖（冲突触发 `lock:<entityId>`）；动态 `asOf(N)` 自动去重覆盖字段与知情事实并过滤未来章节；`rollups.json` 支持按卷/幕阶段自动提议并沉淀长篇记忆摘要；读盘采用读前+读后双签名核验与深度冻结只读快照缓存，兼顾零拷贝读取与并发安全。
- **对话式零副作用提案（`tools/assistant-proposals.ts`）**：`fanqie_propose_bible` / `fanqie_propose_outline` / `fanqie_propose_chapter` / `fanqie_propose_work_settings`（均标 `readonly: true, hostOnly: true`）仅做 Schema 校验并构造提案卡载荷，严禁静默写盘，由作者在聊天流中一键确认后经单源命令落盘。
- **跨章接缝体检（`fanqie.health`）**：在伏笔到期与状态冲突检测之外，扫描 `1..upToChapter` 正文机械质检指标、相邻章/跨卷接缝（`seamGaps`）与未收口伏笔风险。
- **安全合章与连载工具**：`mergeChapters` 硬拦截已发布章节、备份原稿至 `history/merge-<ts>/` 并原子重映射纲要与设定集；`computeSerialBuffer` 计算连续可发定稿存稿天数；`importLegacyWork` 零模型接管旧书 `.txt`/目录；`learning/diff.ts` 从作者改稿 diff 提炼个人文风。

---

## 4. 今日头条图文引擎（`@zhizhang/toutiao`）

头条引擎 100% 运行在 `packages/toutiao/src/rules/` 纯 TypeScript 规则引擎上，四阶段串联（`toutiao.article`）：

1. **`plan`**：单步生成立项卡、标题矩阵（≥ 5 条、每条 ≤ 34 字、覆盖 ≥ 3 个母体）与结构蓝图，经 `checkCard()`、`validateTitleMatrix()` 与 `pickRotatedStyles()` 同赛道开头/结尾式轮换校验。
2. **`draft`**：按 `news` / `story` / `micro` 与垂类语料动态路由方法（含 `s4-micro.md`、`corpus-story-motifs.md` 等），默认单轨直出（可选双切角并行生成后经 `selectBestDraftCandidate` 择优）。
3. **`facts` + `qa`**：抽取数值、时间、机构与引号声明（`SURNAME` 等复用单源）对照已登记来源原文逐字定位核验（未定位 `supported` 降级为 `unlocated`，来源变更自动失效缓存；来源可通过对话提案工具 `toutiao_propose_source` 一键入库）；随后纯内存执行 `bridge.qa({ text })` 规则评分（不生成 `.tmp/` 临时文件），保留 `items`/`ai_traces`/`t1`/`t2`/`budget` 结构化诊断并统一由 `listDraftFiles`/`readLatestDraftFile` 读取最新正稿（忽略 `-alt-` 备选稿）。
4. **`polish` → `deliver`**：针对未核验声明、硬闸与低分项定向红笔精修（最多 2 轮），配合 `evaluateAntiGaming` 拦截口语/小标题刷分；晋升「已验收」写入 `acceptedRevision` 哈希，再次编辑自动回退「初稿待改」；交稿命令 `toutiao.article.deliver` 带乐观锁按严格事务序先校验立项卡、经写锁串行同步台账 `ledger.csv`（状态词表含 `已发`），再幂等写入固定末句 `交稿单.md` 并锁定正文只读。

---

## 5. 质量底线与单一真源规则表

以下常量与规则全仓单一真源，由 `scripts/guard.mjs` `[G-rules]` 持续静态校验：

| 规则项 | 真源位置 | 约束口径 |
| --- | --- | --- |
| 头条标题长度上限 | `packages/toutiao/src/rules/constants.ts` (`TITLE_MAX`) | 严格 ≤ 34 字 |
| 头条质检及格线 | `packages/toutiao/src/rules/constants.ts` (`PASS_SCORE`) | ≥ 84 分、零 `fail` 项且零硬闸 |
| 开头/结尾式词表 | `packages/toutiao/src/rules/constants.ts` (`OPENING_STYLES` / `ENDING_STYLES`) | 由 `limits()` 统一下发至规划轮换与核验 |
| 编辑打回轮次上限 | `MAX_EDITOR_REJECTIONS = 2` | 番茄审读修订、头条定向精修均 ≤ 2 轮 |
| 头条交稿固定末句 | `packages/toutiao/src/domain/status.ts` (`FIXED_DELIVERY_ENDING`) | `——AI 到此止步。是否采用、何时发布由你决定。`（幂等追加） |
| 番茄章节状态流转 | `packages/fanqie/src/domain/status.ts` (`CHAPTER_STATUSES`) | `planned` → `drafting` → `drafted` → `reviewed` → `final` |
| 头条文章/台账状态 | `packages/toutiao/src/domain/status.ts` & `rules/constants.ts` | 文章：`初稿待改` → `待验收` → `已验收` / `验收退回` → `已交稿`；台账另含 `已发` |

---

## 6. 内置资产与方法论维护规范

- **唯一真源清单**：`packages/fanqie/profiles/default/`（20 个文件，含 18 个可加载文档 + `stage-map.json` 等）、3 套番茄垂直风格包 `packages/fanqie/profiles/{urban-fast,mystery-noir,ancient-female}/`（各 3 个文件，含 `style-pack.md` 与 `extends`/`append` 阶段配置）与 `packages/toutiao/profiles/default/`（31 个文件，含 29 个可加载文档），总计 **5 源 60 份受检资产**。旧版 `skill/` 与 `.py` 文件已彻底清除，由 `[G-assets]` 门禁永久拦截。
- **清单与阶段映射**：`assets/sources.json`（`schemaVersion: 3`）登记上游来源与版本，`assets/manifest.json` 登记全部文件 SHA-256 校验和。
- **变更必跑命令**：修改任意内置方法论文件或 `stage-map.json` 后，依次执行：
  1. `npm run assets -- manifest`（更新清单与桌面暂存哈希）
  2. `npm run assets -- check`（校验文件哈希、来源版本及全部 `stage-map.json` / `extends`+`append` 引用、`sections` 二级标题和 `maxChars` 零截断）
