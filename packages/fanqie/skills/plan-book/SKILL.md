---
id: plan-book
name: 全书立项与卷幕架构
command: plan-book
description: 从核心创意推演立项书卡、故事基石、卷幕承重墙与前序轻量章纲，写入规划暂存区供作者拍板晋升。
mode: fanqie
when: 新建长篇、重塑核心卖点、规划分卷分幕承重墙与开篇前序章纲时使用。
defaultSubagent: planner
references:
  - overview.md
  - genres-35.md
  - examples-guide.md
  - plan-foundation.md
  - plan-structure.md
  - platform.md
  - examples-plan.md
  - templates-plan.md
---

# 全书立项与卷幕架构

## 执行原则
1. **先读现状再规划**：先用 `work_read` 读取当前书名、体量（`short`/`medium`/`long`）、节奏档位（`fast`/`steady`/`slow`/`layered`）及已有设定。
2. **按需查阅参考**（调用 `skill_load(skillId: "plan-book", reference: "<文件名>")`）：
   - 初次立项梳理工序时加载 `overview.md`；对照番茄平台推荐周期与字数节点时加载 `platform.md`；
   - 核对番茄 35 类细分题材读者契约时加载 `genres-35.md`；跨题材机制迁移与防同质化时加载 `examples-guide.md`；
   - 搭建书卡/基石/卷幕架构与对照实例时按需加载 `plan-foundation.md`、`plan-structure.md`、`examples-plan.md` 与 `templates-plan.md`。
3. **三层承重输出一次成型**：
   - **立项书卡（`card`）**：题材、节奏档位 `pace`、一句话核心钩子、读者承诺 `readerPromise`、核心爽点机制。
   - **创作基石（`foundation`）**：主线冲突 `coreConflict`、核心反派/阻滞力量、3–5 条全局不可违背铁律 `locks`（含唯一数值/换算锁）。
   - **卷幕承重墙与轻量前序章纲（`volumes` + `outlines`）**：按体量裁剪真正不等长分幕（4–14 章）；**每一幕须锁齐承重墙要素**（`hookTrigger` 入局诱因、`antagonistAgenda` 对手私利算盘、`focalMinorCast` 具名小人物落点、`climax` 高潮、`stateLockIn` / `stateLockOut` 双端状态硬锁）；**幕纲未定透绝不拆章纲**；前序章纲保持自然呼吸，不框死均质字数盒。
4. **深度推演委派**：结构复杂时派发 `subagent_run(kind: "planner")` 高思考推演，再调用 `plan_stage` 暂存并通过 `propose_mutation(kind: "plan.promote")` 交作者审阅晋升。
