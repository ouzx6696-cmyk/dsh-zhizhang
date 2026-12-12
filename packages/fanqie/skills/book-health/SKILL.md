---
id: book-health
name: 全书体检、漂移雷达与接缝巡检
command: health
phase: plan
description: 执行双轨 16 码批量扫描、近 10 章声线基准卡、字数加权漂移趋势、接缝微倒带与起收同质（连 3 章时间跳转/模板结尾）、面板单调性、悬空与逾期伏笔审计。
mode: fanqie
when: 幕末结算前、连载推进每 5–10 章、到达 2万/8万/10万/15万字或 30/80/150 章节点回检文风漂移与伏笔遗忘时使用。
defaultSubagent: researcher
references:
  - continuity.md
  - platform.md
---

# 全书体检、漂移雷达与接缝巡检（构盘态）

## 体检与阶段回检协议（实读为主，双轨雷达为辅）
1. **确定性双轨与连续性扫描**：派发 `subagent_run(kind: "researcher")` 依次调用：
   - `quality_gate(scope: "range")`：一次输出机械硬伤、轨 1 `[卫生/...]` 与轨 2 `[生命力/...]` 诊断码计数、近 10 章声线基准卡（`voiceBaseline`）、字数加权漂移趋势（`driftTrend`：段长膨胀/口语脱水/语气发干）、跨章套话复读（`cliche_cross_repeat`）与起收同质告警（连 ≥3 章时间跳转开篇、章尾模板套句）；
   - `quality_gate(scope: "panels")`：按章序核查 `【…】` 面板与熟练度/等级单调守恒，拦截并发子状态倒退；
   - `quality_gate(scope: "audit_refs")`：清查热态账、伏笔、阶段摘要与大纲中的溢出章号、重复章号、悬空人物/伏笔引用及逾期未收伏笔；
   - `bible_query(scope: "audit")`：核查到期未兑现伏笔、状态时间窗重叠与知情越界（核查连续性审计规范时加载 `skill_load(skillId: "book-health", reference: "continuity.md")`）。
2. **接缝直连巡检**：对跨幕与近期相邻章调用 `quality_gate(scope: "seam")`，排查微倒带、非跨多日章首报时天气模板与跨多日误用“昨天”。
3. **平台节点与 30 / 80 / 150 章实读回检（绝不为凑统计数字改稿）**：
   - 在 **2 万 / 8 万 / 10 万 / 15 万字** 平台签约/推荐评估节点前（连载最多 3 次评估、完本 1 次机会，8 万评估→7 天验证→10 万推荐，详见 `platform.md`），务必完成本页全套扫描与按幕连读复验；
   - 对比本书固定 `L0` 原生品味样段与近 10 章声线基准卡，调用 `quality_gate(scope: "profile_compare")` 查看早期 vs 近期对比，**仅在实读也确实发沉、滑向报告腔或脱水时才提出精修建议**。
4. 按严重度（机械硬伤与数值倒退 > 轨 1 卫生真病 > 逾期伏笔与悬空引用 > 接缝与起收同质 > 轨 2 生命力漂移）输出可执行体检清单，并明确指向下一步 `/revise`（审改态一轮微创）、`/ledger` 或 `/plan-outline`。
