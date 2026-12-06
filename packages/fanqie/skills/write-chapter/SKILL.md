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

## 核心工艺纪律（以现场小说家视角贴身推进剧情）
1. **写前 L0–L2 精准装包（以现场事实与原生样段为基准）**：
   - 先由主代理调用 `context_build(chapterId, purpose: "draft", renderText: true)` 装配高信噪上下文（L0 上章末 500–800 字 + 单一动态热态账 `hotState` + 本书 2–4 段原生品味样段；L1 所属完整幕纲承重墙 + 本章轻量章纲与 `rhythmIntent` 呼吸意图 + 在场与关联实体声线/四层知情边界；L2 按需 FTS5 检索与到期伏笔）。
   - **冷启动品味锚点与参考触发时机**（调用 `skill_load(skillId: "write-chapter", reference: "<文件名>")` 按需读取）：
     - 冷启动校声线（仅当 `voiceSamplesCount < 2` 时按题材/档位择一读取：`samples-urban.md` 都市、`samples-system.md` 系统、`samples-fast.md` 快推、`samples-steady.md` 稳推、`samples-slow.md` 慢燃、`samples-firstperson.md` 第一人称）；本书一旦沉淀满 2 段原生品味样段，即以原生样段为唯一声线标准，不再叠加外部范例；
     - 需要激活现场行动与感官声线时加载 `scene-voice.md`；需要完整起稿步骤时加载 `write-chapter.md`；
     - 设计多角色现场冲突与场景调度时加载 `scene.md`；调整快慢变速与断章呼吸时加载 `rhythm.md`；
     - 打磨口语质感与句段节奏时加载 `prose.md`；需要对照成稿示范或分场模板时按需加载 `examples-write.md` 或 `templates-write.md`。
   - 委派 `drafter` 时将渲染结果传入 `sharedContext` 最大化共享前缀 KV-Cache 命中。
2. **先对齐现场定格帧与节拍再动笔**：
   - 核对热态账中的上章最后一秒定格帧、时刻天色、在场与留守名单及跨多日（`>3` 天）跳切警示；
   - 若作者尚未敲定分场节拍且要求共创，先给 1 场核心主戏（至多带 1 个短切）的简洁节拍确认；若作者要求直出，直接落笔。
3. **人在现场与自然呼吸**：
   - 直接紧咬上章末动作定格或一句硬话入场，由人物动作和眼见环境自然带出时间与处境（跨多日跳切时顺带交代时间间隔）。
   - 善用「叙事手动变速箱」（筹备期简洁推过、冲突高潮处细写交锋与微反应），章尾落在刚掀开的悬念、动作突变或抉择瞬间，让下一章自然咬合收尾。
   - 对白以句号动作直连台词与短交锋为主，用具体举止代替多余语气标签，只在必要时点缀简洁言说词。
   - 半章续写完整保留已有锁定前缀；多路线或跨幕并行起稿时对连续数值写定性进展，由主控统一按**并发子状态单调锁**校准。
4. **单轨 vs 共享前缀多路线**：
   - 日常章节：直接起草并调用 `draft_stage` 写入候选暂存区；
   - 黄金三章 / 大高潮 / 作者要求多方案：调用 `subagent_run(kind: "drafter", sharedContext, branches)` 共享冻结前缀并行生成 2–3 条差异化路线。
5. **去章题直连验接缝 + 门禁闭环**：
   - `draft_stage` 后自动核查 `quality_gate(scope: "text")` 与 `quality_gate(scope: "seam")` 排查硬伤与微倒带；不达标立即自修重存。
   - 重要章节派发 `subagent_run(kind: "reviewer")` 在独立干净窗口红笔审读；最后通过 `canvas_focus` 点亮中栏双稿纸对照交作者裁决。
