# 写作方法论与创作内核

本文档是织章（Zhizhang）的**顶层创作哲学、双模式写作逻辑与确定性方法论架构**权威基线，统一约束番茄长篇小说（`@zhizhang/fanqie`）与今日头条图文（`@zhizhang/toutiao`）的创作流与质量底线。

---

## 1. 顶层创作哲学与四大第一性原则

织章的所有流水线、提示词、上下文策略与规则质检，均从以下四条第一性原则推导而来，避免规则堆砌互相打架：

1. **读者体验密度优先（Reader Attention Economy）**
   - 无论是手机屏上的网文连载，还是信息流里的头条图文，一切结构、节奏与句式只服务于一个目标：**让读者顺畅滑向下一屏，并在关键处产生情绪共鸣或信息获得感**。
   - 规则是高留存体验的归纳，而不是目的本身；当形式规则与真实可读性冲突时，以具体细节、清晰因果和自然人味为准。
2. **AI 起草，作者裁决**
   - 机器负责资料检索、结构筹划、多路线起稿、连续性核查、事实溯源与红笔诊断；**正文采纳、逐处合并、章节定稿、设定落盘、全书规划晋升与头条交稿确认始终由作者显式拍板**。
   - 只读写作助手只查资料、给判断、起草任务单和发起流水线，严禁直接修改正文或设定集。
3. **轻快单轨为主，关键节点开启差异化多方案**
   - **日常默认单轨直出**：避免无意义的同质化多稿并发与机械反复审改，大幅降低等待延迟与模型消耗。
   - **关键节点开启差异化路线**：番茄关键章（如黄金三章、大高潮、卷末转折）可开启 2–3 条差异化剧情路线并行起稿，由评审给出每条路线的核心特点与推荐首选；头条可选双切角并行起稿，从不同切入视角比选最佳成稿。
4. **反刷分与真实人味**
   - 坚决剔除一阶 AI 腔（“值得注意的是”“综上所述”“空气仿佛凝固”）与二阶结构僵化（均质三段式、排比说教、总结升华）。
   - 严禁靠硬堆口语词或乱拆小标题凑高分：头条精修阶段内置反刷分监测（`evaluateAntiGaming`），发现改稿后口语标记或小标题异常激增时直接向作者发出告警。

---

## 2. 确定性方法论架构（`stage-map.json`）

织章以**确定性原文直取**取代不可控的模型二次摘要，保证每次模型调用都可复现、可审计、可按需定制：

- **声明式阶段映射与节奏路由**：各模式在 `packages/<mode>/profiles/default/` 维护方法论 Markdown 与 `stage-map.json`，精确声明每个活跃阶段引用的文件、二级标题切片（`sections`）、零静默截断字符预算（`maxChars`）及可选路由条件（`when`）。番茄写章与审读支持基于全书或题材自动推导的节奏档（`pace`: `fast` / `steady` / `slow`）按需注入快节奏或慢热方法，避免规则冲突；若触发预算裁剪，统一在段落或换行边界处安全截断，杜绝腰斩表格与示例。
- **无外部工具耦合**：全部内置方法论文档聚焦纯创作原则与执行标准，不包含已淘汰的外部 CLI / Python 脚本调用指令或幽灵工具名。
- **高效缓存与精确审计**：
  - `@zhizhang/core/methods` 的 `loadProfile()` 并行读取方法文件，并基于目录内全部文件的 `mtimeMs` 与 `size` 签名维护有界 LRU 缓存（上限 32 项），热路径零重复磁盘读，文件修改即刻自动失效。
  - `methodFor(profile, stage, vars)` 拼接方法原文、计算 SHA-256 哈希并记录 `omitted[]`，写入运行记录供复现审计。
- **端到端完整性校验**：`scripts/assets.mjs`（`npm run assets -- check`）与单元契约测试同步校验每一个 `stage-map.json` 阶段条目的文件存在性、每一个 `sections` 二级标题（`## `）匹配性以及全活跃阶段零静默截断，彻底消除漏注入。
- **自定义覆盖**：作者可在应用状态目录 `profiles/<mode>/<id>/` 创建自定义方案，覆盖默认方法而不污染内置资产。

