# Gloss 模型选择与延迟

下表列出 Gloss 2.0.0 的模型配置。后文的耗时数据来自 2026 年 12 月初的实测。试用者可以打开邀请链接，也可以在试用页输入短码。 [Gloss 试用入口](https://try.meetgloss.com/v1)

## 邀请码用哪一套

管理员签发时选择「7 天试用 · 直连优先」或「7 天试用 · 大陆」。在线网页版（PWA）、Windows 桌面版和开源本机版可兑换同一张码，共用首次激活起算的 7 天和剩余额度。

| 用途 | 直连优先 | 直连备用（OpenRouter） | 大陆试用（OpenRouter） |
|---|---|---|---|
| 听写 | `gpt-transcribe`（OpenAI） | `qwen/qwen3-asr-0.6b` | `qwen/qwen3-asr-0.6b` |
| 翻译、普通问答、读屏、会中摘要 | `gemini-3.5-flash-lite`（Google） | `google/gemini-3.5-flash-lite` | `qwen/qwen3.6-flash` |
| 深度回答、会后纪要 | `gpt-6.2-sol`（OpenAI） | `openai/gpt-6.2-sol` | `qwen/qwen3.6-plus` |

大陆试用的文字请求固定走 OpenRouter 的 Alibaba Cloud Int.，听写由 OpenRouter 选择托管端点。两种邀请都可以在完整版用本机关键词检索资料。 [听写端点](https://openrouter.ai/qwen/qwen3-asr-0.6b/providers) · [Alibaba Cloud Int.](https://openrouter.ai/provider/alibaba)

直连邀请的深度回答默认使用 GPT-6.2 Sol，也可在设置里选择 GPT-6.3 Astra、GPT-5.4 mini 或 Gemini 3.5 Flash-Lite，以邀请显示的选项为准。原先默认使用 Claude 的托管直连邀请会自动切换，原有额度和到期时间保持不变。会后纪要使用默认深度模型，不扣深度回答次数，仍计入总请求和预算。[签发和额度说明](invite-gateway.zh-CN.md)

在[试用入口](https://try.meetgloss.com/v1)输入短码，可以复制邀请链接。打开[在线网页版（PWA）](https://app.meetgloss.com/)或 Windows 桌面版，在「设置 → AI 服务」使用邀请链接。

## 自备 API 的默认与推荐

Windows 桌面版、在线网页版（PWA）和开源本机版 可在「设置 → AI 服务 → 添加服务」接入 OpenRouter、OpenAI、Anthropic、Google Gemini 或 OpenAI 兼容服务。填自己的 API Key，点「检测」加载目录，再到「用途」给各项绑定模型并保存。已有邀请码时，可在「模型服务」切到「自己配置服务」。模型列表取决于服务商目录和该用途的能力，服务未提供目录时可以填写模型 ID。

| 用途 | 内置 OpenRouter 预设 | 直连推荐（自备 Key） | 国内推荐（自备 OpenRouter Key） |
|---|---|---|---|
| 听写 | `nvidia/parakeet-tdt-0.6b-v3`。自动语言或中日韩改用 `qwen/qwen3-asr-0.6b` | `gpt-transcribe`（OpenAI） | `qwen/qwen3-asr-0.6b` |
| 翻译 | `google/gemini-2.5-flash-lite` | `gemini-3.5-flash-lite`（Google） | `qwen/qwen3.6-flash` |
| 实时回答 | `google/gemini-3.5-flash-lite` | `gemini-3.5-flash-lite`（Google）、`claude-haiku-5-5`（Anthropic）、`gpt-5.4-mini`（OpenAI） | `qwen/qwen3.6-flash` |
| 读屏 | `google/gemini-3.1-flash-lite` | `gemini-3.5-flash-lite`（Google）、`gpt-5.4-mini`（OpenAI） | `qwen/qwen3.6-flash` |
| 深度回答、会后纪要 | `openai/gpt-6.2-sol` | `gpt-6.2-sol` 或 `gpt-6.3-astra`（OpenAI） | `qwen/qwen3.6-plus` |
| 会中摘要 | 跟随实时回答 | `gemini-3.5-flash-lite`（Google） | `qwen/qwen3.6-flash` |
| 向量索引 | `openai/text-embedding-3-small` | `text-embedding-3-small`（OpenAI） | — |

模型选择器把已检测到的候选放到「推荐」或紫色的「国内推荐」分组。自备 OpenRouter 还有 `google/gemini-3.5-flash-lite` 可供翻译和会中摘要选择，`google/gemini-2.5-flash-lite` 也可用于短答。多服务可以在同一场会议分工。通用用途选「自动」时，按服务顺序选第一个可用项。

在中国大陆用自己的 Key，也可以直接添加硅基流动、DeepSeek、阿里云百炼或火山方舟等已有预设。听写可配硅基流动，其他用途在各自目录里按能力选择。下面的单项表尚未测这些国内直连服务，也没有法语、德语、西班牙语、日语、韩语的单独耗时。

## 单项实测

下列数据记录测试当时实际调用的模型。GPT-6.2 Sol 和 GPT-6.3 Astra 后续通过了接入验证，尚未在同一条件下测试延迟。

2026-12-01，从同一台 VPS 发出请求。听写用 3 段英语和 2 段中文合成录音，中文短句重复一次。文本用含人数、待审批和两位负责人的虚构会议记录，视觉用同一页预算图表，向量用固定的 4 条文本和 1 条查询。

每组 3 次交错执行。时间从发出请求计到任务完成，实时回答计到第一句完整可读的句子。延迟列统计合格样本，所有尝试都计入合格率。听写检查字词错误和否定，翻译与回答核对指定事实，读屏核对图表数值，纪要核对任务与时间，向量检查第一条检索结果。OpenRouter 上要求推理的候选用低档运行。

| 用途 | 模型（接入方） | 中位数 / 最慢 | 合格 |
|---|---|---:|---:|
| 英语听写 | `nvidia/parakeet-tdt-0.6b-v3`（OpenRouter） | 0.41 / 0.43 秒 | 3/3 |
| 英语听写 | `qwen/qwen3-asr-0.6b`（OpenRouter） | 0.81 / 1.21 秒 | 3/3 |
| 英语听写 | `gpt-transcribe`（OpenAI 直连） | 0.72 / 1.48 秒 | 3/3 |
| 中文听写 | `qwen/qwen3-asr-0.6b`（OpenRouter） | 0.55 / 1.26 秒 | 3/3 |
| 中文听写 | `gpt-transcribe`（OpenAI 直连） | 0.84 / 0.86 秒 | 3/3 |
| 翻译 | `google/gemini-2.5-flash-lite`（OpenRouter） | 0.37 / 0.40 秒 | 3/3 |
| 翻译 | `google/gemini-3.5-flash-lite`（OpenRouter） | 0.49 / 0.58 秒 | 3/3 |
| 翻译 | `gemini-3.5-flash-lite`（Google 直连） | 0.67 / 0.85 秒 | 3/3 |
| 实时回答 | `google/gemini-2.5-flash-lite`（OpenRouter） | 0.28 / 0.39 秒 | 3/3 |
| 实时回答 | `google/gemini-3.5-flash-lite`（OpenRouter） | 0.62 / 0.87 秒 | 3/3 |
| 实时回答 | `gemini-3.5-flash-lite`（Google 直连） | 0.70 / 0.75 秒 | 3/3 |
| 实时回答 | `claude-haiku-5-5`（Anthropic 直连） | 0.61 / 0.79 秒 | 3/3 |
| 实时回答 | `gpt-5.4-mini`（OpenAI 直连） | 0.90 / 0.95 秒 | 3/3 |
| 图表读屏 | `google/gemini-3.1-flash-lite`（OpenRouter） | 0.77 / 0.86 秒 | 3/3 |
| 图表读屏 | `gemini-3.5-flash-lite`（Google 直连） | 0.91 / 0.95 秒 | 3/3 |
| 图表读屏 | `gpt-5.4-mini`（OpenAI 直连） | 0.76 / 0.86 秒 | 3/3 |
| 深度回答 | `anthropic/claude-sonnet-5.5`（OpenRouter） | 4.18 / 9.21 秒 | 3/3 |
| 深度回答 | `claude-sonnet-5-5`（Anthropic 直连） | 4.13 / 4.19 秒 | 3/3 |
| 会后纪要 | `anthropic/claude-sonnet-5.5`（OpenRouter） | 2.59 / 2.67 秒 | 3/3 |
| 会后纪要 | `claude-sonnet-5-5`（Anthropic 直连） | 3.04 / 3.13 秒 | 3/3 |
| 会中摘要 | `google/gemini-3.5-flash-lite`（OpenRouter） | 0.49 / 0.75 秒 | 3/3 |
| 会中摘要 | `gemini-3.5-flash-lite`（Google 直连） | 0.80 / 1.33 秒 | 3/3 |
| 向量索引 | `openai/text-embedding-3-small`（OpenRouter） | 0.33 / 0.34 秒 | 3/3 |
| 向量索引 | `text-embedding-3-small`（OpenAI 直连） | 0.22 / 2.25 秒 | 3/3 |

## 三端组合实测

2026-12-01，三端用同一段合成英文问题、真实邀请和线上模型，经过当时的 VPS 入口。字幕与译文从语音播放结束计到界面显示。浮窗自动回答从问题说完计时，网页手动提问从点发送计时。共享画面使用合成预算图表。旧表中的「普通码」指当时全走 OpenRouter 的配置，「混搭码」指本次测试的官方直连配置。

| 入口与任务流 | 到定稿字幕 | 到完整译文 | 该端重点步骤 |
|---|---:|---:|---|
| Windows 线上面试 · 官方混搭 | 2.12 秒 | 2.73 秒 | 紧凑浮窗首句 2.67 秒 |
| 完整 WebApp 线上会议 · 官方混搭 | 0.88 秒 | 1.37 秒 | 读屏识别出 $15,000。点击生成纪要到结果返回 6.01 秒，纪要随会议保存 |
| 邀请网页版现场会议 · 普通码 | 1.21 秒 | 1.67 秒 | 手动提问首句 0.42 秒，导出通过 |
| 邀请网页版现场会议 · 官方混搭 | 1.20 秒 | 1.86 秒 | 手动提问首句 0.74 秒，导出通过 |

三端的混搭测试均实际命中 OpenAI 听写和 Google 翻译。窗口与邀请网页的问答命中 Google，完整 WebApp 的纪要命中 Anthropic。完整 WebApp 测试用一段额外的预算讨论，并在界面手动生成纪要。新域名的部署验收覆盖页面、兑换和 Windows 下载，模型延迟及大陆网络表现在新域名下待复测。 [邀请网关的本地验证方法](invite-gateway.zh-CN.md#免费验证)

## 邀请网页版延迟复测

历史慢样本在说完后 19.04 秒出定稿，确认听写由 OpenAI 成功返回。同一次测试的复跑耗时 1.20 秒，其中听写请求到响应头为 0.94 秒。历史慢样本没有分段计时，无法确定这 19 秒花在哪一步。

2026-12-01 的 VPS 入口前后各跑 12 场，普通码、混搭码的冷启动和连续开会各 3 场。冷启动用新浏览器和未激活的码，连续场在同一标签页点「再开一场」。麦克风输入同一段 1.58 秒的英语录音 “How do you measure success?”。以采集到的最后一个有声帧为起点，24 场都出完整原文和译文。

| 邀请 | 场景 | 定稿字幕（中位 / 最慢，秒） | 完整译文（中位 / 最慢，秒） |
|---|---|---:|---:|
| 普通码 | 冷启动 | 0.86 / 1.24 → 1.12 / 5.26 | 1.21 / 1.57 → 1.41 / 5.55 |
| 普通码 | 连续场 | 0.69 / 0.72 → 1.29 / 2.84 | 0.99 / 1.00 → 1.58 / 3.18 |
| 混搭码 | 冷启动 | 1.13 / 1.56 → 0.95 / 1.27 | 1.92 / 2.23 → 1.66 / 2.16 |
| 混搭码 | 连续场 | 1.02 / 1.06 → 0.80 / 0.92 | 1.75 / 1.85 → 1.43 / 1.51 |

下表为各阶段中位数（毫秒，修复前 → 修复后）。首次听写可以在确认分段前发出，两段时间会重叠。上游首响包含 VPS 到供应商的网络耗时。字幕显示从听写结果和确认分段都已就绪计时。

| 阶段 | 普通冷启动 | 普通连续场 | 混搭冷启动 | 混搭连续场 |
|---|---:|---:|---:|---:|
| 收音结束 → 首次切分送听写 | 173 → 173 | 167 → 163 | 178 → 178 | 162 → 167 |
| 收音结束 → 确认分段 | 543 → 542 | 529 → 523 | 546 → 549 | 531 → 526 |
| 浏览器排队 | 5.7 → 6.4 | 4.9 → 6.8 | 6.6 → 5.2 | 5.0 → 6.3 |
| VPS 排队 | 0.2 → 0.1 | 0.1 → 0.1 | 0 → 0 | 0 → 0 |
| VPS 校验与转发处理 | 40 → 40 | 22 → 20 | 41 → 57 | 20 → 23 |
| 浏览器与 VPS 往返 | 67 → 73 | 22 → 23 | 68 → 64 | 22 → 23 |
| 上游首响 | 559 → 532 | 464 → 1086 | 835 → 645 | 802 → 570 |
| 字幕显示 | 2.8 → 4.0 | 3.8 → 2.7 | 3.6 → 3.3 | 1.3 → 2.1 |

正常样本的主要等待在上游。普通码的 5.26 秒慢样本里，第一笔听写发出 4.50 秒还未收到响应头，浏览器取消后重试同一模型成功。表中的 VPS 和上游耗时来自收到响应的那笔请求。

网关现已在有备用听写的情况下，等首选响应头最多 3.5 秒，再把同一音频转给备用。受控测试让首选 19 秒才响应、备用约 0.35 秒响应。定稿从 23.72 秒降到 4.04 秒，浏览器的听写上传从两笔降到一笔，整句保留。线上 24 场没有重现历史 19 秒，混搭听写均由首选返回。

## 中国大陆

六个大陆节点从长沙、上海、西安、南昌、北京、南宁访问当时的 VPS 入口，均返回 HTTP 200，总耗时 0.42–0.76 秒。这是打开网页的 HTTPS 耗时。 [探测结果](https://api.globalping.io/v1/measurements/28un16ThxZYvyqzo100021bj5)

2026-12-02，大陆朋友用一键测试播放 1.58 秒的固定英语录音。三项各测一次，均经 OpenRouter 并返回 HTTP 200。译文和回答使用同一次听写结果。

| 一键测试 | 实际模型 | 单次请求耗时 |
|---|---|---:|
| 听写 | `qwen/qwen3-asr-0.6b` | 0.89 秒 |
| 翻译 | `qwen/qwen3.6-flash` | 0.64 秒 |
| 问答 | `qwen/qwen3.6-plus` | 0.88 秒 |

同日用大陆档在旧邀请网页另做一次冷启动。说完后 1.15 秒出定稿，1.80 秒出完整译文。普通问答实际走 `qwen/qwen3.6-flash`，请求发出到响应头为 0.49 秒。

地区适用范围以模型服务方为准。OpenAI、Anthropic 和 Google Gemini API 的公开支持地区均未列中国大陆。面向大陆试用优先选管理页的「大陆」档或使用支持大陆的自备服务。 [OpenRouter](https://openrouter.ai/terms) · [OpenAI](https://help.openai.com/en/articles/7947663-chatgpt-and-openai-api-supported-countries-and-territories) · [Anthropic](https://www.anthropic.com/legal/supported-regions) · [Gemini](https://ai.google.dev/gemini-api/docs/available-regions)
