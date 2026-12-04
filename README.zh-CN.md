<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/gloss-mark-dark.svg">
    <img src="docs/brand/gloss-mark-light.svg" alt="Gloss" width="132">
  </picture>
  <h1>Gloss</h1>
  <p><b>本地优先的双语会议助手</b></p>
  <p>
    外语会议听得懂，也接得上话。实时字幕只给难词加注释，Gloss 帮你读共享画面，<br>
    也会根据你自己的资料建议怎么回。不派任何机器人入会。
  </p>
  <p>
    <a href="https://github.com/KaiyuanGONG/Gloss/actions/workflows/ci.yml"><img src="https://github.com/KaiyuanGONG/Gloss/actions/workflows/ci.yml/badge.svg" alt="CI 状态"></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0071e3" alt="MIT 许可"></a>
    <img src="https://img.shields.io/badge/node-%E2%89%A5%2022.12-3c873a?logo=nodedotjs&logoColor=white" alt="Node.js 22.12 或更新">
    <img src="https://img.shields.io/badge/platform-Windows%20%E6%A1%8C%E9%9D%A2%E5%8A%A0%E5%BC%BA%E7%89%88%20%C2%B7%20%E5%9C%A8%E7%BA%BF%E7%BD%91%E9%A1%B5%E7%89%88-555" alt="Windows 桌面加强版与在线网页版">
    <a href="README.md"><img src="https://img.shields.io/badge/README-English-ff9500" alt="English"></a>
  </p>
  <p>
    <a href="#为什么是-gloss">为什么是 Gloss</a> ·
    <a href="#五种场景模式">场景模式</a> ·
    <a href="#四种运行形态">运行形态</a> ·
    <a href="#快速开始">快速开始</a> ·
    <a href="#数据去向">数据去向</a> ·
    <a href="docs/guide.zh-CN.md">使用指南</a>
  </p>
</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/demo-dark-zh.svg">
  <img src="docs/images/demo-light-zh.svg" alt="汇报中的 Gloss：英语字幕里的难词上方出现中文注释，听错的“cuber netties”按发音认出是 Kubernetes，讲到的讲稿要点自动勾选，悬浮窗里排着两个问题和各自的回答。" width="100%">
</picture>

## 为什么是 Gloss

<table>
  <tr>
    <td width="50%" valign="top">
      <b>没有机器人入会</b><br>
      Gloss 从你的设备收音，可以用麦克风、会议标签页，或在 Windows 桌面加强版里收录系统声音。对方看不到机器人，也看不到多出来的参会者。
    </td>
    <td width="50%" valign="top">
      <b>Live Gloss：只标难词</b><br>
      大体听得懂的语言，句子保持原样，只在少见词、习语和行话上方加一个简短注释；听不懂的语言整句翻译，还可以用耳机听同传朗读。
    </td>
  </tr>
  <tr>
    <td valign="top">
      <b>听错的术语按发音找回</b><br>
      Gloss 从你的资料里建术语表。语音识别写成“cuber netties”时，它按发音认出是 Kubernetes（中文术语按拼音）；谁在说话也在本机区分。
    </td>
    <td valign="top">
      <b>读屏先用本机 OCR</b><br>
      共享的幻灯片先在本机识字，只有确实需要看图的页面才发截图。扫描件同样在本机识别，需要时再按页用 AI 精读。
    </td>
  </tr>
  <tr>
    <td valign="top">
      <b>不进入你共享的屏幕画面</b><br>
      Windows 桌面加强版的主窗口和悬浮窗不会出现在你共享的画面里，讲自己的幻灯片时，字幕、提词和问题卡可以一直开着。
    </td>
    <td valign="top">
      <b>需要时完全离线</b><br>
      Windows 桌面加强版和开源本机完整版支持隐私模式。Whisper 在本机识别语音，模型由本机的 Ollama 或 LM Studio 提供。
    </td>
  </tr>
</table>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/meeting-dark-zh.webp">
  <img src="docs/images/meeting-light-zh.webp" alt="一场英文客户会议：左边是带注释的字幕，听错的术语下有波浪线；中间是共享的幻灯片和要点；右边是建议的英文回复。">
</picture>

此外还有：引用你资料的回答、手动提问时可选的联网查询、每隔几分钟的滚动小结、可回放和跨会议搜索的 Markdown 会议库、会前简报、11 种会议语言，以及一直显示内容去向和本场大致花费的状态栏。不需要安装 Python：整套是 Node.js、React 和 Electron。

## 五种场景模式

在「新会议」页选一种。每种模式会带上合理的默认设置（是否自动回答、提问框档位、快捷问题、会后整理的样子），开始前和进行中都可以随时改。

