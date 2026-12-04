---
id: book-health
name: 全书体检、阶段回检与接缝巡检
command: health
description: 执行跨章机械质检、相邻章接缝直连(seam)、面板数值单调性(panels)、溢出引用审计(audit_refs)与 30/80/150 章实读优先的文风 X 光片回检。
mode: fanqie
when: 连载推进每 5–10 章、跨幕/跨卷前，或到达 30/80/150 章里程碑回检文风漂移与伏笔遗忘时使用。
defaultSubagent: researcher
references:
  - continuity.md
  - platform.md
---

# 全书体检、阶段回检与接缝巡检

## 体检与 30/80/150 章回检协议（实读为主，X 光片为辅）
1. **确定性机械与连续性扫描**：派发 `subagent_run(kind: "researcher")` 依次调用：
   - `quality_gate(scope: "range")`：硬伤残留、残废标点、字数与对话指标；
   - `quality_gate(scope: "panels")`：按章序核查 `【…】` 面板与熟练度/等级单调守恒，拦截并发子状态倒退；
   - `quality_gate(scope: "audit_refs")`：单点清查热态账、伏笔、阶段摘要与大纲中的溢出旧章号或重复章号；
   - `bible_query(scope: "audit")`：核查到期未兑现伏笔、状态时间窗重叠与知情越界。
2. **接缝直连巡检**：对跨幕与近期相邻章调用 `quality_gate(scope: "seam")`，排查微倒带、非跨多日章首报时天气模板与跨多日误用"昨天"。
3. **30 / 80 / 150 章里程碑回检（绝不为凑统计数字改稿）**：
   - 先像真实读者一样通读最近一幕，对照本书 L0 原生品味样段评估现场鲜活度；
   - 再按需调用 `quality_gate(scope: "profile_compare")` 拍一次文风 X 光片（对照近期与早期基准的平均段长、光杆言说词密度与章长偏移），**仅在实读也确实发沉、滑向报告腔或合规反噬应试腔时才提出精修建议**。
4. 按严重度（硬伤与数值倒退 > 溢出引用与伏笔逾期 > 接缝断层 > 节奏与文风漂移）输出可执行体检清单，并给出下一步 `/revise`、`/ledger` 或 `/plan-outline` 建议。
