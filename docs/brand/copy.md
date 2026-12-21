# Gloss 品牌文案规范

## 定位与版本

**本地优先的双语会议与学习助手**  
**A local-first bilingual copilot for meetings, lectures, talks and interviews**

应用标题可简写为 **Gloss**。描述设备和硬件处理位置时用「本机」。

| 中文 | English |
|---|---|
| 在线网页版（PWA） | Web App (PWA) |
| Windows 桌面版 | Windows Desktop App |
| 开源本机版 | Open-Source Local Build |
| macOS 桌面版（规划中） | macOS Desktop App (Planned) |
| macOS 桌面版（预览版） | macOS Desktop App (Beta) |

真机双架构公开分发验收前，官网公开下载入口继续标注「macOS 桌面版（规划中）」；私发内测包与预览说明使用「macOS 桌面版（预览版）」或 **Gloss Preview**，并如实说明 macOS 共享整屏时窗口可能入画。

仓库公开前，面向体验用户的入口使用「本机自部署版」和 **Local Self-Hosted Build**。公开后改用开源版本名，并显示 GitHub 入口。

## 核心术语

| 中文 | English |
|---|---|
| 悬浮窗 | Floating window |
| 打开置顶悬浮窗 | Open top-most overlay |
| 只标难词 / 难词注释 | Only gloss hard words / Glosses on hard words |
| 说话人 | Speaker |
| 状态栏 | Status bar |
| API Key | API Key |
| 邀请链接 / 邀请码或邀请链接 | Invitation link / Invitation code or link |
| 不派机器人入会 / 不入会 · 无 Bot | No bot joins the call / No meeting bot |
| 电脑声音 / 电脑声音（任意软件系统音频） | Computer audio / Computer audio (system audio from any app) |
| 会后整理 / 会议纪要 / 课堂复习笔记 | Minutes / Meeting minutes / Lecture notes |
| 场景模式 | Session mode |
| 本机文字识别（OCR） / 本机 OCR | On-device text recognition (OCR) / On-device OCR |
| 共享屏幕防入画 / 不进入共享画面 | Excluded from screen share / Stays out of your screen share |

「会后整理」用于入口，「会议纪要」「课堂复习笔记」用于产出物。日常用「电脑声音」，对比 Windows 桌面版能力时可说明「任意软件系统音频」。

## 关键事实

- **从首次激活起计 7 天 / 7 days from first activation。** 预览和下载安装包都不计时。体验额度已备好，无需先申请 API Key。在线网页版（PWA）和 Windows 桌面版可共用邀请额度。用顺手后可换自己的 API Key，或在 Windows 桌面版和开源本机版切换为本机模型，免费离线使用。
- **11 种语言同场自由混讲 / Mix 11 languages in one meeting。** 开启自动识别后，中英夹杂、英法切换时逐句判断语言。听得懂的只标难词，陌生的实时翻译。支持英语、法语、中文、德语、西班牙语、意大利语、葡萄牙语、荷兰语、俄语、日语、韩语。
- **5 种场景模式 / Five session modes。** 通用会议（General）、求职面试（Interview）、商务洽谈（Business）、汇报演讲（Presentation）、上课讲座（Lecture）。
- **仅 Windows 桌面版支持共享屏幕防入画。** 主窗口与悬浮窗均不进入共享画面（Windows 10 2004 及以上）。共享整屏时，观众看到的是你共享的内容。全屏放映幻灯片时，提词和问题卡留在自己的悬浮窗上。英文可用 **Stays out of your screen share**，在全屏放映语境下可用 **Others see only your slides**。
- **在线网页版（PWA）的会议库保存在当前浏览器。** 转写、画面摘要与会后整理保存在浏览器本地数据库，选择保留的截图也存在这里。可回放或导出 Markdown。使用云端模型时，处理请求所需的内容会发给对应的服务商。

官网体验申请入口为 `https://meetgloss.com/#trial`，邀请分发台使用 `https://try.meetgloss.com`，在线网页版（PWA）使用 `https://app.meetgloss.com`。

## 禁用词与合规边界

- 中文禁用 `隐身`、`隐蔽`、`不会被发现`、`对方看不见`、`对方也看不见`、`对他人隐形`。英文禁用 `stealth`、`invisible`，不区分大小写。
- 体验和版本文案禁用 `首次打开起计`、`Windows 桌面加强版`、`Q3–Q5`。悬浮窗、说话人、状态栏一律使用上表标准词。
- 只描述共享画面的捕获范围。使用 Gloss 转写或分析会议前，应告知参会者，并按适用规定取得同意。
