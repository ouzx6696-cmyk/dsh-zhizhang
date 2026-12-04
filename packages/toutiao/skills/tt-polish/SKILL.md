---
id: tt-polish
name: 头条证据核验与反刷分精修
command: tt-polish
description: 运行纯 TS 规则质检（≥84 分且零硬闸）与原文逐字证据核验，定向红笔精修并严格拦截口语/小标题刷分。
mode: toutiao
when: 草稿完成后执行质检、事实核验、去 AI 腔精修或将低分稿修至达标验收态时使用。
defaultSubagent: reviewer
references:
  - s5-editing.md
  - s6-qa.md
---

# 头条证据核验与反刷分精修

## 达标闭环
1. 调用 `tt_quality_gate(scope: "full")` 获取三项确定性裁定结果：
   - **原文逐字证据核验**：找出所有未在来源中定位的数值/时间/机构/引号声明（`unlocated` / `unsupported`）；
   - **纯内存规则 QA**：检查总分（须 **≥ 84 分**）、零 `fail` 项、零硬闸、`ai_traces` 与维度扣分明细；
   - **反刷分监测**：检查是否存在为凑分堆砌口语垫话或乱拆小标题的异常。
2. 需要客观挑刺时派发 `subagent_run(kind: "reviewer")` 结合 `s5-editing.md` 与 `s6-qa.md` 输出带原句引用的红笔清单。
3. **定向精修（最多 2 轮）**：
   - 仅改 1–3 处：调用 `tt_patch_propose` 推送原地红删绿增建议；
   - 整篇精修：改完调用 `tt_draft_stage` 写入新版本并复跑 `tt_quality_gate`，确认分数达标、证据全定位且反刷分通过。
4. 严禁为了凑分机械硬塞“说白了”“讲真”“其实吧”等口语标记或拆碎正常段落。
