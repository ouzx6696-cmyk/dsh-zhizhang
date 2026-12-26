# 写作方法论

> 导航：[项目总览](../README.md) ｜ [使用指南](USER-GUIDE.md) ｜ [系统架构](ARCHITECTURE.md) ｜ [项目状态](STATUS.md) ｜ [更新日志](../CHANGELOG.md)

本文说明织章的创作原则、技能体系、番茄与头条两个引擎的工具和规则，以及内置技能的维护方法。内置技能数量沿用 63 份基线；应用源码版本 `7.1.0` 与技能版本各自独立。

修改书卡题材承诺（`readerPromise`）、作品前提、所属卷/幕或当章纲要后，请重新执行 `context_build` 并对照最新承诺审读（读者承诺检查点采用 Opt-in 激活，仅在显式配置承诺或延期字段时注入；调整无关后续章纲不会使当前章写前票失效）。合章时若两章各有承诺或延期目标消失，请先整理章纲再合并。

> [!NOTE]
> 番茄引擎支持按书独立配置创作基因（可选一键套用快爽白话预设），头条规则版本为 `RULES_VERSION = "4.0.0"`。

---

## 1. 创作原则

1. **先定交付范围，读者体验优先。** 脑洞、起笔、试写、诊断、接管各有停止处；作者最新决定管后续，过去事实以采用正文为准，卡账按出处与生效章校正，未落稿计划排最后。整章重写或改动超三成先保留旧版，原件与锁稿段不动。
2. **独立写法，沿用本书。** 故事类型（8 种）、叙述风格（5 种）、兑现节奏（4 档）与作者约定独立存入 `work.json` 的可选 `writing` 对象；留空沿用本书，仅明确指定时才套用快爽白话预设。统计推导的节奏不作为写作指令。
3. **三态认知隔离。** 构盘（`plan`）、写手（`write`）、审改（`edit`）按需读取对应手册。写手态只带基座、选定写法、必要事实和当章材料，不读审改清单与黄金样本；首章起笔加读 `opening.md`，临时技法放进 `context_build.note` 用完即撤。明确疑点才交审改，轨 1 先读语境，**每章只做一轮微创**，误报可保留，轨 2 留待幕末复盘。
4. **AI 起草与暂存，作者采用后再续。** 正式变更经提案卡确认；候选不入账，连续正稿逐章承接采用版本（多章试读可沿同一候选分支暂续），授权跨幕先结算；独立子代理仅在需要关键扇出或作者授权时分派。不允许为了凑指标而切碎段落、批量替换标点或堆口语词；头条用 `evaluateAntiGaming` 监测这类刷分。

---

## 2. 技能体系（`SKILL.md` 三级渐进披露）

| 级别 | 加载方式 | 位置 |
| --- | --- | --- |
| Level 1 目录 | 会话首轮生成按 `id` 排序的技能目录，每条附 `[阶段:x]`、`[推荐子代理:x]`、`[参考:…]`，冻结在 Tier 0 | `core/src/skills/loader.ts` |
| Level 2 正文 | 用户输入 `/命令` 时宿主预加载为 `<injected_skill>`；子代理未指定技能时按 `defaultSubagent` 自动挂载；Agent 也可自行调用 `skill_load({ skillId })` | Tier 3 / Tier 2 |
| Level 3 参考 | `skill_load({ skillId, reference, sections })` 按需加载，依次在 `references/`、技能根目录、内置 `_shared/` 中查找；默认上限 32,000 字符 | Tier 2 |

**技能来源与覆盖**：内置（`packages/<mode>/skills/`，优先级 0）< 外部挂载目录 `extraDirs`（1）< 随书技能 `.zhizhang/skills/`（2）< 用户技能 `~/.zhizhang/skills/`（3）。每个来源扫两级：根目录本身（任意模式）和 `<root>/<mode>/` 子目录（只收本模式）；名为 `styles`、`_shared` 或以 `.` 开头的目录不参与扫描。能力槽冲突时高优先级胜出，同级内 `id` 精确匹配优先于 `command` 匹配。

**Frontmatter 常用字段**：`name`、`description`、`phase`、`command`、`defaultSubagent`、`styleOverlay`、`when`、`allowedTools`、`references`。

---

## 3. 番茄长篇引擎（`@zhizhang/fanqie`）

### 3.1 内置技能与资产

