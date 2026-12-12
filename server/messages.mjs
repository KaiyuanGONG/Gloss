// English for the messages the server shows to people. The server writes them
// in Chinese; a request from the English interface (header X-Gloss-Lang: en)
// gets them translated on the way out. A message without a translation is
// left as it is, and messages from model providers are usually English already.

import { rateLimitMessage } from "../src/lib/invite-rate-limit.mjs";

/** Messages without variable parts. */
const EXACT = new Map([
  ["请先核对申请人的使用地区，再确认选用其他服务。", "Check the applicant’s region before confirming a different service."],
  ["缺少已关联的申请邮箱。 / No confirmed application address.", "No confirmed application address."],
  ["邀请已撤销。 / Invitation revoked.", "Invitation revoked."],
  ["曾退信或投诉，已暂停通知。 / Delivery blocked after bounce or complaint.", "Delivery blocked after bounce or complaint."],
  ["欢迎回来！", "Welcome back!"],
  ["AI 服务已切换，请重试。", "The AI service changed. Please try again."],
  ["无法安全访问截图目录。", "Cannot safely access the screenshots folder."],
  ["隐私模式下只能使用已缓存的语音包。", "Privacy mode requires a cached voice pack."],
  ["隐私模式下只能使用已缓存的本机文字识别模型。", "Privacy mode requires a cached OCR model."],
  ["模型没有返回这段会议的小结。", "The model returned no notes for this part of the meeting."],
  ["模型没有返回可用的会后整理。", "The model returned no usable minutes."],
  ["模型没有返回可用的邮件。", "The model returned no usable email."],
  ["邮件发送失败，请重试。 / The provider rejected this message. Please retry.", "The provider rejected this message. Please retry."],
  ["还没有会后整理，请先生成。", "There are no minutes yet. Make them first."],
  ["这场会议已移出会议库。", "This meeting is no longer in the library."],
  ["七天邀请已到期。请在 AI 服务里使用新邀请码或选择自己的服务。", "Your seven-day invitation has expired. Redeem a new invitation or choose your own service in AI services."],
  ["本机模型重复生成相同内容。可以重试或更换本机模型。", "The local model kept repeating its output. Retry or choose another local model."],
  ["本机语音引擎不可用。", "The on-device speech engine is unavailable."],
  ["本机语音未能准备就绪，请重试。", "The on-device voice could not be prepared. Try again."],
  ["请传入有效的中文朗读文本、声音和语速。", "Use a valid Chinese text, voice, and speaking rate."],
  ["请先准备本机语音包。", "Prepare the on-device voice pack first."],
  ["本机语音正在朗读，请稍后重试。", "The on-device voice is busy. Try again shortly."],
  ["本机语音合成失败，请重试。", "On-device speech synthesis failed. Try again."],
  ["原文摘录", "Transcript excerpts"],
  ["邀请服务无法继续使用，请联系邀请方或选择自己的服务。", "Invitation access is unavailable. Contact the issuer or choose your own service."],
  ["模型服务拒绝了邀请网关的请求。请稍后重试。如果问题持续，请联系邀请方检查模型服务。", "The model service denied the invitation gateway's request. Try again later. If it persists, ask the issuer to check the model service."],
  ["邀请方的模型服务出现计费问题，请联系邀请方检查服务额度。", "The issuer's model service reported a billing problem. Ask the issuer to check its available credit."],
  ["此设备的邀请凭证无效，请用原邀请链接重新兑换。", "This device's invitation token is invalid. Redeem the original invitation link again."],
  ["这份邀请已到期或已撤销，请联系邀请方获取新邀请。", "This invitation has expired or was revoked. Ask the issuer for a new invitation."],
  ["这份邀请的试用额度已用完。", "This invitation's trial allowance has been used up."],
  ["这份邀请的听写额度已用完。", "This invitation has used all its transcription minutes."],
  ["这份邀请的普通问答额度已用完。", "This invitation has used all its regular answers."],
  ["这份邀请的深度问答额度已用完。", "This invitation has used all its deep answers."],
  ["邀请服务由管理员配置，请使用新邀请码续期。", "The issuer manages this service. Redeem a new invitation to renew access."],
  ["更改服务地址时，请重新输入这个地址的密钥。", "Enter the key for the new service address."],
  ["请输入完整邀请码或邀请链接。", "Enter the full invitation code or link."],
  ["这台设备尚未设置邀请服务地址，请粘贴管理员提供的完整邀请链接。", "Paste the issuer's full invitation link. This installation has no default invitation host."],
  ["邀请服务需要 HTTPS 地址，路径以 /v1 结尾。", "Use an HTTPS invitation URL ending in /v1."],
  ["本地隐私模式已开启。请先关闭它，再连接邀请服务。", "Turn off on-device privacy mode before connecting an invitation service."],
  ["本地隐私模式已开启，仅可检测本机服务。", "Only local services can be checked in on-device privacy mode."],
  ["七天邀请已到期。请使用新邀请码续期。", "Your seven-day invitation has expired. Redeem a new invitation."],
  ["连接邀请服务失败，请检查地址和网络后重试。", "Could not connect to the invitation service. Check the address and connection and try again."],
  ["邀请服务返回的模型无效。", "The invitation service returned an invalid model."],
  ["邀请已到期。", "The invitation has expired."],
  ["邀请已到期或不可用。", "The invitation expired or is unavailable."],
  ["找不到这份邀请。", "This invitation could not be found."],
  ["此邀请不提供这个深度模型。", "This invitation does not offer that deep-answer model."],
  ["试用登录冲突，请重新输入完整邀请链接。", "Trial sign-in conflict. Enter the full invitation link again."],
  ["此邀请码已由另一台设备兑换。", "Another installation has already redeemed this code."],
  ["兑换过于频繁，请稍后再试。", "Too many redemption attempts. Try again shortly."],
  ["邀请服务暂时不可用，请稍后重试。", "The invitation service is temporarily unavailable. Try again shortly."],
  ["邀请码无效、已到期或已撤销。", "The invitation is invalid, expired or revoked."],
  ["请选择编号有效的邀请。", "Select invitations with valid IDs."],
  ["未备注", "Unlabeled"],
  ["批量删除只适用于已撤销的邀请。", "Bulk deletion is only available for revoked invitations."],
  ["只能永久删除已到期或已撤销的邀请。", "Only expired or revoked invitations can be permanently deleted."],
  ["这份邀请仍有请求在处理，请稍后删除。", "This invitation still has a request in progress. Try deleting it later."],
  // Keys and providers
  ["尚未配置 OpenRouter API Key。", "No OpenRouter API key yet. Add one in Settings → AI services."],
  ["尚未配置 Anthropic API Key，请在设置 → AI 服务中填写。", "No Anthropic API key yet. Add one in Settings → AI services."],
  ["OpenRouter API Key 无效，请在设置 → AI 服务中更新。", "The OpenRouter API key is not valid. Update it in Settings → AI services."],
  ["Anthropic API Key 无效，请在设置 → AI 服务中更新。", "The Anthropic API key is not valid. Update it in Settings → AI services."],
  ["OpenRouter 的临时请求额度已占满，请稍等后重试。", "OpenRouter's temporary budget for active requests is full. Wait a moment and try again."],
  ["这把 OpenRouter API Key 已达到用量上限。请检查该 Key 的限额及重置时间。", "This OpenRouter API key has reached its spending limit. Check the key's limit and reset time."],
  ["OpenRouter 的工作区预算已达到上限。请检查预算或联系管理员。", "This OpenRouter workspace has reached a budget limit. Check the budget or contact your administrator."],
  ["这次请求的预估费用超过 OpenRouter 可用额度。请缩短输入、降低推理强度或选择费用更低的模型。", "The estimated cost of this request exceeds OpenRouter's available budget. Use a shorter input, a lower reasoning effort, or a less expensive model."],
  ["OpenRouter 的账户余额无法覆盖这次请求。请检查余额或减少请求用量。", "The OpenRouter account balance cannot cover this request. Check the balance or reduce the size of the request."],
  ["OpenRouter 拒绝了这次请求（402）。请检查账户余额及 API Key 限额，或稍后重试。", "OpenRouter rejected this request (402). Check the account balance and API key limit, or try again shortly."],
  ["这个 Anthropic Key 没有权限使用该模型。", "This Anthropic key is not allowed to use this model."],
  ["Anthropic 没有这个模型 ID，请在模型设置中重新选择。", "Anthropic has no model with this ID. Choose another one in the model settings."],
  ["Anthropic 暂时限流，请稍后重试或换一个模型。", "Anthropic is rate-limiting requests. Try again shortly or choose another model."],
  ["无法连接 Anthropic，请检查网络或代理。", "Cannot reach Anthropic. Check your network or proxy."],
  ["无法连接模型服务，请检查网络或代理后重试。", "Cannot reach the model service. Check your network or proxy and try again."],
  ["API Key 格式不正确。", "This API key does not look right."],
  ["还没有能做这件事的 AI 服务。请在 设置 → AI 服务 里添加一个，或给已有的服务选一个模型。", "No AI service can do this yet. Add one in Settings → AI services, or choose a model for one you have."],
  ["已连接的 AI 服务都不能听写。请在 设置 → AI 服务 里添加一个能听写的服务，或把听写方式改成「本机 Whisper」。", "None of your AI services can transcribe speech. Add one that can in Settings → AI services, or switch listening to On-device Whisper."],
  ["请填写接口地址。", "Enter the service's address."],
  ["接口地址格式不正确，请以 http:// 或 https:// 开头。", "The address must start with http:// or https://."],
  ["请给这个服务起个名字。", "Give this service a name."],
  ["最多添加 12 个服务，请先删除不用的。", "At most 12 services can be added. Remove one you no longer use first."],
  ["不认识这种服务。", "Unknown kind of service."],
  ["服务类型与所选预设不匹配。", "The service type does not match the selected preset."],
  ["这个服务不存在。", "This service no longer exists."],
  ["请先填写密钥。", "Enter the key first."],
  // Model output
  ["模型响应超时，请重试或在模型设置中切换。", "The model took too long to respond. Try again or choose another model in Settings."],
  ["模型 25 秒内没有开始回答，自动重试一次后仍无响应。请稍后再试，或在模型设置中切换。", "The model did not start answering within 25 seconds, even after one automatic retry. Try again later or choose another model in Settings."],
  ["模型回答到一半停住了，请重试。", "The model stopped partway through its answer. Please try again."],
  ["模型拒绝生成此内容。", "The model declined to produce this."],
  ["模型输出超过长度限制，已显示的内容可能不完整。", "The model's answer hit its length limit; what is shown may be incomplete."],
  ["模型返回了空内容，请更换模型。", "The model returned nothing. Choose another model."],
  ["模型服务资源暂时不足，请稍后重试。", "The model service is temporarily short on resources. Try again shortly."],
  ["语音转写返回格式异常。", "The speech service returned an unexpected response."],
  ["模型暂时限流，请换一个模型或稍后重试。", "The model is rate-limited. Choose another model or try again shortly."],
  ["模型没有返回数据流。", "The model did not stream a response."],
  ["模型数据流中断。", "The model's response was interrupted."],
  ["连接提前断开，内容可能不完整，请重试。", "The connection closed early; the answer may be incomplete. Try again."],
  ["模型没有返回有效的 JSON。", "The model did not return valid JSON."],
  ["模型返回的 JSON 无法解析，请重试或换一个模型。", "The model's JSON could not be read. Try again or choose another model."],
  ["语音转写失败。", "Speech recognition failed."],
  ["请求失败", "Request failed"],
  ["错误", "error"],
  ["Gloss 内部出错了，已记录。", "Something went wrong inside Gloss. It has been logged."],
  // Custom endpoint and local models
  ["请求参数不被支持", "unsupported request parameters"],
  ["语义索引不可用", "Semantic search is unavailable"],
  ["本机模型地址必须是本机或局域网地址。", "The local model server must be on this computer or your local network."],
  ["本机模型返回了空内容。", "The local model returned nothing."],
  ["本机模型拒绝生成此内容。", "The local model declined to produce this."],
  ["本机模型出错。", "The local model failed."],
  ["本机模型服务要求跳转到别的地址，Gloss 不会跟随。请在设置里填写它真正的地址。", "The local model server asked to be redirected elsewhere; Gloss does not follow. Enter its real address in Settings."],
  ["本地隐私模式不会调用云端模型。请在 设置 → 隐私 里选择本机模型。", "Privacy mode never calls cloud models. Choose a local model in Settings → Privacy."],
  ["连接不上", "Not reachable"],
  ["本地隐私模式开启时，不连接也不检测云端服务。要检测它，请先在 设置 → 隐私 里关闭隐私模式。", "Privacy mode is on, so cloud services are neither used nor checked. Turn privacy mode off in Settings → Privacy to check this one."],
  // Settings
  ["请输入有效的模型 ID。", "Enter a valid model ID."],
  ["请选择本机模型。", "Choose a local model."],
  ["请输入有效的向量模型 ID。", "Enter a valid embedding model ID."],
  ["本机模型地址格式不正确，例如 http://127.0.0.1:11434/v1", "The local model address is not valid; for example http://127.0.0.1:11434/v1"],
  // Requests
  ["接口不存在。", "No such endpoint."],
  ["只接受本机 Gloss 页面的请求。", "Only Gloss pages on this computer may use this server."],
  ["请输入问题。", "Enter a question."],
  ["请输入需要翻译的文字。", "Enter the text to translate."],
  ["单条转写超过 8000 字，请分段发送。", "One transcript line is over 8,000 characters. Send it in parts."],
  ["没有需要标注的句子。", "There is no sentence to annotate."],
  ["不知道这句话的语言。", "The language of this sentence is unknown."],
  ["会议内容太少，还不能整理。", "There is not enough meeting content for minutes yet."],
  ["这段时间没有可以小结的内容。", "Nothing new to sum up since the last note."],
  ["会议记录格式不正确。", "The meeting record is not in the expected format."],
  ["请写下这场会议的主题。", "Describe what the meeting is about."],
  ["无效的音频数据。", "The audio data is not valid."],
  ["本地隐私模式下语音在浏览器里识别，不会上传。请刷新页面后重试。", "In privacy mode speech is recognized in the browser and never uploaded. Reload the page and try again."],
  // Screens
  ["无效的画面编号。", "Invalid screen number."],
  ["无效的画面路径。", "Invalid screen path."],
  ["画面不存在。", "This screen no longer exists."],
  ["无效的画面图片。", "The screenshot is not valid."],
  ["画面图片过大。", "The screenshot is too large."],
  ["画面图片必须是 JPEG。", "Screenshots must be JPEG."],
  ["本机文字识别", "On-device text recognition"],
  ["设置为总是发截图", "set to always send screenshots"],
  ["非 Windows 系统，自动发送截图", "no text recognition outside Windows, so the screenshot is sent"],
  ["本地隐私模式：只用识别出的文字", "privacy mode: recognized text only"],
  ["本机文字识别仅支持 Windows 10/11，请将屏幕模式切换为「智能」或「总是发截图」。", "On-device text recognition needs Windows 10 or 11. Switch screen reading to Smart or Always screenshot."],
  ["本地隐私模式需要本机文字识别（Windows OCR）。", "Privacy mode needs on-device text recognition (Windows OCR)."],
  ["本地隐私模式需要可用的本机文字识别。", "Privacy mode needs a working on-device text recognition engine."],
  ["屏幕设置为「只在本机」，这次不发送截图，只用识别出的文字。", "Screens are set to On device only, so no screenshot was sent; only the recognized text was used."],
  ["所选模型不能看图，这次只使用画面摘要。", "The selected model cannot read images, so only the screen summary was used."],
  ["这个模型不能看图，开会时收到的是识别出的文字。", "This model cannot see images; in a meeting it is given the recognized text."],
  // Text recognition (Windows OCR)
  ["本机文字识别使用 Windows 自带的 OCR，其他系统暂不支持。", "On-device text recognition uses the OCR built into Windows and is not available on other systems."],
  // Web search
  ["隐私模式下不联网查询。", "Privacy mode never searches the web."],
  ["还没有设置联网查询服务。到「设置 → AI 服务」里添加。", "No web search service is set up. Add one in Settings → AI services."],
  ["请填写联网查询服务的 Key。", "Enter the key of the web search service."],
  ["不认识这个联网查询服务。", "This web search service is not supported."],
  ["试用的联网查询次数用完了。", "The trial's web searches are used up."],
  ["邀请的联网查询暂不可用，请联系邀请方。", "Web search is unavailable for this invitation. Contact the issuer."],
  ["联网查询服务已切换，请重新提问。", "The web search service changed. Ask the question again."],
  ["这个试用不含联网查询。", "This trial does not include web search."],
  ["Gloss 试用", "Gloss trial"],
  ["请填写 SearXNG 的完整地址，例如 http://127.0.0.1:8080", "Enter the full address of SearXNG, for example http://127.0.0.1:8080"],
  ["本机文字识别启动超时。", "On-device text recognition took too long to start."],
  ["本机文字识别超时。", "On-device text recognition timed out."],
  ["Windows 里没有安装文字识别语言（设置 → 时间和语言 → 语言）。", "No text recognition language is installed in Windows (Settings → Time & language → Language)."],
  // Documents, glossary, meetings
  ["隐私模式下不能将扫描件交给模型精读。", "AI transcription of scans is off in privacy mode."],
  ["请在读屏设置中选择可读图片的模型。", "Choose a vision model in the screen-reading settings."],
  ["读屏模型或接收方已更改，请重新确认。", "The screen model or recipient changed. Review the destination again."],
  ["本页没有收到转录文字。", "The model returned no transcription for this page."],
  ["请先补齐原始扫描页。", "Choose the original file to prepare its scanned pages."],
  ["请选择有效的扫描页码。", "Select valid scanned page numbers."],
  ["这份资料没有可退回的扫描页。", "This document has no scanned pages to restore."],
  ["请先取消精读或等精读结束。", "Cancel transcription or wait for it to finish first."],
  ["扫描页图像无法保存，请检查文件或重新导出。", "The page images could not be saved. Check the file or export it again."],
  ["已保留本机识别文字，精读需要重新选择原文件。", "The text recognized on this computer was saved. Choose the original file again to use AI transcription."],
  ["请选择原先添加的同名 PDF 或图片。", "Choose the original PDF or image with the same filename."],
  ["请等当前精读结束再补充页图。", "Wait for transcription to finish before adding page images."],
  ["本机扫描页已经齐全。", "All scanned page images are already available on this computer."],
  ["这份文件没有需要精读的扫描页。", "The file has no scanned pages for AI transcription."],
  ["请重新选择原始文件。", "Choose the original file again."],
  ["请选择有效的页码。", "Select valid page numbers."],
  ["这份资料已经在精读中。", "AI transcription is already running for this document."],
  ["无效的扫描资料编号。", "Invalid scanned document ID."],
  ["无效页码。", "Invalid page number."],
  ["这页没有可供精读的本机页图。", "There is no local image of this page for AI transcription."],
  ["请选择同一份原始资料。", "Choose the same original document."],
  ["精读后的全文超过资料字数上限。", "The transcribed document exceeds the character limit."],
  ["资料已更改或删除。", "The document was changed or removed."],
  ["无效的扫描页。", "Invalid scanned page."],
  ["请选择该资料原来使用的文件。", "Choose the original file used for this document."],
  ["本机识别结果与已保存资料不同。请作为新资料上传，保留原资料。", "The locally recognized text differs from the saved copy. Upload it as a new document to keep both."],
  ["请选择文件。", "Choose a file."],
  ["支持 PDF、Word（DOCX）、PowerPoint（PPTX）、Excel（XLSX）、图片（PNG、JPG、WEBP）、网页（HTML）、TXT、Markdown、CSV 和 JSON 文件。", "Supported files: PDF, Word (DOCX), PowerPoint (PPTX), Excel (XLSX), pictures (PNG, JPG, WEBP), web pages (HTML), TXT, Markdown, CSV and JSON."],
  ["这张图片里没有读出文字。", "No text was found in this picture."],
  ["图片里的文字已在本机识别。", "The text in the picture was read on this computer."],
  ["图片无法打开，请换成 PNG、JPG 或 WEBP。", "The picture could not be opened. Use PNG, JPG or WEBP."],
  ["这个 PPTX 文件打不开，可能已损坏或加了密码。", "This PPTX file cannot be opened. It may be damaged or protected by a password."],
  ["这个 XLSX 文件打不开，可能已损坏或加了密码。", "This XLSX file cannot be opened. It may be damaged or protected by a password."],
  ["这个 PPTX 文件里没有幻灯片。", "This PPTX file has no slides."],
  ["这个 XLSX 文件里没有工作表。", "This XLSX file has no sheets."],
  ["文件里有一部分太大，无法读取。", "Part of the file is too large to read."],
  // On-device text recognition with PaddleOCR (server/ocr-local.mjs)
  ["识别模型缺少字表。", "The recognition model is missing its character list."],
  ["文件校验不一致。", "the file does not match its checksum."],
  ["超时", "timed out"],
  ["本机文字识别已停止。", "On-device text recognition was stopped."],
  ["没有提取到足够的文字。扫描版 PDF 请先进行 OCR。", "Not enough text was found. Run OCR on scanned PDFs first."],
  ["这是扫描版 PDF，没有可提取的文字。请先 OCR 或粘贴文字。", "This is a scanned PDF with no text to extract. Run OCR on it first or paste the text."],
  ["已达到 32 份资料。", "The library already has 32 documents."],
  ["已达到 32 份资料，请先删除不再使用的文档。", "The library already has 32 documents. Delete some you no longer need first."],
  ["语义索引暂不可用，已保存全文并启用关键词检索。", "Semantic search is unavailable right now; the full text was saved and keyword search is used."],
  ["没有可以提取术语的资料。", "There are no documents to take terms from."],
  ["没有可导入的有效术语（每条至少 2 个字）。", "No valid terms to import (each term needs at least 2 characters)."],
  ["无效的常用方案编号。", "Invalid preset ID."],
  ["请填写术语（至少 2 个字）。", "Enter a term (at least 2 characters)."],
  ["这个术语已不存在。", "This term no longer exists."],
  ["这场会议不存在。", "This meeting no longer exists."],
  ["录音文件不完整，请重试。", "The recording arrived incomplete. Please retry."],
  ["录音格式不正确。", "The recording is not in a supported format."],
  ["录音不存在。", "This recording no longer exists."],
  ["无效的会议编号。", "Invalid meeting ID."],
  ["这场会议没有内容，不用保存。", "This meeting is empty, so there is nothing to save."],
  ["这场会议没有画面。", "This meeting has no screens."],
  ["只能把本场资料设为常用。", "A document can only be changed to one kept for every meeting."],
  ["这份资料不存在。", "This document no longer exists."],
  ["只能一次清除本场资料。", "Only the documents of this meeting can be removed together."],
  ["在这场会议里没有找到相关内容。换个说法，或用会议里出现过的词再问一次。", "Nothing about this was found in this meeting. Rephrase, or ask again with words that came up in it."],
  ["在会议库里没有找到相关内容。换个说法，或用会议里出现过的词再问一次。", "Nothing about this was found in the meeting library. Rephrase, or ask again with words that came up in a meeting."],
  // Where meetings are saved
  ["保存位置由环境变量 GLOSS_LIBRARY_DIR 指定，不能在这里更改。", "The save location is set by the GLOSS_LIBRARY_DIR environment variable and cannot be changed here."],
  ["请填写完整的文件夹路径（从盘符或 / 开始）。", "Enter the full path of a folder (starting with a drive letter or /)."],
  ["会议库不支持网络共享路径，请选择本机文件夹。", "Network share paths are not supported for the meeting library. Choose a local folder."],
  ["这个文件夹已经不在了。", "This folder no longer exists."],
  ["只能打开会议库里的文件夹。", "Only folders inside the meeting library can be opened."],
  ["打不开文件管理器，请手动打开这个文件夹。", "The file manager could not be started. Open this folder by hand."],
]);

