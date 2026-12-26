# 更新日志

## 7.1.0

### 番茄全链路重构与共享底座

- **番茄任务路由与技能隔离**：新增 `FANQIE_TASKS` 十项任务表与 `/idea`、`/flavor`、`/plan`、`/scene`、`/opening`、`/write`、`/serial`、`/review`、`/revision`、`/library` 入口；按任务限定必读/选读资料，任务白名单在轮次装配时真正过滤工具，斜杠面板隐藏与任务共用底层技能的旧入口，构盘与写手态隔离审改反例与黄金样本，审改态仅放行与本书题材不同的样章（排除同题材以防照抄），按需抽读。内置技能资产刷新至 63 份，保留原有九套技能与用户技能。
- **创作参数、风味与规划扩展**：写作档案支持载体、语域、章长区间、人名豁免、六维风味与严格风味词表；局部更新时风味按维度深合并，`chapterLength: null` 可清除目标章长。原生样段记录章号、版本、原句与适用情境；卷/幕/章纲补足接续、视角、揭示上限、闭合条件、点名清单与卷末标记；设定集新增来源版本、适用章区、确认状态与隐藏底牌。旧书字段缺失时沿用原行为。
- **上下文、凭证与诊断**：装包拆为快照、边界筛选、来源说明、预算裁剪与凭证校验；来源按风味、当幕记忆、前文滑窗、点名实体与当章轻纲展示；试读分支、历史检索、过期摘要与未来计划统一过滤，未揭底牌不再伪造排除计数，试读按目标章序判断揭示。双轨诊断扩展为 20 码（新增风味冲突、连续电报句、汇报列表、机械替词复读与正文记账），保留历史 `modal_flat` 兼容元数据（当前阈值不产生新命中）。
- **多版连写与正文保护**：新增 `serial/` 分支连写、候选断点恢复、幕/卷结算与卷末历史快照；只生成试读候选，采用、审读、定稿和设定确认仍由作者执行。恢复时完整重验上下文证明、规划、Bible、目标章与归档来源，阻断原因不再被当成可忽略诊断；多版连写对话框可保留旧断点另开新编号。已发范围与定时锁章在保存、重开、采用、合章、改号与恢复时统一校验；保护范围调整单独确认，合章先预演映射与版本。
- **技能书库双向交换**：新增 `exchange/` 与 `fanqie.exchange.*` 命令，支持番茄工作台 `book.yaml`、设定、大纲、正文与草稿的预演、导入、导出、损失报告、读回校验和独立织章补充包；桌面使用目录选择器，Web 使用上传与 ZIP 下载。交换补齐 C000/同号/后缀/空章与正文目标冲突阻断、补充包章节范围与 manifest 校验、单值章长与区间分离、卷幕标题前缀去重、六维风味夹具与作者约定/严格风味往返，以及“新作品名称”落作品标题。
- **界面**：项目首页新增技能书库导入/导出；大纲看板新增多版连写入口与定时锁章设置；发布范围调整改为独立确认；输入区斜杠面板展示十项任务入口并隐藏重复的旧任务技能入口，任务快捷项跟随底层技能启用状态。设定集实体编辑保留并开放角色、隐藏底牌、揭晓章、有效期、依据、确认状态与来源版本，线程编辑不再丢弃事实范围字段；写法表单对章长区间、词表长度与数量做客户端校验并阻止非法保存。
- 工程整理：`context/prepare.ts`、`domain/inspect.ts`、`main/commands-fanqie.ts` 拆分为职责更小的 `prepare-types.ts` / `preview.ts`、`inspect-summary.ts`、`commands-library.ts`，`guard` 通过；`turn-runner.ts`（603 行）与 `context/layers.ts`（635 行）仍有 2 项体量提示。`npm run check`、`npm test`（223 / 223，Node 22.19 与 24）、`npm run build`、`npm run desktop:build`、Web E2E（8 / 8）、Electron E2E（6 / 6）、交互检查（11 / 11）与视觉检查通过；`npm run release:verify` 完成 NSIS/ZIP 打包、启动与 Fuses 冒烟，生成 `Zhizhang-7.1.0-win-x64.exe` 与 `.zip`。

### 其他修复

- 修复 DOCX 导出工作线程抛出异常值时可能丢失错误提示的问题。
- 将 ZIP 依赖 fflate 升至 0.8.4，消除异常 ZIP64 文件可能引起死循环的依赖告警。Windows 发布流程按当前版本收集安装器、免安装包和差分文件，并核对更新清单中的安装器名称与 SHA-512。
- 升级 Electron 至 45.8.0，更新打包工具和 Node.js 类型声明，修复自动更新组件引入的 semver 依赖告警。
- 沿用 7.0.0 的磁盘格式。由更早版本升级前，请先备份作品目录和会话库。

## 7.0.0

### 架构解耦、双引擎闭环对齐、存储安全加固与技术债清零

> 破坏性升级：磁盘格式升级至 `zhizhang/6.0`（严格校验，拒绝更早格式），通用文档 FTS5 索引升级至 Schema v4（打开作品时自动重建）。升级前请备份现有作品目录与会话库。

- **机制层彻底模式无关与格式升级**（`packages/core/`、`packages/agent/`）：
  - 磁盘格式升级至 `zhizhang/6.0`，全仓 7 份 `package.json` 与 `APP_VERSION` 统一升至 `7.0.0`；
  - 泛化写锁命名空间 `ResourceKind`（开放任意合规小写领域标识，导出 `WORKSPACE_LOCK_KIND = "workspace"`，拒绝非法路径字符）；
  - 重构 `packages/core/src/index-db/workspace-index.ts` 为领域无关的通用文档 FTS5 索引（Schema v4，`doc_meta` / `docs_fts` 与 `DocumentCollectionSpec`），移除 `core` 中 `chapters/*.md` 硬编码；
  - 移除 `packages/agent` 未被引用的外部导出 `previewSystemPrompt`。
- **番茄长篇引擎对齐与语义清理**（`packages/fanqie/`、`packages/ui/`）：
  - 新增 `packages/fanqie/src/storage/chapter-index.ts` 章节索引适配器，接管 `chapters/*.md` 的路径、过滤与索引同步；
  - 设定集变更区段类型由遗留的 `BibleDataFile` 重命名为语义化的 `BibleSection`；
  - 统一上下文层描述（0–6 层 / 11 块），清理系统规则、`context_build` 工具描述、`layers.ts` 注释与 UI 文案中残留的 `L0–L4` / `L2` 措辞，并移除未使用的 `FIRST_ORDER_CLICHES`。
- **今日头条状态机统一、赛道路由接入与资产守卫**（`packages/toutiao/`、`packages/ui/`、`assets/`、`scripts/`）：
  - 文章状态机 `ARTICLE_STATUSES` 新增终态「已发」（`已交稿 → 已发`），`LEDGER_STATUSES` 直接派生自 `ARTICLE_STATUSES`；流转至「已发」时保留验收快照、联动同步 `ledger.csv` 并维持只读锁定，UI 层接入 `TOUTIAO_PUBLISHED` / `isToutiaoLocked` 与发布二次确认弹窗；
  - `tt_read`（`status` / `card` 范围）接入 `resolveDraftTrack`，向模型输出确定性 `recommendedTrack`（`news` / `story` / `micro`）；移除死代码 `packages/toutiao/src/domain/motifs.ts`；
  - 修正 `assets/sources.json` 语料计数说明（12 份垂类 + 4 份通用/故事语料），在 `scripts/assets.mjs` 新增 `[G-assets-thresholds]` 单源守卫，校验头条 `SKILL.md` 中的标题字数与验收分阈值与 `constants.ts` 保持一致。
- **宿主服务、文案收口与打包安全加固**（`apps/desktop/`、`packages/ui/`）：
  - `import-snapshot.ts` 升级为工作区盘面持久化暂存（`<worksRoot>/.zhizhang/import-staging/`，SHA-256 校验、15 分钟过期、上限 8 份与孤儿清理），同时覆盖浏览器上传与本地 TXT/目录旧稿导入，拦截预览后盘面改动；
  - `ConfigService` 新增 `pruneModelPolicies()` 并在打开工作区时自动清理已删除作品路径的陈旧策略；
  - 收口 `proposal-apply.ts` 全部剩余硬编码中文报错至 `@zhizhang/ui/copy`；
  - `electron-builder.yml` 补齐 `enableEmbeddedAsarIntegrityValidation` 与 `enableCookieEncryption` Electron Fuses；
  - 更新 `scripts/guard-project.mjs` 兼容无 `package-lock.json` 工作流，同步全部 6 份核心文档；
- **全仓迭代痕迹清理与命名对齐**（`packages/`、`apps/`、`scripts/`、`test/`、`docs/`）：
  - 统一无版本号的章节、候选与头条验收快照前缀（`rev-`、`cand-`、`snap-`）；
  - 清理内置技能标题与参考中的历史版本后缀（`· V6` / `V5.6`），将 `production.md` 的上下文说明同步对齐至 0–6 层，并刷新 `assets/manifest.json`；
  - 移除未使用的 `formatCost` 与 `executeToolBatch` 公共再导出，清理守卫文案与代码注释中的历史版本标记，并将 7 个按版本号命名的集成测试重命名为领域语义文件名。

## 6.2.1

### 静墨书案 · 工作台与写作体验更新

- 工作台新增水墨插画、长篇定稿进度与一键清除筛选。“继续写作”优先回到当前项目。
- 长篇目录支持章号、章名和状态搜索，头条目录支持标题、体裁和状态搜索。筛选后保留真实编号和缺章提示。
- 长章题自动折行，按回车可进入正文。选中文本时，状态栏显示选区字数。
- 更新日夜主题下的导航、创作搭档、模型设置、设定集和大纲。技能库支持按命令、名称和用途查找，窄屏下分栏改为单列。
- 修复双窗口保存后收到迟到同步通知时，编辑器误切到另一窗口暂存恢复界面的问题。真正的外部更新仍会在编辑器空闲时重读。
- 作品格式、会话库、索引版本与 6.1.0 相同。更新前建议备份作品和会话。

## 6.2.0

此标签在发布验证中发现双窗口同步问题，未分发安装包。界面更新随 6.2.1 一并发布。

## 6.1.0

### 全链路数据一致性、规划与稿件版本化、Agent 并发生命周期与静墨书案深度打磨

作品磁盘格式保持 `zhizhang/5.0`、会话库保持 Schema v5、技能资产清单与平台规则版本不变；章节派生索引升至 Schema v3（打开作品时自动重建）。建议试用前对现有作品目录做一次备份。

- **存储安全、SQLite v3 索引与会话在线备份**（`packages/core/`、`apps/desktop/src/main/`、`scripts/backup.mjs`）：
  - 新增 `createResource` 独占创建协议与失败自动隔离回滚（`.zhizhang-incomplete-*`），统一修复同名建书、旧书接管、头条立项并发冲突；`replayIntents` 区分真实冲突与瞬时 I/O 故障，避免误隔离合法日志；
  - 章节索引升级至 Schema v3（`chapter_key` 整型主键联动 `chapters_fts`、原子事务批量更新、受限并发 I/O），大幅减少首次建索引与单章质检读取开销；
  - 桌面端会话备份对齐 `state.sqlite` 真实路径，改用 SQLite online backup 单文件一致性快照（含已提交 WAL 与当前指针，剥离设置与密钥），v2 备份清单记录校验和与行数并支持 `--restore-sessions` 独立目录还原；
  - 统一 `shared/roles.ts` 模型路由策略解析，Agent 工具列表按名称确定性排序以稳固 Prompt 缓存前缀。
