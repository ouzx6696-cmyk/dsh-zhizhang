---
id: plan-outline
name: 按幕滚动章纲规划
command: plan-outline
description: 先核验或补全幕纲承重墙（未定透不拆章纲），再按幕增量生成后续 5–15 章轻量自然呼吸细纲并排布钩子与伏笔回收点。
mode: fanqie
when: 存纲不足、进入新幕或需要调整后续章节剧情走向时使用。
defaultSubagent: planner
references:
  - plan-outline.md
  - rhythm.md
---

# 按幕滚动章纲规划

## 执行流程
1. 调用 `work_read(scope: "plan")` 与 `bible_query(scope: "as_of")` 读取当前卷幕结构、热态账、已有章纲末章位置、未回收到期伏笔与角色知情边界。
2. **幕纲承重墙硬门禁**：动笔拆章纲前，先检查目标幕是否已锁齐五要素（入局诱因 `hookTrigger`、对手私利算盘 `antagonistAgenda`、快慢变速与大场面具名小人物 `focalMinorCast`、核心高潮 `climax`、幕初/幕末双端状态硬锁 `stateLockIn`/`stateLockOut`）。**若幕纲尚未定透，先补全幕纲并暂存确认，绝不空心强拆章纲。**
3. 按需调用 `skill_load(skillId: "plan-outline", reference: "plan-outline.md")` 与 `rhythm.md`。
4. 切出轻量自然呼吸章纲（每章聚焦 1 场核心主戏 + 至多 1 短切，不绑死固定字数盒），确保：
   - 与上章钩子及热态定格帧严丝合缝；
   - 优先消化到期伏笔，同时为本幕高潮埋设可交叉核验暗线；
   - 严守四层知情边界，杜绝角色提前知情；
   - 连续两幕须更换筹码与主动方，防止换皮重复。
5. 单章细纲用 `propose_mutation(kind: "outline.upsert")` 一键确认；批量多章滚动章纲调用 `plan_stage` 暂存并交作者晋升。
