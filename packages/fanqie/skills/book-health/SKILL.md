---
id: book-health
name: 全书体检与接缝巡检
command: health
description: 跨章节扫描机械质检指标、伏笔到期风险、设定状态冲突与相邻章/跨卷接缝断层，输出可执行修复清单。
mode: fanqie
when: 连载推进每 5–10 章、跨卷前或感觉节奏松散/伏笔遗忘时使用。
defaultSubagent: researcher
references:
  - continuity.md
  - platform.md
---

# 全书体检与接缝巡检

## 体检流程
1. 派发 `subagent_run(kind: "researcher")` 批量调用 `quality_gate`（范围巡检）与 `bible_query(scope: "audit")`，汇总统计均字数、对话占比趋势、感叹号异常章、硬伤残留章、到期未兑现伏笔与状态冲突。
2. 抽检跨卷/相邻章尾首衔接（`chapter_read` 读取章末与次章开头），识别时间差错位、情绪断档或未收口悬念。
3. 按严重度（硬伤 > 伏笔逾期 > 接缝断层 > 节奏漂移）输出精炼体检报告，并主动给出下一步可执行的 `/revise` 或 `/plan-outline` 修复建议。