- **Agent 生命周期、检查点隔离与并发提案修复**（`packages/agent/`、`apps/desktop/src/session/`）：
  - 拆分持久化轮次、活跃会话指针原子提交、取消与迟到结果隔离；子代理预算报告与路由说明显式透出；
  - 修复纪元压缩误删未决提案或复活已裁决提案的问题；修复同一目标并发修改提案状态时先读后写丢失裁决的竞态；
  - 会话自动注入最新作品锚点与书卡变更感知，避免过时上下文污染长程对话。
- **番茄长篇与头条图文版本化工作流**（`packages/{fanqie,toutiao}/`、`apps/desktop/src/shared/contract/`）：
  - 候选稿全链路校验正文版本号、候选修订号与前章正文摘要（不因前章审读/定稿等仅元数据动作误杀后章候选），部分采纳纳入单一原子日志事务；左栏未决候选探测（`pendingOnly`）跳过已处置正文读取；
  - 规划提案改用内容摘要版本化暂存与双基线核验；写前票与候选绑定**按章粒度规划版本（`chapterPlanRevision`）**——修改本书核心设定、所属卷/幕或当章纲要时要求刷新，调整无关后续章节纲要不再误杀已写好的当章候选；
  - 支持章纲 4 项读者承诺字段（`promiseChoice` / `promiseConsequence` / `deferUntil` / `deferReason`）随确认卡落盘，采用 **Opt-in 激活**（仅在显式填写书卡 `readerPromise` 或章纲承诺字段时注入写前检查点）；合章重排同步 `history-slots.json` 历史归属与 `deferUntil` 延期章号，冲突时阻断并提示手工整理；
  - 区分番茄**正式导出**（`finalOnly: true, strict: true`，仅定稿、拒绝过期预览与正文未清理批注、保留数学公式与下划线代号、自动跳过空 `extras/*.md`）与**含草稿预览导出**（支持 TXT 与 Word 双格式，修复 `finalOnly && preview` 误判）；
  - 头条新增 `draft-state.json` 显式追踪活动稿/已验收/已交稿文件名与摘要，消除基于 `mtime` 的猜稿问题；无变化保存不再空增版本号；旧稿库存在歧义时通过 `toutiao.draft.choices` / `toutiao.draft.select` 交由作者核对选稿；交稿导出严格核验交稿单，绝不静默回退草稿。
- **静墨书案前端交互、孤儿暂存治理与工程门禁**（`packages/ui/`、`apps/desktop/src/renderer/`、`scripts/`、`test/`）：
  - 统一 `editor-policy` 与 `EditorGuardSnapshot`（含 `recovering` 态与显式版本计数），脏稿与恢复态保护覆盖切章、建章、导出、历史恢复与采纳撤回；编辑器按窗口实例独立分槽暂存标题/正文/光标，并为崩溃或关闭的死窗口孤儿暂存提供二次确认后的永久清理入口（字节核对防并发误删）；
  - 目录、阅读器与引文统一按真实章号定位（兼容断号与序章）；统一阅读/编辑版心、右栏拖拽/键盘调宽、窄窗响应式工具栏、双主题高对比度与全量文案收口至 `@zhizhang/ui/copy`；
  - 升级工程门禁（`scripts/guard-project.mjs` 与工作区 AST 依赖方向守卫、`maintain invariants --target` 按目标校验产物与资产清单摘要），收敛子代理角色（`SUBAGENT_KINDS` / `AGENT_ROLES`）与头条 `ArticleMetaSchema` 状态列表为单源定义，全量核心界面组件文案收口至 `@zhizhang/ui/copy`；新增 Playwright 交互专项（`test:e2e:interaction`）与双主题响应式视觉脚本（`test:visual`）。

## 6.0.0

### 番茄工作流 V6、静墨书案前端重构与全链路数据安全加固

- **番茄创作工作流 V6 与独立创作基因**（`packages/fanqie/`、`apps/desktop/`、`assets/`）：
  - 引入独立 `writingProfile`（8 种故事类型、5 种叙述风格、4 档兑现节奏与作者约定），支持在新建长篇、左栏常驻「本书写法」弹窗与大纲看板随时调整，各维度独立生效且兼容既有作品目录；
  - 精简升级全部 9 套番茄 `SKILL.md` 与 11 份 `_shared/` 手册（`base` / `opening` / `plan` / `types` / `voice` / `pace` / `scene` / `edit` / `continuity` / `dispatch` / `production`），内置技能清单收口至 61 份（番茄 28 + 头条 33），零重复、零孤儿、零漂移；
  - 新增 `context/trial.ts` 多章试读谱系回溯与 `domain/opening.ts` 四路线开局引导（trial / first / early / continuation），支持免建档试写、按候选暂续试读、版本匹配摘要过滤、`contextId` 票据防陈旧覆盖与严格前章连续性告警；
  - 已发旧书导入拦截 `publishedThrough` 顺序改号，默认以 `suffix` 保留原章号与原始备份。
- **静墨书案前端重构**（`packages/ui/`、`apps/desktop/src/renderer/`）：
  - 重构宣纸与松烟双主题令牌（平铺三区 + 1px 细线，阴影仅用于弹层），日夜全 7 种表面通过 WCAG AA ≥ 4.5 对比度校验；
  - 拆除常驻 56px 左侧图标轨并收拢至顶栏品牌菜单，实现 1280px 视口下「左侧目录（232px）+ 中央稿纸 + 右侧统一伴写栏（328px）」三区稳定共存；
  - 合并伴写侧屉与 AI 指挥舱为统一右栏 `StudioInspector`（`助手` / `资料` / `出稿` / `版本` 四签），左栏底部常驻「本书写法」入口，消除顶栏与编辑栏重复章题并在底部状态条呈现定位与字数；项目首页将「继续创作」前置并弱化统计条。
- **稿件安全、运行时与头条交稿闭环**（`packages/{core,agent,fanqie,toutiao}`、`apps/desktop/`、`scripts/`）：
  - 定稿需显式「重开为草稿」（先保存快照再解锁）；合章中断回滚与续尾增加备份校验、影响清单与现场留存；采纳撤销绑定采纳后版本号防覆盖后续编辑；浏览器上传旧稿绑定预览字节快照；
  - 头条 `tt_plan_stage` 与 `tt_draft_stage` 补齐 `guardDelivery` / `已交稿` 拦截、无效标题矩阵拒写与「已验收」回退；全量台账命令统一接入宿主写锁；验收执行质检并锁定正文/来源/立项卡哈希，交稿单/状态/台账联合提交与恢复；升级前已验收但未交稿的文章需重新验收；
  - Agent 支持按作品路径限制模型去向（`local` / `primary` / `allowed`，统一 Windows 大小写与斜杠归一化），保留超长提案完整宿主数据与压缩后待决卡片；`applyProposal` 对未知提案类型显式抛错；`early-retrieval` 兼容旧书导入章号（`CNNN`）；`buildWorkAnchor` 对齐 `resolveWorkPace`；
  - 新增命令行分根备份与验真工具（`scripts/backup.mjs`），应用内备份包含磁盘草稿与回收站；清理脚本与 CI 清理遗留项。
- **版本与文档基线**：全仓 7 份 `package.json`、`package-lock.json` 与 `APP_VERSION` 升至 `6.0.0`，全量对齐 6 份核心文档与 `design/studio/README.md` 实施状态。

## 5.5.0

- 章节列表在索引无变更时只查询一次。只读访问复用进程内的章节元数据，每次重新核对文件属性，不创建 SQLite 文件。
- 番茄上下文复用本次已同步的全文索引，按位置单次查找前章。番茄批量读章与头条文章列表限制并发任务数，保留原有排列顺序。
- Agent 在同一次分支回溯中统计用户消息并选出保留原始数据的节点。SQLite 跳过完全相同的会话更新，保留全部保存时机和磁盘格式。
- 章节引用按 ID 和序号建立共享查找表，减少历史消息重复扫描。跳过重复的后台忙碌状态通知和空流式片段。
- 增加千章、长会话和文章列表基准，以及只读访问、并发、快照和引用匹配回归测试。详见 [项目状态](docs/STATUS.md)。

## 5.4.0

### 番茄工作台 v5.6.0 方法论重构：三态认知隔离、双轨 16 码质检、单调 L0–L4 装配、零 `as` 类型基线与暗色主题修复
- **模式无关三态认知隔离与一轮止损内核**（`packages/core/src/`、`packages/agent/src/`）：
  - `ModeAgentSpec` 扩展 `phases?: CognitivePhaseSpec` 与 `inspectToolResult?`（`SubagentRoleConfig` 新增 `phase?`），`SKILL.md` Frontmatter 支持可选 `phase:` 并在 Tier 0 目录确定性渲染 `[阶段:<phase>]`；
  - 新增纯模块 `packages/agent/src/phase.ts`，在 Tier 3 用户轮尾部注入 `<cognitive_phase>` 指令并经 `stripInjectedSkillTags` 透明剥离，保证 Tier 0/1 KV-Cache 前缀跨阶段切态与修稿轮次逐字节稳定；
  - `skill_load` 支持跨态防污染拦截（返回 `blockedByPhase` 提示，显式 `switchPhase: true` 时串行切态并发出 `phase_changed`）；纪元压缩 `<reinjected_skills>` 按当前态 `blockedSkillIds` 过滤实现写手态严格清场；子代理继承角色阶段；`turn-runner.ts` 落地轨 1 一轮微创上限守卫（`revision_guard` 事件与 `_revisionGuard` 止损元信息）；
  - 修复 `computeWorkspaceDelta` 为无副作用纯函数并原子落盘，修正 `buildConversationItem` 消息计数；升级 `core/text/safety.ts`（`cleanInvisibleChars`、`normalizeFullwidthDigits`、UTF-8 稀疏坏字节恢复 `utf-8-recovered` 与 Big5 误解保护）并将 `core/schema/parse.ts` 最后一处非 `const` `as` 断言收敛为结构化守卫 `isParsedObject`。
- **番茄 v5.6.0 双轨 16 码诊断引擎、单调 L0–L4 装包与两遍序号连续切分**（`packages/fanqie/`、`assets/`）：
  - 零外部依赖浏览器安全移植 `domain/{rules,voice-baseline,inspect-mechanical}.ts` 并由 `@zhizhang/fanqie/studio` 出口：覆盖 20 条 `AI_TONE_PATTERNS`、加权二阶千字密度、8 条经典典故与古籍卷次豁免、`【...】` UI 交互模态、15/40/80 三档题材半文言上限、宽段长题材白名单、全部 **16 个标准诊断码**（轨 1 八项 `[卫生/...]` 阻塞 + 轨 2 八项 `[生命力/...]` 非阻断，带精准行号）、18 项 `RhythmMetrics`、满 10 章近 10 章 **声线基准卡（`VoiceBaselineCard`）**、字数加权漂移趋势、10 章套话跨章复现、连 3 章时间跳转开篇与章尾模板套句接缝同质提示及逾期伏笔告警；
  - 升级 `context_build` 为严格单调 5 层前缀（`L0_BOOK_CONSTANTS` 创作基因/锁律/世界刻度/原生样段/近 10 章声线漂移对照卡 + `L0` 体检与 `published >= 20` 旧书豁免 → `L1` 幕合同/热态/不可逆账 → `L2` 本幕连续正文，支持 `budgetTokens`/`maxActHan` 从幕首渐进降级为末段摘录 `extractMeaningfulTail` 及 `noProse` → `L3` 召唤实体/规则/四层知情/伏笔 + 修复单字子串误配 + `overdueForeshadowing` → `L4` 本章轻纲）与悬空引用 Lint；
  - 重写 `import-parse.ts` + 新增 `import-numerals.ts`：两遍序号连续性切章（全角/财务/口语中文数字、卷内重编号偏移、序言/番外无损落盘、`onDuplicate: "refuse" | "suffix" | "sequential"`、`prefaceMode`、`stripNotes`、`publishedThrough` 与 200 MB 上限）；新增作品级检查命令 `inspectWorkCommand` 与导出预检 `strictHygiene`/`includeExtras`；
  - 升级全部 9 套番茄 `SKILL.md`（写入 `phase:` 裁决序、三态互斥与跨态回跳），新增 `write-chapter/references/craft.md`、`_shared/serial-engineering.md`、审改 16 码手术表与 **4 篇跨题材黄金样本**（`revise-chapter/references/examples-*.md`），刷新 `assets/manifest.json`（78 份文件）。
