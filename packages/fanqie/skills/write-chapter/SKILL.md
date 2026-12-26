---
id: write-chapter
name: 首章起笔与接续写作
command: write
phase: write
description: 第一段、首章、试写、贴文续段、半章锁定续写或正式逐章起稿。
mode: fanqie
defaultSubagent: drafter
styleOverlay: true
references:
  - prose.md
  - opening.md
---

# 首章起笔与接续写作

先读 prose.md。起笔、前三章或累计不足两万汉字加读 opening.md。贴文续段紧接原动作与声线，轻任务只交文字，免建档、免暂存。

正式项目用 context_build 现装写前包，核对前章来源、版本与阻断项，降级时用 chapter_read 回读关键现场。半章续写锁住已有前缀。到指定范围即停。整章候选用 draft_stage，把装包证明与 previousSource 原样交回，版本已变就重装。多章试读沿同一候选链，不记账。