---

## 3. 番茄长篇完整写作逻辑（`@zhizhang/fanqie`）

番茄长篇贯通「**拆书提炼 → 全书规划 → 章节起稿 / 续写 / 精修 → 设定集与连续性守护 → 旧书接管与连载存稿**」闭环。

### 3.1 拆书提炼与技法仓库（`fanqie.dissect`）
- **轻拆与深拆双路径**：支持单步直出技法卡（`quick-dissect`）与分层结构拆解（`analyze` → `cards`）两条路径，结合结构抽样与原文引文定位，避免全书盲读。
- **可复用技法卡**：每张技法卡结构化记录核心机制、三步做法、重造条件、失效边界与**防抄袭红线**；技法仓库默认折叠长篇详情以保持清爽浏览，支持实时编辑预览并一键绑定至当前长篇（`fanqie.reference.bind`）。

### 3.2 卷-幕-章三级纲要与按幕滚动生成（`fanqie.book` / `fanqie.outline`）
- **全书规划（`fanqie.book`）**精简为三阶段直推：
  1. `concept`（立项卡 + 故事根基合并，挂载六大题材节奏基准 `genres.md`，结构化输出节奏档 `pace`、读者承诺 `readerPromise`、世界观铁律 `locks` 与主反派 `antagonist`）；
  2. `structure`（卷纲与幕纲，挂载 `platform.md` 开篇与前段要求，结构化记录每卷的 `entryCondition` 入卷门槛、`exitGoal` 出卷目标以及每幕的章号跨度、幕目标、升级与高潮节点）；
  3. `outline`（前序章纲，含核心冲突、章尾钩子、情绪节拍、`involvedEntities` 与 `payoffThreads`）。
- **三级大纲统一解析与按幕滚动规划（`fanqie.outline`）**：
  - 所有规划产出隔离存放在 `plan/proposals/<runId>/`，作者采纳后原子晋升至 `plan/structure.json` 与 `plan/outline.json`。
  - 工作台大纲视图支持「**卷 → 幕 → 章**」折叠树直编、一键从章纲创建正式章节（`fanqie.chapter.createFromOutline`），以及**按幕滚动生成章纲**（`fanqie.outline`），新生成的章纲经 `mergeChapterOutlines` 按章号原子合并，绝不覆盖其余章节已有细纲。
  - 写章前由统一解析器 `resolveChapterPlan` 按「章内手写细纲覆写 > 全书 `plan/outline.json` 章纲 > 无」优先级合并卷/幕/章坐标，自动计算幕内进度并提取下一章衔接预告。

### 3.3 章节写作、半章续写与专项精修（`fanqie.chapter` / `fanqie.review` / `fanqie.revise`）
- **写作任务单与轻快单轨主链（`fanqie.chapter`）**：
  1. `prepare`：校验 `work.json`，读取前章正文（或指定 `previousCandidateId` 衍生分支）、卷结构、绑定技法卡与 `bible/`，解析作品节奏档 `pace` 并组装预算受控的 L0–L6 `ContextPacket`。当本章已有正文时，工作台自动探测并勾选「基于已写前缀续写」（`continueFromExisting`），锁定已有上文并提取末段续写锚点。
  2. `beats`（按需）：若作者已在任务单（或经只读助手 `BriefDrawer` 一键带入）确认 `agreedBeats`，**直接跳过模型分场节拍**直入起稿，避免多一次冗余调用。
  3. `draft`：
     - **普通章**：全档位默认 **1 稿直出**；
     - **关键章（`golden = true`）**：经济/标准档并行 **2 条差异化路线**，精品档并行 **3 条差异化路线**（路线 A「快爽强压」、路线 B「悬念暗线」、路线 C「奇招破局」），每条分支通过 `runner.fanOut` 注入专属方向指令。
  4. `gate`：代码硬闸（`gateDraft`）校验字数区间、占位符与元提示/终止符泄漏；续写模式经 `verifyLockedPrefix` 严格校验已写前缀逐字未篡改。
  5. `select-routes`（仅关键章多路线过闸 ≥ 2 稿时触发）：评审模型一次完成多路线盲评、输出每条路线一句话特点与推荐首选，并将各路线备选稿与摘要一并交付作者比选。
  6. `review` / `revise`（≤ 2 轮）：合并连续性硬伤（`kind: "continuity"`）与读者阅读损失（`kind: "reader"`）统一审读，通过 `filterLocatedIssues` 过滤不可定位引文；若修稿破坏硬闸或锁定前缀，自动回退至上一合规稿。
  7. `deliver`：幂等写入 `candidates/<chapterId>/<runId>.md`、`.meta.json`（含真实 `derivedFrom` 来源状态与 `sourceHash`）与 `.marker.json`，交由作者在中栏决策卡与并排双稿纸裁决。