- **后端契约、安全加固与全仓 `as = 0` 硬归零**（`apps/desktop/src/{shared,main,server,preload.ts}`、`scripts/`）：
  - 新增第 52 条单源只读命令 `fanqie.work.inspect`，扩展 `fanqie.context.preview` / `fanqie.work.{previewLegacy,importLegacy}` / `export.save` / `session.{send,new,handoff}` 契约并暴露 `SkillSummaryView.phase`；
  - 新增 `DesktopBridge.invokeWorkbench` 与浏览器安全运行时守卫 `isWorkspaceStatus` / `isDesktopEvent`（纳入 `[G-browser-safe]` 成为第 6 项浏览器安全入口），消除 `shared/ipc.ts`、`main/ipc/parsers.ts` 与 `renderer/state/web-bridge.ts` 全部剩余 `as` 断言，将 [any-baseline.json](scripts/any-baseline.json) 收紧至 **`as: 0`**（全仓 `any=0, !=0, !=:0, doubleCast=0, as=0, mainRawError=0`）；
  - 修复 `storage-health.ts` Windows 路径大小写/斜杠比对盲区（统一 `normalizePathKey`）、`web-server.ts` 监听端口冲突时释放定时心跳与运行期租约、`sse.ts` 断连早停与 `targets.ts` 优先采用 `updatedAt`。
- **浮岛工坊 5.0 三态驾驶舱、双轨自检与暗色主题级联修复**（`packages/ui/src/`、`apps/desktop/src/renderer/`）：
  - `AgentPanel` 新增番茄三态切换条（`构盘 · 写手 · 审改`）、分态指令行、技能阶段徽标、审改态一轮止损徽标与非阻塞轨 1 红线跨态跳转横幅；
  - 升级 `CompanionPreflightTab` 为轨 1 `[卫生/...]` 红线（可点击 `L{n}` 跳行闪烁 + 一键「送入审改态 · 一轮微创」）与可折叠冷静轨 2 `[生命力/...]` 雷达，`CompanionDrawer` `出稿` 签新增红点并支持窄屏 `Esc` 关闭；`DraftCompare` 新增改前/改后双轨增量徽章；
  - 新增 `ActDriftRadar.tsx`（按幕连读起收同质与跨章漂移雷达 + 「幕末结算与下幕排纲」主动作）与 `BibleVoiceCard.tsx`（L0 原生样段与近 10 章声线基准卡），`BibleThreadsTab` / `BoardPulseBar` / `CompanionDrawer` 接入逾期伏笔提醒，`NewTargetDialog` 接入全量两遍导入参数与阻断预览，`CommandPalette` 补齐按幕连读/出稿自检/三态切换快捷指令；
  - 修复 `packages/ui/src/tokens/semantic.css` 中 `:root, [data-theme="day"]` 位于 `[data-theme="night"]` 之后导致夜间「松烟暗房」主题被级联覆盖的关键缺陷，并将硬编码提示文案全部收敛至 `@zhizhang/ui/copy`。

## 5.3.0

### 拆除 `@zhizhang/workbench`、收口严格 `zhizhang/5.0`、四层测试体系与全量文档基线重构
- **重要兼容性说明（严格 `zhizhang/5.0` 存储收口）**（`packages/{core,agent,fanqie,toutiao}`、`apps/desktop/src/`）：
  - 全面移除 `zhizhang/4.0` 磁盘格式兼容（删除 `LEGACY_FORMAT_VERSION` 与 `isReadableFormat`），所有工作区、配置、设定集与会话记录均严格校验 `format === "zhizhang/5.0"`；
  - 移除 `state.sqlite` 历史 `sessions/*.json` 惰性迁入、`migrations` 表及旧版 9 文件设定集兼容迁移（`bible.read()` 收口为纯只读单文件 `bible/bible.json`），移除 2.x 头条旧体裁名映射与前端 `localStorage` 提案状态兜底（提案裁决唯一真源为 SQLite 驱动的 `chatStore.proposalDecisions`）；
  - 保留面向创作者的外部 TXT 旧书导入接管功能（`previewLegacyWork` / `importLegacyWork` / `splitLegacyChapters`）。
- **包拓扑瘦身与宿主扩展点强化**（`apps/desktop/`、`packages/`、`scripts/`）：
  - 拆除单一宿主消费的 `@zhizhang/workbench`（工作区包由 7 份收敛为 6 份）：51 条单源工作台命令契约迁入 `apps/desktop/src/shared/contract/`，稿纸编辑内核迁入 `apps/desktop/src/renderer/features/writing/editor/`，同步更新 `[G-browser-safe]`、`[G-layer]` 与 `[G-version]` 守卫；
  - `ModeRegistry` 新增 `workspaceDirFor` 与 `resolveCommandMode` 取代主进程 RPC 路由的硬编码前缀分支；`stage-desktop.mjs` 改为动态扫描 `packages/*/skills` 自动打包模式内置技能。
- **类型安全收紧、缺陷修复与超大 CSS 拆分**（`apps/desktop/src/renderer/`、`packages/fanqie/`、`scripts/any-baseline.json`）：
  - 修复 `proposal-apply.ts` 中 `fanqie.library.save` 在旧 `as TechniqueCard[]` 断言掩盖下缺失 `example` 字段的数据缺陷；扩展 `React.CSSProperties` 支持 `--zz-*` 变量并收窄 `web-bridge.ts` 参数校验，将全仓非 `const` `as` 断言基线由 `11` 收紧至 `7`；
  - 清理 0 引用死类型与死 CSS 规则，拆分 `settings.css` / `library.css` / `shell.css` 为 6 份职责单一文件（全仓 25 份 CSS 均 `<= 512` 行）。
- **四层模块化测试体系、工具链加固与核心文档重构**（`test/`、`scripts/`、`README.md`、`docs/`）：
  - 删除 17 份巨型平铺单测与 `.cache/zhizhang-test/` 磁盘编译缓存，重建 `unit` / `contract` / `integration` / `desktop` 四层测试体系（22 份套件 / 87 用例 + Node 24 原生 `module.registerHooks` 内存级 TS 加载器 `test/support/register-ts.mjs` + 共享 `harness.mjs`），动态校验 51 条命令 100% 契约覆盖与技能/工具防漂移；
  - 修复 `scripts/maintain/scope.mjs` 4 类增量映射盲区并加入自检测试；维护与发布脚本改用 `process.execPath` 直调本地 CLI 彻底消除 Windows `DEP0190` 警告；新增 `npm run clean`（`scripts/clean.mjs`）；全量重构 6 份单职责核心文档建立 `v5.3.0` 基线。

## 5.2.0

### `@zhizhang/agent` 独立内核拆出、`ModeAgentSpec` 插件化、技能与 UX 统一与工程瘦身
- **Studio UI/IA 与提示文案统一**（`apps/desktop/src/renderer/`、`packages/ui/src/copy/`）：
  - 统一工作台视觉系统、错误与状态反馈文案边界，消除重复状态切换与视图间硬编码文字分歧。
- **独立 Agent 内核与业务模式完全插件化**（`packages/{agent,core,fanqie,toutiao}`、`apps/desktop/src/{main,session}/`）：
  - 拆出零第三方依赖独立包 `@zhizhang/agent`（`packages/agent`），`apps/desktop/src/session/` 仅保留 3 份 PI 适配器文件（`pi-{adapter,messages,helpers}.ts`）；`SessionManager`、`ConversationStore` 等支持泛型 `TTarget extends ModeTarget`，通过 `[G-agent]` 严禁任何业务模式词；
  - 扩展 `ModeAgentSpec` 插件契约并完整由 `fanqieModule` / `toutiaoModule` 注入，清除 `session/`、`main/` 与 `compat.ts` 中散落的 `fanqie`/`toutiao` 硬编码、工具前缀猜测及未知模式静默回退；
  - 主循环与子代理分支统一收敛至 `runAgentLoop`（`packages/agent/src/loop.ts`），对齐 `MAX_TOOL_ROUNDS = 24`、周期-1/2 死循环守卫、收尾轮 tools 保留与 TTFT Fan-Out；
  - 新增 `isLengthContextOverflow` 严格区分上下文窗口超限与普通 `stopReason === "length"` 输出截断，普通截断完整保留已生成正文并追加续写提示而非触发错误恢复丢弃文本。
- **技能四层优先级、预加载、子代理默认挂载与资产单源化**（`packages/{core,agent,fanqie,toutiao}`、`scripts/assets.mjs`）：
  - 实现 4 层技能发现与能力槽解析（`user: 3 > workspace: 2 > external: 1 > builtin: 0`），`forkBuiltinSkill` 自动继承原 `command:` 接管能力槽，UI 命令入口统一切至能力槽命令；
  - 宿主直接将 `/skill` 预加载为 `<injected_skill>` 注入用户轮尾部并在 UI 投影与压缩摘要文本中透明剥离；压缩状态抽提识别预加载技能并通过 `<reinjected_skills>`（`≤ 3` 项、`≤ 12,000` 字符）保活；子代理省略 `skillIds` 时按 `defaultSubagent` 自动挂载默认技能；
  - 为 8 个内置 `SKILL.md` 补全显式 `references` 按需加载时机与正态工艺表述并启用 `[G-assets-trigger]` 门禁；`DEFAULT_TARGET_WORDS` 与 `TITLE_MAX`/`PASS_SCORE` 全量单源化。
- **守卫、测试与 `docx-worker` 构建收敛**（`scripts/`、`apps/desktop/`、`test/`、`docs/`）：
  - 清理过时守卫 `[G-runtime]` / `[G-brand]` / `[G-rules]` / `[G-assets]` 与 dead key `unusedExports`，同步升级 `.github/workflows/ci.yml` 基线比对，扩展 `[G-browser-safe]` 覆盖至 `@zhizhang/core/text` 与 `@zhizhang/workbench/contract`；
  - 清理过时 `V4.x` 测试标题与脆性源码字符串/历史键断言；
  - 统一 `buildDocxWorker()` 内联打包 `docx` 至单一 `apps/desktop/out/worker/docx-worker.js`（Web 与 Desktop 共用，Electron via `asarUnpack`），移除重复 worker 构建路径。

## 5.1.1

### 紧凑视口右栏抽屉体验修复与小屏桌面端全流程回归通过
- **紧凑视口（`< 1200px`）右栏抽屉防自弹遮罩**（`apps/desktop/src/renderer/`）：
  - `desktopStore` 初始化 `dockOpen` 时按当前视口宽度判断（`>= 1200px` 默认展开，`< 1200px` 默认收起），消除小屏笔记本与紧凑窗口打开作品时被全屏抽屉遮罩锁死左栏与稿纸的问题；
  - `Studio` 挂载及窗口由宽缩窄至 `< 1200px` 时自动收起覆盖抽屉，支持按 `Esc` 快捷关闭；在紧凑视口下点击产物卡跳转双稿纸对照（`openCompare`）时自动收起搭档抽屉，确保对照采纳界面直出可操作。
