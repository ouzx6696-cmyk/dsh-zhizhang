# 更新日志

## 未发布

### 界面焕新「织章 Studio」
- **新视觉语言**：暖纸面换成冷调中性画布 + 靛紫品牌色（`--zz-accent*`）；石墨深色主题；主按钮改为靛紫渐变，拍板动作仍用橙色、运行仍用蓝色。
- **浮起式布局**：中栏与各页面成为圆角浮起面板，右栏卡片去描边改柔和投影；中栏顶条半透明毛玻璃（尊重“降低透明度”设置）。
- **排版**：界面标题与统计数字改用无衬线（`--zz-font-display`），稿纸正文保持衬线；界面字号 13.5→14px，圆角与投影整体加层次。
- **选中态统一**：左栏导航、模式切换、分段控件、命令面板、设置侧栏、复选框统一靛紫选中态与焦点环。
- **交互**：视图切换与浮层进入动效；卡片悬停轻抬；日夜主题切换整屏淡入淡出（减少动效时关闭）；顶部仪表盘默认收起为一行状态条，展开/收起会被记住。
- **入口精简**：去掉左栏底部重复的“新章节流水线”按钮，入口统一为章节栏、右栏与命令面板（新增“新章节/文章流水线”命令）。
- **右栏表单**：流水线选项改为分组开关，写作任务单折叠区改为自定义箭头，表单更紧凑。
- 外壳级样式集中在 `studio-refresh.css` 与 `studio-refresh-forms.css`，色值仍只在 `palette.css`。

## 3.0.0

### 资产单源化与历史清理
- **清除全部旧版 `skill/` 与 Python 资产**：彻底删除 `packages/{fanqie,toutiao}/skill/` 及桌面暂存副本，确立 `packages/{fanqie,toutiao}/profiles/default/` 为全仓唯一方法论资产真源（共 51 个受检文件）。
- **资产清单升级与静态门禁**：`assets/sources.json` 升级至 `schemaVersion: 3`，精简 `scripts/assets.mjs` 与 `scripts/runtime-assets.mjs`，并在 `scripts/guard.mjs` 新增 `[G-assets]` 规则永久禁止旧版 `skill/` 与 `.py` 文件回流。

### 单一真源命令契约与 L0 同核基元
- **56 条命令单一真源注册表**：增强 `@zhizhang/core/schema` 的 `obj()` 原生可选属性推导与 `undefined` 键裁剪；在 `@zhizhang/workbench/contract` 以 `defineCommand<Result>()({ input, access, refresh })` 统一声明 `COMMAND_SPECS`，自动派生 `WorkbenchCommand`、`CommandInput<K>`、`CommandResult<K>`、`COMMAND_POLICY` 与 `parseCommandInput()`，消除原 `contract/policy.ts` 与 `main/commands-inputs.ts` 等多份平行表（净删 312+ 行）。
- **双模式同核基元收敛**：
  - 新增 `@zhizhang/core/text`（`clipText`、`extractCjkCore`、`normalizeQuoteWhitespace`、`hasNormalizedQuote`、`locateQuote`），统一驱动拆书引文核验、番茄审读引文定位过滤与头条逐字证据核验；
  - 新增 `@zhizhang/core/fs` 乐观锁基元 `contentRevision` / `assertRevisionMatch`，统一章节定稿、候选编辑与头条草稿保存的版本冲突检查；
  - 新增 `@zhizhang/core/methods` 助手工具工厂 `createReadMethodTool()`，统一番茄与头条只读方法查阅工具。
- **`zhizhang/3.0` 洁净格式升级**：全仓版本号升级至 `3.0.0`，磁盘格式升级至 `FORMAT_VERSION = "zhizhang/3.0"`，清除头条 `快图文` / `深图文` 等旧版兼容别名。
- **2.x 写作文件夹平滑升级**：所有磁盘文件的 `format` 字段改由 `formatTag` 解析，`zhizhang/2.0` 仍可读取并在下次写入时落盘为 `zhizhang/3.0`（作品、头条文章、设定集、意图日志、占用锁、最近打开、对话记录、运行记录、密钥文件），写作文件夹标记 `root.json` 打开时自动升级；头条旧体裁名 `快图文` / `深图文` 读取时统一为 `短图文`。新增 `test/unit/format-legacy.test.mjs`。
- **发版前修复**：桌面 e2e 看板用例适配默认“树”视图；`[G-assets]` 只检查 git 跟踪文件，旧版本残留的 `__pycache__` 不再让本地 `check` 失败；清除 `core/methods/tool.ts` 两条 lint 警告。

