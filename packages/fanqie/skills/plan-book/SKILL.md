---
id: plan-book
name: 全书立项与卷幕架构
command: plan-book
phase: plan
description: 从核心创意推演情绪商品契约、活设定戏剧悖论、反通胀金手指曲线、防模板人物圈、卷幕承重墙与前序轻量章纲，写入规划暂存区供作者拍板晋升。
mode: fanqie
when: 新建长篇、重塑核心卖点、规划分卷分幕承重墙与开篇前序章纲时使用。
defaultSubagent: planner
references:
  - serial-engineering.md
  - overview.md
  - genres-35.md
  - examples-guide.md
  - plan-foundation.md
  - plan-structure.md
  - platform.md
  - examples-plan.md
  - templates-plan.md
---

# 全书立项与卷幕架构（构盘态）

> **裁决序**：不可逆底线 > 已采用叙事事实 > 本书立项硬核与 `L0` 创作基因 > 默认赛道策略。

## 执行原则
1. **先读现状再定盘**：先用 `work_read(scope: "overview")` 读取当前书名、体量（`short`/`medium`/`long`）、节奏档位（`fast`/`steady`/`slow`/`layered`）及已有设定；用户已定的立项硬核、卖点、悖论与必演钩子必须写入并深化，严禁擅自降格。
2. **按需查阅参考**（调用 `skill_load(skillId: "plan-book", reference: "<文件名>")`）：
   - 核对情绪商品契约、活设定戏剧悖论三问、反战力通胀三解药、防 LLM 模板坍缩与卷末掀桌三法时加载 `serial-engineering.md`；
   - 初次立项梳理工序时加载 `overview.md`；对照番茄 2026-12 签约三模式、推荐评估与字数节点时加载 `platform.md`；
   - 核对番茄 35 类细分题材读者契约时加载 `genres-35.md`；跨题材机制迁移与防同质化时加载 `examples-guide.md`；
   - 搭建书卡/基石/卷幕架构与对照实例时按需加载 `plan-foundation.md`、`plan-structure.md`、`examples-plan.md` 与 `templates-plan.md`。
3. **三层承重输出一次成型**：
   - **立项书卡（`card`）**：题材（匹配三档半文言上限）、节奏档位 `pace`、三拍简介、一句话核心钩子、读者承诺 `readerPromise` 与爽感盈亏底线。
   - **创作基石（`foundation`）**：主线冲突 `coreConflict`、活设定戏剧悖论与反通胀金手指曲线、防模板人物圈与首卷贴身宿敌、3–5 条全局不可违背铁律 `locks`（含唯一数值/换算锁）。
   - **卷幕承重墙与轻量前序章纲（`volumes` + `outlines`）**：按体量裁剪不等长分幕（破冰幕 6–10 章，常规连续高压 ≤3 章脉冲律）；每幕锁齐承重墙要素（`hookTrigger`、`antagonistAgenda` 多方私心矩阵、`focalMinorCast`、`climax`、`stateLockIn`/`stateLockOut`）；**幕纲未定透绝不拆章纲**；首章 `C001` 钩子先行，快爽前 300 字直入活人对话并落定首口明面爽点。
4. **深度推演委派**：结构复杂时派发 `subagent_run(kind: "planner")` 高思考推演，再调用 `plan_stage` 暂存并通过 `propose_mutation(kind: "plan.promote")` 交作者审阅晋升。