- **桌面端 E2E 紧凑屏覆盖**（`test/desktop/ui.spec.mjs`）：
  - 适配 `< 1200px` 抽屉开关交互并支持 `ZHIZHANG_E2E_WIDTH`/`ZHIZHANG_E2E_HEIGHT` 视口复现，保障 GitHub Actions Windows 虚拟机（`1024×768`）与本地宽屏双视口 6/6 全通过。

## 5.1.0

### 浮岛工坊 5.0 整体界面重构、品牌 SVG 印章、真实简介书架与文档体系收口
- **浮岛工坊 5.0 视觉与空间架构重构**（`packages/ui/`、`apps/desktop/src/renderer/`）：
  - 全新设计日间「宣纸书案 × 朱砂印泥（`#ebe6dc` / `#fcfaf5` / `#9f2f22`）」与夜间「松烟暗房 × 古金砂（`#0f1013` / `#17181d` / `#e5b363`）」双主题令牌，拓展全表面（`bg`/`paper`/`surface`/`desk`/`rail-dock`/`s1`/`s2`）WCAG AA ≥ 4.5 对比度自动化单测，并补齐 Windows 高对比度 `forced-colors` 令牌；
  - 温润纸纹桌案托起圆角稿纸浮岛（`16px`）与独立玻璃质感搭档浮岛，升级按钮微高光倒角与按压回弹手感、内凹槽分段开关与 `[查找 | 编辑正文]` 立体拼接按钮组（含内嵌键盘焦点环）；
  - 重绘 24×24 几何品牌 SVG 印章（经纬织页 · 笔锋印章 `BrandMark`），同步升级桌面端 `branding/icon.svg` 与六档分辨率 `branding/icon.ico`、Web 预览内联 SVG Favicon 及 `role="img"` / 装饰态无障碍语义。
- **极简全局图标轨、纯净书架与指令行式 Agent 面板**（`apps/desktop/src/main/services/targets.ts`、`apps/desktop/src/renderer/features/`）：
  - 左栏重构为 `56px` 全局图标轨 + `236px` 纯净书架，彻底移除左栏与项目总览的假书封面，改为并行读取清洗 `plan/premise.md` 展示真实两行作品简介（支持剥离 YAML frontmatter、Markdown 语法、通用标题标签与 Unicode 码点安全截断，同步接入项目总览检索）；
  - 右栏 Agent 欢迎页由 2×2 卡片升级为高密度 Raycast 风格指令行（动作名 + 等宽 `/skill` 标签），对齐默认宽度 `364px` 消除拖拽首帧跳变。
- **全视图巡检与发布前工程收口**（`apps/desktop/`、`scripts/`、`.github/workflows/`）：
  - 修复按幕连读、双稿纸对照与 Agent 卡片内 `--zz-bg` 穿帮及按幕顶条按钮折行；修复设置弹窗 `.zz-dialog__surface` 滚动链断裂、首启弹窗多余标题栏、`ProjectHub` 统计栏 `@layer` 覆盖失效、下划线分段控件外框泄漏、设定集热态卡嵌套 `<button>` 无障碍缺陷、编辑态重复伴写按钮及头条已交稿态孤立分隔线；
  - 新增 `[G-version]` 全仓版本一致守卫，优化 `verify-release.mjs` 与 `ci.yml` 在 Web/Desktop 双构建后统一核验 `maintain invariants`，清理未使用的 `__WB_VERSION__` 与 `app.mark` 遗留定义。
- **文档体系重构**（`README.md`、`docs/`）：
  - 严守 6 份单职责文档架构（`[G-docs]` + `[G-links]`），全面重写 `docs/USER-GUIDE.md` 并同步刷新 `README.md`、`docs/ARCHITECTURE.md`、`docs/WRITING.md`、`docs/STATUS.md` 至 `5.1.0` 浮岛工坊 5.0 实态，消除跨文档重复与版本漂移。

## 5.0.1

### 全项目统合梳理优化、CI 干净环境修复与类型/CSS/文案收敛
- **CI 干净环境与维护工具链修复**（`test/`、`scripts/`）：
  - 修复 `test/engine/web-and-security.test.mjs` 直接导入未构建 `packages/core/dist/fs/index.js` 导致无 `dist/` 干净环境 CI 单测失败的问题；
  - 激活 `scripts/guard.mjs` 对非 const `as` 断言上限的强校验并将基线收紧至 `11`（由 15 降为 11），修复 `scripts/maintain/parsers.mjs` 连字符守卫码解析盲区与 `scripts/maintain/scope.mjs` 对 `apps/desktop/src/*.ts` 根级文件的变更映射，内联孤立脚本 `scripts/runtime-assets.mjs`。
- **后端、核心与领域引擎统合瘦身**（`packages/{core,fanqie,toutiao,workbench}`、`apps/desktop/src/{main,session,server}`）：
  - 新增浏览器安全模块 `@zhizhang/core/text` `safety.ts`（统一 Windows 保留名、控制字符、`escapeRegExp` 与 UTF-16/UTF-8/GB18030 自动解码 `decodeTextBytes`）与 `@zhizhang/core/fs` `isPathInside`/`isPathInsideAnyRootAsync`，收敛全仓 12 处重复路径包含与编码校验逻辑；
  - 统一 `web-server.ts` 13 处重复错误响应（`sendError`）与 `http-io.ts` 流式/gzip 传输；彻底清零 `authPath`、`HostPlatform.exportDir`、`RpcDispatcher.channels`、`WebAuth._url`、`RulesBridgeOptions.signal`、`workbench/editor/drafts-node.ts` 及未用导出与孤立子路径。
- **前端组件、状态订阅、原语与样式统合**（`apps/desktop/src/renderer/`、`packages/ui/`）：
  - 抽取共享 `ManuscriptPane` 与 `countNonWhitespaceChars` 统一番茄 `ChapterReader` 与头条 `ToutiaoDraftPanel` 稿纸壳体，重构 `useReaderFind` 消除多余状态同步渲染；
  - 导出并接入 `useDesktopShallow`/`useChatShallow`，大幅减少 `AgentPanel`（15→2）、`LeftRail`（12→1）与 `CenterBar`（10→1）高频订阅并惰性计算失败重试消息；`FanqieState` 透传 `buffer` 消除 `BoardPulseBar` 冗余快照 RPC 与陈旧状态，`useBibleCenter` 消除写入双拉并按需加载 `learning`，为 `TechniqueEditorPanel` 补齐 `useRequestGuard`；
  - 全仓 4 处手写分段切换统一迁移至 `<Segmented>` 原语，简化 `AgentComposer` 浮层状态机并补齐非 Chromium 浏览器 `field-sizing` 自动撑高回退；清理死 CSS 类、冗余 1:1 令牌别名与 27 处废弃文案键。

## 5.0.0

### v5 全面架构重构：更少代码、更高性能、SQLite-first `zhizhang/5.0` 存储与纸感极简 4.0
- **存储内核演进至 `zhizhang/5.0`（100% 无损自动迁移 `zhizhang/4.0`）**（`packages/core/src/index-db/`、`packages/fanqie/src/bible/`、`apps/desktop/src/session/history.ts`）：
  - 引入 5s 空闲回收（`.unref()`）的跨实例 SQLite 温连接池，前置 `busy_timeout = 5000` 并以 `BEGIN IMMEDIATE` 事务初始化 Schema；区分可重建索引（`rebuild`）与持久状态库（`quarantine`），`state.sqlite` 损坏时改名隔离为 `.corrupt.<ts>` 绝不删库，`openWorkspace` 切换工作区前主动释放旧句柄；
  - 会话全面升级 SQLite-first 存储（`state.sqlite` Schema v5），紧凑 JSON 入库并裁剪冗余 SDK `raw` 字段，历史 `sessions/*.json` 按 `targetKey` 单飞无损迁移（`DO NOTHING` 防覆写）；
  - 番茄设定集由 9 份分散 JSON 收敛为单文件原子写入 `bible/bible.json`（单次 `stat` 缓存签名），旧版 9 文件首次读取按目录单飞 + 写锁 + 锁内复查无损迁移并归档至 `bible/.legacy-v4/`，只读模式与 `EACCES`/`EROFS` 仅内存合并零落盘；
  - 全局收敛为 `ConcurrencyLimiter`（含 `NaN` 守卫）与单例 `defaultLockService`，删除 4 个死代码模块，测试耗时由 ~45s+ 提速至 **~4.8s（提速 ~8–9×）**。
- **Agent 内核与领域引擎全面加固**（`apps/desktop/src/session/`、`packages/fanqie/`、`packages/toutiao/`）：
  - 压缩摘要 `mergeStrings` 改为保留最新项、摘要合成显式关闭思考（`thinking: "off"`）、新增压缩冷却防止无效循环，同步完善 `drainSteering` token 记账与循环守卫重置；
  - 6 步滑动窗口工具熔断同时覆盖周期-1 与周期-2 振荡，收尾轮空文本自动回退结构化中文进度摘要，子代理同步接入死循环守卫、12 KB 输出上限与外部技能适配桥；
  - Shared-Prefix Fan-Out 预热升级至真首字到达（TTFT `onFirstActivity`，跳过 HTTP `start` 响应头等待真实 Prefill 完成），取消 8s 错峰睡眠定时器并在中止时提前退出；子代理返回前对 `summary` 做 8,000 字结构化限长杜绝 16 KB 截断破坏 JSON，持久化 `title`/`status` 并补齐 `tt_draft_stage` 产物卡投影；
  - 70 张内置技法卡外部化为 `builtin-techniques.json` 并预构建 bigram 倒排检索索引（返回 `cloneCard` 防缓存污染）；L5 长书早期章节检索升级为 FTS5 `bm25` 相关性排序 + SQL `position < cutoff` 过滤并合并入全量摘要池，统一 `diagnostics.utilization` 为 `0..1` 比例与 `budget` 口径；头条 `readArticleRowCommand` 并行读取加速列表渲染。
- **统一单通道 RPC、网络与导出安全边界收口**（`apps/desktop/src/{preload,network,exports}.ts`、`apps/desktop/src/main/ipc/`、`apps/desktop/src/server/`、`packages/workbench/src/contract/`）：
  - 38 条 Electron IPC 通道收敛为单一复用 `zhizhang:rpc` 通道（Preload 精简至 `1.7 kB`）；
  - `idField` 统一拦截路径穿越、控制字符、Windows 保留设备名与尾部点/空格；`readSource` 统一经 `createPinnedPublicFetch` 并在所有非 2xx / 重定向 / 超限分支显式取消响应流与销毁连接池，精准区分 DNS 解析失败（`network.proxy`）与内网拦截；
  - Web 预览 SSE 升级 `createRequestGuard` O(1) 鉴权并在登录驱逐旧会话时联动 `pruneUnauthorized()`；`docx-worker` 彻底拆离主进程首包并通过 `asarUnpack` 纳入 `package.json` 保障 ESM 打包态零回退。
- **前端深度整合、流式渲染优化与 CSS 3 层原生级联**（`apps/desktop/src/renderer/`、`packages/workbench/`、`packages/ui/`）：
  - 彻底溶解 `packages/workbench/src/{client,adapters}` 并入桌面端 `features/writing/`，`@zhizhang/workbench` 成为 100% 无头纯契约与编辑内核；彻底消除 `RAIL_LIST_SLOT_ID` `createPortal` 与目标切换 `newChapterOpen` 竞态；
  - 引入 55ms 流式节流 + 分块 memo `StreamingRich`（修复多行围栏与流式段落间距）+ rAF 滚动合并 + `SourceEditor` `useDeferredValue` 查找 + CSS `field-sizing: content`；新增 `resourceCache` 并在 `desktop.workbench()` 写命令返回时按 `COMMAND_POLICY` 自动精准失效，统一集中 `dispatchSkill()`；
  - 修复 `ActContinuousReader` 增量连读双触发与翻页跳顶、`LeftRail` 走 `switchView` 遵守 `canLeave()` 守卫、`ChapterReader` 只读态拦截、双端 `SourceEditor` 切换重挂载与 `ChapterList` 键盘焦点同步；
  - 全仓 CSS 由 38 份精简至 **22 份**（每份 `< 600` 行），建立 3 层原生级联 `@layer primitives, layout, features;`（修复响应式分栏断点跨层覆盖与重复选择器），清理冗余 UI 令牌并统一 `useSystemDark()`。
