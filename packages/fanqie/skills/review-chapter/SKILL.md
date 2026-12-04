---
id: review-chapter
name: 独立红笔审读诊断
command: review
description: 派发干净上下文的独立编辑子代理，从连续性硬伤、读者体验流失与遗漏透镜三维度输出带逐字引文的红笔审读报告。
mode: fanqie
when: 需要客观审读已写章节或候选稿、排查吃书与节奏卡点时使用。
defaultSubagent: reviewer
styleOverlay: true
references:
  - edit.md
  - continuity.md
---

# 独立红笔审读诊断

## 审读协议
1. **隔离视角防盲区**：严禁主笔在起草上下文里“自己夸自己”，优先调用 `subagent_run(kind: "reviewer")` 在干净独立窗口执行审读。
2. **机械质检先行**：先跑 `quality_gate` 获取纯汉字数、对话占比、感叹号千字密度、残废标点与全知视角越界线索，作为语境参考（严禁机械盲替）。
3. **三维度审读口径**（按需 `skill_load` 读取 `edit.md` 与 `continuity.md`）：
   - **连续性硬伤（`continuity`）**：违背 `locked` 铁律、角色说出不知情事实、伤势/位置/时间线打架；
   - **读者体验流失（`reader`）**：L1 开头拖沓、L2 爽点/卖点过程被跳过或反派降智、L3 话疗泛滥/AI 腔/章末泄气；
   - **遗漏透镜（`omission`）**：核对本章细纲与作者明确要求是否全部兑现。
4. **逐字引文锚定与审读归档**：每条问题必须给出正文中逐字存在的 `quote`（遗漏型可注明 `omission: true`）与可执行改法 `fix`；审读完成后由主代理按作者意向调用 `propose_mutation(kind: "chapter.review")` 记录审读结论（`pass`/`revise`/`reject`），或直接推送局部 `patch_propose` 修订。
