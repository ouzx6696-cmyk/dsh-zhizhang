---
id: takeover-book
name: 旧书接管与原声校准
command: takeover
phase: plan
description: 核对旧稿章序、恢复本书写法与当前状态，只交接管结果。
mode: fanqie
when: 核对旧稿章序、恢复本书写法与当前状态，只交接管结果。
defaultSubagent: researcher
references:
  - production.md
  - dispatch.md
---

# 旧书接管与原声校准 · V6

先按 production.md 核已发边界、重号和缺章，读首三章、最近一两幕和关键旧事。依据定稿反推写法、人物、设定、近况与仍有效的伏笔。版本冲突按 dispatch.md 标出处。用 propose_mutation(kind: "bible.upsert") 交待确认的设定与样段，保留原件与原声，只接管不续写。