- **构建与维护工具链升级**（`scripts/`）：
  - 抽取共享构建基座 `build-shared.mjs` 与 `vite-plugins.ts` 恢复 `tsc -b` 增量构建，`maintain` 并行执行 9 阶段体检；AST 守卫升级禁止 `doubleCast === 0` 并修复测试 TS 加载器传递缓存陈旧问题；
  - 全仓净减 26 份源码文件与 16 份样式文件，全量通过 `maintain doctor --build` 9/9（0 错 0 警）、`131/131` 单元与引擎集成测试（V8 行覆盖 60.83%）、`5/5` Web E2E 与 `6/6` Electron E2E（含 `axe-core` 无障碍校验）。

## 4.3.0

### Skill 可插拔通用兼容层、以稿纸为中心的统合交互与内核轻量化补强
- **可插拔 Skill 通用兼容层**（`packages/core/src/skills/`、`apps/desktop/src/{main,session,renderer/features/library}/`）：
  - YAML Frontmatter 支持块标量（`|`/`>`）多行字段、嵌套元数据容忍与 `allowed-tools`/`argument-hint`/`disable-model-invocation` 社区别名，非内置技能支持无头正文自动推断；外部目录缓存签名覆盖直属子目录（`docs/`/`prompts/`/`references/` 等），修改参考切片即时生效；
  - 新增 `compat.ts` 兼容适配层：打破 `references/` 子目录限制兼容技能根目录任意相对 `.md` 与正文 Markdown 链接，支持内置/外部挂载目录（`extraDirs`）/随书 `.zhizhang/skills/`/用户目录四层发现与单技能 `disabled` 热插拔启停，自动透出格式解析诊断并在 `skill_load` 时为外部通用技能注入织章沙箱原子工具映射桥；`SkillsPanel` 支持单文件/文件夹一键导入、目录挂载与热插拔启停开关。
- **以稿纸为中心的统合交互、版本时光机与出稿自检**（`apps/desktop/src/renderer/`、`packages/fanqie/`、`packages/workbench/`）：
  - `CenterBar` 统合当前作品工作面切换（`正文 · 按幕连读 · 大纲 · 设定 · 对照`）并精简左栏导航；
  - 升级四合一 `CompanionDrawer`（**本章**章纲/幕承重墙/热态现场、**设定**全量检索与一键 `@` 挂载、**版本**基于第 51 条只读命令 `fanqie.chapter.history` 的历史快照 diff 时光机与无损恢复 + 脏稿切换保护、**出稿**机械体检/自定义违禁词扫描/番茄纯净正文一键复制）；
  - 提案决定随 `ConversationFile.proposalDecisions` 持久化，多张非冲突提案支持一键批量确认（同步旧状态缓存并透出部分冲突提醒）；指挥舱顶栏默认收拢模型与缓存遥测（设置按需常驻），输入区感知编辑器未保存脏稿；全局 25 份样式与基础包样式纳入原生 CSS `@layer primitives, workbench, layout, features, overrides` 五层级联治理。
- **轻量内核防呆补强**（`apps/desktop/src/session/{tools,turn-runner}.ts`）：新增 `advanceLoopGuard` 对连续 3 轮相同签名/报错的重复工具调用提前熔断并提示模型收束汇报；流中实时纠偏（`session.steer`）自动重置熔断计数。

### 薄统合维护层、跨层不变量与运行期诊断闭环
- **统合维护命令行入口**（`scripts/maintain.mjs`、`scripts/maintain/{scope,invariants,parsers,runner}.mjs`）：保留现有 `node:test` + Playwright + `guard.mjs` 底座不变，新增 `npm run maintain`（非短路全量体检 `doctor` 并导出 `.cache/maintain/report.json`）、`npm run maintain:changed`（按 Git 改动范围精准映射最小回归集）、`npm run maintain:watch`（500ms 防抖串行增量监听）与 `maintain logs`（异常事件聚合）。
- **跨层不变量守卫与零构建告警**（`scripts/maintain/invariants.mjs`、`packages/workbench/src/editor/drafts-node.ts`、`apps/desktop/vite.web.config.ts`）：自动校验 `index.css` / `App.tsx` 与编译 CSS 产物的 5 层 `@layer` 单调顺序、阻断 Vite `configLoader` 扩展名告警与 Rolldown `node:*` 浏览器外部化告警（物理拆出 `@zhizhang/workbench/editor/node` 隔离 Node 草稿后端），并接入 `ci.yml` 与 `verify-release.mjs`。
- **运行期错误闭环与 E2E DOM 守卫**（`apps/desktop/src/renderer/app/crash.tsx`、`test/desktop/invariants.mjs`、`test/unit/maintain.test.mjs`）：新增 `diagnostics.report` IPC 通道将 `RootErrorBoundary`、`unhandledrejection` 与 `window` `error` 去敏写入主进程诊断日志并随诊断包导出；Playwright E2E `afterEach` 新增 `assertNoDuplicateTestIds` 拦截页面重复可见 `data-testid`。

### 全栈数据安全、裁决闭环、事务恢复、安全边界与 AST 守卫加固
- **正文与提案数据防丢失**：
  - `saveChapter` 新增 `createOnly` 与 `allowEmpty` 双闸、大小写不敏感同号冲突拦截（防 Windows 文件系统别名静默覆盖）、非空覆空二次确认（撤销操作自动放行）及写锁内 `history/` 覆盖前快照（单章最多保留 20 份）；`chapter.create` 提案与 `NewChapterDialog`、`createChapterFromOutline` 均接入 `createOnly: true`；`ProposalCard` 将 `fanqie.chapter` 纳入高危确认并校验更新基线；`dissect-source` 与 `takeover-book` 补齐防提示词注入的数据/指令隔离规则。
- **作者裁决链与设定集冲突保护**：
  - `reviewChapter`、`finalizeChapter`、`acceptCandidate` 强制校验版本基线 `base`（缺失或过期一律拦截）；`stageCandidateDraft` 校验 `candidateId` 路径沙箱边界；`publishedThrough: ""` 支持清空已发章标记；
  - 修正 `detectOpConflict` 跨章正常演进与 `settlement` 合并误报；`BibleStore.decide` / `decideMany` 在采纳时重算冲突并默认跳过冲突项（需显式 `overrideConflict` 才可强制覆盖），`BibleCenter` 标明冲突徽标并把冲突项排除在批量采纳之外；`ProposalCard` 补齐 13 类提案展示字段、折叠完整 JSON 载荷预览与部分冲突跳转提示。
- **功能正确性与合章崩溃恢复**：
  - 修复 `takeover-book` 与 4 份技能参考切片的工具/范围漂移及 `/health` 命令映射，新增全仓 `SKILL.md` + `references/*.md` 契约防漂移单测；
  - `ActContinuousReader` 移除 16 章硬截断改为 20 章分页增量连读；`lifecycle.ts` 存稿续航与 `computeSerialBuffer` 统一为已发章后连续定稿口径；头条 6 处标题计数统一为 `Intl.Segmenter("zh-CN", { granularity: "grapheme" })` 并收紧 CSV 引号、行列齐整与表头公式转义；
  - `SessionManager` 消除温/冷启动 `resolveSlot` 并发竞态并串行化新建/删除；`history-parse.ts` 对损坏节点安全回退并上报会话级告警，压缩保留完整 `loadedSkills` 并集；`mergeChapters` 升级为带随机后缀不覆写备份、`next-bible.json` 预计算、`pending.json` 状态机与 `storage-health` 续尾/回滚两阶段事务；同步修复 `write-lock` `realpath` 规范锁键、Level-3 默认截断、候选稿单意图落盘与 `domain/plan.ts` 幕 ID 去重。
- **Web 预览、配置存储与诊断脱敏安全加固**：
  - Web 预览在回环绑定下默认校验 `Host` 白名单防 DNS 重绑定（支持 `ZHIZHANG_WEB_HOST` 与 `ZHIZHANG_ALLOWED_HOSTS`），修复多跳 `x-forwarded-proto` 取最右值与未知 `/api/*` 返回 JSON 404；鉴权支持 Bearer 与 Cookie 并存不互相遮蔽；SSE 缺口/服务端重启下发 `event: resync` 驱动前端全量补偿；Web 鉴权探活失败进入错误重试态，非回环 `http://` 填密钥给出安全警示；`settings.save` 与 `app-runtime` 在 Web 预览模式下强制校验 `skills.extraDirs` 工作区沙箱边界；
  - `ConfigService.saveModels` 改为内存预加密、先落 `secrets.bin` 再写 `settings.json`（失败回滚 `secrets.bin` 且不污染内存），加密不可用时告警且 `reset()` 同步清理磁盘密文；诊断脱敏补齐 Gemini/GitHub/Slack/JWT/智谱密钥、URL 凭据与查询参数、正斜杠/UNC/`file:///` 路径与 `WeakSet` 防环；`zhizhang-mcp.mjs` 校验 `work.json` 与 bundle 时效；头条指标导入设长度与条数上限。
- **单遍 AST 守卫升级、工程卫生与测试补强**：
  - `scripts/guard.mjs` + `scripts/guard-ast.mjs` 升级为按 `.ts/.tsx` 精确选型的单遍 TypeScript AST 巡检（覆盖 `AnyKeyword`、`NonNullExpression`、明确赋值、非常量 `as`/尖括号断言、`throw new Error`、`.tsx` 全量中文硬编码、模块 `exports` 白名单与跨包相对路径逃逸），并新增 `test/unit/guard.test.mjs` 绕过自测与 CI PR 基线防放宽门禁；
  - `build-web.mjs` 构建前清理陈旧 `packages/*/dist`；`backup.mjs` 排除 `.zhizhang/{trash,drafts,index.sqlite*}`；`verify-release.mjs` 纳入 `test:e2e:web` 与 `maintain invariants`；修复 `desktop-app.test.mjs` `HostPlatform` 桩并强制断言 51 条命令成功路径 100% 覆盖；`web.spec.mjs` 升级为真实数字单调 `id` 断线重放断言与设置弹窗无障碍扫描。

## 4.2.0

### 写作工作室演进、前端全量体验升级与全仓整理
- **卸掉仪表盘写作惯性**（`packages/fanqie/src/{domain,bible,context,tools}/`）：
  - `ChapterOutlineSchema` 单一真源新增 4 档自然呼吸意图 `rhythmIntent`（`short_cliff | steady | buildup | climax`），`gateDraft` 弹性放宽短切悬停与重场爆发章长窗口并兼容短篇测试字数；
  - `KnowledgeRow` 新增 `readerSeen`（读者已见）与 `provableEvidence`（可核验凭仗）补齐四层知情边界；`context_build` 起稿态注入章纲呼吸提示、L2「被动不变量」防贴纸声明，以及本书原生品味样段满 2 段后的自动锁止声明。
