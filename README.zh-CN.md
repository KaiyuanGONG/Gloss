<div align="center">
  <picture> <source media="(prefers-color-scheme: dark)" srcset="docs/brand/gloss-mark-dark.svg"> <img src="docs/brand/gloss-mark-light.svg" alt="Gloss 猫头鹰标志" width="108"> </picture>
  <h1>Gloss</h1>
  <p><strong>本地优先的双语会议与学习助手</strong></p>
  <p>跟上外语对话、看懂共享画面，也知道下一句怎么接。</p>
  <p>
    <a href="https://app.meetgloss.com"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/cta-app-dark-zh.svg"><img src="docs/images/cta-app-light-zh.svg" alt="打开在线网页版（PWA）" height="36"></picture></a>
    <a href="https://meetgloss.com/#trial"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/cta-trial-dark-zh.svg"><img src="docs/images/cta-trial-light-zh.svg" alt="申请 7 天免费体验" height="36"></picture></a>
    <a href="https://meetgloss.com"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/cta-site-dark-zh.svg"><img src="docs/images/cta-site-light-zh.svg" alt="产品官网与演示" height="36"></picture></a>
    <a href="README.md"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/cta-lang-dark-zh.svg"><img src="docs/images/cta-lang-light-zh.svg" alt="Read in English" height="36"></picture></a>
  </p>
  <p>
    <a href="https://github.com/KaiyuanGONG/Gloss/actions/workflows/ci.yml"><img src="https://github.com/KaiyuanGONG/Gloss/actions/workflows/ci.yml/badge.svg" alt="CI 构建和测试工作流"></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MITNC--1.0-15803d" alt="MITNC-1.0"></a>
    <a href="package.json"><img src="https://img.shields.io/badge/Node.js-%E2%89%A5%2022.12-3c873a" alt="Node.js 22.12 或更新版本"></a>
    <a href="#版本选择"><img src="https://img.shields.io/badge/platform-Windows%20%26%20Web%20PWA-555" alt="Windows 桌面版和在线网页版（PWA）"></a>
  </p>
</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/demo-dark-zh.svg">
  <img src="docs/images/demo-light-zh.svg" alt="Gloss 动效演示。难词上方浮出注释，耳机可听同传。听错的「红蒙」按读音改为「鸿蒙」，讲过的要点自动勾选，旁边出现一条基于个人资料的建议回复。" width="100%">
</picture>

**会议原话** · “Le vrai goulot d’étranglement reste le déploiement en production.”<br>
**实时译文** · “真正的瓶颈还是生产环境的部署。” *Goulot d’étranglement* 在这里指“瓶颈”。<br>
**建议回答** · “部署的哪一步最耗时间？”

## 30 秒选好上手方式

