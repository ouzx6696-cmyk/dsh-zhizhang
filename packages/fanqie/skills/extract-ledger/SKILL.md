---
id: extract-ledger
name: 定稿记账与阶段摘要
command: ledger
description: 从已定稿章节自动抽取新人物、状态变更、知情变化、伏笔推进，并在跨幕/跨卷时生成阶段记忆 rollup 提案。
mode: fanqie
when: 章节定稿后需要同步设定集账本，或完成一幕/一卷需要沉淀阶段记忆摘要时使用。
defaultSubagent: extractor
references:
  - continuity.md
---

# 定稿记账与阶段摘要

## 抽取纪律
1. 优先派发 `subagent_run(kind: "extractor")`（轻量快速模型）读取目标章正文与截至上一章的 `bible_query` 视图，避免把原始抽取噪点塞进主对话。
2. 只抽取正文中**明确发生**的新事实：
   - 新登场实体（人物/物品/地点/势力/规则/术语），附 `voiceAnchor`；
   - 状态变更（伤势、位置、身份、持有物、阵营）；
   - 知情边界更新（某角色明确得知或误判某真相）；
   - 伏笔埋设、推进或回收。
3. **铁律保护**：严禁静默覆盖已有 `locked` 铁律；发现与既有设定冲突时显式标注冲突项。
4. 将抽取结果汇总为 `propose_mutation(kind: "bible.upsert")` 批量提案卡，交由作者一键确认入库。
