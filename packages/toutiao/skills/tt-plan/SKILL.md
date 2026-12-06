---
id: tt-plan
name: 头条立项卡与标题矩阵
command: tt-plan
description: 消化已登记来源素材，生成合规立项卡、≥5 条（≤34 字、覆盖 ≥3 母体）标题矩阵与同赛道轮换结构蓝图。
mode: toutiao
when: 新建头条文章、整理素材立项、拟定标题矩阵或确定开头/结尾式轮换时使用。
defaultSubagent: planner
references:
  - overview.md
  - s1-hot.md
  - s1-evergreen.md
  - s2-selection.md
  - s3-headline.md
---

# 头条立项卡与标题矩阵

## 执行规范
1. **先查来源与台账**：调用 `tt_read` 读取当前文章元数据与全部已登记来源；调用 `tt_search_ledger` 查看同内容线最近文章已用过的开头式、结尾式与标题母体，避免同质化重复。
2. **补齐素材**：若作者刚粘贴了新原文素材尚未入库，由主代理先调用 `tt_propose_mutation(kind: "source.register")` 生成来源确认卡。
3. **立项卡与标题矩阵**（按需 `skill_load` 查阅参考：初建流程读 `overview.md`；热点资讯选题规范读 `s1-hot.md`；常青故事/共鸣选题读 `s1-evergreen.md`；素材甄选与驱动拆解读 `s2-selection.md`；标题母体与矩阵校验读 `s3-headline.md`）：
   - 明确主问题、核心事实（严格源自已登记素材）、目标读者、体裁（`长图文`/`短图文`/`微头条`）、内容线（`资讯线`/`故事线`）与主驱动；
   - 生成 ≥5 条备选标题，每条严格 **≤ 34 字**，覆盖 ≥3 种不同标题母体；
   - 依据台账轮换规则选定本篇开头式与结尾式并给出结构蓝图。
4. 调用 `tt_plan_stage` 写入立项卡并通过 `tt_quality_gate(scope: "card")` 验证立项卡与标题矩阵全项合规。
