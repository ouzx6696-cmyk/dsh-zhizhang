---
id: write-chapter
name: 章节共创起稿与续写
command: write
description: 执行番茄长篇单章起稿、半章锁定续写或关键章共享前缀多路线并行起稿，自带机械质检与独立编辑复核。
mode: fanqie
when: 写新章、从半章断点续写、或为黄金三章/大高潮生成 2–3 套差异化剧情路线时使用。
defaultSubagent: drafter
styleOverlay: true
references:
  - write-chapter.md
  - scene.md
  - rhythm.md
  - prose.md
  - examples-write.md
  - templates-write.md
---

# 章节共创起稿与续写

## 核心工艺纪律
1. **先装精准上下文**：写章前先由主代理调用 `context_build(renderText: true)` 装配本章 L0–L6 上下文包（含前文交接、知情边界、到期伏笔、在场人物与 `voiceAnchor` 声线锚点），委派 `drafter` 时将其传入 `sharedContext` 以最大化共享前缀 KV-Cache 命中。
2. **先对齐节拍再动笔**：若作者尚未敲定分场节拍且要求共创，先给出 2–3 场简洁节拍（目标/冲突/钩子）确认；若作者要求直出，直接进入起稿。
3. **文风与反 AI 腔底线**（按需调用 `skill_load(skillId: "write-chapter", reference: "write-chapter.md")` 与 `prose.md`）：
   - 移动端短段优先，动作与具体筹码替代空泛心理形容；
   - 严禁一阶 AI 腔（“仿佛”“宛如”“不禁”“嘴角勾起一抹”“空气仿佛凝固”）与二阶结构僵化（每段工整总结升华）；
   - 半章续写必须严格保留已有前缀一字不改；
   - 严格遵守角色的 `voiceAnchor` 口吻与 `knows` 知情边界。
4. **单轨 vs 共享前缀多路线**：
   - 日常章节：直接起草并调用 `draft_stage` 写入候选区；
   - 关键章/黄金三章/高潮章（作者要求多路线时）：调用 `subagent_run(kind: "drafter", sharedContext: ..., branches: [...])` 共享同一字节冻结前缀并行生成 2–3 套差异化路线（快爽强压 / 悬念暗线 / 奇招破局）。
5. **写→检→独立审闭环**：
   - `draft_stage` 后自动核查 `quality_gate`（纯汉字数、对话占比、感叹号密度、零施工残留/Markdown 裸粗体/残废标点）；不达标立即自修重存。
   - 重要章节或存在连续性风险时，派发 `subagent_run(kind: "reviewer")` 独立红笔审读；若有严重硬伤，按精准引文修稿 1 轮后再暂存最终候选稿，并通过 `canvas_focus` 点亮中栏 Diff 供作者裁决。