- **独立审读与专项精修（`fanqie.review` / `fanqie.revise`）**：
  - 独立审读与精修统一复用 `buildContinuityContextPacket` 注入细纲、个人文风规则、前章交接、在场实体、知情边界与未回收伏笔，并按作品 `pace` 动态匹配审读方法，彻底消除脱离设定集盲审与第二轮旧稿混入污染。
  - `fanqie.revise` 覆盖完整审改（`revise`）、专项去 AI 腔（`deai`）与轻润色（`polish`）。`deai` / `polish` 无需预填问题清单即可单轮产出候选稿，并显式标记 `editorPass: false`、`reviewPerformed: false`，防止绕过完整审读误晋升为 `reviewed`。
- **多分支谱系与乐观锁**：
  - `acceptCandidate` 经 `commitIntent` 原子落盘，同步刷新匹配下游候选的 `derivedFrom`，并基于 `sourceHash` 失配与同章竞争分支检测返回 `staleDownstreamCandidates` 过时提醒（只提醒不静默删改）。
  - `fanqie.chapter.finalize` 支持可选 `base` 乐观锁防止并发覆盖。

### 3.4 动静分层上下文包引擎（Static Prefix + Dynamic Suffix）
写章上下文包按**静态缓存前缀（`prefix` → `system`）**与**动态章节包（`suffix` → `user`）**严格切分，兼顾大模型 Prompt Caching 命中率与长上下文注意力锚定：
- **静态缓存前缀（同卷/同幕跨章复用）**：
  - `L6-static-core`：全书核心文风契约、个人文风规则、作者文风样段（`voiceSamples`）与带 `locked` 铁律的全局设定；
  - `L6-plan-arc`：全书题材/节奏档/主线冲突、当前卷/幕目标与已完成历史卷幕的阶段记忆沉淀（`rollups`）；
  - `L6-macro-cards`：绑定拆书技法卡宏观参考（明确标注“参考机制，不复制”）。
- **动态章节包（按「远 → 近」排序，本章任务置于最末尾近因焦点区）**：
  - `L5-retrieval`：结合细纲、在场实体与未回收伏笔检索早章正文，按关键词命中窗口（`extractMatchExcerpt`）精准摘录而非截头；
  - `L4-recent`：近 10 章摘要；
  - `L2-entities` / `L2-craft`：命中实体及 1 跳关联实体（`Entity.related`）、显式标注 `[铁律：...]` 与动态状态，以及章节级技法提示；
  - `L3-constraints`：角色知情边界与按到期紧迫度排序的未回收伏笔硬约束；
  - `L1-continuity`：自然语言前章交接与前文正文（高预算下受 **42% 配额上限** 约束，杜绝长前文饿死 L2/L3/L4 连续性事实）；
  - `L0-lookahead`：下一章细纲衔接预告（明确“仅供伏笔铺垫，严禁抢写”）；
  - `L0-task`（最末必选）：本章细纲、写作任务单、续写锚点与作者附言。
