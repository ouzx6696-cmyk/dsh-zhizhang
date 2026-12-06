---
id: tt-deliver
name: 头条验收核对与交稿单确认
command: tt-deliver
description: 核对文章达标状态、选定标题（≤34 字）、台账查重与固定末句要求，生成验收或交稿确认卡供作者拍板。
mode: toutiao
when: 文章质检达标后准备推进至已验收或生成最终交稿单与同步台账时使用。
references:
  - s7-delivery.md
  - template-delivery.md
---

# 头条验收核对与交稿单确认

## 交稿前核对清单
1. 核对终审交付顺序与交稿单格式时先按需调用 `skill_load(skillId: "tt-deliver", reference: "s7-delivery.md")` 与 `template-delivery.md`。
2. 调用 `tt_read` 与 `tt_quality_gate(scope: "full")` 确认最新正稿满足全部硬性条件：
   - 立项卡完整；
   - 选定标题 ≤ 34 字且与 `ledger.csv` 近期记录不撞车；
   - 规则评分 ≥ 84 分、零 `fail`、零硬闸、无未定位事实硬伤。
3. 验收、状态流转与生成 `交稿单.md`（自动追加固定末句并锁定草稿只读）均属于**作者显式裁决动作**。
4. 核对无误后调用 `tt_propose_mutation`（`kind: "article.transition"` 或 `"article.deliver"`）生成确认卡，交由作者一键拍板落盘并同步 `ledger.csv`。
