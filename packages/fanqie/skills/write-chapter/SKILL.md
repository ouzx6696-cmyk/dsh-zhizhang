---
id: write-chapter
name: 章节共创起稿与续写
command: write
phase: write
description: 执行番茄长篇单章起稿、半章锁定续写或关键章共享前缀多路线并行起稿，严格写手态清场、正向生命力四引擎驱动，自带双轨质检、接缝直连与跨态回跳。
mode: fanqie
when: 写新章、从半章断点续写、单章试写，或为黄金三章/大高潮生成 2–3 套差异化剧情路线时使用。
defaultSubagent: drafter
styleOverlay: true
references:
  - craft.md
  - scene-voice.md
  - write-chapter.md
  - scene.md
  - rhythm.md
  - prose.md
  - examples-write.md
  - templates-write.md
  - samples-urban.md
  - samples-system.md
  - samples-fast.md
  - samples-steady.md
  - samples-slow.md
  - samples-firstperson.md
---

# 章节共创起稿与续写（写手态）

> **裁决序**：不可逆底线 > 已采用叙事事实 > 本书立项硬核与 `L0` 创作基因 > 默认赛道策略。
> **写手态严格清场**：本态仅加载正向写作手册与当前 `context_build` 单调 `L0–L4` 上下文包；**严禁混载审改手册、16 码负面表、审改案例、远期卷纲与旧卷正文**。

## 核心工艺纪律（正向高电压生命力四引擎）
1. **写前单调 `L0–L4` 精准装包**：
   - 先由主代理调用 `context_build(chapterId, purpose: "draft", renderText: true)` 装配 5 层单调上下文：`L0` 创作基因/锁定边界/世界刻度/本书原生样段（满 10 章附近 10 章声线基准卡仅作漂移对照）→ `L1` 本幕合同与热态账/不可逆总账 → `L2` 本幕连续正文（超预算从幕首渐进降级为正文末段摘录，绝不以旧纲覆盖事实）→ `L3` 本场召唤人物/规则/知情边界与逾期伏笔提醒 → `L4` 本章轻纲与 `rhythmIntent`。
   - 若装包报缺纲、缺人物、或逾期伏笔未决，先提示回构盘态处理；委派 `drafter` 时将 `prefixText` 传入 `sharedContext` 最大化 KV-Cache 命中。
   - **按需查阅参考时机**（调用 `skill_load(skillId: "write-chapter", reference: "<文件名>")`）：
     - 完整查阅正向生命力四引擎、四条叙事真实律、全赛道分轨质感与幕末连环高潮时加载 `craft.md`；
     - 冷启动校声线（仅当 `voiceSamplesCount < 2` 时按题材/档位择一读取：`samples-urban.md` 都市、`samples-system.md` 系统、`samples-fast.md` 快推、`samples-steady.md` 稳推、`samples-slow.md` 慢燃、`samples-firstperson.md` 第一人称）；本书一旦锁定 2–4 段原生样段即以本书原声为准；
     - 需要激活现场感官声线时加载 `scene-voice.md`；需要完整起稿步骤时加载 `write-chapter.md`；
     - 设计多角色现场交锋与调度时加载 `scene.md`；调整快慢变速与断章呼吸时加载 `rhythm.md`；
     - 打磨口语质感与句段节奏时加载 `prose.md`；需要对照成稿示范或分场模板时按需加载 `examples-write.md` 或 `templates-write.md`。
2. **正向生命力四引擎落笔**：
   - **说书人松弛白话与去名辨声**：用自然叙事连接垫词打破电报体，30–48 字松弛闲叙配 4–10 字短句猛收；群像按人锁死句长、口头习惯与思维切入角，遮名辨声。
   - **手机屏轻段与潜台词裸对话**：叙事段主体 20–35 字、清百字砖块；对话段 30%–50%，2 人互呛多用纯裸对话，说完即止、禁台词后跟心理旁白翻译；系统/规则放行 1%–5% 极简 `【...】` 结算条。
   - **首章即爽与拉扯环**：首章/换场章前 250–300 字切入活人对话与刺眼冲突，快爽首章必交至少 1 次明面小反杀或解压奇观；核心交锋禁亮底牌一回合滑跪；高燃打戏先钉物理距尺与硬约束、大招前给 1–2 句静音特写帧；日常靠微摩擦与嘴硬分赃抓追读，催泪走笑意托刀法。
   - **先演后讲与四条叙事真实律**：规则先演异常后补讲 1–3 句；精明对手永远维护自身利益、禁当众自曝底牌；视角人物离场镜头跟走；设定入肉不打卡；跨章转述已演剧情一句带过。
3. **跨态回跳纪律**：
   - 写手可当场自补生活细节与小人物毛边；
   - 凡涉及因果链、能力边界、金手指代价或既成事实的设定缺口，**须停笔 → 切回构盘态更新设定与热态账 → 重跑 `context_build` → 回写手态**，绝不边写边私改硬设定。
4. **单轨 vs 共享前缀多路线**：
   - 日常章节：直接起草并调用 `draft_stage` 写入候选暂存区（正文纯净，零 Markdown 粗斜体、工程章号或自检说明）；
   - 黄金三章 / 大高潮 / 作者要求多方案：调用 `subagent_run(kind: "drafter", sharedContext, branches)` 共享冻结前缀并行生成 2–3 条差异化路线。
5. **双轨门禁与审改触发边界**：
   - `draft_stage` 后核查 `quality_gate(scope: "text")` 与 `quality_gate(scope: "seam")`：无标签机械硬伤当场修清；
   - **仅当轨 1 卫生码（`[卫生/...]`）亮红时**才转入审改态（`/revise`）做每章一轮微创并复检；**轨 2 生命力码（`[生命力/...]`）非阻断，仅记入幕末漂移复盘**，写手态不反复抛光。
   - 重要章节可派发独立 `subagent_run(kind: "reviewer")` 红笔审读；最后通过 `canvas_focus` 点亮中栏对照交作者裁决。