/** Messages with variable parts; `en` gets the captured parts, already translated. */
const PATTERNS = [
  [/^(这份邀请已达到每分钟请求上限|服务暂时限流)。请(?:在 (\d+) 秒后|稍后)重试。$/, (reason, seconds) =>
    rateLimitMessage(reason.startsWith("这份邀请"), Number(seconds) || 0, "en")],
  [/^「([\s\S]+)」（([a-f0-9]{24})）仍有请求在处理，请取消勾选或稍后重试。$/, (label, id) =>
    `“${label}” (${id}) still has a request in progress. Deselect it or try again later.`],
  [/^连不上联网查询服务（(.*)）。$/, (name) => `Cannot reach the web search service (${name}).`],
  [/^联网查询服务返回 (\d+)：([\s\S]*)$/, (status, m) => `The web search service returned ${status}: ${m}`],
  [/^联网查询服务返回 (\d+)$/, (status) => `The web search service returned ${status}.`],
  [/^联网查询没成功（([\s\S]*)），这次只按会议内容和资料回答。$/, (m) => `Web search did not work (${m}); this answer uses only the meeting and the documents.`],
  [/^Anthropic 拒绝了请求：([\s\S]*)$/, (m) => `Anthropic rejected the request: ${m}`],
  [/^Anthropic 返回 (\S+)：([\s\S]*)$/, (s, m) => `Anthropic returned ${s}: ${m}`],
  [/^模型服务返回 (\d+)：([\s\S]*)$/, (s, m) => `The model service returned ${s}: ${m}`],
  [/^OpenRouter 的临时请求额度已占满，请在 (\d+) 秒后重试。$/, (seconds) => `OpenRouter's temporary budget for active requests is full. Try again in ${seconds} seconds.`],
  [/^本机模型服务返回 (\d+)：([\s\S]*)$/, (s, m) => `The local model server returned ${s}: ${m}`],
  [/^本机模型服务返回 (\d+)$/, (s) => `The local model server returned ${s}.`],
  [/^「(.+)」还没有填接口地址，请在设置 → AI 服务中填写。$/, (name) => `“${name}” has no address yet. Add it in Settings → AI services.`],
  [/^「(.+)」还没有填密钥，请在设置 → AI 服务中填写。$/, (name) => `“${name}” has no key yet. Add it in Settings → AI services.`],
  [/^「(.+)」的密钥无效，请在设置 → AI 服务中更新。$/, (name) => `The key of “${name}” is not valid. Update it in Settings → AI services.`],
  [/^「(.+)」不提供语音识别。请在 设置 → AI 服务 里给「听写」换一个服务。$/, (name) => `“${name}” has no speech recognition. Choose another service for Listening in Settings → AI services.`],
  [/^听写用的是「(.+)」，但它的密钥或地址还没填。$/, (name) => `Listening uses “${name}”, but its key or address is missing.`],
  [/^模型 (\S+) 所属的 AI 服务已经不在了，请在 设置 → AI 服务 里重新选择。$/, (model) => `The AI service of model ${model} is gone. Choose again in Settings → AI services.`],
  // Any other service, by the name the user gave it.
  [/^(\S.*?) 返回 (\d+)：([\s\S]*)$/, (name, s, m) => `${name} returned ${s}: ${m}`],
  [/^连不上本机模型服务（(.*)）。请先启动 Ollama 或 LM Studio。$/, (url) => `Cannot reach the local model server (${url}). Start Ollama or LM Studio first.`],
  [/^文字识别失败：([\s\S]*)$/, (m) => `Text recognition failed: ${m}`],
  [/^下载本机文字识别模型失败：([\s\S]*)$/, (m) => `Could not download the on-device text recognition model: ${m}`],
  [/^首次使用，已下载本机文字识别模型（约 (\d+) MB），以后直接在本机识别。$/, (mb) =>
    `The on-device text recognition model was downloaded once (about ${mb} MB); from now on text is read on this computer.`],
  [/^表格较大，每张工作表最多收入 ([\d,]+) 行，有 ([\d,]+) 行没有收入。$/, (max, n) =>
    `The spreadsheet is large: up to ${max} rows per sheet are kept, and ${n} rows were left out.`],
  [/^无法启动本机文字识别：([\s\S]*)$/, (m) => `Could not start on-device text recognition: ${m}`],
  [/^本机文字识别已退出（(.*?)）(?:：([\s\S]*))?$/, (code, m) => `On-device text recognition stopped (${code})${m ? `: ${m}` : "."}`],
  [/^这是扫描版 PDF，本机文字识别也没有读出文字(?:（([\s\S]*)）)?。请粘贴文字。$/, (m) =>
    `This is a scanned PDF, and on-device text recognition found no text in it${m ? ` (${m})` : ""}. Paste the text instead.`],
  [/^Hugging Face 镜像地址格式不正确，请以 http:\/\/ 或 https:\/\/ 开头。$/, () => "The Hugging Face mirror address must start with http:// or https://."],
  [/^这个文件夹建不出来：([\s\S]*)$/, (m) => `This folder could not be created: ${m}`],
  [/^这个文件夹不能写入：([\s\S]*)$/, (m) => `This folder cannot be written to: ${m}`],
  [/^语音识别模型 (\S+) 不在可用的模型里，请重新选择。$/, (model) => `The speech model ${model} is not among the available ones. Choose another.`],
  [/^(\S+) 无法读取：([\s\S]*)$/, (name, m) => `${name} could not be read: ${m}`],
  [/^术语表里已经有「(.*)」。$/, (term) => `The glossary already has “${term}”.`],
  [/^术语表最多 (\d+) 条，请先删除一些。$/, (n) => `The glossary holds at most ${n} terms. Delete some first.`],
  [/^文档超过 ([\d,]+) 字，请拆成多个文件。$/, (n) => `The document is over ${n} characters. Split it into several files.`],
];