- **发稿前上下文透视（`fanqie.context.preview` / `fanqie_preview_context`）**：零模型调用即可实时预览静态前缀与动态章节包 token 占比、每一层入选摘要、命中实体/铁律与超预算 `omitted[]` 列表。

### 3.5 双层记忆库、铁律强锁、阶段沉淀与旧书接管
- **双层设定记忆（`bible/`）**：
  - **静态长期设定层**：实体 `locked[]` 铁律、全局规则与 `style.json`（含 `voiceSamples`）受强锁保护；设定集中心支持直接管理实体铁律与筛选「铁律 / 全局」，任何企图删改已有铁律或与之矛盾的状态提案均会触发 `lock:<entityId>` 冲突拦截，必须交由作者裁决。
  - **动态流转记忆层**：`asOf(position)` 按时间片自动收敛同字段 `replace` 状态与同 `(holder, fact)` 知情边界，过滤未来事实与尚未结束的阶段摘要；`expandRelated` 基于 `Entity.related` 做 1 跳关联拉取；`rollups.json` 沉淀已完成卷/幕的阶段摘要、关键转折与遗留伏笔，支撑百章以上长篇远期记忆回溯。
- **精准上下文感知记账（`fanqie.ledger`）**：抽取前向模型注入已有实体 ID/别名/铁律与未回收伏笔目录，避免重名实体分裂，完整支持 6 类实体、4 类线索与 `plant / push / pay` 节拍，并保留原有 `locked` 规则与 `opened` 章号，全部提案进入待确认队列由作者逐条或一键采纳。
- **跨书实体时间线回查（`traceEntityTimeline`）**：按实体名或任意别名展开，按“全局优先 + 章节升序”串联档案、章摘、状态变化、知情边界、伏笔与限流正文摘录，同步暴露为只读助手工具 `fanqie_trace_entity` 与设定集中心页签。
- **连载存稿 KPI（`computeSerialBuffer`）**：自已发布截止章起计算连续可发定稿章数、存稿字数、按日更目标折算可撑天数，并标记断档或跳号缺口。
- **旧书零模型接管（`previewLegacyWork` / `importLegacyWork`）**：支持单 TXT 智能切章（区分卷标/章标、零丢弃保留楔子）与分章目录自然序导入，内置 UTF-8 / UTF-8 BOM / GB18030 解码、原字节无损备份（`sources/legacy-import/`）与 `import-manifest.json` 审计清单，默认导入为 `drafted`。
- **个人文风学习（`learning/diff.ts`）**：作者手工改稿保存后自动提取段落级 diff，重复达到阈值后建议提炼为规则，经确认晋升至 `bible/style.json`。

---

## 4. 今日头条图文完整写作逻辑（`@zhizhang/toutiao`）

头条图文全链路运行在**纯 TypeScript 规则引擎**（`packages/toutiao/src/rules/`）之上，零 Python 运行时依赖，精简为四阶段高信噪比流水线（`toutiao.article`）：

1. **`plan`（立项卡 + 标题矩阵 + 结构蓝图单步合并）**
   - 一次调用产出立项卡、标题矩阵与结构蓝图，立即经应用内 `checkCard()` 与 `validateTitleMatrix()` 门禁校验：立项卡字段完整、标题矩阵 ≥ 5 条、每条严格 ≤ 34 字、覆盖 ≥ 3 个母体，并按同赛道历史自动轮换开头式与结尾式（`pickRotatedStyles`）。
2. **`draft`（动态赛道起稿，轻快单轨 + 可选双切角）**
   - 依据体裁与驱动按 `when` 条件动态注入对应赛道方法（资讯线 `news` / 故事线 `story` / 微头条 `micro` 及垂类语料）。
   - 默认单轨直出（`draftCount = 1`）；勾选「双切角对比」时并行生成不同切角（切角 A「处境切口」/ 切角 B「反常识痛点」/ 切角 C「双面视角」），经 `selectBestDraftCandidate` 轻量比选最优初稿并保留对照信息。
