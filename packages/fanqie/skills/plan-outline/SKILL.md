---
id: plan-outline
name: 卷幕与当章轻纲
command: plan-outline
phase: plan
description: 按本幕真实进度排纲、处理跨幕与局部场景设计。
mode: fanqie
defaultSubagent: planner
references:
  - structure.md
  - scene.md
  - prose.md
---

# 卷幕与当章轻纲

排纲读 structure.md。先查采用正文和热态，区分幕初事实、幕末预期与可揭示上限。正式章纲用 plan_stage 暂存，propose_mutation(kind: "plan.promote") 确认晋升。单场打磨读 scene.md，落笔困难再查 prose.md，只交本场行动与收笔处。
