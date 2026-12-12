---
id: revise-chapter
name: 定向修稿与去 AI 腔精修
command: revise
phase: edit
description: 基于双轨 16 码与三源出戏诊所执行每章一轮微创手术、骨相级去 AI 腔或轻润色，局部改动推送原地 Diff，整章改动写入候选区，并支持跨题材黄金呼吸对照。
mode: fanqie
when: 修订章节、针对轨 1 卫生红线做一轮微创手术、去除 AI 痕迹、润色文风、未发存稿合章或落实审读问题清单时使用。
styleOverlay: true
references:
  - editing-clinic.md
  - revise.md
  - prose.md
  - examples-suspense-game.md
  - examples-wild-comedy.md
  - examples-epic-spark.md
  - examples-history-intrigue.md
---

# 定向修稿与去 AI 腔精修（审改态）

> **一轮微创止损律**：仅针对 **`[卫生/...]` 轨 1 码**与事实/硬伤强制审改，**每章最多修一轮并复跑 `quality_gate` 复检**（误报直接说明止损不再追修，残余真病如实交代）；**`[生命力/...]` 轨 2 码**非阻断，留待幕末复盘，严禁反复抛光把活人野气修端着。

## 精修策略
1. **分清局部 vs 整章与跨态下游核对**：
   - 仅改 1–3 处定点病灶（含轨 1 卫生行号命中）：直接调用 `patch_propose` 推送逐字锚定的红删绿增原地建议，不重跑整章。
   - 整章精修、按红笔清单或按幕验收重写：先调用 `context_build(chapterId, purpose: "revise")` 对齐上下文，按需调用 `skill_load(skillId: "revise-chapter", reference: "<文件名>")` 加载参考：`editing-clinic.md`（三源出戏诊所）、`revise.md`（16 码定点手术与微创四刀）、`prose.md`（句子呼吸与口语质感）。
   - **跨题材呼吸对照**（仅当连续脱水或单机独角戏需要校准活人呼吸时，**跨题材**抽 1 篇黄金样本对照，严禁同题材抄句）：悬疑博弈加载 `examples-suspense-game.md`、荒诞喜剧加载 `examples-wild-comedy.md`、史诗燃点加载 `examples-epic-spark.md`、历史权谋加载 `examples-history-intrigue.md`。
   - **改动范围红线**：改动若涉人物行动、证据、知情边界或结果，须核对受影响下游正文、接缝与热态账并重装包；纯语言微创不扩范围。修完整章调用 `draft_stage` 写入候选区供双稿纸对照。
2. **保活人野气与原生声线**：
   - 固定 `L0` 创作基因与原生品味样段优先，完整保留作者亲手写的生动口语、特色比喻与自然说书垫词；
   - 半章锁定续写完整保留已有锁定前缀；`publishedThrough` 以内已发章只做微创（锁稿段不可改，绝不合章/拆章/改号）。
3. **微创四刀与分级手术面（先列必保高光，再择最小创面）**：
   - **微创四刀（15%–30%，单次挑 1–2 目标）**：① 保真核账；② 拉扯节奏（补对手反戳破绽，治一回合滑跪）；③ 场景肌理（过“删掉是否变差”防注水）；④ 潜台词对白（砍心理翻译旁白换裸对话）。
   - **整章重写**：首屏平缓、泄底、严重结构毒点或板结 → 先列伏笔、刻痕与位置核对单再重写，**重写须守住手机屏轻盈短段与说书人白话呼吸**。
   - **未发合章（严格位于 `publishedThrough` 之后）**：读中缝前后 5 段删旧预告，留前版，通过 `propose_mutation(kind: "chapter.merge")` 同步重映射大纲与状态账。
4. **中途改设（Retcon）四步清查**：
   - 列出旧设定词及别称 → `bible_query(scope: "trace", query)` 扫点 → 严守 `publishedThrough` 已发红线 → 先改设定与热态账（`propose_mutation`）再顺向修补存稿 → 跑 `quality_gate(scope: "audit_refs")` 与 `quality_gate(scope: "panels")` 清零溢出引用。
5. **复核闭环**：
   - 修完调用 `quality_gate(scope: "text")` 与 `quality_gate(scope: "seam")` 复核机械硬伤、轨 1 卫生清零与接缝直连；严禁全局正则盲替。
