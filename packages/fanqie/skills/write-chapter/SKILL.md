---
id: write-chapter
name: 首章起笔与接续写作
command: write
phase: write
description: 第一段、首章、试写、贴文续段、半章锁定续写或正式逐章起稿。
mode: fanqie
when: 第一段、首章、试写、贴文续段、半章锁定续写或正式逐章起稿。
defaultSubagent: drafter
styleOverlay: true
references:
  - base.md
  - opening.md
  - scene.md
  - dispatch.md
---

# 首章起笔与接续写作 · V6

先读 base.md。第一段、开篇描写、第一章另读 opening.md。续段、后续章开头直接接前文。无样段从人物处境自然起笔，按作者指定范围停笔。轻任务只交所需文字，免建档、免暂存。
正式项目用 context_build(chapterId, purpose: "draft", renderText: true) 现装写前包。核对 warnings.continuity 与上章版本，降级时用 chapter_read 回读关键现场。半章续写用 continueFromExisting 锁住已有前缀。沿用本书写法与定稿声音，跨幕先确认上幕结算。总控在场景卡住时从 scene.md 选一条，写进当章 note，用完即撤。
写完回读主戏、行动依据与可承接的后果。新稿自行修整，既有稿只动授权部分。正式候选用 draft_stage 暂存一份合稿，有具体疑点才交审改。多案与连续写作查 dispatch.md，正式续章等前章采用；多章试读用 previousChapterId 和 previousCandidateId 选定上章候选，沿临时版本续接，不记账。暂存时把 context_build 返回的 previousSource 原样交给 draft_stage，版本已变则重新核对。