- **热态 60 行健康度、生命周期脉搏与零 `node:*` 工作室入口**（`packages/fanqie/src/{bible/hot-state,domain/lifecycle,studio}.ts`）：
  - 新增 `assessHotStateHealth`（52 行预警 / 60 行红线 / 滞后 `≥ 3` 章沉降提醒）与 `computeWorkLifecyclePulse`（`cold_start | golden_three | takeover_pending | serializing` 阶段识别、已发红线存稿续航天数、2 万/8 万/10 万/15 万字与 30/80/150 章节点）；
  - 新增浏览器安全出口 `@zhizhang/fanqie/studio`，`work_read(scope="overview")` 返回 `lifecyclePulse` 与 `hotStateHealth`，`propose_mutation(kind="work.settings")` 支持 `publishedThrough` 与 `dailyTargetChars`。
- **以「幕」为中心的工作台协同 UI**（`apps/desktop/src/renderer/`）：
  - 新增中栏「**去章题按幕连读 + 实时接缝透视**」视图（`ActContinuousReader.tsx`、`studio-reader.css`），接入 `ChapterActions` 与 `OutlineTreeView` 每一幕卡片；
  - 新增 `BoardPulseBar.tsx`（发布进度下拉与日更目标弹窗、存稿续航胶囊、非侵入式脉搏提示条），补全 `OutlineEditDialog` 的 `rhythmIntent` 与幕级承重墙五要素折叠编辑，并在 `BibleHotStateCard` 增加 `X/60 行` 徽标与一键「幕末归档沉降」入口；严守零新增 IPC 通道与零新增工作台命令（维持 50 条契约）。
- **前端与 UI 全量升级（美观程度 × 交互逻辑 × 设计理念）**：
  - **视觉系统收口**：修复按幕连读字体变量、外观设置预览塌缩、模型档位 64px 首列挤爆、大纲 6 指标 3 列/2 列响应网格错位、`<Segmented>` 选中态与「减少透明效果」开关；修复夜间模式层级反转并统一项目中心/圣经中心/技法仓与侧栏图底层次；解耦导航高亮色与机器运行蓝、消除卡片/弹窗双层描边发糊、将大纲树改为无重套盒的书册目录质感并让候选对照跟随用户阅读字体配置；
  - **写作心流与交互闭环**：`Ctrl+S` 升级为原地保存（不退出编辑态、保留 `Ctrl+Z` 撤销栈与光标，自动暂存与冲突基线持续有效），支持番茄编辑态行内改章名与开合双栏参考；修复看板切入连读自毁、跨章跳转取消守卫、打开对照未拦截脏稿、头条撤销采纳误调番茄 API、删幕后幕 ID 撞车、专注模式非工作台死胡同等全部 P0/P1 断层；全局通知升级为 `popover="manual"` 顶层胶囊，穿透原生 `<dialog>` 遮罩并支持展开详情；
  - **AI 协作安全、引导与头条平权**：`ProposalCard` 写入前校验 revision 并挂载可撤销快照、高风险操作增加红色危险确认、支持撤销取消的提案；`AgentPanel` 展示当前主模型并新增失败重试（保留技能指令）与模型设置快捷入口，补齐 `/` 与 `@` 浮层高亮与键盘滚动导航；模型连接新增 6 大常用服务商一键预设、高级参数折叠与副连接编辑修复；离线跳过引导持久化防反复弹窗；头条工作台补齐左栏 `+` 新建、新建选填标题、台账搜索/统计/状态芯片；全仓 UI 文案统一 AI 称呼为「创作搭档」并全面去除底层工程黑话。
- **灵感源高价值技能资产闭环与全仓深度清理**：
  - 新增番茄第 9 套标准技能 `takeover-book`（`/takeover` 旧书/生肉 TXT 五步接管），升级 `revise-chapter`（Ⅰ–Ⅳ 级手术面 + Retcon 四步清查）、`book-health` 与 `plan-book` 共享 `platform.md`（同步至 `2026-11-29` 基线），并在 `write-chapter` 挂载 6 份流派冷启动样稿切片（`samples-{urban,system,fast,steady,slow,firstperson}.md`）；
  - 清理约 830 MB 残留打包与测试缓存目录、全部未使用 UI 文案键、死 CSS 类与死令牌、过时工程注释，同步整理 `.gitignore`、PR 模板、发布工作流示例、收紧 `any-baseline.json`（`as: 14`），并全面重新归类刷新 6 份核心文档。

## 4.1.0

### 多会话运行槽隔离、按分支结构化纪元压缩、领域热态与 Skill 深度融合
- **同书多会话独立运行槽隔离与生命周期治理**（`apps/desktop/src/session/{manager,manager-ops,history,history-parse,turn-runner}.ts`、`packages/core/src/index-db/state-index.ts`）：
  - `SessionManager` 从单槽模型升级为按 `(target, conversationId)` 隔离的多运行槽架构，支持同书多会话并发执行、非阻塞切换/新开、定向中止及无参全目标中止（覆盖后台运行槽与启动中任务）；主回合网关 `scope` 细化至槽粒度，同书多会话在低并发配置下亦不互斥；
  - 全链路 `session.*` IPC 显式绑定 `conversationId`，新增 `session.manage`（重命名/归档/安全删除，受只读模式与运行态双重门禁守护）与 `session.handoff`；删除当前会话自动维护 `current.json` 指针一致性，杜绝已删会话 ID 复活；候选稿元数据记录 `sourceConversationId` 溯源；`state.sqlite` 升至 Schema v4；
  - 渲染层 [events.ts](apps/desktop/src/renderer/state/events.ts) 升级 `${scope}#${conversationId}` 防串台流缓冲，[chat-actions.ts](apps/desktop/src/renderer/state/chat-actions.ts) 引入统一异步游标锁、`sendMessage` 集中防重与 `actionPending` 单飞保护。
- **按分支结构化纪元压缩、CoW ID 保留与非破坏性跨会话 Handoff**（`apps/desktop/src/session/{compact,compaction-state,compaction-format,tree}.ts`）：
  - 压缩前零模型确定性抽取 `loadedSkills`、番茄/头条双模沙箱产物 ID（含 `tt_draft_stage` `file`/`qa`）、待决提案 ID 与最新 `session_checkpoint`，并折叠 `>1200` 字只读工具载荷后按 `fast` 档位增量合并为 `StructuredCompactionState`（附安全 Markdown 回退）；
  - `compactionState` 下沉至分支级（`ConversationBranchMeta`）避免分叉污染，`loadedSkills` 采用并集保活，`replaceActiveBranchWithSummary` 升级 Copy-on-Write 节点 ID 保留，`findSafeSplitIndex` 支持交接/压缩后首轮多工具溢出轮内切分；`buildHandoffSummary` 纯只读提炼 `<=400` 字跨会话交接胶囊而不篡改源会话纪元。
- **番茄热态真相源、意图感知上下文、纯 TS 诊断与 7 项核心 Skill 融合**（`packages/fanqie/`、`packages/workbench/`）：
  - 设定集新增 `BibleHotState`（`hot-state.json`）、`StyleContract.conversionLocks`、`hot_state.set` 与 `style.voice_sample`（去重 MRU 上限 4 条），由单一时间片助手 `hotStateAsOf` / `seamTimeJumpWarning` 贯穿查询、上下文与门禁；`BookAct` 扩展 6 项幕级承重墙字段；
  - 新增纯 TypeScript 确定性诊断工具集（`inspectSeam` 跨章接缝含沙箱候选稿直检、`tracePanels` 面板单调回退追踪、`compareStyleProfile` 阶段文风 X 光片、`auditBookRefs` 溢出引用审计），接入 `quality_gate(scope: "seam" | "panels" | "profile_compare" | "audit_refs" | "act")`（含按幕 4 问验收清单）；`context_build` 新增 `purpose`（`draft` / `review` / `revise` / `plan`）意图分层，起稿态直注热态账与原生品味样段并隐藏负面禁令清单；
  - 抽出零 `node:*` 浏览器安全单一真源出口 `@zhizhang/fanqie/schemas`（`BIBLE_OP_TYPES` 与同源卷/幕/章纲输入 Schema），统一供 `workbench` 契约与 `proposal-apply.ts` 复用；同步升级番茄 7 项核心技能并新增 5 份 Level-3 按需参考切片（含 35 题材读者契约与四层机制拆书指南）。
- **工作台双向协同 UI**：
  - 指挥舱解锁忙碌态切换/新开会话，展示会话类型标签、后台忙碌标记、压缩纪元徽章与一键交接/删除；划词工具栏新增番茄一键「存为品味样段」；设定集顶部新增可折叠 `BibleHotStateCard` 与 `/ledger` 同步入口；大纲看板展示幕级承重墙与一键「按幕验收」；
  - 全量通过 `npm run check`（`367` 份 TS/TSX、`any=0`、`as=14`、`main=0`、`unused=0`、0 `[G-size]` 提示）、`npm run assets -- check`、`112/112` 单元与引擎集成测试、`5/5` Web E2E（含 axe-core）与 `6/6` Electron 桌面端 E2E（含 axe-core）。

## 4.0.0

### 破坏性代际升级：统一 PI Agent-Native 写作内核与 4 层 KV-Cache 缓存架构
- **彻底告别硬编码流水线，全面转向单一 PI Agent 内核**（破坏性升级，磁盘格式升至 `zhizhang/4.0`，零旧版兼容包袱）：
  - 彻底移除 `WorkflowService`、`StageRunner`、`RunStore`、`runStreamStore`、7 条 `workflow.*` IPC 通道与全部旧 `pipelines/` 目录，由统一 Lead Agent + 标准 `SKILL.md` + 5 类专家子代理（`researcher` / `reviewer` / `drafter` / `extractor` / `planner`）+ 正交原子工具集驱动全部创作流；
  - 彻底将 6 角色模型绑定收口为 **2-Tier 架构**（`primary` 主模型 + 可选 `fast` 轻快模型，未配置自动回落 `primary`），并新增 `engine.collaborationMode` 双协作档位（`standard` 标准审慎 / `flow` 心流流畅）。
- **4 层字节稳定 KV-Cache 前缀引擎与 Shared-Prefix Fan-Out**（`apps/desktop/src/session/{prefix-engine,turn-runner,subagent-runner,subagent-branch}.ts`）：
  - Tier 0（字典序 `ToolSpec[]` + Lead Agent 宪法 + 模式规则 + Level-1 轻量 Skill 索引）与 Tier 1（会话首轮冻结的 `conversation.frozenAnchor`，中途永不原地修改）全程逐字节恒定；
  - Tier 2 按需注入 `skill_load` 结果、子代理摘要与 `<workspace_delta>` 动态增量，Tier 3 聚焦当前焦点/选区/`@` 引用；默认启用 `cacheRetention: "long"`（1h 缓存），收尾轮严禁清空 `tools`（改以尾部文本指令收束），彻底杜绝缓存前缀失效；
  - 多路线并行起稿采用 **Shared-Prefix Fan-Out**（分支 0 率先起跑预热缓存，其余分支复用完全一致的 `system + tools` 前缀并按需错峰并发），实时推送 `cache_stats` 遥测并展示 KV-Cache 命中率胶囊。
- **标准 `SKILL.md` 三级渐进披露体系**（`@zhizhang/core/skills`、`packages/{fanqie,toutiao}/skills/`）：
  - 将全部 `profiles/` 与 `stage-map.json` 迁移重构为行业标准 `SKILL.md` 目录结构：番茄内置 8 套技能（`write-chapter` / `review-chapter` / `revise-chapter` / `plan-book` / `plan-outline` / `extract-ledger` / `book-health` / `dissect-source`）与 3 套垂直风格包（`urban-fast` / `mystery-noir` / `ancient-female`），头条内置 4 套技能（`tt-plan` / `tt-write` / `tt-polish` / `tt-deliver`），并支持 `~/.zhizhang/skills/` 用户自定义技能、派生内置技能与在线编辑器；
  - 单源命令契约收敛为 **50 条**（以 `skills.{list,get,save,fork,delete}` 替代旧 `profiles.*`，新增 `fanqie.plan.promote` 与 `fanqie.chapter.review`，移除 `library.dissect` 及 5 条冗余列表/直写导出命令）。
