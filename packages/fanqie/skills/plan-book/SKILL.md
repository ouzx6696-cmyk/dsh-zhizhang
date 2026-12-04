---
id: plan-book
name: 全书立项与卷幕架构
command: plan-book
description: 从核心创意推演立项书卡、故事基石、卷幕边界与前序章纲，写入规划暂存区供作者拍板晋升。
mode: fanqie
when: 新建长篇、重塑核心卖点、规划分卷分幕与开篇前序章纲时使用。
defaultSubagent: planner
references:
  - overview.md
  - genres.md
  - plan-foundation.md
  - plan-structure.md
  - platform.md
  - examples-plan.md
  - templates-plan.md
---

# 全书立项与卷幕架构

## 执行原则
1. **先读现状再规划**：先用 `work_read` 读取当前书名、体量（`short`/`medium`/`long`）、节奏档位（`fast`/`steady`/`slow`/`layered`）及已有设定。
2. **按需查阅参考**：若需核对题材卖点矩阵或平台开篇基准，调用 `skill_load(skillId: "plan-book", reference: "genres.md")`、`plan-foundation.md` 或 `plan-structure.md`（参考文件名不带 `references/` 前缀）。
3. **三层输出一次成型**：
   - **立项书卡（`card`）**：题材、节奏档位 `pace`、一句话核心钩子、读者承诺 `readerPromise`、核心爽点机制。
   - **创作基石（`foundation`）**：主线冲突 `coreConflict`、核心反派/阻滞力量、3–5 条全局不可违背铁律 `locks`。
   - **卷幕结构与前序章纲（`volumes` + `outlines`）**：按体量裁剪卷幕边界，每卷/幕须给出 `entryCondition` 与 `exitGoal`；前序章纲每章必须明确 `title`、`synopsis`、`conflict`、`hook` 与 `emotionBeat`。
4. **深度推演委派**：结构较复杂时可调用 `subagent_run(kind: "planner")` 在高思考档位完成推演，然后调用 `plan_stage` 写入 `plan/proposals/` 暂存区，并通过 `propose_mutation(kind: "plan.promote")` 生成确认卡供作者审阅晋升。
