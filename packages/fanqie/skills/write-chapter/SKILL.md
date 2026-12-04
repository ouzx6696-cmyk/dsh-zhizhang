---
id: write-chapter
name: 章节共创起稿与续写
command: write
description: 执行番茄长篇单章起稿、半章锁定续写或关键章共享前缀多路线并行起稿，以人在现场直觉驱动，自带接缝直连、机械质检与独立编辑复核。
mode: fanqie
when: 写新章、从半章断点续写、或为黄金三章/大高潮生成 2–3 套差异化剧情路线时使用。
defaultSubagent: drafter
styleOverlay: true
references:
  - scene-voice.md
  - write-chapter.md
  - scene.md
  - rhythm.md
  - prose.md
  - examples-write.md
  - templates-write.md
  - samples-urban.md
  - samples-system.md
  - samples-fast.md
  - samples-steady.md
  - samples-slow.md
  - samples-firstperson.md
---

# 章节共创起稿与续写

## 核心工艺纪律（把 Agent 当作现场小说家，不看仪表盘写小说）
1. **写前 L0–L2 精准装包（严禁装入 L3 污染源）**：
   - 先由主代理调用 `context_build(chapterId, purpose: "draft", renderText: true)` 装配高信噪上下文（L0 上章末 500–800 字 + 单一动态热态账 `hotState` + 本书 2–4 段原生品味样段；L1 所属完整幕纲承重墙 + 本章轻量章纲与 `rhythmIntent` 呼吸意图 + 在场与关联实体声线/四层知情边界；L2 按需 FTS5 检索与到期伏笔）。
   - **冷启动品味锚点硬门槛**：仅当本书尚无足够作者原生样段（`voiceSamplesCount < 2`）时，可按题材/档位按需调用 `skill_load(skillId: "write-chapter", reference: "samples-*.md")` 读取对应的 1 份冷启动短切片校准体感；**一旦本书已沉淀满 2 段原生品味样段，严禁再加载任何外部范例，严格以本书原生样段为唯一声线标准**。
   - **写前严禁背诵审改诊所负面清单**（以免诱发合规反噬应试腔：机械刷光杆"说道："、把情绪压平或每章打卡外貌设定）；需要激活现场体感时优先加载 `skill_load(skillId: "write-chapter", reference: "scene-voice.md")`。
   - 委派 `drafter` 时将渲染结果传入 `sharedContext` 最大化共享前缀 KV-Cache 命中。
2. **先对齐现场定格帧与节拍再动笔**：
   - 核对热态账中的上章最后一秒定格帧、时刻天色、在场与留守名单及跨多日（`>3` 天）跳切警示；
   - 若作者尚未敲定分场节拍且要求共创，先给 1 场核心主戏（至多带 1 个短切）的简洁节拍确认；若作者要求直出，直接落笔。
3. **人在现场与自然呼吸**：
   - 非跨多日跳切严禁章首例行播报时间天气，直咬上章末动作或一句硬话入场；
   - 善用「叙事手动变速箱」（筹备百字快进 + 大战前闲笔慢放）与「跨章半截悬停 / 提示框硬切」，戒除"章末端杯微笑念预告"；
   - 对白以"句号动作直连台词 + 零引导快交锋"为主，克制点用简洁言说词；
   - 半章续写严守已有前缀一字不改；多路线或跨幕并行起稿时遵守**并发子状态单调锁**（草稿期连续增长熟练度/细碎经验只写定性进展，由主控统一校准）。
4. **单轨 vs 共享前缀多路线**：
   - 日常章节：直接起草并调用 `draft_stage` 写入候选暂存区；
   - 黄金三章 / 大高潮 / 作者要求多方案：调用 `subagent_run(kind: "drafter", sharedContext, branches)` 共享冻结前缀并行生成 2–3 条差异化路线。
5. **去章题直连验接缝 + 门禁闭环**：
   - `draft_stage` 后自动核查 `quality_gate(scope: "text")` 与 `quality_gate(scope: "seam")` 排查硬伤与微倒带；不达标立即自修重存。
   - 重要章节派发 `subagent_run(kind: "reviewer")` 在独立干净窗口红笔审读；最后通过 `canvas_focus` 点亮中栏双稿纸对照交作者裁决。