| 命令 | 技能 id | 阶段 | 默认子代理 | 用途 |
| --- | --- | --- | --- | --- |
| `/plan-book` | plan-book | plan | planner | 立项卡、情绪商品契约、作品简介 `plan/premise.md`、卷幕承重墙 |
| `/plan-outline` | plan-outline | plan | planner | 按卷/幕滚动生成带呼吸意图的轻量细纲 |
| `/takeover` | takeover-book | plan | researcher | 旧书 TXT 接管：切章、反推四卡、锁 L0、配平热态 |
| `/ledger` | extract-ledger | plan | extractor | 按已定稿事实结算实体、知情边界、伏笔与热态账 |
| `/health` | book-health | plan | researcher | 跨章质检、接缝同质、声线漂移、面板单调性 |
| `/dissect` | dissect-source | plan | researcher | 拆书：分层抽样、机制拆解、逐字核验、沉淀技法卡 |
| `/write` | write-chapter | write | drafter | 单轨起稿、半章续写、黄金三章扇出、风格包叠加 |
| `/review` | review-chapter | edit | reviewer | 双轨 20 码红笔审读 |
| `/revise` | revise-chapter | edit | 无 | 按 20 码手术表做一轮微创修稿 |

- 阶段分布：plan 6、write 1、edit 2。写手态禁用 `review-chapter`、`revise-chapter` 及审改参考与黄金样本；审改态 `maxRevisionRounds = 1`。
- 输入区斜杠面板按十项任务展示入口；`/plan-book`、`/plan-outline`、`/write`、`/review`、`/revise`、`/health` 等与任务共用底层技能的内置入口不再重复列出，避免绕过任务的必读/选读资料边界。上表保留底层技能资产映射，供直接调试与用户技能覆盖时对照。
- 独立创作基因（`domain/writing-profile.ts`）：8 种故事类型（成长经营 / 规则博弈 / 悬疑揭秘 / 权谋群像 / 情感世情 / 民俗怪谈 / 长生慢成长 / 荒诞错位）、5 种叙述风格（松弛白话 / 冷峻克制 / 荒诞轻喜 / 烟火世情 / 古意白描）、4 档兑现节奏（fast / steady / slow / layered）与作者约定（`agreement`），另可选载体（`carrier`）、语域（`register`）、目标章长区间（`chapterLength`）、人名豁免（`nameExemptions`）与六维风味契约（`flavor`：叙述目光 / 人物温度 / 视角切镜 / 对白礼仪 / 破味及例外 / 冷启动锚点，附硬穿帮、待复核、豁免词与严格检查）。局部更新时风味按维度深合并，`chapterLength: null` 可清除目标章长区间。
- 风格包 3 套（`skills/styles/`）：`urban-fast`（都市快爽）、`mystery-noir`（悬疑诡秘）、`ancient-female`（古言大女主）。
- 共享参考位于 `skills/_shared/`（共 12 份）：10 项任务方法/流程参考（`premise.md`、`flavor.md`、`structure.md`、`scene.md`、`prose.md`、`opening.md`、`surgery.md`、`serial.md`、`revision.md`、`library.md`），以及跨任务共享手册 `continuity.md`、`dispatch.md`，均按需加载。
- 十项任务路由定义在 `packages/fanqie/src/routes.ts`，可通过 `/idea`、`/flavor`、`/plan`、`/scene`、`/opening`、`/write`、`/serial`、`/review`、`/revision`、`/library` 直接触发；每项任务只加载其声明的必读/选读资料，构盘与写手态不接触审改反例与黄金样本。
- 跨题材黄金样本 5 篇（`revise-chapter/references/examples-*.md`），仅审改态按需抽读；记账与跨幕交接参考 `_shared/serial.md`、`continuity.md`、`dispatch.md`（由 `extract-ledger` 直接引用）。
- 内置技法库：9 类 70 张卡，定义在 `src/domain/builtin-techniques.json`，另有 14 条症状索引；检索使用二字切片 + 同义扩展 + 症状加权。

### 3.2 上下文装配

`context_build` 调用 `assembleChapterContext`（`src/context/`），生成 **11 个块，层号 0–6**。前缀部分最稳定，排在前面以复用缓存：

