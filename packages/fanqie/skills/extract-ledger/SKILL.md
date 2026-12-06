---
id: extract-ledger
name: 定稿记账、热态维护与幕末三向沉降
command: ledger
description: 从已定稿章节抽取人物/状态/知情/伏笔与单一动态热态账（<=60行红线），并在跨幕/跨卷时执行三向沉降与幕末快照提案。
mode: fanqie
when: 章节定稿后同步热态账与设定集，或完成一幕/一卷需要执行三向沉降与阶段摘要时使用。
defaultSubagent: extractor
references:
  - continuity.md
---

# 定稿记账、热态维护与幕末三向沉降

## 抽取与单一真源纪律（正文 > 作者锁定 > 热态账与设定集 > 未采用草稿）
1. 优先派发 `subagent_run(kind: "extractor")` 读取目标章正文与截至上一章的 `bible_query` 视图（含 `hotState`），隔离抽取噪音；需要核对热态账上限、四层知情差或幕末三向沉降字段规范时按需调用 `skill_load(skillId: "extract-ledger", reference: "continuity.md")`。
2. **只抽取正文中明确发生的新事实**（严禁静默覆盖 `locked` 铁律；发现冲突必须显式标注）：
   - **单一动态热态账（`entryType: "hot_state"`，严守 `<= 60` 行红线）**：更新 `asOfChapter`、当前日历/时刻天色 `storyClock`、跨 `>3` 天时间跳跃警示 `timeJumpWarning`、上章最后一秒物理定格帧 `freezeFrame`、在场随行 `presentCast` 与留守名单 `awayCast`（防瞬移）、核心数值余量与换算锁 `resourceLedger`、近 3 章爽点/钩子轮换 `recentHookCadence`；
   - **实体与声线（`entryType: "entity"`）**：新登场人物/物品/地点/势力/规则，附 `voiceAnchor`；
   - **状态、知情与伏笔（`state` / `knowledge` / `thread`）**：伤势/持有物/四层知情差/伏笔埋设推进或回收（计划绝不算已回收）。
3. **幕末三向沉降与阶段快照（每幕收官必做）**：
   - ① 已结清短期事务移出 `hotState`；
   - ② 不可逆长期后果、唯一里程碑与幕末核心数值区间沉入 `entryType: "rollup"` 阶段摘要；
   - ③ 稳定人物底色变化同步至 `entity`；
   - 将全部变更打包为 `propose_mutation(kind: "bible.upsert")` 提案确认卡，交由作者一键原子落盘。