1. **先免费试试。** [申请 7 天免费体验](https://meetgloss.com/#trial)。模型额度已备好，无需写代码或申请 API Key。在线网页版（PWA）和 Windows 桌面版共用邀请额度，**从首次激活起计 7 天**。预览和下载安装包都不计时。
2. **已有 API Key。** [打开在线网页版（PWA）](https://app.meetgloss.com)，或直接下载 [Windows 安装版（.exe）](https://github.com/KaiyuanGONG/Gloss/releases/download/v2.0.0/Gloss.Setup.2.0.0.exe) / [免安装便携版（.exe）](https://github.com/KaiyuanGONG/Gloss/releases/download/v2.0.0/Gloss-2.0.0-portable.exe)（也可前往[邀请页](https://try.meetgloss.com)）。到 **设置 → AI 服务** 添加自己的 API Key。
3. **想在本机跑。** [从源码启动](#快速开始)，或者配好 Whisper 和本机模型，[免费离线使用](docs/guide.zh-CN.md#本地隐私模式)。

## 2.0.0 新功能

共享画面后，可以就屏幕内容提问，在悬浮窗里切换思路、代码和字幕。Windows 桌面版支持自定义全局快捷键。还可以把同一局域网内的手机用作副屏，扫码后要在电脑上批准连接。

Gloss 托管网关的直连邀请默认使用 GPT-6.2 Sol 生成深度回答和会议纪要。使用自己的 OpenAI API Key 时，可在 **设置 → AI 服务** 选择深度模型。升级会保留你原先自选的模型。

## 为什么是 Gloss

11 种语言同场自由混讲，耳机可听同传，建议回复引用你自己的资料。Gloss 不派机器人入会。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/compare-dark-zh.svg">
  <img src="docs/images/compare-light-zh.svg" alt="Gloss 与常见会议工具的功能对比，展示只标难词、音近词和拼音纠错、耳机同传、本机 OCR、基于资料的回答，以及 Windows 桌面版的共享屏幕防入画。" width="100%">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/meeting-dark-zh.webp">
  <img src="docs/images/meeting-light-zh.webp" alt="Gloss 会议界面。左边是带注释的实时字幕，中间是当前共享幻灯片和要点，右边是建议回复。" width="100%">
</picture>

### 全屏放映时，提词留在自己的屏幕

仅 **Windows 桌面版**支持共享屏幕防入画。Windows 10 2004 及以上版本中，主窗口和悬浮窗均不进入整屏共享画面。全屏放映时，观众看到的是幻灯片。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/screen-share-dark-zh.svg">
  <img src="docs/images/screen-share-light-zh.svg" alt="Windows 全屏放映共享对比。观众看到幻灯片，主讲人的屏幕多一个带字幕、提词勾选和建议回复的悬浮窗。" width="100%">
</picture>

### 手机能拍，电脑能并排看

在手机上拍白板、看字幕、打开回答抽屉。换到宽屏，字幕、共享画面和回答三列并排。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/devices-dark-zh.webp">
  <img src="docs/images/devices-light-zh.webp" alt="左侧是电脑上的 Gloss 三栏界面，右侧是手机在线网页版（PWA）的拍照入口、字幕和回答抽屉。" width="100%">
</picture>

## 五种场景模式

在 **新会议** 选择场景，Gloss 会按用途安排提词、快捷提问和会后整理。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/modes-dark-zh.svg">
  <img src="docs/images/modes-light-zh.svg" alt="五种场景模式。通用会议记决定和行动项，求职面试按简历组织回答，商务洽谈查资料里的条款，汇报演讲自动勾要点，上课讲座生成复习笔记。" width="100%">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/scenes-dark-zh.webp">
  <img src="docs/images/scenes-light-zh.webp" alt="新会议界面的场景选项：通用会议、求职面试、商务洽谈、汇报演讲和上课讲座。" width="100%">
</picture>

<details>
<summary>看汇报提词与课堂回放特写</summary>

**汇报演讲。** 要点卡随幻灯片换页，讲到哪条勾哪条。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/presentation-dark-zh.webp">
  <img src="docs/images/presentation-light-zh.webp" alt="当前幻灯片的讲稿要点卡，讲过的条目已经勾选。" width="100%">
</picture>

**上课讲座。** 课后生成结构化复习笔记。保留截图后，在回放里点一句字幕，就能回看当时的课件。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/lecture-notes-dark-zh.webp">
  <img src="docs/images/lecture-notes-light-zh.webp" alt="课堂复习笔记，包含核心知识点、考点、作业和待复习疑点。" width="100%">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/lecture-replay-dark-zh.webp">
  <img src="docs/images/lecture-replay-light-zh.webp" alt="课堂回放界面。选中的字幕与当时显示的课件联动。" width="100%">
</picture>

</details>

## 版本选择

- **在线网页版（PWA）** · [手机、电脑打开即用](https://app.meetgloss.com)，会议库保存在当前浏览器。
- **Windows 桌面版** · 推荐 Windows 用户使用，可收听任意软件的电脑声音，并支持共享屏幕防入画。可从 [GitHub Releases](https://github.com/KaiyuanGONG/Gloss/releases/latest) 或[邀请页](https://try.meetgloss.com)下载安装包。
- **本机版源码可见** · MITNC-1.0。[从源码启动](#快速开始)，将会议保存为 Markdown。
- **macOS 桌面版（规划中）** · 现在用 Mac，可选择在线网页版（PWA）或开源本机版。

<details>
<summary>平台兼容性与 Windows 安装说明</summary>

| 能力 | 在线网页版（PWA） | Windows 桌面版 | 开源本机版 |
| --- | --- | --- | --- |
| 转写、翻译、回答、会后整理 | 完整五场景 | 完整五场景 | 完整五场景 |
| 收音和画面 | 麦克风、手机拍照；电脑端支持共享标签页 | 麦克风、任意软件的电脑声音及共享画面 | 麦克风、共享标签页；系统声音视浏览器和操作系统而定 |
| OCR | 本机 OCR，视浏览器支持而定 | Windows 原生 OCR | Windows 原生 OCR；macOS 和 Linux 使用 PaddleOCR |
| 会议库 | 当前浏览器，可回放和导出 Markdown | 本机 Markdown 文件夹 | 本机 Markdown 文件夹 |
| 可配本机模型完全离线 | 可使用 Windows 桌面版或开源本机版 | Whisper、Ollama 或 LM Studio | Whisper、Ollama 或 LM Studio |
| 悬浮窗 | 支持的桌面 Chrome / Edge | 置顶；Windows 10 2004 及以上不进入共享画面 | 支持的桌面 Chrome / Edge |
| 全局快捷键 | — | 支持 | — |

桌面版 Chrome 或 Edge 116+ 支持浏览器悬浮窗。浏览器的画中画可能进入整屏共享画面。体验 Windows 桌面版时，用邀请链接下载安装包，并在首次启动引导里粘贴同一个链接。早期安装包尚未签名，首次启动可能弹出 SmartScreen 提示。[Windows 安装指南](docs/guide.zh-CN.md#windows-桌面版)

</details>

## 快速开始

在 Windows、macOS 或 Linux 上运行开源本机版，需从源码启动（GitHub Releases 目前仅提供 Windows 安装包，macOS / Linux 无需下载 Release）。

**1. 安装 Node.js**

安装 [Node.js](https://nodejs.org/) 22.12 或更新版本（在终端运行 `node -v` 确认）。

**2. 获取源码**

```bash
git clone https://github.com/KaiyuanGONG/Gloss.git
cd Gloss
```

未安装 Git 时，也可点击仓库页 **Code → Download ZIP** 下载并解压，再在终端进入解压目录。

**3. 启动本机服务**

**macOS / Linux · 终端**

```bash
bash scripts/start.sh
```

**Windows · PowerShell**

```powershell
.\Start-Gloss.cmd
```

启动脚本会自动安装依赖、完成构建并打开终端里显示的地址，默认为 `http://127.0.0.1:3210`。如果 Windows 保留了这个端口，或其他应用正在使用它，Gloss 会依次尝试 `23210`、`33210` 和 `43210`。手动设置的其他 `PORT` 保持不变。推荐使用桌面版 Chrome 或 Edge 116+。

首次启动按引导填写 API Key 或粘贴邀请链接。需要完全离线时，在 **设置 → 隐私** 配置 Whisper 与 Ollama 或 LM Studio。

停止服务：macOS / Linux 运行 `bash scripts/stop.sh`，Windows 运行 `.\Stop-Gloss.cmd`。

**开发与测试**。在仓库目录下运行。

```bash
npm ci
npm run dev
npm run typecheck
npm test
```

## 数据去向

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/data-flow-dark-zh.svg">
  <img src="docs/images/data-flow-light-zh.svg" alt="会议语音、共享画面和资料先在本机处理，再流向三路之一：本机离线模型、自有 API Key 所选服务或 7 天免费体验网关。" width="100%">
</picture>

- **完全离线隐私模式。** 下载模型后，Whisper 和 Ollama 或 LM Studio 在本机或局域网处理会议内容。
- **自有 API Key 直连。** 模型请求从你的设备直接发到你选的服务商。
- **7 天免费体验网关。** 转发模型请求并记录用量，不保存会议音频、文字和截图。管理员可按邀请查看服务异常，明细最多保留 7 天，汇总最多保留 30 天。

打开 **设置 → 数据去向**，按你的配置查看各项处理位置。

<details>
<summary>每件事在哪里做</summary>

| 任务 | 使用云端服务时 | 隐私模式 |
| --- | --- | --- |
| 语音识别 | 语音服务，符合条件的麦克风会话可用浏览器识别 | 浏览器里的 Whisper |
| 翻译和注释 | 翻译模型，可先使用浏览器翻译 | 本机模型 |
| 回答 | 将问题、最近转写、屏幕文字和相关资料片段发给回答模型 | 本机模型 |
| 深度回答和会后整理 | 深度模型；会后整理可发送整场转写 | 本机模型 |
| 读屏 | 先做本机 OCR，按读屏方式发文字或截图 | 本机 OCR 或本机视觉模型 |
| 资料 AI 精读 | 先显示接收方和预计费用，再发送你选中的页面 | 关闭 |
| 资料检索 | 按配置向量服务检索，或在本机按关键词检索 | 本机向量模型或关键词 |
| 联网查询 | 手动提问并打开「联网」时发送一句搜索词 | 关闭 |
| 朗读 | 系统或浏览器语音 | 本机语音 |

断句、说话人区分、音近词纠错、点名提醒、上传时的文字识别、关键词检索和会议库都在本机处理。在线网页版（PWA）的转写、画面摘要、会后整理和选择保留的截图、录音都存在浏览器数据库。会议录音是可选的：只留在你的设备上，结束时勾选才保存。Windows 桌面版和开源本机版将会议、资料、设置和 API Key 以未加密形式保存在本机，本机服务默认监听 `127.0.0.1`。使用浏览器内置语音识别时，Chrome 或 Edge 可能把麦克风音频发给浏览器服务商。

</details>

<details>
<summary>模型搭配与环境变量</summary>

在 **设置 → AI 服务** 添加服务。听写、翻译、回答和读屏可分别选择模型，也可共用一个服务。[模型与延迟指南](docs/model-guide.zh-CN.md)有实测组合及具体模型名称。

| 搭配 | 示例 |
| --- | --- |
| 一个 API Key | OpenRouter 可一次配置听写、翻译、回答、读屏和会后整理。 |
| 官方接口 | 用 OpenAI 听写、Gemini 翻译或读屏、Anthropic 做会后整理，也可以自己组合。 |
| 中国大陆 | 可选 OpenRouter，或硅基流动、DeepSeek、阿里云百炼和火山方舟等预设。 |
| 完全离线 | Whisper 识别语音，其余交给 Ollama 或 LM Studio，例如使用 `qwen3:8b` 处理文字。 |

从 [`.env.example`](.env.example) 复制 `.env` 配置本机服务。应用里填写的 API Key 优先。

| 变量 | 用途 |
| --- | --- |
| `OPENROUTER_API_KEY`、`OPENROUTER_BASE_URL` | OpenRouter 的 API Key 和可选中转地址 |
| `ANTHROPIC_API_KEY`、`OPENAI_API_KEY`、`GEMINI_API_KEY` | 对应服务预设的 API Key |
| `GLOSS_SEARCH_API_KEY` | 设置中所选联网查询服务的 API Key |
| `PORT` | 本机服务端口，默认 `3210` |
| `GLOSS_DATA_DIR` | 数据目录，本机服务默认 `./data` |
| `GLOSS_LIBRARY_DIR` | 会议库位置，默认是「文档」下的 `Gloss` 文件夹 |

**离线配置。** 安装 [Ollama](https://ollama.com/) 或 LM Studio，下载本机模型，在 **设置 → 隐私** 里选择模型，先下载 Whisper，再开启隐私模式。[隐私模式指南](docs/guide.zh-CN.md#本地隐私模式)

**邀请。** 在首次启动时粘贴邀请链接，也可到 **设置 → AI 服务 → 添加服务 → 使用邀请码** 添加。[网关运营说明](docs/invite-gateway.zh-CN.md)

</details>

## 文档

[使用指南](docs/guide.zh-CN.md) · [模型与延迟指南](docs/model-guide.zh-CN.md) · [品牌文案规范](docs/brand/copy.md)

[参与贡献](CONTRIBUTING.md) · [安全策略](SECURITY.md) · [第三方声明](THIRD_PARTY_NOTICES.md)

演示与社区：[产品官网](https://meetgloss.com) · [抖音 · 演示视频](https://www.douyin.com/user/MS4wLjABAAAAo4JNqAdKNNSjxgBtYmWVCJbsM8U4nCCoYPKKU6zARZo) · [小红书 · 使用指南](https://xhslink.cn/o/1QCBXowFFHf)

## 录音知情同意

**使用 Gloss 转写或分析会议前，请告知参会者，并按适用规定取得同意。** 处理云端请求所需的音频、转写、屏幕内容或资料片段会发给对应的服务商，适用其服务条款。

## 许可

[MITNC-1.0](LICENSE)。依赖及其许可见[第三方声明](THIRD_PARTY_NOTICES.md)。

此前按 MIT 发布的版本仍适用原条款。