3. **`facts` + `qa`（原文逐字证据核验 + TypeScript 规则质检）**
   - **逐字证据核验**（`domain/claims.ts` + `mergeFactResults`）：抽取待证声明对照登记来源全文核验，原文未定位到引文的 `supported` 自动降级为 `unlocated`；增量复核同时校验段落哈希与来源内容哈希，来源变更立即失效重验。
   - **TypeScript 规则质检**（`rules/qa-score.ts` + `rules/qa-report.ts`）：按体裁与赛道评分，校验硬闸与 ≥ 84 分及格线。
4. **`polish` → `deliver`（合并红笔与质检定向精修 + 验收修订锁）**
   - 若初稿存在未证实事实、硬闸或未达 84 分，触发合并红笔精修（最多 2 轮，第 2 轮仅针对剩余硬闸定向修复），并运行 `evaluateAntiGaming` 监测口语词与小标题刷分。
   - **验收修订锁**：晋升「已验收」时锁定草稿哈希 `acceptedRevision`；此后若编辑正文，状态自动回退「初稿待改」并清空修订锁。
   - **交稿终态**：严禁绕过交稿单直接切至「已交稿」，必须经 `toutiao.article.deliver` 原子落盘带固定末句的 `delivery.md`、同步 `ledger.csv` 并锁定草稿只读。

---

## 5. 质量底线与单一真源规则表

以下关键边界在全仓严格坚持“单一真源”，受 `scripts/guard.mjs` `[G-rules]` 静态守卫保护：

| 规则项 | 权威真源 | 约束口径 |
| --- | --- | --- |
| 头条标题字数上限 | `packages/toutiao/src/rules/constants.ts` (`TITLE_MAX`) | 严格 ≤ 34 字；全仓禁止重复硬编码 |
| 头条质检及格线 | `packages/toutiao/src/rules/constants.ts` (`PASS_SCORE`) | ≥ 84 分且零 fail、无硬闸；全仓禁止重复硬编码 |
| 头条开头/结尾式 | `packages/toutiao/src/rules/constants.ts` (`OPENING_STYLES` / `ENDING_STYLES`) | 由 `limits()` 统一提供至蓝图轮换与校验 |
| 编辑打回轮次上限 | `MAX_EDITOR_REJECTIONS = 2` | 番茄审读修订、头条定向精修均不超过 2 轮 |
| 头条交稿固定末句 | `packages/toutiao/src/domain/status.ts` (`FIXED_DELIVERY_ENDING`) | `——AI 到此止步。是否采用、何时发布由你决定。`（幂等追加不重复） |
| 番茄章节状态词表 | `packages/fanqie/src/domain/status.ts` | `planned` → `drafting` → `drafted` → `reviewed` → `final` |
| 头条文章状态词表 | `packages/toutiao/src/domain/status.ts` | `初稿待改` → `待验收` → `已验收` / `验收退回` → `已交稿`（终态不可逆） |
| 作者裁决边界 | 全流水线与只读助手契约 | 采纳、合并、定稿、设定落盘、规划晋升与交稿必须由作者显式触发 |

---

## 6. 内置资产与方法论维护规范

- **唯一资产真源**：番茄长篇（`packages/fanqie/profiles/default/`，20 个文件）与今日头条（`packages/toutiao/profiles/default/`，31 个文件）的默认方法论方案是全仓唯一资产真源；旧版 `packages/*/skill/` 与 Python 资产文件已彻底清除，并由 `scripts/guard.mjs` `[G-assets]` 门禁永久禁止回流。
- 资产来源元数据登记于 `assets/sources.json`（`schemaVersion: 3`），文件校验清单位于 `assets/manifest.json`。
- 修改 `packages/fanqie/profiles/default/`、`packages/toutiao/profiles/default/` 或任意 `stage-map.json` 后，必须依次执行：
  1. `npm run assets -- manifest` 刷新校验清单；
  2. `npm run assets -- check` 校验文件哈希、来源版本以及所有 `stage-map.json` 引用的文件与二级标题切片均真实存在。
