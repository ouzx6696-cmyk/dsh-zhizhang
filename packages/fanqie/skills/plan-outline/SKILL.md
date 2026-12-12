---
id: plan-outline
name: 按幕滚动章纲规划
command: plan-outline
phase: plan
description: 先核验或补全幕纲承重墙与多方私心矩阵（未定透不拆章纲），再按幕增量生成后续 5–15 章轻量自然呼吸细纲并排布伏笔三拍法与钩子轮换。
mode: fanqie
when: 存纲不足、进入新幕、收到逾期伏笔提醒或需要调整后续章节剧情走向时使用。
defaultSubagent: planner
references:
  - serial-engineering.md
  - plan-outline.md
  - rhythm.md
---

# 按幕滚动章纲规划（构盘态）

## 执行流程
1. 调用 `work_read(scope: "plan")` 与 `bible_query(scope: "as_of")` 读取当前卷幕结构、热态账、已有章纲末章位置、逾期与到期伏笔及角色四层知情边界。
2. **幕纲承重墙与私心矩阵门禁**：动笔拆章纲前，先检查目标幕是否已锁齐五要素（入局诱因 `hookTrigger`、多方私心与对手算盘 `antagonistAgenda`、具名小人物落点 `focalMinorCast`、核心高潮 `climax`、幕初/幕末双端状态硬锁 `stateLockIn`/`stateLockOut`）。**若幕纲尚未定透，先补全幕纲并暂存确认，绝不空心强拆章纲。**
3. 按需调用 `skill_load(skillId: "plan-outline", reference: "<文件名>")` 加载 `serial-engineering.md`（幕型脉冲律、常规连续高压 ≤3 章、多方私心矩阵与伏笔三拍法）、`plan-outline.md` 与 `rhythm.md`。
4. 切出轻量自然呼吸章纲（单章主戏压 40–70 字纯因果，标清 `involvedEntities` 出场人物与 `payoffThreads` 关联伏笔，人物名须 ≥2 字防误配），确保：
   - 与上章钩子及热态定格帧严丝合缝，禁连章时间跳转开篇与模板套句结尾；
   - 优先消化逾期/到期伏笔，长线伏笔走三拍法（早埋 → 过渡章无意晃一眼保活 → 换幕高潮回收）；
   - 严守四层知情边界，杜绝角色提前知情；
   - 相邻两幕错开幕型与玩法标签，常规连续高压 ≤3 章后必插换气/分赃/微摩擦章。
5. 单章细纲用 `propose_mutation(kind: "outline.upsert")` 一键确认；批量多章滚动章纲调用 `plan_stage` 暂存并通过 `propose_mutation(kind: "plan.promote")` 交作者晋升。