### 模块化收口、CSS 整洁与类型加固
- **长文件拆分与样式模块整理**：拆分 `pi-adapter.ts` → `pi-messages.ts`、`WorkflowStartForm.tsx` → `useWorkflowStartState.ts`、`studio-pages.css` → `command-palette.css` 与 `studio-library.css` → `technique-card.css`，消除全部接近 400 行边界的拥挤模块，保持全仓 `0` 个 `[G-size]` 提示。
- **类型断言再收紧**：消除 `status.ts`、`health/index.ts`、`ledger/index.ts`、`prefs.ts`、`http-io.ts`、`web-server.ts` 等 12 处可避免的 `as` 断言，将 `scripts/any-baseline.json` 中 `as` 门禁基线从 `97` 进一步收紧至 `84`，并新增 `test/unit/core-primitives.test.mjs` 单元测试（全仓测试增至 `137` 项）。

## 2.3.1

### 写作工作流精简与方法论统一
- **轻快单轨 + 关键节点差异化多方案**：番茄普通章默认 1 稿直出，关键章按档位开启 2–3 条差异化路线（快爽强压 / 悬念暗线 / 奇招破局）并行起稿并由评审输出差异摘要；头条文章精简为 `plan → draft → facts/qa → polish → deliver` 四阶段，默认单轨并支持可选「双切角对比」。
- **番茄全书规划与拆书提速**：全书规划合并立项卡与故事根基为 `concept → structure → outline` 三阶段；拆书支持轻拆单步直出与深度拆解双路径；作者确认 `agreedBeats` 后写本章自动跳过冗余分场步骤。
- **方法论资产净化与切片校验修复**：全面清理内置方法论中已失效的外部 CLI 工具指令与废弃阶段键；修复 `scripts/assets.mjs` 此前跳过对象形式 `stage-map.json` 校验的缺陷，并补齐番茄审读/盲评缺失的 4 处章节切片引用。
- **工作台交互提效**：右栏升级为「写本章 / 精修本章 / 更多工具」三段式入口；已有正文自动探测续写、任务单默认折叠并支持与只读助手 `BriefDrawer` 一键同步；设定集中心新增「一键采纳全部已定位项」，技法仓库支持折叠清爽视图。

### 后端效能、模块治理与基线文档重建
- **后端并行 I/O 与签名缓存**：`loadProfile` 改为并行读取并加入有界 `mtime/size` LRU 缓存；`RunStore` 列表加载与 `recentTargets` 路径校验改为并行执行，终态裁剪增加文件数短路快路径。
- **全仓零超长文件治理**：拆分 `candidate.ts`、`qa-card.ts`、`qa-score.ts` 与 `WorkflowStartForm.tsx`，实现全仓 `0` 个 `[G-size]` 超限警告与 `0` 死导出。
- **文档基线重建**：全面重构 6 份核心文档，清除全部过时 Python 脚本与旧流水线描述，建立完整的顶层创作哲学、工程基线与实测状态矩阵。
- **方法论零截断、节奏路由与 Schema 对齐**：`methodFor` 升级为段落/换行边界安全截断，全量校准番茄与头条 `stage-map.json` 预算至零静默截断，修复 `prose.md` / `edit.md` 编号跳号与幽灵工具引用，补挂 `platform.md` 开篇基准并引入番茄 `pace`（快/稳/慢）动态方法路由；扩展 `fanqie.book` 结构化落盘（`pace` / `locks` / `antagonist` / `acts`），并让独立 `fanqie.review` / `fanqie.revise` 完整接入 L0–L3 设定集与文风连续性上下文。
- **Agent 内核深化与实时流式生成**：助手会话自动注入紧凑作品创作画像（`book-profile.ts`），补全 `fanqie_start_book` / `fanqie_start_ledger`、`fanqie_start_chapter` 关键章参数与 `fanqie_read_method` 短别名/节奏路由；流水线打通 `stage.delta → run.delta` 节流广播并在右栏实时预览生成内容。
- **卷-幕-章三级纲要与按幕滚动生成**：打通 `plan/structure.json` + `plan/outline.json` 统一解析（`resolveChapterPlan`），新增 `fanqie.outline` 按幕滚动生成章纲流水线与原子合并，大纲视图升级为可折叠「卷 → 幕 → 章」三级树，支持直编、按幕生成与一键从章纲创建正式章节。
- **双层长期/动态记忆库与精准记账**：强化静态长期设定层（实体 `locked` 铁律强锁与 `lock:<entityId>` 冲突拦截、`style.voiceSamples` 文风样段注入）与动态流转记忆层（`asOf` 状态/认知自动去重、1 跳 `Entity.related` 关联扩展、`rollups.json` 卷幕阶段记忆沉淀）；`fanqie.ledger` 记账前注入已有实体与未回收伏笔目录，覆盖全量实体/线索类型与节拍。
- **动静分层上下文包与发稿前透视器**：写章上下文重构为静态可缓存前缀（`prefix` → `system`）与远到近排序的动态章节包（`suffix` → `user`，`l0-task` 锚定最末），引入 L1 42% 配额防饿死、自然语言前章交接、下一章衔接预告与关键词命中窗口摘录，并在写作右栏与只读助手提供零模型调用的「透视上下文」诊断器。
- **全仓代码架构统一与深度清理**：清除失效的旧版 Python 语料脚本（`scripts/fanqie-corpus.{mjs,py}`）与 7 个历史 v1 死文案模块，将 `@zhizhang/ui/copy` 收口为统一导出门面；把 `isRecord`、`isEnoent`、`makeIntentWrite`、`isPidAlive` 与 `countChineseWords` 提升为全仓唯一公共基元并消除 15+ 处跨包重复实现；移除渲染层未使用的 `editorDirty` 导出并将守卫类型断言基线 `as` 从 `115` 收紧至 `97`，同步重构 6 份核心基线文档。
- **Windows 打包修复**：修复 Windows 打包客户端启动时无法读取自动更新模块的问题，并在主分支 CI 中验证安装包与客户端启动。

