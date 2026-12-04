---
id: revise-chapter
name: 定向修稿与去 AI 腔精修
command: revise
description: 基于三源出戏诊所与审读意见执行精准修订、骨相级去 AI 腔或轻润色，局部改动推送原地 Diff，整章改动写入候选区。
mode: fanqie
when: 修订章节、去除 AI 痕迹、润色文风、消除合规反噬应试腔或落实审读问题清单时使用。
styleOverlay: true
references:
  - editing-clinic.md
  - revise.md
  - prose.md
---

# 定向修稿与去 AI 腔精修

## 精修策略
1. **分清局部 vs 整章**：
   - 仅改 1–3 处片段或作者划选局部文本：直接调用 `patch_propose` 推送逐字锚定的红删绿增原地建议，不重跑整章。
   - 整章去 AI 腔、按红笔清单或按幕验收问题重写：先调用 `context_build(chapterId, purpose: "revise")` 对齐上下文，并按需 `skill_load(skillId: "revise-chapter", reference: "editing-clinic.md")` 诊断根因，修完调用 `draft_stage` 写入候选区供双稿纸对照。
2. **骨相精修 vs 误杀防护**：
   - 先对照本书 L0 原生品味样段，严禁把作者亲手写的生动口语、特色比喻与自然说书粘合词洗成平庸的"标准优美散文"；
   - 严禁通过逗号硬切句号制造"表皮短段"或把感叹号一律换句号；
   - 若为半章锁定续写，严禁改动锁定前缀。
3. **三源出戏根治 + 复核闭环**：
   - 针对**脱离现场报告腔 / 精装镜头水肿腔 / 合规反噬应试腔**按根因动刀（换回利害现场、压缩空镜定语、恢复句号动作直连台词）；
   - 修完调用 `quality_gate(scope: "text")` 与 `quality_gate(scope: "seam")` 复核机械硬伤、接缝直连与零第四面墙。
