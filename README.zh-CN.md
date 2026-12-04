<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/gloss-mark-dark.svg">
    <img src="docs/brand/gloss-mark-light.svg" alt="" width="150">
  </picture>
</p>

<h1 align="center">Gloss</h1>

<p align="center"><b>本地优先的双语会议助手。</b></p>

<p align="center"><a href="README.md">English</a></p>

Gloss 听会议，把你听不懂的语言翻译出来，听得懂的语言只做注释；它读出共享的幻灯片，并根据你自己的资料起草可以直接说出口的回复。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/meeting-dark-zh.webp">
  <img src="docs/images/meeting-light-zh.webp" alt="一场英文会议中的 Gloss：左边是转写和中文翻译，上方固定着正在共享的那一页，右边是建议的回复。">
</picture>

应用运行在你的电脑上：一个本机服务、一个浏览器或桌面窗口，数据存在本机文件夹里。语音识别、翻译和问答使用你选择的云端模型；打开隐私模式后改用这台电脑上的模型。

## 功能

**Live Gloss 实时注释。** 每场会选一种：翻译成你的语言、只标难词、或不翻译。选「只标难词」时句子不再翻译，只在少见词、习语和行话上方标一个简短注释；几种语言混用的会议里，可以勾选你听得懂的语言，其他语言的句子边说边翻译。

**语音相似词术语表。** Gloss 从你的资料里建术语表：产品名、缩写、专业词，每个都有固定译法。语音识别听错术语时，Gloss 按发音把它找出来：拉丁字母的术语看辅音和一个字母的拼写偏差（“cuber netties” → Kubernetes）；中文术语看拼音（“红蒙” → 鸿蒙；三个字及以上的术语，容易混的 zh/z、ch/c、sh/s、n/l 和前后鼻音也算同音）。翻译使用本来的术语，转写里在可疑的词下画线，悬停显示可能的术语。

**按内容读屏。** 分享幻灯片后，可以采用建议范围、手动框选或读整屏。自动模式在本机比较稳定画面的文字，遇到新内容才处理；也可按 S 手动读一张图。Windows 使用系统文字识别，macOS／Linux 使用 PaddleOCR。

**扫描件、幻灯片和表格。** 上传资料时，扫描 PDF 和图片先用本机 OCR 识字。除 Windows 可用的系统识别外，Gloss 会按需准备 PaddleOCR（约 31 MB）。资料库里的「AI 精读」可用读屏模型重读表格、手写和公式，点击前显示接收方与费用，结果可退回本机版。

**需要时给出回答。** 有人问你问题时，Gloss 根据会上说过的话、屏幕内容和你的资料，起草几条要点和一段会议语言的回复。有人叫你的名字时会提醒你。

**提问时查网页。** 使用邀请时，手动提问默认联网，普通和直连邀请用 Tavily，大陆邀请用 DeepSeek。发送前可以关掉这一次的「联网」。使用自己的 AI 服务时，可以为某个问题打开已配置的搜索服务。搜索服务只收到一句搜索词，回答下方会列出网页来源。隐私模式下关闭联网查询。

**会后整理。** 每隔几分钟写一次小结。会议结束后生成纪要：决定、带负责人和日期的行动项，以及一封双语跟进邮件。结束的会议存进会议库，每场一个文件夹，里面是可以直接打开的 Markdown；会议库里可以回放、搜索、跨会议提问，还能为下一场会议准备简报。

**需要时完全本机。** 隐私模式下语音、模型和屏幕都留在你的电脑上：Whisper 在浏览器里运行，其余交给 Ollama、LM Studio 等本机模型服务。

**数据去向一目了然。** 底部的状态栏一直显示会议内容发往哪里：本机、你添加的服务，还是 Gloss 试用，以及这一场已知的费用（部分按标价估算）。「设置 → 数据去向」逐项写着每件事在哪里做、发给谁。

**共享屏幕时不打扰画面。** Windows 桌面版的主窗口和悬浮窗不会出现在你的屏幕共享里，你可以一边讲自己的幻灯片，一边看字幕和提示（需要 Windows 10 2004 或更新版本）。

**服务商由你选。** 添加一个或几个 AI 服务：OpenRouter、Anthropic、DeepSeek、硅基流动、阿里云百炼、火山方舟、OpenAI、Gemini、智谱、Moonshot、Groq、任何其他兼容 OpenAI 的接口，或本机模型（Ollama、LM Studio）。Gloss 知道每个服务能做什么，把它能做的事交给它，一场会里可以几家分工。为中国大陆准备了国内服务的预设，下载语音模型和文字识别模型时可以打开国内镜像。

**纯 JavaScript。** Node.js、Express、React 和 Electron。本机语音识别通过 Transformers.js 在浏览器里运行 Whisper。不需要安装 Python。