const CJK = /[㐀-鿿]/;

/**
 * A server message in English, or the message unchanged when it has no
 * translation.
 * @param {string} message
 */
export function toEnglish(message) {
  if (typeof message !== "string" || !CJK.test(message)) return message;
  const exact = EXACT.get(message);
  if (exact) return exact;
  for (const [pattern, en] of PATTERNS) {
    const match = pattern.exec(message);
    if (match) return en(...match.slice(1).map((part) => (part === undefined ? part : toEnglish(part))));
  }
  return message;
}

// Fields of a response or stream event that carry a message for people.
const FIELDS = ["error", "warning", "notice", "indexWarning", "ocrError", "reason", "model", "message"];

/**
 * The same response with its messages in English.
 * @template T
 * @param {T} body
 * @returns {T}
 */
export function englishBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  let copy = null;
  for (const key of FIELDS) {
    const value = body[key];
    if (typeof value !== "string" || !CJK.test(value)) continue;
    copy ??= { ...body };
    copy[key] = toEnglish(value);
  }
  // A fixed reply sent in place of a model's answer; what a model writes is left alone.
  if (typeof body.delta === "string" && EXACT.has(body.delta)) {
    copy ??= { ...body };
    copy.delta = EXACT.get(body.delta);
  }
  // The model catalog reports each service's failure in a list.
  if (Array.isArray(body.services) && body.services.some((service) => CJK.test(service?.error ?? ""))) {
    copy ??= { ...body };
    copy.services = body.services.map((service) => englishBody(service));
  }
  return copy ?? body;
}

/** Whether a request comes from the English interface. */
export const wantsEnglish = (req) => req.get("x-gloss-lang") === "en";