- **正交原子工具集与沙箱裁决闭环**：
  - 番茄收敛为 **10 个原子工具**（`work_read` / `chapter_read` / `bible_query` / `work_search` / `context_build` / `quality_gate` / `draft_stage` / `plan_stage` / `patch_propose` / `propose_mutation`）；头条收敛为 **7 个原子工具**（`tt_read` / `tt_search_ledger` / `tt_quality_gate` / `tt_plan_stage` / `tt_draft_stage` / `tt_patch_propose` / `tt_propose_mutation`）；全局装配 **4 个通用工具**（`skill_load` / `subagent_run` / `canvas_focus` / `session_checkpoint`）；
  - 正式真源绝不静默写盘：正文起稿/修订落沙箱 `candidates/` 或 `drafts/`，全书规划落 `plan/proposals/`，全部高权变更统一经 `propose_mutation` / `tt_propose_mutation` 产出 **13 类内联 `ProposalCard`** 交由作者一键确认；本地只读 MCP Server 严格过滤写工具与 `hostOnly` 工具。
- **PI 树状会话（Tree Session）与执行中实时纠偏（Mid-Stream Steering）**：
  - 会话文件升级为 `zhizhang/4.0` 树状结构（`nodes` + `activeLeafId` + `branches`），支持任意消息节点一键分叉（`session.fork`）与分支切换探索不同剧情走向；
  - 新增 `session.steer` 通道，在 Agent 执行多轮工具调用期间支持作者随时插入实时纠偏指令并在工具轮次之间无损注入。
- **纸感极简 3.0 界面重塑（Paper-Minimal 3.0）**：
  - 移除右栏旧「流水线 / 本章」标签页、顶部 SVG 仪表盘与复杂流水线配置表单，升级为 **380px 统一 Agent 指挥舱**：内置 `/` 斜杠技能面板、`@` 章节引用、KV-Cache 命中率胶囊、`SubagentTraceCard` 多分支进度追踪、`ArtifactCard` 沙箱产物一键对照跳转、`ProposalCard` 13 类确认卡与 Fork/Steer 交互；
  - 将 `DraftCompare` 彻底解耦迁入 `features/canvas/` 直接读取本章沙箱候选稿多路线对照；左栏保持极简并在技法仓库新增「技能」标签页（`SkillsPanel`），命令面板（`Ctrl + K`）直达全部 `/` 技能；
  - 全量通过 `npm run check`（`as=14`、`any=0`、`unused=0`、0 `[G-size]` 提示）、`npm run assets -- check`、`109/109` 单元测试与引擎集成测试、`5/5` Web E2E（含 axe-core）与 `6/6` Electron 桌面端 E2E（含 axe-core）。

## 3.4.0

### 体验精简、Agent 对话提案填表与工程架构全量加固
- **Agent 对话核心入口与内联提案确认卡（`ProposalCard`）**：新增 5 个零落盘副作用的提案工具（`fanqie_propose_bible` / `fanqie_propose_outline` / `fanqie_propose_chapter` / `fanqie_propose_work_settings` 与 `toutiao_propose_source`），支持作者通过自然语言对话整理设定集（人物/物品/地点/势力/规则/术语、伏笔、状态）、章纲、章节、作品设置与头条素材，聊天流内联渲染结构化确认卡，点击「确认写入」经单源命令一步落盘生效，严守「AI 起草，作者裁决」边界。
- **写作主界面渐进式三栏减负**：右栏改为默认单卡并以「写作助手」对话为首页（移除上下分屏挤压、多会话才显切换下拉、上下文条 `≥ 60%` 按需出现、移除冗余任务单抽屉）；中栏移出写作态顶部仪表盘横条（移至「看板」视图），番茄/头条稿纸工具栏收敛为主按钮 + 「更多…」菜单（收纳双栏参考与次要流转）；流水线表单将换章、修稿模式、半章续写、黄金三章、写作任务单、前章候选与上下文透视统一收进折叠「高级选项」。
- **后端、MCP 与双宿主安全/可靠性修复**：
  - `ToolSpec` 新增 `hostOnly?: boolean` 元数据，无头 MCP Server 彻底隔离 `fanqie_open_compare`、`fanqie_prefill_brief`、`fanqie_suggest_patch` 与全部提案卡工具；提案工具缺参改抛 `AppError` 避免 `executeTool` 覆写 `ok: true`；
  - 修复 `clearStaleLock` 清理同 PID 泄漏锁（`samePidLeaked`）、`ConfigService` 先原子落盘再提交内存状态、`WorkspaceService.takeOver()` 补跑 `ensureLayout()`、`BibleStore` 读后二次签名核验与随机 nonce 意图 ID，以及 `RunStore` 索引化 `listPaused`/`listAllSummaries`；
  - `electron-builder.yml` 通过 `asarUnpack` 解包 `docx-worker.js` 使打包态 Electron 真正走 `worker_threads` 导出；Web 预览补齐 SSE 单调事件 `id:` + 128 条 `Last-Event-ID` 重放环、代理 `X-Forwarded-For` 限流、缺失 `Content-Type` 拦截、随机导出 nonce 与 `SIGINT`/`SIGTERM` 优雅释放租约；`contextTokens()` 计入工具 Schema 并在工具循环内触发自动压缩，移除跨模式提示词泄漏。
- **前端状态隔离、包体瘦身与无障碍修复**：
  - 新增 `runStreamStore` 按帧批处理流水线流式分片、下沉 `AgentStreamBubble` 叶组件隔离 60fps 重渲染；固定头条 `<Studio key="toutiao">` 切文零重挂载；补齐 `controller`/`events`/`useFanqie`/`useToutiao`/`OutlineBoard`/`BibleCenter`/`LibraryPanel`/`TechniqueEditorPanel` 竞态与草稿防覆盖保护；
  - `dashboard-svg.ts` 改用零依赖原生 SVG 彻底移除 `d3` / `@types/d3` 依赖，配合 `StudioDashboard`/`OutlineBoard`/`SplitReferencePane`/`ToutiaoLedger`/`MarkdownPreview`/`paper-fonts` 按需懒加载，核心 `Studio` 块瘦身超 57%；修复 `Dialog` 拖拽防误关、`CommandPalette` 焦点恢复、`useShortcuts` 互斥、`LeftRail` 系统主题监听与 `ChapterList`/`ArticleList` 方向键导航。
- **CI、测试体系与全仓清理**：修复 `ci.yml` `paths-ignore` 误跳过运行时方法论 `.md` 文件的缺陷并补充 `package` 阶段 Electron 缓存；新增 Web 预览模式 Playwright E2E（`npm run test:e2e:web`，覆盖口令门禁、提案卡入库、SSE `Last-Event-ID` 断线重放与无障碍扫描）并接入 Linux CI；Electron E2E 补充提案卡端到端入库校验；优化 `npm run test:coverage`（切换至 `.cache/zhizhang-test` 输出真实 TS V8 覆盖率）并补齐 `runStreamStore`、`user-assets`、拆书 `dissectPipeline` 正向闭环、头条微头条/故事型 QA 返工等 15 套件 119 项自动化测试；卸载 `d3`/`@types/d3` 精简 70 个传递依赖，启用 `apps/desktop` 增量 TS 编译与 MCP 预构建，统一 `retryFsOp` / `normalizePathKey` / `ModeModule` 模式规则与方案解耦，实现重入式 SQLite 句柄复用与 `BibleStore` 冻结零深拷贝读缓存，头条接入统一稿纸 `Ctrl+F` 查找与滚动位置记忆，设定集切换保持左栏章节列表常驻，补齐 `≤ 960px` 抽屉式右栏响应式与 `<Field>`/`ArticleList`/旧书文件选择器，全仓清零 `[G-size]` 超行提示。

## 3.3.0

### 后端性能、SQLite/FTS5 侧车索引与依赖瘦身
- **增量 SQLite + FTS5 侧车索引与 L5 实盘检索**（`@zhizhang/core/index-db`、`packages/fanqie/src/pipelines/chapter/early-retrieval.ts`、`packages/core/src/fs/atomic.ts`）：基于 Node 原生 `node:sqlite` 与 CJK 2-gram FTS5 为作品章节与运行/会话元数据建立短期事务型侧车索引（`.zhizhang/index.sqlite`，即开即关防 Windows 文件锁、损库自动重建、只读目录自动回退扫描）；彻底激活番茄 L5 远期章节检索，并支持自定义非 `ch-NNN` 章 ID，配合 L3/L6 预算优先级排序提高长篇记忆召回精度。
- **共享设定集缓存与前端实时时间片**（`packages/fanqie/src/bible/cache.ts`、`packages/fanqie/src/bible/view.ts`）：新增 `bible.read()` 跨模块签名 LRU 缓存与 `fanqie.bible.decideMany` 批量决策命令（单源契约共 58 条）；前端直接复用纯函数 `asOfBible` 切换历史时间片，并锁定历史快照视图为只读。
- **Prompt Caching、非阻塞导出、合章与服务传输优化**：
  - 全链路流水线与只读助手打通静态前缀/动态后缀分界，命中 `system` 缓存前缀降本提速；
  - 移除未使用的 `@earendil-works/pi-coding-agent`，依赖图瘦身 23 个包、清零 `npm audit --omit=dev` 高危/严重通告；
  - Word `.docx` 导出接入 `worker_threads` 并行打包并在 `.asar` 打包态或 worker 异常时自动回退主线程打包（[apps/desktop/src/exports.ts](apps/desktop/src/exports.ts)）；
  - `mergeChapters` 全流程收口至写锁与意图日志事务，Web 预览服务端新增 SSE 背压断开保护、ETag `304` 协商与 gzip 传输压缩；`engines.node` 收紧为 `>=22.13.0`。

### 创作内核、风格包继承、Agent 融合与只读 MCP
- **方法方案 `extends`/`append` 继承与 3 套内置番茄风格包**：`packages/core/src/methods/profiles.ts` 与 `commands-profiles.ts` 支持多层 `extends` 叠加继承、`append` 阶段规则追加及保存时结构校验；新增 3 套内置番茄风格包（`urban-fast` 都市快爽、`mystery-noir` 悬疑诡秘、`ancient-female` 古言大女主），内置受检方法资产扩充至 5 源共 60 份，并支持新建/编辑覆盖式（`overlay`）作者自定义方案。
- **AI Agent 与流水线深度融合**：新增只读工具 `fanqie_read_planning`（卷/幕/章纲、体检、待决设定、运行历史与全书 FTS5 搜索）、`fanqie_prefill_brief`（异步事件预填任务单）与 `fanqie_suggest_patch`（逐字锚定行内改写建议，严守「作者是裁判」零直写红线）；新增 IPC `workflow.rerunFrom`，支持从任意阶段截断重跑并附加引导附言，阶段面板自动读取 `run.usage` 真实上下文 token 数并激活中断恢复。
- **设定集声线与写作内核补全**：实体新增 `voiceAnchor`（人物声线锚点）、卷/幕阶段摘要（`rollups`）自动提议、审读遗漏透镜、70/70 内置技法症状全覆盖索引，以及头条规则 QA 边界精度校准。
- **零依赖本地只读 MCP Server（`@zhizhang/fanqie/mcp` / `npm run mcp`）**：提供零外部依赖 JSON-RPC 2.0 over stdio 服务，暴露 17 个严格的番茄只读工具与 `zhizhang://work/{meta,plan,bible,chapters/<id>}` 只读资源供外部 AI 工具接入查阅（严禁任何写盘或启动流水线操作）。