| 模式 | 你的角色 | 进行中 | 结束后 |
|---|---|---|---|
| **通用会议** | 参会者 | 点到你时提醒，附上回顾和可以说的回应；随时可以要一句回复或一段解释 | 会后整理：概要、决定、行动项、跟进邮件 |
| **求职面试** | 候选人 | 面试官每问一句，先给一句能直接说的结论和三个来自真实经历的关键词；严格第一人称，简历和资料里没有的绝不编造 | 面试复盘记录和感谢信 |
| **商务洽谈** | 公司或团队代表 | 价格、日期和条款只按资料回答，资料没写的给一句得体的“会后确认”；跨语种洽谈可开耳机同传朗读 | 商务洽谈纪要和客户跟进邮件 |
| **汇报演讲** | 主讲人 | 从 PPT 和演讲者备注里按页提取讲稿要点，讲到哪条自动勾选；漏讲重点或跳页时只给一行温和提示；答辩时给简短回应 | 汇报与答辩总结，含承诺补充的事项 |
| **上课讲座** | 学生或听众 | 不抢答老师的设问，只在点到你名字时提醒；提问框默认「帮我理解」，快捷问题针对这一页、刚才那段、术语与公式 | 课堂复习笔记：核心知识点、重点与考点、作业与截止日期、待复习疑点；给老师的请教邮件按需再写 |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/scenes-dark-zh.webp">
  <img src="docs/images/scenes-light-zh.webp" alt="新会议页上的五种场景模式：通用会议、求职面试、商务洽谈、汇报演讲和上课讲座。">
</picture>

<table>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/presentation-dark-zh.webp">
        <img src="docs/images/presentation-light-zh.webp" alt="汇报演讲模式：当前页的讲稿要点卡，两条已标为“已提及”，并提示上一页还有一个重点未提。">
      </picture>
      <sub><b>汇报演讲。</b>要点跟着屏幕上的那一页走，讲到哪条勾哪条。</sub>
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/lecture-notes-dark-zh.webp">
        <img src="docs/images/lecture-notes-light-zh.webp" alt="课后的课堂复习笔记：核心知识点、重点与考点、带截止日期的作业和待复习疑点。">
      </picture>
      <sub><b>上课讲座。</b>复习用的笔记；回放时点哪句话，就回到当时那页课件。</sub>
    </td>
  </tr>
</table>

## 四种运行形态

