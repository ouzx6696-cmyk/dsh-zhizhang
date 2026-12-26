# 织章

**本地优先的中文写作工作室 —— AI 负责检索、起草与暂存，作者负责裁决和落盘。**

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)
[![Node.js 22.19+](https://img.shields.io/badge/Node.js-22.19%2B-339933.svg)](package.json)
[![Electron](https://img.shields.io/badge/Electron-Desktop-47848F.svg)](apps/desktop/package.json)
[![Latest release](https://img.shields.io/github/v/release/ouzx6696-cmyk/dsh-zhizhang?label=release)](https://github.com/ouzx6696-cmyk/dsh-zhizhang/releases/latest)

织章面向番茄长篇与今日头条，同时提供 Windows 桌面端和本地 Web 预览。它把正文、卷幕章大纲、设定集、伏笔账、拆书与技法卡片放在同一处，让你接着上次停笔的地方继续写。AI 的修改先成为可见的候选，只有作者确认后才进入正式稿件。

![织章工作台：左侧卷章目录、中间稿纸、右侧伴写栏](design/studio/images/workspace.png)

## 核心能力

- **番茄长篇** — 从独立创作基因与六维风味、免建档试写、十项任务路由、立项与卷幕规划，到章节起稿、双轨 20 码机械诊断、多版连写、按幕连读、设定集与伏笔账；支持旧书 TXT / 目录接管、番茄工作台技能书库双向交换，以及 `.txt` / `.docx` 导出。
- **今日头条** — 从立项卡、标题矩阵到 `news` / `story` / `micro` 三赛道路由，按规则做确定性质检、来源逐字核验，并覆盖验收、交稿、已发全周期的台账。
- **作者主权协作** — 在「静墨书案」工作台中并排查看卷章目录、稿纸与伴写栏；AI 的修改可逐句或整章对照，由作者决定采纳或保留原句。正文采纳、定稿、合章、设定写入、头条交稿与发布标记等正式动作都需要显式确认。
- **本地优先** — 桌面端与本地 Web 预览共用同一后端；作品与状态保存在本机，支持作品与会话分别备份、恢复。

## 快速开始

### 下载安装

前往 [GitHub Releases](https://github.com/ouzx6696-cmyk/dsh-zhizhang/releases/latest) 下载当前版本。桌面端目前只构建 Windows x64：

| Release 资产 | 用途 |
| --- | --- |
| `Zhizhang-<版本>-win-x64.exe` | NSIS 安装包；安装版可在「设置 › 关于」中检查更新 |
| `Zhizhang-<版本>-win-x64.zip` | 免安装压缩包，解压后运行 `Zhizhang.exe` |
| `zhizhang-<版本>-src.zip` | 对应版本的源码归档 |
| `SHA256SUMS` | 除自身外各发布资产的 SHA-256 校验和 |
| `latest.yml`、`Zhizhang-<版本>-win-x64.exe.blockmap` | 自动更新清单与差分块 |
| `RELEASE-CONDITIONS.json` | 构建版本、提交与代码签名状态 |
| `CHANGELOG.md`、`README.md`、`STATUS.md`、`USER-GUIDE.md` | 随版本归档的文档副本 |

发布标签与 Release 标题统一为 `v<版本>`，且必须与根 `package.json` 版本一致。GitHub Release 的发布说明直接取自 [CHANGELOG.md](CHANGELOG.md) 中对应的 `## <版本>` 段。下载后可在同一目录校验：Git Bash 运行 `sha256sum --check --ignore-missing SHA256SUMS`，PowerShell 可用 `Get-FileHash` 对照清单。

### 从源码运行

环境要求：Node.js `>=22.19` 与 npm。

```bash
npm ci
npm run dev            # 本地 Web 预览，默认 http://127.0.0.1:3000
npm run desktop:dev    # Electron 桌面端开发模式
```

Windows PowerShell 如果禁止运行 `npm.ps1`，请改用 `npm.cmd`。更完整的使用流程见[使用指南](docs/USER-GUIDE.md)。

## 文档

| 文档 | 适合谁 | 内容 |
| --- | --- | --- |
| [使用指南](docs/USER-GUIDE.md) | 作者 / 使用者 | 安装运行、界面布局、模型配置、长篇与头条流程、备份恢复、快捷键 |
| [写作方法论](docs/WRITING.md) | 作者 / 提示词维护者 | 创作原则、技能体系、两个引擎的工具与规则、技能资产维护 |
| [系统架构](docs/ARCHITECTURE.md) | 开发者 | 分层与源码地图、核心契约、运行时不变量、存储与安全、开发流程与扩展清单 |
| [项目状态](docs/STATUS.md) | 维护者 | 当前真实基线、验证结果、已知缺口与待办 |
| [更新日志](CHANGELOG.md) | 所有人 | 按版本记录的变更历史；GitHub Release 说明直接取自对应的 `## <版本>` 段 |

## 开发与验证

```bash
npm run check           # 类型检查、Lint、格式与约束
npm test                # 单元 / 契约 / 集成测试
npm run verify          # 静态检查、测试、双端构建、不变量与 Web E2E
npm run release:verify  # 发布前完整体检（含 Electron E2E）、NSIS/ZIP 打包与安装包冒烟（Windows）
```

更完整的测试矩阵、构建与发布命令见[系统架构 · 开发流程](docs/ARCHITECTURE.md)和[项目状态](docs/STATUS.md)。

## 相关项目

想在 DeepSeek Harness Web 中使用？安装 [dsh-zhizhang-v2](https://github.com/ouzx6696-cmyk/dsh-zhizhang-v2)。

## 许可证

本项目自 2026-12-20 起按 [MIT + NO CLAUDE License（MITNC-1.0）](LICENSE) 提供。该许可证属于 **source-available（源代码可用）** 许可证，而非 OSI 认可的开源许可证。此前已发布的版本仍按其发布时随附的许可证提供；第三方组件继续适用各自的许可证。
