---
id: review-chapter
name: 原文诊断与追读复盘
command: review
phase: edit
description: 只读审稿、开头诊断、掉追读分析与按幕验收。
mode: fanqie
when: 只读审稿、开头诊断、掉追读分析与按幕验收。
defaultSubagent: reviewer
styleOverlay: true
references:
  - edit.md
  - opening.md
  - production.md
---

# 原文诊断与追读复盘 · V6

先读 edit.md 对照授权范围。只问原因时交判断、逐字引文、影响与最小建议，不改稿或发提案。首章问题另读 opening.md。需要时用 quality_gate 查机械问题、接缝和两轨提示，优先实读语境。追读数据不足只做文本判断。按幕验收查 production.md。明确要求入库才用 propose_mutation(kind: "chapter.review")。