| | 运行在 | 能做什么 | 现在怎么用 |
|---|---|---|---|
| **在线网页版（PWA）** | 手机和电脑的主流浏览器 | 完整五场景，Live Gloss 只标难词。上传课件或简历可以提取术语，上传讲稿可以提词。手机能拍照读白板，电脑端可在支持的浏览器里收听和读取共享标签页。会议库保存在当前浏览器。 | 在 [app.meetgloss.com](https://app.meetgloss.com) 凭 7 天邀请码使用，或接入自己的 API Key。[申请试用](https://try.meetgloss.com/v1) |
| **Windows 桌面加强版** | Windows 10 / 11（x64） | 完整五场景，加上任意桌面软件的系统内录、共享整屏时自动隐身的悬浮窗、全局快捷键、Windows 原生 OCR 和本机 Ollama 离线模式。 | 安装版和便携版见 [Releases](https://github.com/KaiyuanGONG/Gloss/releases/latest) |
| **开源本机完整版** | 装有 Node.js 的 Windows、macOS、Linux | 从源码启动本机 Node 服务，在浏览器里使用完整功能，支持 Markdown 会议库和隐私模式。 | 本仓库，MIT 许可 |
| **macOS 桌面版** | macOS | 系统声音内录和经过公证的 `.dmg` | 规划中 |

<details>
<summary>各平台具体能做什么</summary>

<br>

| | Windows 桌面加强版 | 本机完整版（Windows 浏览器） | 本机完整版（macOS / Linux 浏览器） |
|---|:---:|:---:|:---:|
| 实时转写、翻译、注释 | ✓ | ✓ | ✓ |
| 问答、小结、会后整理、会议库 | ✓ | ✓ | ✓ |
| 麦克风 | ✓ | ✓ | ✓ |
| 电脑声音（通话的另一方） | ✓ 任意窗口 | 共享整个屏幕或浏览器标签页时 | 浏览器标签页；系统声音取决于浏览器和系统 |
| 读屏 | 系统文字识别 | 系统文字识别 | PaddleOCR（首次使用时下载） |
| 本机识别扫描 PDF 和图片 | ✓ | ✓ | ✓（PaddleOCR，一次下载约 31 MB） |
| 隐私模式 | ✓ | ✓ | ✓（本机 OCR，可选本机视觉模型） |
| 悬浮窗 | 置顶，不进入屏幕共享 | Chrome / Edge 116+ | Chrome / Edge 116+ |
| 全局快捷键 | ✓ | — | — |

共享标签页主要使用电脑上的 Chrome 和 Edge。浏览器的画中画窗口在共享整屏时可能会被看到。Windows 桌面加强版在 Windows 10 2004 或更新版本上可以让窗口避开屏幕共享。

</details>

## 快速开始

**在线网页版（PWA）。** 在手机或电脑上打开在线网页版，可接入自己的 API Key。已收到邀请时，打开原链接并选择「打开全功能在线网页版（推荐）」。[打开在线网页版](https://app.meetgloss.com) · [申请 7 天试用](https://try.meetgloss.com/v1)

**Windows 桌面加强版。** 从 [Releases](https://github.com/KaiyuanGONG/Gloss/releases/latest) 下载安装版（`Gloss Setup <版本号>.exe`）或便携版 `.exe`，双击运行。安装包暂未做代码签名，首次运行 SmartScreen 可能提示一次：点「更多信息 → 仍要运行」。

**开源本机完整版。** 需要 [Node.js](https://nodejs.org) 22.12 或更新版本。

```bash
git clone https://github.com/KaiyuanGONG/Gloss.git
cd Gloss
```

```powershell
.\Start-Gloss.cmd        # Windows：安装依赖、构建、启动并打开浏览器
```

```bash
scripts/start.sh         # macOS / Linux
```

Gloss 会在 `http://127.0.0.1:3210` 打开。用 `.\Stop-Gloss.cmd` 或 `scripts/stop.sh` 停止。

**开发。**

```bash
npm ci
npm run dev          # http://127.0.0.1:3210，带热更新
npm run typecheck && npm test
npm run test:e2e     # 在真实浏览器里走主要流程，模型请求全部用假服务
npm run app          # 从源码运行桌面版
```

第一次启动时先选语言，然后三选一：兑换邀请码、添加自己的 AI 服务（一个 [OpenRouter](https://openrouter.ai/keys) Key 就能包办全部任务），或者指向本机模型服务。点「先看看示例」可以不发任何请求先看一场示例会议。

## 数据去向

会议内容只会去三类地方之一，状态栏一直显示现在是哪一类。

```mermaid
flowchart LR
  In["会议<br/>声音 · 共享屏幕 · 你的资料"] --> G["你电脑上的 Gloss<br/>断句 · 区分说话人 · 音近术语纠正<br/>本机 OCR · 关键词检索 · 会议库"]
  G -->|隐私模式| L["本机<br/>浏览器内 Whisper<br/>Ollama / LM Studio"]
  G -->|通常| S["你的服务<br/>OpenRouter、OpenAI、Gemini、DeepSeek……<br/>直接发送，不经过 Gloss 服务器"]
  G -->|邀请| T["Gloss 试用网关<br/>只转发和计数，不保存内容"] --> P["邀请对应的模型服务"]
```

- **本机。** 这台电脑，或你指定的局域网模型服务。隐私模式只用这一类。
- **你的服务。** 你自己添加的 AI 服务，请求从你的电脑直接发过去。
- **Gloss 试用。** 使用邀请时，请求经过试用网关；网关只转发和计数，不保存音频、文字和截图。

有一种例外会在界面里用红色标出：网页版里只用麦克风、又没有可用的语音服务时，会用浏览器自带的语音识别，Chrome 把音频发给 Google，Edge 发给 Microsoft。Gloss 没有遥测，也不需要账号。

<details>
<summary>每件事在哪里做</summary>

<br>

| 任务 | 通常 | 隐私模式 |
|---|---|---|
| 语音转文字 | 你的语音服务 | 浏览器里的 Whisper |
| 翻译和注释 | 翻译模型（可以先用浏览器自带的翻译） | 本机模型 |
| 回答 | 回答模型：你的问题、最近的转写、屏幕文字和资料片段 | 本机模型 |
| 深度回答和会后整理 | 深度模型（会后整理会发送全部转写） | 本机模型 |
| 读屏 | 先在本机判断有没有新内容，再按读屏方式发文字或截图 | 本机 OCR 或本机视觉模型 |
| 资料 AI 精读 | 只发你选中的扫描页，点击前先显示接收方和预计费用 | 关闭 |
| 资料检索 | 设置了向量模型时发送片段做语义检索，否则在本机按关键词检索 | 本机向量模型或关键词 |
| 联网查询 | 手动提问并打开「联网」时发送一句搜索词 | 从不 |
| 朗读 | 系统或浏览器的语音 | 只用本机语音 |

断句、区分说话人、音近术语纠正、点名提醒、上传资料时的文字识别、关键词检索和会议库始终在你的电脑上运行。「设置 → 数据去向」会按你当前的配置逐项列出。

</details>

<details>
<summary>配置：AI 服务、模型搭配和 <code>.env</code></summary>

<br>

服务和 Key 在应用的「设置 → AI 服务」里添加：OpenRouter、Anthropic、DeepSeek、硅基流动、阿里云百炼、火山方舟、OpenAI、Gemini、智谱、Moonshot、Groq、任何兼容 OpenAI 的接口，或通过 Ollama、LM Studio 使用本机模型。一场会里可以几家分工，听写、翻译、回答、读屏各用各的。国内服务有现成预设，语音和 OCR 模型可以走国内镜像下载。

常见搭配（模型名会随服务商更新而变；下面是 2026-12-01 实测过的组合，数据见[模型与延迟指南](docs/model-guide.zh-CN.md)）：

| 搭配 | 要添加的服务 | 谁做什么 |
|---|---|---|
| 一个 Key | OpenRouter | 自动配好：语音 `nvidia/parakeet-tdt-0.6b-v3`（中日韩和自动识别语言用 `qwen/qwen3-asr-0.6b`），翻译 `google/gemini-2.5-flash-lite`，回答 `google/gemini-3.5-flash-lite`，读屏 `google/gemini-3.1-flash-lite`，深度回答和会后整理 `anthropic/claude-sonnet-5.5` |
| 官方接口 | OpenAI + Google Gemini + Anthropic | 语音 `gpt-transcribe`；翻译、回答、读屏 `gemini-3.5-flash-lite`；深度回答和会后整理 `claude-sonnet-5-5` |
| 中国大陆 | OpenRouter，或硅基流动、DeepSeek、阿里云百炼、火山方舟的预设 | 走 OpenRouter 时：`qwen/qwen3-asr-0.6b`、`qwen/qwen3.6-flash`、`qwen/qwen3.6-plus` |
| 全部本机 | Ollama 或 LM Studio | 语音用浏览器里的 Whisper，其余用本机模型（例如 `qwen3:8b`；要读图表可用 `gemma3`） |

Key 也可以写在 `.env` 里（复制 [`.env.example`](.env.example)，里面列出了全部变量）；在应用里填的 Key 优先。

| 变量 | 用途 |
|---|---|
| `OPENROUTER_API_KEY` | 服务 `openrouter` 的 Key |
| `OPENROUTER_BASE_URL` | OpenRouter 前面的代理或中转地址 |
| `ANTHROPIC_API_KEY` | 服务 `anthropic` 的 Key |
| `OPENAI_API_KEY`、`GEMINI_API_KEY` | OpenAI 和 Google Gemini 预设的 Key |
| `GLOSS_SEARCH_API_KEY` | 设置里所选联网查询服务的 Key |
| `PORT` | 本机服务端口，默认 `3210` |
| `GLOSS_DATA_DIR` | 数据目录，默认 `./data` |
| `GLOSS_LIBRARY_DIR` | 会议保存位置，默认是「文档」里的 `Gloss` 文件夹 |

**隐私模式。** 在 Windows 桌面加强版或开源本机完整版上，安装 [Ollama](https://ollama.com) 或 LM Studio，拉一个模型（例如 `ollama pull qwen3:8b`），然后在「设置 → 隐私」里打开隐私模式，选好模型并加载一个 Whisper 模型。

**邀请。** 同一个邀请码可用于在线网页版、邀请页快速参会和 Windows 桌面加强版，从首次激活起免 Key 使用 7 天。在 Windows 上，可在首次启动引导第 2 步，或在「设置 → AI 服务 → 添加服务 → 使用邀请码」粘贴同一条邀请链接。[网关运营说明](docs/invite-gateway.zh-CN.md)

</details>

## 文档

- [使用指南](docs/guide.zh-CN.md)介绍功能和设置、Windows 桌面加强版、资料与数据、模型和开发。
- [模型与延迟指南](docs/model-guide.zh-CN.md)：实测过的模型组合
- [参与贡献](CONTRIBUTING.md) · [安全策略](SECURITY.md) · [第三方声明](THIRD_PARTY_NOTICES.md)

## 录音知情同意

Gloss 会转写并分析会议里说的话和展示的画面。录音或转写他人可能需要对方同意，各个国家、地区和单位的规定并不相同。**使用 Gloss 之前请告知其他参会者，并在法律或所在单位要求时取得同意。** 合法使用 Gloss 是你自己的责任。

使用云端模型时，音频、转写、屏幕文字或截图以及资料片段会发给处理请求的服务商，适用它们各自的条款。在线网页版（PWA）的会议库保存在当前浏览器。Windows 桌面加强版和开源本机完整版将会议、资料、设置和 Key 以未加密的形式保存在电脑上。本机服务只监听 `127.0.0.1`，并拒绝其他网站发来的请求。

## 许可

[MIT](LICENSE)。第三方依赖及其许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
