---
id: extract-ledger
name: 定稿记账、热态维护与幕末三向沉降
command: ledger
phase: plan
description: 按定稿正文事实抽取人物/状态/四层知情/伏笔与单一动态热态账（<=60行红线），并在幕末/半卷/卷末执行三向沉降与阶段快照提案。
mode: fanqie
when: 章节定稿后同步热态账与设定集，或完成一幕/一卷需要执行幕末结算、三向沉降与阶段摘要时使用。
defaultSubagent: extractor
references:
  - continuity.md
---

# 定稿记账、热态维护与幕末三向沉降（构盘态）

## 四级真源与按定稿结算纪律
**真源裁决序**：已采用正式正文 > 作者最新决定（即时落盘） > 当前状态账与人物卡 > 未落稿大纲。**幕合同与大纲非事实，严禁把未写计划改成过去时充当记忆。**

1. 优先派发 `subagent_run(kind: "extractor")` 读取目标定稿章节与截至上一章的 `bible_query` 视图（含 `hotState`），隔离抽取噪音；核对热态账上限、四层知情差或三向沉降字段规范时按需调用 `skill_load(skillId: "extract-ledger", reference: "continuity.md")`。
2. **只抽取正文中明确发生的新事实**（禁提前写入正文未出场人名或未发生事件；核销伏笔前回看正文，**部分兑现只记部分**；区分陈述、推断与已证事实；绝不静默覆盖 `locked` 铁律）：
   - **单一动态热态账（`entryType: "hot_state"`，严守 `<= 60` 行红线）**：更新 `asOfChapter`、精确时刻天色 `storyClock`、跨 `>3` 天时间跳跃警示 `timeJumpWarning`、上章末物理定格帧 `freezeFrame`、在场随行 `presentCast` 与留守名单 `awayCast`（防瞬移）、核心数值余量与换算锁 `resourceLedger`、近 3 章爽点/钩子轮换 `recentHookCadence`；
   - **实体与声线（`entryType: "entity"`）**：新登场人物/物品/地点/势力/规则，附 `voiceAnchor`；
   - **状态、知情与伏笔（`state` / `knowledge` / `thread`）**：伤势/器物刻痕/四层知情差/伏笔埋设推进或实收核销。
3. **幕末三向沉降、半卷压缩与卷末重构**：
   - 幕末先确认已跑 `quality_gate(scope: "act")` 验收整幕；
   - ① 已结清短期事务移出 `hotState`；
   - ② 不可逆长期后果、唯一里程碑与幕末核心数值区间沉入 `entryType: "rollup"` 阶段摘要（长期有效事实须保活于热态、设定或快照）；
   - ③ 稳定人物底色变化同步至 `entity`；
   - 60–90 章半卷归档压缩；卷末以正文核准设定（保留有效条目、更新变化与失效内容，按需刷新 `L0` 样段且不把近期漂移当新基因）；
   - 将全部变更打包为 `propose_mutation(kind: "bible.upsert")` 提案确认卡交作者一键原子落盘，并提示排下一幕章纲。
