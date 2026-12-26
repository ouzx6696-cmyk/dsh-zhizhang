---
id: plan-book
name: 全书立项与写法选择
command: plan-book
phase: plan
description: 脑洞、书名简介、故事类型与混合写法、首章设计、正式立项或黄金三章规划。
mode: fanqie
defaultSubagent: planner
references:
  - premise.md
  - flavor.md
  - structure.md
  - serial.md
  - prose.md
  - opening.md
  - dispatch.md
---

# 全书立项与写法选择

脑洞与书名简介读 premise.md，定单书语域、视角和对话读 flavor.md，排驱动与兑现节奏读 structure.md。轻任务到指定交付即停。已有定稿先听原声，平台不决定调性。

正式立项读 serial.md，由宿主按步骤编排。用 plan_stage 暂存书卡、基石、卷幕或章纲，propose_mutation(kind: "plan.promote") 待作者确认。本书约定用 propose_mutation(kind: "work.settings")。多案交接查 dispatch.md。转写手后读 prose.md，前三章或累计不足两万汉字加读 opening.md。