新会议可选线下或线上收音，分别设置辅助程度和场景预设（面试、客户沟通、汇报答辩）。桌面悬浮窗可同时看两张问题卡和正在更新的字幕。支持说话人命名、耳机同传朗读和 90% 到 125% 的界面大小。

<img src="docs/images/start-light-zh.webp" alt="旧版新会议页，展示语言、翻译与资料设置。" width="720">

截图来自早期版本。当前入口见[使用指南](docs/guide.zh-CN.md)。

## 数据去向：本机、你的服务、Gloss 试用

会议内容只会去三类地方，界面底部的状态栏一直显示现在是哪一类，点它打开「设置 → 数据去向」，逐项写着每件事在哪里做、发给谁：

- **本机**：在这台电脑上，或交给你指定的局域网模型服务。隐私模式下只用这一类。
- **你的服务**：你在「AI 服务」里添加的服务。请求从你的电脑直接发过去，不经过 Gloss 的服务器。
- **Gloss 试用**：用邀请码试用时，请求经 Gloss 试用网关转发给邀请里的模型服务。网关只转发和计数，不保存音频、文字和截图。

另外，网页版只用麦克风、又没有可用的听写服务时，会用浏览器自带的语音识别：Chrome 把声音发给 Google，Edge 发给微软。这时状态栏和「数据去向」会用红色标出。

```mermaid
flowchart LR
  In["会议<br/>声音 · 共享画面 · 你的资料"] --> G["你电脑上的 Gloss<br/>切分语音 · 区分说话人 · 音近纠错<br/>关键词检索 · 会议库 · 文字识别"]
  G -->|隐私模式| L["本机<br/>浏览器里的 Whisper<br/>Ollama / LM Studio"]
  G -->|平时| S["你的服务<br/>OpenRouter、OpenAI、Gemini、DeepSeek…<br/>直接发送"]
  G -->|邀请试用| T["Gloss 试用网关<br/>只转发和计数"] --> P["邀请里的模型服务"]
```

### 每件事去哪里

| 事情 | 平时 | 隐私模式 | 说明 |
|---|---|---|---|
| 听写 | 你选的听写服务 | 浏览器里的 Whisper | 没有听写服务时：网页版麦克风用浏览器自带识别，其他情况用 Whisper。Windows 桌面版听英语电脑声音时，先用本机的 Vosk 出草稿，保留的文字以服务的结果为准 |
| 翻译与难词 | 翻译模型 | 本机模型 | 可以先用浏览器内置的翻译（本机，整句），来不及时再交给模型；选「不翻译」或会议语言就是你的语言时不发 |
| 回答 | 回答模型 | 本机模型 | 发送问题、最近的转写、画面文字和资料片段；提问时默认带上当前画面的截图 |
| 深度回答与会后整理 | 深度模型 | 本机模型 | 会后整理发送整场转写 |
| 会中小结 | 回答模型（可单独指定） | 本机模型 | 可以在「高级」里关掉 |
| 读屏 | 自动先在本机判断新页，按读屏模式发送文字或截图 | 本机文字识别或本机视觉模型 | 选「只在本机」时用 OCR，纯图表可按 S 主动读取 |
| 资料 AI 精读 | 点击精读后，所选扫描页的图片交给读屏服务 | 关闭 | 试用每页一次请求，可恢复本机 OCR 文字 |
| 资料检索 | 配了向量模型时发资料片段做语义检索，否则本机关键词 | 本机向量模型或关键词 | |
| 联网查询 | 手动提问开启「联网」时发送一句搜索词；邀请默认开启，个人服务默认关闭 | 不联网 | 搜索结果和问题一起交给回答模型，来源列在回答下面 |
| 朗读 | 系统或浏览器的声音 | 只用本机声音 | 浏览器的在线声音（比如 Chrome 的 Google 声音）会收到文字 |

切分语音、区分说话人、音近纠错、点名提醒、上传时的文字识别、关键词检索和会议库都在本机完成。

### 常见搭配

模型名会随服务商更新而变，下面是 2026-12-01 实测过的组合，详细数字见 [模型选择与延迟](docs/model-guide.zh-CN.md)。

