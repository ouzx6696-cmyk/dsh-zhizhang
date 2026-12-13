---
id: extract-ledger
name: 定稿记账与幕末结算
command: ledger
phase: plan
description: 采用稿事实提取、热态与知情更新、伏笔分项回收。
mode: fanqie
when: 采用稿事实提取、热态与知情更新、伏笔分项回收。
defaultSubagent: extractor
references:
  - production.md
  - continuity.md
  - dispatch.md
---

# 定稿记账与幕末结算 · V6

按 production.md 实读已采用正文，查 continuity.md 校准状态和知情差。只记有出处的事实，候选与计划不入账。用 propose_mutation(kind: "bible.upsert") 提交更新。跨幕按 dispatch.md 核对授权，止于本幕时结算即停。