| 顺序 | 块 | 内容 |
| --- | --- | --- |
| 前缀 1 | `l6-static-core` | 全书定位、全局铁律、文风契约、个人规则、换算锁、原生样段（最多 4 段，每段 320 字）、声线基准卡 |
| 前缀 2 | `l6-plan-arc` | 卷/幕坐标与阶段记忆 rollups |
| 前缀 3 | `l6-macro-cards` | 宏观设定卡 |
| 后缀 1 | `l5-retrieval` | 早期章节 FTS5 检索 |
| 后缀 2 | `l4-recent` | 近章回顾 |
| 后缀 3–4 | `l2-entities`、`l2-craft` | 登场实体、技法 |
| 后缀 5 | `l3-constraints` | 四层知情边界与伏笔（含逾期提醒） |
| 后缀 6 | `l1-continuity` | 本幕连续正文或前章交接，预算不足时降级为 `:act-degrade` / `:tail` |
| 后缀 7–8 | `l0-lookahead`、`l0-task` | 下章预览；本章坐标、热态账、章纲与任务单 |

- 预算先保 `l0-task`、`l3`、`l1`（起稿模式同时保留 `l6-static-core`），剩余依次分给 plan-arc → entities → macro → craft → recent → retrieval → lookahead（正式起稿不附下章预览）。默认预算 16,000 token，本幕正文默认上限 24,000 汉字；支持 `budgetTokens`、`maxActHan`、`noProse`。
- 已发布 ≥ 20 章的接管旧书享有 L0 样段豁免（`TAKEOVER_PUBLISHED_MIN = 20`）。
- `context_build` 返回 `contextId` 票据与 `previousSource`（`derivedFrom`），多路线起稿与试读续章时 `draft_stage` 校验目标章与来源内容哈希防陈旧覆盖；`context/trial.ts` 支持沿 `previousChapterId` + `previousCandidateId` 在本幕内回溯同一未采纳候选分支并隔离分岔后事实；版本失效的章节摘要自动跳过，并输出严格前章 `warnings.continuity`；`early-retrieval.ts` 同时兼容 `ch-NNN` 与旧书导入 `CNNN` 章号。全链路提示词、工具描述与 UI 文案均已统一为 0–6 层（11 块）语义。

### 3.3 10 个 Agent 工具

| 类别 | 工具 | 说明 |
| --- | --- | --- |
| 只读（6，可并发，MCP 可用） | `work_read` | scope：overview / plan / learning / library / health；overview 含 `lifecyclePulse`、`hotStateHealth`、`voiceSamplesCount`、`voiceBaseline`、`overdueForeshadowingCount` |
| | `chapter_read` | scope：list / chapter / candidates / candidate / diff |
| | `bible_query` | scope：as_of / audit / pending / trace |
| | `work_search` | scope：chapters（FTS5）/ techniques（技法库） |
| | `context_build` | purpose：draft / review / revise / plan |
| | `quality_gate` | scope：text / candidate / chapter / range / export / seam / panels / profile_compare / audit_refs / act（共 10 种）；返回 `coverage` 与 `complete` |
| 暂存（2，写沙箱） | `draft_stage` | 写 `candidates/<chapterId>/`，附来源会话、呼吸窗口门禁与上下文票据校验 |
| | `plan_stage` | 写 `plan/proposals/` |
| 提案（2，只读 + hostOnly） | `patch_propose` | 推送逐字锚定的行内补丁，界面显示红删绿增 |
| | `propose_mutation` | 生成 10 类提案卡：`bible.upsert`、`outline.upsert`、`chapter.create`、`work.settings`、`plan.promote`、`chapter.review`、`chapter.finalize`、`chapter.merge`、`library.bind`、`library.save` |

角色可用范围：只读工具全部角色可用；`draft_stage` 给 lead 与 drafter，`plan_stage` 给 lead 与 planner，`patch_propose` 仅 lead，`propose_mutation` 给 lead 与 extractor。

### 3.4 双轨 20 码诊断（`src/domain/rules.ts`、`inspect.ts`）

