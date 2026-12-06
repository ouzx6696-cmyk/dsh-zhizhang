---
id: tt-write
name: 头条图文起稿与双切角对比
command: tt-write
description: 按资讯(news)/故事(story)/微头条(micro)与垂类语料起草正文，支持共享前缀双切角并行起稿并自动过规则初检。
mode: toutiao
when: 立项卡就绪后起草头条正稿，或需要双切角并行起稿对比时使用。
defaultSubagent: drafter
references:
  - s4-common.md
  - s4-news.md
  - s4-story.md
  - s4-micro.md
  - corpus-common.md
  - corpus-benchmark.md
  - corpus-story-motifs.md
  - corpus-story-texture.md
  - corpus-三农乡土.md
  - corpus-健康养老.md
  - corpus-情感家庭.md
  - corpus-房产楼市.md
  - corpus-教育升学.md
  - corpus-文旅消费.md
  - corpus-民生社保.md
  - corpus-汽车出行.md
  - corpus-社会观察.md
  - corpus-科技数码.md
  - corpus-职场就业.md
  - corpus-财经理财.md
---

# 头条图文起稿与双切角对比

## 赛道路由与起稿纪律
1. **按赛道按需 `skill_load` 读取参考**（参考文件名不带 `references/` 前缀）：
   - 通用写作法则：`s4-common.md` + `corpus-common.md`；对齐标杆成稿节奏与信息密度时加读 `corpus-benchmark.md`；
   - 资讯型（`news`）：`s4-news.md` + 对应垂类 `corpus-<垂类>.md`（如 `corpus-民生社保.md`、`corpus-科技数码.md`）；
   - 故事型（`story`）：`s4-story.md` + `corpus-story-motifs.md` + `corpus-story-texture.md`；
   - 微头条（`micro`）：`s4-micro.md`。
2. **事实可溯源规范**：正文中的所有数值、时间、机构名与引语均有据可查并严格出自已登记来源原文。
3. **单轨 vs 双切角**：
   - 默认单轨直出，写完立即调用 `tt_draft_stage` 写入版本化草稿并运行 `tt_quality_gate`；
   - 作者要求对比不同切口时，调用 `subagent_run(kind: "drafter", sharedContext: ..., branches: [...])` 共享前缀并行产出双切角版本，对比质检分后择优呈交作者。