本次发行包含下方 2.3.0 的全部变更。

## 2.3.0

### 新增能力
- **番茄长篇方法论与轻量单点工作流**：内置六大题材节奏基准表、一阶/二阶 AI 腔诊断规范与双稿盲评口径；支持半章锁定前缀断点续写（`continueFromExisting`）与专项去 AI 腔 / 轻润色（`fanqie.revise` `deai` / `polish` 模式）。
- **跨书实体时间线回查**：新增 `traceEntityTimeline`、`fanqie.bible.trace` 命令与只读助手工具 `fanqie_trace_entity`，支持按别名展开串联全书轨迹与正文摘录，并在设定集中心提供交互式时间线页签与跳章定位。
- **连载存稿缓冲 KPI**：支持配置已发布截止章与日更目标字数，实时计算连续可发定稿章数、字数、可撑天数与断档/跳号缺口提醒。
- **旧书零模型批量接管**：新增 `previewLegacyWork` 与 `importLegacyWork`，支持单 TXT 智能切章（区分卷标/章标、零丢弃保留楔子）与分章目录自然序导入，内置 UTF-8 / GB18030 解码、原字节无损归档与 `import-manifest.json` 审计清单。
- **多分支衍生谱系与设定集三分类沉淀**：候选稿记录真实来源状态与内容哈希，采纳上游分支时自动检测并提醒失配的下游衍生候选；设定集提案支持短期封口、长期确认与人物档案增量合并三分类沉淀。
- **创作工作流一体化整合**：统一流程启动器完整覆盖全书规划、章节写作、章节精修、本章记账、连续性体检、拆书提炼与头条文章流水线，支持跨视图自动同步当前章节与真实已写进度统计。

### 可靠性与架构加固
- **应用内规则引擎**：头条质检与台账迁移到 TypeScript，Windows 安装包与 Web 服务无需 Python 运行时。
- **桌面稳定性**：修复正式构建中新建长篇后仪表盘崩溃的问题，将 Windows 自动更新指向实际发行仓库。
- **离线字体与 CSP 洁净**：移除全部外部字体 `<link>`，全面统一本地打包 `@fontsource/noto-serif-sc` 与系统字体。
- **原子意图与并发预算防护**：`commitIntent` 写锁内校验前置文件哈希防静默覆盖；`replayIntents` 增加路径沙箱与写锁保护；`BudgetGuard` 引入并发在途金额预留防止并发请求穿透金额上限。
- **上下文、设定集与头条验收锁**：优化 L2/L4/L6 逐项预算裁剪与 BM25 内容哈希缓存；补齐设定集时间片未来事实过滤与记账真实章号解析；头条新增原文逐字证据核验、来源哈希失效与验收修订锁（交稿后草稿只读）。
- **测试体系与文档架构重构**：按分层与业务域重组全部单元测试与引擎集成测试，清除历史迭代残留；精简并重建核心文档体系，校准 workspace 依赖归属与静态守卫规则。

## 2.2.0

- 落地柔和纸面 C2 三层设计令牌、日夜双主题、无顶栏三栏布局、D3 创作内核仪表盘与并排双稿纸逐处局部采纳。
- 深化 PI 只读会话内核隔离与运行时缓存失效，完成全仓 400 行模块拆分与零死导出清理。

## 2.1.0

- 加固 Python 跨进程 UTF-8 Buffer 拼接、原子写锁命名空间、`RunStore` 损坏隔离与终态裁剪、`ConfigService` `0600` 密钥权限与 Web 预览同源/沙箱安全边界。
- 重构设定集索引化审计、头条规则桥接缓存与前端防竞态刷新机制。

## 2.0.0

- 确立 `zhizhang/2.0` 统一磁盘格式与 Electron + Web 双宿主共享组合根架构，新增 Schema 单源 JSON Schema 推导、`StageRunner` `fanOut`、头条赛道动态路由与番茄全书规划提案隔离。

## 1.x

- 完成品牌统一、设定集连续性架构、`stage-map.json` 确定性方法加载、段落级个人文风学习与基础桌面工作台。