### 纸感极简 2.0（Paper-Minimal 2.0）工作台交互升级
- **无缝阅读 ↔ 编辑纸面与助手行内建议**：双击正文或切换编辑即在原纸面坐标连续编辑（消除双标题重复）；助手推送的 `InlinePatchBanner` 展示红删/绿增微 diff 并拦截无变化补丁，支持一键采纳与按靶点精确撤回，切换作品/工作区自动隔离清理待裁决状态。
- **CSS Subgrid 行对齐双稿纸与流水线重跑 UI**：`CompareSheets` 使用 `subgrid` 严格对齐左右段落行高，`WorkflowRunView` 与 `WorkflowStages` 支持按阶段发起重跑及失败阶段快捷附言重跑。
- **大纲树拖拽重排、设定全周期弹窗与响应式断点**：`OutlineTreeView` 支持同幕/跨幕拖拽换序与上下移动（`outline-reorder.ts`）；设定集新增 `BibleEntityDialog`（支持创建/编辑 `voiceAnchor` 与关联人物）与 `BibleThreadsTab`；补充 `<=1280px` / `<=960px` 窄屏响应式布局与工作区 E2E/单测全套回归用例（14 套件共 112 项测试）。

## 3.2.0

### 创作质量内核、内置 9 类 70 张技法库与番茄长篇升级
- **正文机械质检与审读/导出联动**（`packages/fanqie/src/domain/inspect.ts`、`commands/export-preflight.ts`）：新增 `inspectChapterText` 计算纯汉字数、引号对话占比与感叹号千字密度，硬闸拦截空稿、HTML 注释、代码块围栏、TODO/FIXME/施工占位符及裸露 Markdown 粗体，并将残废标点、隔离对话引号后的全知越界线索与风格密度提示作为软线索传入审读/修稿流程（严禁盲替）；导出支持 `numberFormat: "chinese" | "arabic"`、缺章/重号/空稿/残留预检（`preflightBookExport`）与 `strict` / `preview` 门禁。
- **四档节奏、方法资产升级与内置精选技法库**（`domain/pace.ts`、`domain/builtin-techniques*.ts`、`packages/fanqie/profiles/default/`）：补全 `layered`（叠档）节奏识别与 `stage-map.json` 阶段路由；融合创作基因四问、尺度递进、安静戏检验、3 秒视角越界自检与反跨题材污染矩阵；拆书库置顶提供只读 **内置 9 类 70 张精选技法库**（支持 `symptomIndex` 症状检索与直接绑定入 L2/L6 上下文，拦截写入/拆解），新增只读助手工具 `fanqie_recommend_techniques` 与 `fanqie_inspect_chapters`，并清理默认方法文档中的过时外部工具名。
- **跨章接缝体检、按体量裁剪与第 57 条安全合章命令**（`health/index.ts`、`storage/work.ts`、`commands/merge-chapters.ts`）：`fanqie.health` 扩展 `1..upToChapter` 正文机械巡检与跨卷/相邻章接缝抽样；建书与规划支持 `scale`（`short` / `medium` / `long`）按体量向下裁剪卷幕结构；新增第 57 条契约命令 `fanqie.chapter.merge`，硬拦截 `publishedThrough` 已发布章节，合章前在 `history/merge-<ts>/` 无损备份，并原子同步 `plan/`、`bible/`（`bibleStore.replace`）及扫描 `overflowRefs`。

### 今日头条引擎、纯内存质检与流水线一致性升级
- **纯内存规则质检与统一草稿读取**（`packages/toutiao/src/rules/`、`storage/articles.ts`）：抽离统一 `listDraftFiles`/`readLatestDraftFile`（忽略 `-alt-` 备选稿）与 `localTodayYmd()`；`bridge.qa({ text })` 改为纯内存解析与评分，消除 `.tmp/` 临时文件；保留 `items`/`ai_traces`/`t1`/`t2`/`budget` 诊断字段并收紧台账状态校验（含 `已发`）与 `metricsImport` 重复指标拦截。
- **赛道路由与交稿事务序**（`pipelines/article/`、`commands/deliver`、`packages/core/src/pipeline/`）：完善 `stage-map.json` 中 `news`/`story`/`micro` 动态路由与 `corpus-story-motifs.md` 字符预算，去除阶段重复载荷、将交付单回执 `RunRecord.delivery` 持久化并在 `WorkflowRunView` 展示，调整交稿命令先校验并更新台账后再落盘交稿单。

### 移除 Token 预算拦截与全仓安全稳定性加固
- **移除 Token 预算拦截模块**：彻底移除 `BudgetGuard` / `BudgetConfig` / `createEstimator`、`budget.tokens` / `budget.money` 错误码、`PauseReason: "budget"` 与设置页预算输入框；保留非阻塞式 `contextTokens`（默认 `12000`）上下文装配、会话自动整理配置与被动 `RunRecord.usage` 统计，`parseSettings()` 自动兼容裁剪旧版配置字段。
- **双宿主安全、并发与前端交互加固**：Web 预览收紧为默认 `127.0.0.1` 绑定、`HttpOnly; SameSite=Strict` 会话 Cookie（移除 URL `?token=`）、防爆破限流与改端点自动清密；加固 Windows 保留设备名拦截、路径 containment 边界与严格 IPC 参数数量校验；修复导出前移预检、流式预览不重复扣减余量、`Dialog` 遮罩点击、Diff 局部合并保序、`--zz-highlight` 语义隔离、`symptomIndex` 症状过滤、`__new__` 技法卡新建及 `useShortcuts`（`Ctrl+\` / IME 保护）；`scripts/backup.mjs` 仅在清单记录符号链接，启用 `eslint --max-warnings=0` 与 `@eslint/js`。

### 静态守卫升级、测试整合与文档体系重构
- **AST 守卫与零超长文件**：`scripts/guard.mjs` 引入 TypeScript AST 真实非 `const` `as` 断言统计并将全仓基线从 `84` 收紧至 `17`，清理未用导出与死 CSS，维持全仓 0 个 `[G-size]` 超限警告与 `as=17` / `any=0` / `!=0` / `!=:0` / `main=0` / `unused=0`。
- **测试体系精简重构**：将 36 个碎片化测试文件合并重构为 13 个高内聚测试套件（`test/unit/` 7 份 + `test/engine/` 6 份，共 96 项测试），并在 Electron E2E（`test/desktop/ui.spec.mjs`）接入 `@axe-core/playwright` 可访问性审计。
- **全仓文档体系重构**：重建并对齐 6 份核心文档职责边界（[README](README.md)、[使用指南](docs/USER-GUIDE.md)、[写作方法论](docs/WRITING.md)、[系统架构](docs/ARCHITECTURE.md)、[项目状态](docs/STATUS.md)、[更新日志](CHANGELOG.md)），同步「纸感极简」交互、安全边界与 `3.2.0` 实测基线。

## 3.1.0

### 界面重设计「纸感极简」与发布整理
- **新视觉语言**：暖白纸面 + 暖炭夜读；墨色为主操作，赭橙仅作点睛（当前章序号、当前导航）与作者裁决；运行蓝、完成绿等状态色降饱和；按钮采用柔和双色焦点环。
- **平铺三栏与组件重做**：左栏纸灰、中栏与右栏暖白/暖炭纸面以细线分隔；稿纸正文直接落在纸面上，章标题 34px 衬线；主/次/裁决胶囊按钮、下划线切换、开关与统一 9px 圆角输入框集中于 `studio-refresh.css` 与 `studio-refresh-forms.css`。
- **工作流入口收口**：顶部仪表盘默认收起为一行状态条并记住偏好；右栏流程主按钮常驻底栏避免滚动丢失，入口统一至章节栏、右栏与命令面板（含“新章节/文章流水线”命令），并补全日夜切换渐隐动效与工作区版本对齐。

## 3.0.0

### 资产单源化与历史清理
- **清除全部旧版 `skill/` 与 Python 资产**：彻底删除 `packages/{fanqie,toutiao}/skill/` 及桌面暂存副本，确立 `packages/{fanqie,toutiao}/profiles/default/` 为全仓唯一方法论资产真源（共 51 个受检文件）。
- **资产清单升级与静态门禁**：`assets/sources.json` 升级至 `schemaVersion: 3`，精简 `scripts/assets.mjs` 与 `scripts/runtime-assets.mjs`，并在 `scripts/guard.mjs` 新增 `[G-assets]` 规则永久禁止旧版 `skill/` 与 `.py` 文件回流。

### 单一真源命令契约与 L0 同核基元
- **命令单一真源注册表**：增强 `@zhizhang/core/schema` 的 `obj()` 原生可选属性推导与 `undefined` 键裁剪；在 `@zhizhang/workbench/contract` 以 `defineCommand<Result>()({ input, access, refresh })` 统一声明 `COMMAND_SPECS`，自动派生类型、输入解析与权限策略。
- **双模式同核基元收敛**：新增 `@zhizhang/core/text`（引文定位）、`@zhizhang/core/fs` 乐观锁 `contentRevision` / `assertRevisionMatch` 与 `@zhizhang/core/methods` `createReadMethodTool()`。
- **`zhizhang/3.0` 洁净格式升级**：磁盘格式升级至 `FORMAT_VERSION = "zhizhang/3.0"`，兼容平滑读取 `zhizhang/2.0` 并在下次写入时升级落盘。
- **发版前修复**：桌面 E2E 看板用例适配默认“树”视图；`[G-assets]` 仅扫描 git 跟踪文件；清除 `core/methods/tool.ts` lint 警告；长文件拆分与 `as` 断言收紧至 `84`。

## 2.3.1

### 写作工作流精简与方法论统一
- **轻快单轨 + 关键节点差异化多方案**：番茄普通章默认 1 稿直出，关键章按档位开启 2–3 条差异化路线并行起稿与评审；头条文章精简为四阶段，可选「双切角对比」。
- **番茄全书规划与拆书提速**：全书规划合并为 `concept → structure → outline` 三阶段；拆书支持轻拆单步与深拆双路径；确认 `agreedBeats` 后跳过冗余分场步骤。
- **后端效能、三级纲要与双层记忆**：`loadProfile` 并行读取与签名 LRU 缓存；卷-幕-章三级纲要与按幕滚动生成；静态铁律与动态 `asOf`/`rollups` 双层记忆；动静分层上下文包与发稿前透视器；Windows 打包与自动更新修复。

## 2.3.0

- 新增番茄长篇半章锁定续写、专项去 AI 腔/轻润色、跨书实体时间线回查（`traceEntityTimeline`）、连载存稿缓冲 KPI、旧书零模型批量接管与多分支衍生谱系提醒。
- 头条质检与台账迁移为应用内 TypeScript 模块，新增原文逐字证据核验与验收修订锁，离线打包思源宋体，强化 `commitIntent` / `replayIntents` 原子并发保护。

## 2.2.0

- 落地三层设计令牌、日夜双主题、无顶栏三栏布局、D3 创作内核仪表盘与并排双稿纸逐处局部采纳；深化 PI 只读会话内核隔离与 400 行模块拆分。

## 2.1.0

- 加固跨进程缓冲、写锁命名空间、`RunStore` 损坏隔离、`ConfigService` `0600` 密钥权限与 Web 预览同源/沙箱边界；重构设定集审计与防竞态刷新。

## 2.0.0

- 确立 `zhizhang/2.0` 统一磁盘格式与 Electron + Web 双宿主共享组合根架构，引入 Schema JSON Schema 推导与 `StageRunner` `fanOut`。

## 1.x

- 完成品牌统一、设定集连续性架构、`stage-map.json` 确定性方法加载、段落级个人文风学习与基础桌面工作台。