| 场景 | 添加的服务 | 分工 |
|---|---|---|
| 一个 Key 搞定 | OpenRouter | 自动配好：听写 `nvidia/parakeet-tdt-0.6b-v3`（中日韩和自动识别语言时改用 `qwen/qwen3-asr-0.6b`），翻译 `google/gemini-2.5-flash-lite`，回答 `google/gemini-3.5-flash-lite`，读屏 `google/gemini-3.1-flash-lite`，深度回答和会后整理 `anthropic/claude-sonnet-5.5` |
| 官方直连 | OpenAI + Google Gemini + Anthropic | 听写 `gpt-transcribe`，翻译、回答和读屏 `gemini-3.5-flash-lite`，深度回答和会后整理 `claude-sonnet-5-5` |
| 中国大陆 | OpenRouter，或硅基流动、DeepSeek、阿里云百炼、火山方舟等预设 | 经 OpenRouter 用 `qwen/qwen3-asr-0.6b`、`qwen/qwen3.6-flash`、`qwen/qwen3.6-plus`；国内直连服务已有预设，还没有逐项实测。下载语音模型可以打开国内镜像 |
| 完全本机 | Ollama 或 LM Studio | 听写用浏览器里的 Whisper，其余交给本机模型（如 `qwen3:8b`）；要读图表就选能看图的模型（如 `qwen3-vl`、`gemma3`）。模型下载好之后断网也能用 |

## 平台支持

| | Windows 10/11 桌面版 | Windows 网页版 | macOS / Linux 网页版 |
|---|:---:|:---:|:---:|
| 实时转写、翻译、注释 | ✓ | ✓ | ✓ |
| 问答、小结、会后整理、会议库 | ✓ | ✓ | ✓ |
| 麦克风 | ✓ | ✓ | ✓ |
| 电脑声音（通话的对方） | ✓ 任意窗口 | 共享整个屏幕或浏览器标签页时 | 浏览器标签页；系统声音取决于浏览器和系统 |
| 读屏 | 系统 OCR | 系统 OCR | PaddleOCR（首次下载） |
| 扫描版 PDF 页面和图片本机识别 | ✓ | ✓ | ✓（PaddleOCR，首次下载约 31 MB） |
| 隐私模式 | ✓ | ✓ | ✓（本机 OCR，图像理解可选本机视觉模型） |
| 悬浮窗 | 始终置顶，对屏幕共享隐藏 | Chrome / Edge 116+ | Chrome / Edge 116+ |
| 全局快捷键 | ✓ | — | — |

完整网页版以桌面 Chrome 或 Edge 为主要入口。手机扫码可在邀请网页用麦克风听现场、看双语字幕、拍照提问并导出记录。桌面安装版适用于 Windows。

## 快速开始

