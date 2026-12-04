---
id: plan-outline
name: 按幕滚动章纲规划
command: plan-outline
description: 基于既有卷幕坐标与设定集，按幕增量生成后续 5–15 章细纲并排布钩子与伏笔回收点。
mode: fanqie
when: 存纲不足、进入新幕或需要调整后续章节剧情走向时使用。
defaultSubagent: planner
references:
  - plan-outline.md
  - rhythm.md
---

# 按幕滚动章纲规划

## 执行流程
1. 调用 `work_read` 与 `bible_query` 读取当前卷幕结构、已有章纲末章位置、未回收到期伏笔与角色状态。
2. 需要细化节奏起伏与钩子密度时，按需调用 `skill_load(skillId: "plan-outline", reference: "plan-outline.md")` 与 `rhythm.md`。
3. 为目标幕规划连续章纲，确保：
   - 与上一章章末钩子严丝合缝衔接；
   - 优先消化到期伏笔，同时为本幕高潮埋设至少 1 条可交叉验证的暗线；
   - 严禁角色在未获知情报前做出知情决策。
4. 单章细纲可直接调用 `propose_mutation(kind: "outline.upsert")` 交作者一键确认；批量多章滚动章纲调用 `plan_stage` 暂存并给出核心转折摘要供作者确认合并。