- **轨 1 卫生红线（8 码，带行号，命中才触发一轮微创）**：`first_order_cliche`、`ai_tone_density`（20 条 AI 腔句式）、`second_order_density`（23 项加权二阶套话）、`symmetric_cliche`、`dash_dense`、`para_brick_wall`、`ai_collapsed_name`（18 组塌缩名 + 8 条典故豁免）、`fourth_wall`。
- **轨 2 生命力雷达（12 码，不阻断，只进幕末复盘）**：`para_thick`、`colloq_dehydration`、`semi_classical_hardening`（现代 15 / 混合 40 / 古风 80）、`low_dialogue_share`、`dash_overuse`、`cliche_cross_repeat`（10 章窗口）、`excl_overuse`、`flavor_clash`、`telegraph_staccato`、`report_list_style`、`mech_swap_repeat`、`ledger_in_prose`。历史码 `modal_flat` 的标签与元数据保留用于历史诊断兼容，当前阈值不产生新命中。严格风味模式另把硬穿帮列入 `hardIssues`。
- **节奏指标 18 项**（`RhythmMetrics`）；另有不计入 20 码的机械硬伤检查（残留标记、Markdown、标点等）。
- **声线基准卡**：取最近 10 章，有效章数 ≥ 10 且汉字 ≥ 3,000 时生成，只作漂移对照，不凌驾 L0 基因。
- **接缝雷达**：`inspectRangeSeams` 监测连续 3 章时间跳转开篇与章尾模板套句。
- **热态账**：上限 60 行，≥ 52 行提示接近上限，落后正文 ≥ 3 章提示滞后。

### 3.5 其他机制

- **章节状态**：planned → drafting → drafted → reviewed → final；定稿后需「重开为草稿」才能修改（先保存快照、清除审读结论）。
- **呼吸意图**：`short_cliff` / `steady` / `buildup` / `climax`；作品节奏：fast / steady / slow / layered。
- **合章**：硬拦截 `publishedThrough` 已发布区，合章前做备份摘要与校验，原子重映射大纲、设定集与候选稿。
- **旧书导入**：`onDuplicate`（refuse / suffix / sequential，已发书设定 `publishedThrough` 时拦截 `sequential` 并默认 `suffix` 保留原章号）、`prefaceMode`（file / merge-into-first / skip）、`stripNotes`、`publishedThrough`；章节默认导入为 `final`，番外与附录写入 `extras/`，原文件备份到 `sources/legacy-import/`，单文件上限 200 MB。
- **导出**：单次读盘双轨预检，支持 `strictHygiene` 与 `includeExtras`。
- **试写与节奏解析**：`openingGuide` 区分 trial / first / early / continuation 四种开局路线；试写节奏写入 `plan/opening.json`，`resolveWorkPace` 统一按 `work.json writing.pace` → `plan/card.json pace` → `plan/opening.json`（仅无题材时）→ `inferPaceFromGenre` 四级回退并与工作锚点对齐。
- **5 类子代理**（`src/subagents.ts`）：researcher（fast，plan，8 轮）、reviewer（primary，edit，6）、drafter（primary，write，6）、extractor（fast，plan，6）、planner（primary，plan，8）。

---

## 4. 今日头条引擎（`@zhizhang/toutiao`）

### 4.1 技能

| 命令 | 默认子代理 | 参考数 | 用途 |
| --- | --- | --- | --- |
| `/tt-plan` | planner | 5 | 立项卡与标题矩阵（≥ 5 条合规标题，覆盖 ≥ 3 个母体） |
| `/tt-write` | drafter | 20 | 按 news / story / micro 起稿，支持双切角；参考含 4 份赛道手册与 16 份语料（12 份垂类 + 4 份通用/故事） |
| `/tt-polish` | reviewer | 2 | 内存质检、来源逐字核验、反刷分精修 |
| `/tt-deliver` | 无 | 2 | 终稿复核与交稿 |

赛道路由已接入工具层：`tt_read` 在 `status` 与 `card` 范围调用 `resolveDraftTrack()` 输出确定性 `recommendedTrack`（`news` / `story` / `micro`），`tt-write/SKILL.md` 直接按其选择对应赛道手册。

### 4.2 7 个 Agent 工具

| 类别 | 工具 | 说明 |
| --- | --- | --- |
| 只读（3） | `tt_read` | scope：status / card / draft / sources / source / feedback / qa / diff；`status` / `card` 返回 `recommendedTrack`；忽略 `-alt-` 备选稿 |
| | `tt_search_ledger` | 台账历史与开头式/结尾式轮换推荐 |
| | `tt_quality_gate` | 纯内存质检 + `verifyClaimsAgainstSources` 逐字核验；传入 `beforeText` 时附加 `evaluateAntiGaming`（只警告，不扣分） |
| 写入（2） | `tt_plan_stage` | 带写锁与 `guardDelivery` 写 `card.json`、`titles.json` 与 `meta.chosenTitle`；拒绝「已交稿 / 已发」，标题矩阵不合规时拒绝写入 `titles.json`/`card.json`（返回 `saved: false`），改动「已验收」文章时自动退回「初稿待改」并清空验收快照 |
| | `tt_draft_stage` | 带写锁与 `guardDelivery` 写 `drafts/draft-NNN.md` 与 `qa-report.json`；仅在质检与硬闸全通过时推进到「待验收」，在「已验收」上写入则退回「初稿待改」，状态流转错误显式上抛不吞错 |
| 提案（2，只读 + hostOnly） | `tt_patch_propose` | 行内补丁 |
| | `tt_propose_mutation` | 3 类：`source.register`、`article.transition`、`article.deliver` |