从源码运行需要 [Node.js](https://nodejs.org) 22.12 或更新版本。会议 AI 可以使用七天邀请、个人服务密钥（例如 [OpenRouter](https://openrouter.ai/keys)）或本机模型服务。

```bash
git clone https://github.com/KaiyuanGONG/Gloss.git
cd Gloss
cp .env.example .env    # 然后填入 Key，也可以稍后在设置里填
```

**Windows 源码版。** 在项目根目录运行下列 PowerShell 命令。默认本机地址为 `http://127.0.0.1:3210`，可在 `.env` 中改 `PORT`。

```powershell
.\Start-Gloss.cmd              # 构建并启动本机应用，打开浏览器
.\Start-Gloss.cmd -NoBrowser   # 启动，或复用已运行的 Gloss
.\Stop-Gloss.cmd               # 停止由本目录启动脚本记录的本机服务
```

邀请管理员另用 `.\Open-Gloss-Invites.cmd` 打开 VPS 管理页，或用 `.\Open-Gloss-Invites.cmd -Check` 登录、检查总览并退出本次检查会话。需要已配置的 `vps` SSH 访问权限。[邀请管理指南](docs/invite-gateway.zh-CN.md)

**macOS / Linux：**

```bash
scripts/start.sh            # 加 --no-browser 不自动打开浏览器
scripts/stop.sh
```

首次运行或 `package-lock.json` 变更后，启动脚本会安装依赖。更新源码后，请先关闭正在运行的 Gloss 服务，再启动以加载新版。

服务日志在 `data/server.log` 和 `data/server-error.log`。

第一次启动时，选好语言，兑换邀请或连接自己的 AI 服务，再确认会议保存位置。也可以点 **先看看示例** 直接体验。以后在 **设置 → 使用帮助** 可以重看新手引导或查看快捷键。

**开发：**

```bash
npm ci
npm run dev          # http://127.0.0.1:3210，支持热更新
npm run typecheck
npm test
npm run test:e2e    # 用真实浏览器跑主流程，模型是本机的假服务
```

**桌面版（Windows）：**

```bash
npm run app          # 从源码运行桌面版
npm run app:dist     # 在 release/ 里生成安装版和免安装版 .exe
```

安装包没有代码签名，首次运行时 Windows SmartScreen 可能会提示，点“更多信息 → 仍要运行”。

## 配置

有邀请链接时，可在首次设置或「设置 → AI 服务 → 添加服务」中选择「使用邀请码」。从首次兑换起可用七天，浏览器版与 Windows 桌面版使用同一流程。管理员可在网关配置 OpenRouter、OpenAI、Anthropic（Claude）或 Google Gemini 密钥池按角色分流并自动回退，详见[邀请码网关说明](docs/invite-gateway.zh-CN.md)。

服务和它们的密钥在应用的 **设置 → AI 服务** 里添加。有三把密钥也可以写在 `.env` 里，各自对应同名 id 的服务；应用里填写的优先。[`.env.example`](.env.example) 列出了全部变量：

| 变量 | 用途 |
|---|---|
| `OPENROUTER_API_KEY` | 服务 `openrouter` 的密钥：语音识别、翻译、问答、读屏和资料检索 |
| `OPENROUTER_BASE_URL` | OpenRouter 前面的代理或中转地址（优先于该服务自己的地址） |
| `ANTHROPIC_API_KEY` | 服务 `anthropic` 的密钥：通过 Anthropic 官方接口调用 Claude |
| `OPENAI_COMPAT_API_KEY` | 服务 `custom`（旧版设置里的 OpenAI 兼容接口）的密钥（为空时读取 `OPENAI_API_KEY`） |
| `PORT` | 本机服务端口，默认 `3210` |
| `GLOSS_DATA_DIR` | 数据文件夹，默认 `./data` |
| `GLOSS_LIBRARY_DIR` | 会议保存在哪，默认是“文档”里的 `Gloss` |

**AI 服务。** 在 **设置 → AI 服务** 点 **添加服务**，从列表里选（或选 **其他（OpenAI 兼容）** 自己填地址），粘贴密钥后点 **检测**：只读取模型列表，不产生费用。然后选它的默认模型；列表里有 Gloss 认得的文字模型时会预先选好。正在添加的服务只用给它填的密钥检测，不会用别的服务保存的密钥；每行显示密钥的最后 4 位。添加 OpenRouter 作为回答的服务时，会同时为深度思考单独设好模型。下面的 **用途** 写着听写、翻译、回答、读屏各自实际用哪个服务的哪个模型，都可以更改。旧版本的设置在第一次启动时自动转换，原文件保留为 `settings.v1.json` 和 `secrets.v1.json`。

**没有能听写的服务时。** 很多服务不提供语音识别。这时 Gloss 用本机的 Whisper 识别（第一次使用时下载模型）；只用麦克风的网页版会用浏览器自带的识别。想固定用哪一种，在 **设置 → 高级 → 识别与翻译** 里选。

**Hugging Face 镜像。** Whisper 语音模型和 PaddleOCR 文字识别模型在第一次使用时从 Hugging Face 下载。下载慢时（例如在中国大陆），在 **设置 → 高级 → 资料搜索与下载** 里打开 **下载慢？用国内镜像**（默认填 hf-mirror.com，地址可以改）。

**隐私模式。** 安装 [Ollama](https://ollama.com)（或 LM Studio），拉取一个模型，例如 `ollama pull qwen3:8b`，然后在 **设置 → 隐私** 里打开隐私模式、检测服务、选择模型并加载 Whisper 模型。之后服务端会拒绝所有云端模型调用，也不检测云端服务。本机服务只接受 `localhost`、`[::1]` 和完整的内网 IPv4 地址（127.x、10.x、172.16–31.x、192.168.x），也不跟随它返回的跳转。会议中途打开隐私模式会停止聆听；同传朗读只用本机的声音。

[使用指南](docs/guide.zh-CN.md) 详细介绍了每个功能和设置。

## 隐私与录音知情同意

Gloss 会录制、转写和分析语音与屏幕内容。录制或转写他人的发言可能需要对方同意，不同国家、地区和单位的规定各不相同。**在会议中使用 Gloss 之前，请告知其他参会者，并在法律或所在单位要求时取得他们的同意。** 合法使用 Gloss 是使用者自己的责任。

隐私模式之外，音频、转写、屏幕文字或截图以及资料片段会发给你配置的模型服务商，适用它们的条款。有能听写的服务时，语音发给你为听写选的服务。没有时，只用麦克风的网页版会用浏览器自带的识别，Chrome 和 Edge 会在 Google 或微软的服务器上处理；想让语音留在本机，在 **设置 → 高级 → 识别与翻译** 里选 **本机 Whisper**，或用隐私模式。会议、资料、设置和在应用里填写的 Key 以未加密的形式保存在你电脑上的数据文件夹里。本机服务只监听 127.0.0.1，只响应它自己提供的页面，其他网站发来的请求一律拒绝。Gloss 没有遥测，也不需要账号。

## 许可

Gloss 以 [MIT 许可证](LICENSE) 发布。第三方软件包及其许可证见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