> [!IMPORTANT]
> 与番茄不同，头条的两个写入工具会直接修改文章目录里的正式文件。作者的裁决点在「验收」「交稿」与「标记已发」三步。

### 4.3 规则与流程

- **常量**（`src/rules/constants.ts`）：`TITLE_MAX = 34`（按字素计数）、`PASS_SCORE = 84`；六维权重 ai / read / title / detail / structure / compliance（分母 104）；体裁字数带：长图文 2600–3400、短图文 1100–2200、微头条 300–1000。`LEDGER_STATUSES` 直接派生自 `ARTICLE_STATUSES`。
- **状态机**（`src/domain/status.ts`）：初稿待改 → 待验收 → 已验收 / 验收退回 → 已交稿 → 已发（终态）；「已交稿」与「已发」均受 `isArticleLockedStatus` 锁定。
- **验收**：必须带版本号；有立项卡时核对主标题、体裁、主驱动；质检须通过且无硬闸；生成 `snap-` 前缀的验收快照，绑定元数据、标题、草稿、正文、全部来源、立项卡和质检报告的哈希。
- **交稿与已发**：快照必须与验收时一致，强制要求立项卡；`交稿单.md`（自动追加固定末句「——AI 到此止步。是否采用、何时发布由你决定。」）、`ledger.csv` 和 `meta.json` 在一次日志提交中写入，可用 `recoverArticleWrites` 回放；交稿后正文锁定，标记「已发」时保留验收快照并联动同步台账。
- **台账**：严格 UTF-8 读取，写出 BOM + CRLF 并转义公式；`metrics.import` 一次最多 100 条。

---

## 5. 规则真源

| 规则 | 位置 |
| --- | --- |
| 番茄 20 码、阈值与词表 | [rules.ts](../packages/fanqie/src/domain/rules.ts) |
| 番茄章节状态 | [status.ts](../packages/fanqie/src/domain/status.ts) |
| 番茄默认章长 `DEFAULT_TARGET_WORDS = 3000` | [draft-rules.ts](../packages/fanqie/src/domain/draft-rules.ts) |
| 头条常量 | [constants.ts](../packages/toutiao/src/rules/constants.ts) |
| 头条状态机与固定末句 | [status.ts](../packages/toutiao/src/domain/status.ts) |
| 番茄作品管理与交付 | [library.md](../packages/fanqie/skills/_shared/library.md) |

`[G-copy]` 守卫禁止在 `constants.ts` / `status.ts` 之外以字面量重新定义 `TITLE_MAX`、`PASS_SCORE`、文章状态和固定末句。系统规则、子代理提示与工具描述均从单源插值；头条 `SKILL.md` 中的字数与验收分数值由 `scripts/assets.mjs` 的 `[G-assets-thresholds]` 守卫机械比对 `constants.ts`，防止漂移。

---

## 6. 内置技能维护

- **真源目录**：`packages/fanqie/skills/`（30 份）与 `packages/toutiao/skills/`（33 份），登记在 [sources.json](../assets/sources.json)，清单 [manifest.json](../assets/manifest.json)（`schemaVersion: 4`，共 63 份）。
- **修改流程**：
  1. 保证 `SKILL.md` frontmatter 完整；每份 `references/*.md` 都要被 `SKILL.md` 引用，并写明加载时机。
  2. 运行 `npm run assets -- manifest` 刷新哈希。
  3. 运行 `npm run assets -- check`：校验哈希、frontmatter、引用存在性，以及 `[G-assets-dedupe]`（禁重复）、`[G-assets-orphan]`（禁孤儿）、`[G-assets-trigger]`（必须写加载时机）与 `[G-assets-thresholds]`（单源阈值一致性）。
  4. 运行 `npm run check`：其中的 `[G-links]` 校验文档与 `SKILL.md` 的本地链接。
  5. 运行 `npm test`：技能与工具契约测试防止漂移。
