# 给受邀者提供七天的会议 AI 服务

Gloss 是本地优先的双语会议与学习助手。受邀分发台在根路径提供中英双语、深浅色切换和四个版本入口。打开邀请链接即可带入邀请码，也可以粘贴邀请码或完整链接。在线网页版、Windows 桌面版和接入网关的本机自部署版共用同一份体验额度。首次激活起可用 **168 小时**，也可以随时改用自己的 API Key。 [打开受邀分发台](https://try.meetgloss.com)

- **在线网页版（PWA）**。手机和电脑浏览器可直接打开，也可添加到主屏幕。支持五种场景模式、只标难词、上传课件或简历提取术语、上传讲稿提词、手机拍照读白板和浏览器本地会议库。配置入口后，「打开在线网页版」会自动带上已填写的邀请码。
- **Windows 桌面版**。包含完整功能，额外支持电脑声音（任意软件系统音频）、共享屏幕自动防入画、全局快捷键和 Windows 原生文字识别。共享屏幕时，主窗口和悬浮窗均不进入共享画面。在 Windows x64 上双击下载的 `.exe`，或解压旧版 ZIP 后运行 `Gloss.exe`。复制邀请链接后，在首次启动引导第 2 步，或在「设置 → AI 服务 → 添加服务 → 使用邀请码」粘贴。
- **开源本机版**。在 Windows、macOS 或 Linux 上运行 Node.js 服务，支持本机磁盘上的 Markdown 会议库和完全离线的隐私模式。源码公开后可从分发台进入 GitHub 自部署说明，筹备期间显示「本机自部署版」。
- **macOS 桌面版 · 规划中**。原生系统音频和公证安装包在规划中。现在可在 Mac 上使用在线网页版或本机版。

Windows 试用包未签名。若出现 SmartScreen 警告，请先确认文件来自邀请方。如有「更多信息 → 仍要运行」选项，可按提示继续。

新链接形如 `https://try.meetgloss.com/#invite=glinv_…`。以 `/v1#invite=…` 或 `/v1/#invite=…` 结尾的旧链接也会打开同一分发台，浏览器规范化路径时会保留邀请码。旧邀请页的简版开会功能已退役，可从四张卡片选择客户端。打开分发台和下载安装包都不会激活试用。

## 管理员准备

准备有持久磁盘的主机、Node.js 22.12 或更高版本、此版本的 Gloss 源码及依赖。请保持网关时钟同步。从干净的项目目录执行 `npm ci` 安装依赖。网关运行时只需要服务端依赖，可以使用 `npm ci --omit=dev`。

1. 在宿主机的服务环境或 secret manager 设置至少一个上游密钥：单账号可用 **`GLOSS_INVITE_OPENROUTER_API_KEY`**；也可以混搭自己的闲置官方账号：**`GLOSS_INVITE_OPENAI_API_KEY`**、**`GLOSS_INVITE_ANTHROPIC_API_KEY`**、**`GLOSS_INVITE_GEMINI_API_KEY`**（可选对应 `*_BASE_URL`；连接 Google 官方 Gemini 默认强制走 IPv4 以规避机房 IPv6 入口 403 拦截，可设 `GLOSS_INVITE_GEMINI_IPV4=0` 关闭）。这些都是管理员承担费用的 key，只交给网关进程；建议在对应后台设置消费上限（Spend Limit）。
2. 设置 **`GLOSS_INVITE_GATEWAY=https://try.meetgloss.com/v1`** 作为 API 与管理登录的公网地址。设置 **`GLOSS_INVITE_PUBLIC_LINK_URL=https://try.meetgloss.com`** 作为发给访客的分发台地址。设置 **`GLOSS_INVITE_DB`** 为持久卷中的绝对文件路径。网关和管理员命令应运行在能访问同一份 SQLite 数据库的账户下。生产运行时保留此目录及 SQLite 的 WAL 文件，备份应使用一致的 SQLite 快照。
3. 执行 `npm run invite -- serve` 并让宿主机的进程管理器保持服务运行。默认监听 `127.0.0.1:4387`。同一台主机的 HTTPS 反代应把 `/`、`/invite-assets/*`、`/v1` 和 `/v1/*` 转发到该地址，并保留 `OPTIONS`、Authorization 标头和 SSE 即时转发。`GET /` 直接返回分发台 HTML，`/v1` 和 `/v1/` 提供兼容入口。公网可使用域名证书，或为固定公网 IP 申请并自动续签 IP 证书。单机验证可将网关地址设为 `http://127.0.0.1:4387/v1`。
4. 确认公网根路径返回 HTTP 200 并显示分发台，`/invite-assets/styles.css` 可以加载。访问 `/v1/models`，未提供邀请令牌时应返回 HTTP 401。真实模型和账户余额需要另用一次获准的小额会议请求验证。

### 分发台配置

在网关服务环境中设置以下变量，重启网关后生效。

| 变量 | 作用 |
|---|---|
| `GLOSS_INVITE_PUBLIC_LINK_URL` | 管理页、邮件和签发命令的访客地址。填写 HTTPS 根地址或 `/v1` 地址，省去查询参数和片段。设为 `https://try.meetgloss.com` 生成根路径链接。继续使用 `https://try.meetgloss.com/v1` 会生成旧格式链接。留空时管理页和命令行沿用 `GLOSS_INVITE_GATEWAY`，申请邮件需要显式配置。 |
| `GLOSS_INVITE_WEBAPP_URL` | 在线网页版的 HTTPS 入口，例如 `https://app.meetgloss.com`。跨域兑换还需要下文的 `GLOSS_INVITE_WEB_ORIGINS`。 |
| `GLOSS_INVITE_WINDOWS_EXE` | Windows 安装包或便携版 `.exe` 的路径，例如 `/opt/gloss-invite/downloads/Gloss Setup 1.2.0.exe`。下载沿用原文件名。 |
| `GLOSS_INVITE_WINDOWS_ZIP` | 旧 ZIP 包路径，仅在 EXE 路径留空时生效。下载文件名为 `Gloss-Windows-x64.zip`。 |
| `GLOSS_INVITE_SHOW_GITHUB=1` | 仓库公开后设置，在本机版卡片和页脚显示 GitHub 链接。 |
| `GLOSS_INVITE_DOUYIN_URL` | 可选的 HTTPS 地址，配置后分发台页脚、申请提示和获批邮件显示抖音演示视频入口。 |
| `GLOSS_INVITE_XIAOHONGSHU_URL` | 可选的 HTTPS 地址，配置后分发台页脚、申请提示和获批邮件显示小红书使用指南入口。 |
| `GLOSS_INVITE_CONTACT_EMAIL` | 页脚联系邮箱，默认 `trial@meetgloss.com`。 |

**部署新版分发台前，须先将 `GLOSS_INVITE_WINDOWS_EXE` 指向支持根路径邀请链接兑换的新 Windows 构建。** 网关启动时检查选中的下载路径和扩展名。两种下载路径均留空时，受邀者可联系邀请方索取客户端。下载需要通过网关的邀请码授权，打开分发台、复制链接和下载都不消耗额度。

## 签发、兑换、撤销与删除

在配置了 `vps` SSH 访问权限的管理员电脑上，双击项目根目录的 `Open-Gloss-Invites.cmd`。启动器会通过 SSH 领取一次性管理员登录码，打开管理页并自动登录，之后可以收藏 `/v1/admin`；浏览器管理会话有效期为 30 天。退出或会话到期后，页面回到登录，再次双击启动器即可。其他操作系统可以运行 `ssh vps /opt/gloss-invite/bin/gloss-invite-admin login`，打开输出中的 `login` 地址，同样会自动登录。此地址仅供管理员本人，10 分钟内可兑换一次。

在项目根目录打开 PowerShell，运行 `.\Open-Gloss-Invites.cmd -Check` 可做无浏览器检查。它会领取一次性登录码、建立独立会话、读取管理总览并登出。通过时输出 `Gloss invitation admin: login and dashboard verified.`。日常查看界面用 `.\Open-Gloss-Invites.cmd`。`.\Start-Gloss.cmd` 和 `.\Stop-Gloss.cmd` 操作的是管理员电脑上的 Gloss 应用，VPS 网关由宿主机服务管理。

管理页顶部是总览：进行中的邀请、已记录费用、OpenRouter Key 剩余额度和待审核的申请。上游返回余额或付款错误时，总览上方会出现橙色横幅。页面每分钟自动刷新一次（标签页在后台时暂停），右上角显示更新时间；刷新失败时保留已有列表，并提示重试。

「最近的上游错误」按时间倒序显示本次网关进程最近 50 条失败，包含状态、接入方、模型、可识别的错误类别或参数。网关重启会清空这个内存列表。请求中的会议文字和上游自由文本错误消息不进入这项记录。上游路由统计表包含「首选失败 / 暂跳首选 / 备用成功 / 最终失败 / 客户端取消 / 输出截断 / 结束原因」；当直连 Gemini 遭入口拦截时，熔断冷却按 `60 秒 → 5 分钟 → 15 分钟 → 60 分钟` 指数退避（探测成功立即清零），客户端中途取消仅释放探测锁不清空退避阶梯。当有邀请在转发前被网关自身限流或额度规则拦截（单邀请并发默认上限 `12`［`GLOSS_INVITE_MAX_ACTIVE`］、每分钟 `600` 次上限［`GLOSS_INVITE_PER_MINUTE`］、单项或总额度耗尽、到期或撤销后继续请求）时，下方还会出现「网关限流与额度拦截」折叠条，展示对应邀请编号、请求类型与拦截次数（同样仅存内存、不含会议内容与个人信息）。每分钟超限的 429 带 `Retry-After`（到下一个 UTC 分钟的秒数）和错误码 `INVITE_RATE_LIMITED`；首选听写 3.5 秒无响应或连接失败也记入「最近的上游错误」（`primary_timeout` / `network_error`）；表头显示网关具体启动时间，分组显示首次–最近时间；网关拦截同时写入 journald。

点「签发邀请」打开签发窗口：选「7 天试用 · 直连优先」或「7 天试用 · 大陆」，默认额度从 SQLite `invite_settings` 读取（支持在签发与审批表单点击「保存为默认」写回数据库），按需修改份数（每次最多 20 份）、备注和试用额度（总请求默认 `6000`，最高可调至 `100,000`；大陆预算默认 `8` 美分，最高可调至 `1,000` 美分），表单会按当前档位主路由官方牌价实时计算全部额度估算成本（并附估算假设；库内已计价请求达 50 次以上时另附历史实际均价参考），再点「生成邀请」。配置了 `GLOSS_INVITE_MAIL_SIGNING_KEY` 时，有效邀请稍后仍可在邀请列表「⋯」菜单重新复制链接（数据库仍仅存哈希不存明文）；未配置签名密钥时链接和邀请码只显示一次，复制前关闭会先提醒。

邀请列表可按备注、编号、档位和状态查询，每页 50 份。「有效期」一栏写成一句话，例如「已激活 3 天 · 剩 4 天」，鼠标停留可看签发、激活和到期的具体时间。「用量」一栏用短条显示听写、问答、深答、总请求和大陆预算，下面是费用；未激活的邀请只列额度。24 小时内到期、或某项额度用掉八成以上的邀请用橙色标出；启用邮件发信后，任一有限额项目（听写、普通问答、深度问答、联网查询、总请求、大陆预算）首次达到 80% 时，网关会自动向 `GLOSS_INVITE_MAIL_FROM`（经转发至管理员邮箱）发送一封提醒邮件——同一邀请的同一项额度仅报一次、不自动改额度，且邮件仅含邀请编号、档位与用量比例，不含申请人邮箱、备注等任何个人信息。每行的「调整」可修改备注、追加额度或延期；「⋯」菜单里可以复制邀请链接（限未到期/未撤销且由当前签名密钥派生的邀请及申请关联邀请）、查看模型配置、复制编号和撤销邀请，撤销前会再确认一次。

清理旧记录时，可按「已到期」或「已撤销」筛选，再从该行「⋯」菜单选择「永久删除…」。确认窗口会显示待删除的备注和编号。确认后，该邀请的用量和关联试用申请也会永久删除。未激活和进行中的邀请只能先撤销，待进行中的请求结束后再删除。

批量清理时，选择状态「已撤销」，逐条勾选或点「全选本页已撤销邀请」。结果跨页时，可点「全选筛选结果」，一次选中所有符合当前筛选的已撤销邀请，再按需取消个别勾选。翻页会保留勾选，变更筛选会清空勾选。点「批量删除」并核对选中数量后确认。如果有邀请仍在处理请求，本批次会保留，可等请求结束后重试。

「调整」可追加听写、问答、深答、联网查询和总请求额度（最高可配至 `100,000`），大陆邀请还可以追加美元预算（单次最高可追加 `1,000` 美分）。只有已经激活的邀请可延期。未到期从原到期时间顺延，已到期从调整时起算，仍用原链接。若 Windows 桌面版或在线网页版已显示到期，用原链接重新兑换即可刷新。历史较早的邀请按原规则计总请求，独立用途上限仅在签发时已有配置的情况下可追加。

总览统计活跃邀请和现存邀请累计已记录的费用。已用分钟和次数以网关预留量为准，取消或失败也可能计入。费用区分 OpenRouter 响应实报、直连按公开价估算、大陆预算预留及未计价请求。费用自启用统计开始记录。Key 的剩余额度来自 OpenRouter 的消费上限接口；其他上游以最近 24 小时的余额或配额错误提醒为准。 [OpenRouter Key 额度接口](https://openrouter.ai/docs/api/api-reference/api-keys/get-current-api-key)

直连估算使用服务商返回的 token 数或已转发的听写时长，包含网关已配置的常用模型。账单可能另计免费额度、折扣和重试。 [OpenAI 语音模型](https://developers.openai.com/api/docs/models/gpt-transcribe) · [Gemini API 定价](https://aistudio.google.com/docs/pricing#gemini-3.5-flash-lite) · [Claude API 定价](https://platform.claude.com/docs/en/about-claude/pricing)

网关服务配置 `GLOSS_INVITE_ADMIN=1` 和可信的 `GLOSS_INVITE_GATEWAY` 后启用管理页面。管理员登录码和管理会话只以摘要形式存入 SQLite。命令行签发、管理页面和客户端兑换共用同一份邀请数据库。

已部署的 VPS 使用独立系统服务 `gloss-invite` 和 `gloss-invite-https`。运维账户可通过 SSH 运行下列命令。第一条签发一份新的未激活邀请，第二条撤销指定邀请。

```sh
ssh vps /opt/gloss-invite/bin/gloss-invite-admin issue
ssh vps /opt/gloss-invite/bin/gloss-invite-admin revoke <id>
```

配置位于服务器的 `/etc/gloss-invite/gateway.conf`。systemd 从仅 root 可读的文件载入上游凭据，OpenRouter 用 `private/openrouter.env`，三家官方 API 用 `private/providers.env`。持久数据库位于 `/var/lib/gloss-invite/access.sqlite`。Caddy 的证书和续签状态位于 `/var/lib/gloss-invite-edge`，需要保持 80、443 TCP 端口可达。服务文件和 HTTPS 配置模板见 `deploy/invite-vps/`。

VPS 的 `/opt/gloss-invite/current` 指向当前网关版本目录。各版本使用同一份外部 SQLite 数据库与密钥。网关公开分发台资源、邀请和模型 API，以及启用后需登录的管理页。本机 Gloss 的会议历史、文件库及设置接口保留在本机。

在源码目录中也可通过 npm 管理邀请。

```sh
npm run invite -- issue
npm run invite -- revoke <签发结果中的id>
```

签发命令输出 `id`、`code`，配置公网地址时还会输出完整的 `invitation`。**管理员保留 `id` 供撤销，把完整 `invitation` 发送给一名受邀者。** 如需从命令行生成根路径链接，运行命令时在同一环境设置 `GLOSS_INVITE_PUBLIC_LINK_URL=https://try.meetgloss.com` 和网关数据库路径。现有 VPS 的 SSH 签发包装脚本只传递网关地址，仍可生成有效的旧格式链接。

打开分发台后，受邀者可带码进入在线网页版，也可把完整链接粘贴到 Windows 桌面版或本机版。根路径链接和旧 `/v1` 链接在桌面与本机兑换时共用 `/v1` API 地址。客户端事先配置了同一网关的 `GLOSS_INVITE_GATEWAY` 时也支持短码。激活时每个客户端生成自己的访问令牌，网关按邀请码记录第一次兑换时间和用量。换浏览器或客户端后可继续用原邀请码，仍按首次激活时间到期。模型调用经网关发送到该邀请绑定的模型服务。

撤销对后续模型请求立即生效，已经发往上游的工作可能产生费用。到期后，网关会拒绝新请求，并让进行中的模型请求最迟在到期时中止。重新授权时请签发新邀请。

## 接入在线网页版（PWA）

部署 `app.meetgloss.com` 时，在网关服务环境中设置下面两项，再重启网关。在线网页版使用 `https://try.meetgloss.com/v1` 作为试用 API 地址。

```sh
GLOSS_INVITE_WEB_ORIGINS=https://app.meetgloss.com
GLOSS_INVITE_WEBAPP_URL=https://app.meetgloss.com
```

- `GLOSS_INVITE_WEB_ORIGINS` 允许列出的浏览器来源跨域访问试用 API。多个精确 Origin 用逗号分隔，例如 `https://app.meetgloss.com,http://localhost:5173`。按浏览器发送的格式填写协议、主机和非默认端口，域名使用 HTTPS，本地测试可用 HTTP 的 `localhost`、`127.0.0.1` 或 `[::1]`。地址末尾省去斜杠，也无需路径、查询参数或片段。留空时不启用这组跨域权限。
- `GLOSS_INVITE_WEBAPP_URL` 指向在线网页版的 HTTPS 入口。配置后，分发台显示「打开在线网页版」。已有有效格式的邀请码时，入口会加入 `#invite=…`。留空时，卡片显示入口暂未开放。
- 白名单只用于兑换、状态、模型目录、联网查询、对话和听写。允许的预检返回 204，浏览器可读实际响应里的 `X-Gloss-Trial-Remaining`、`X-Gloss-Model`、`X-Gloss-Upstream` 和 `Server-Timing`。兑换和模型请求沿用各自的鉴权及用量规则。官网邮箱申请继续用独立的 `GLOSS_INVITE_APPLY_ORIGINS`。

通过反代检查预检时，可以用下面的请求。预期返回 204，带有 `Access-Control-Allow-Origin: https://app.meetgloss.com` 和 `Vary: Origin`。

```sh
curl -i -X OPTIONS 'https://try.meetgloss.com/v1/invites/redeem' \
  -H 'Origin: https://app.meetgloss.com' \
  -H 'Access-Control-Request-Method: POST' \
  -H 'Access-Control-Request-Headers: content-type'
```

## 邮箱申请与审核

邮件申请启用后，访客可在分发台或官网填写邮箱、使用地区及选填备注（中英双语，最多 500 字符），申请进入管理页的「试用申请」标签（数字为待审核和发送失败的份数），网关同时向品牌邮箱发送经过转义的通知邮件。

- 管理页的申请列表与「定制…」审批弹窗均会显示申请者填写的备注；审批弹窗同样从数据库读取默认额度，支持实时官方牌价成本估算与「保存为默认」。
- 选择路线后点「通过并发送」，使用该路线的默认额度，并以申请人邮箱作为备注。需要自定备注、初始额度或大陆预算时，点「定制…」。七天从首次激活起算。
- 已生成邀请的申请会显示激活状态和备注。邀请仍有效时，「复制链接」可取回原链接，「重发邮件」会把同一链接再次发给申请人，「调整」可直接打开对应邀请并修改备注或追加额度。邀请尚未激活时可以追加初始额度，激活后可延期。
- 「打开 Resend 发信记录 ↗」进入发信列表，「发信详情 ↗」打开该申请最新一封邮件。点「同步投递状态」可查询近期邮件。邮局已签收表示收件服务器已接收，仍有可能被归入垃圾邮件箱。遇到退信或拦截，可复制原链接并通过其他渠道交给申请人。使用仅发信权限的 API Key 时，可直接在 Resend 查看详情。 [Resend 投递状态说明](https://resend.com/guides/email/users-never-got-login-code)

1. 在 ImprovMX 添加 `meetgloss.com`，配置 `trial` 转发到常用收件箱，再使用它实际提供的 MX 和 SPF 记录。 [ImprovMX 接入 Vercel](https://improvmx.com/guides/vercel/)
2. 在 Resend 验证发信域名，为该域名创建仅发信的 API Key。将 Resend 提供的 SPF、DKIM 等发信记录加到 DNS。收信沿用 ImprovMX。邀请邮件同时提供 HTML 和纯文本，可在 Resend 发信域名设置中关闭打开跟踪和链接跟踪。 [Resend 域名设置](https://resend.com/docs/dashboard/domains/introduction)
3. 确认 SPF 和 DKIM 生效后，在 `meetgloss.com` 的 DNS 添加 `_dmarc` TXT 记录 `v=DMARC1; p=none; rua=mailto:trial@meetgloss.com`。已有 DMARC 时，在现有记录上核对配置，避免同一名称出现多条策略。`p=none` 可先收集报告，检查域名认证和对齐情况，帮助排查进箱问题。 [Resend DMARC 配置](https://resend.com/docs/dashboard/domains/dmarc)
4. 把以下变量放在 VPS 的私有服务环境。已有的 `GLOSS_INVITE_GATEWAY` 继续用于管理登录。`GLOSS_INVITE_PUBLIC_LINK_URL` 用于生成访客收到的链接。

| 变量 | 值 |
|---|---|
| `GLOSS_INVITE_MAIL_FROM` | `trial@meetgloss.com`，同时用作回复地址和申请通知的收件地址 |
| `GLOSS_INVITE_PUBLIC_LINK_URL` | `https://try.meetgloss.com`，发信链接形如 `https://try.meetgloss.com/#invite=glinv_…` |
| `GLOSS_INVITE_RESEND_API_KEY` | Resend 的发信密钥 |
| `GLOSS_INVITE_MAIL_SIGNING_KEY` | 独立生成的 32 字节密钥，编码为 64 位十六进制。保留此值供复制原链接和重发 |
| `GLOSS_INVITE_APPLY_ORIGINS` | 可选。`https://meetgloss.com`：允许产品首页跨站提交申请，多个用逗号分隔。只有列出的来源能收到 CORS 头 |

品牌域名的反代需要转发 `POST /v1/invites/apply`。启用前，用自己能收到邮件的地址验证申请通知转发、审核发码和回信转发。滚动 24 小时内，每个来源 IP 最多提交 5 条新申请，所有来源合计最多 40 条。同一邮箱的待审核或有效邀请会合并；驳回申请不会释放当日名额。Resend 配置留空时，分发台提供已有邀请码和邀请链接的入口。

## 邮件中心

在「邮件中心」点「写自由通知」，或从「用途」选择「自由通知」。可以直接写版本号、日期、天数和多段正文。选择邮件语言后，系统会自动保存对应语言的草稿。只需填写主题和正文，按钮文字留空即可隐藏按钮。需要放入延期文案时，展开「插入延期说明」，填写实际增加的天数再插入正文。

1. 点「选择收件人」。按申请时间从新到旧排列，可搜索邮箱并按邀请状态或用户语言筛选。默认不选任何人。「全选筛选结果」只勾选当前匹配项，切换筛选时会保留已选用户。
2. 点「核对通知」，逐项核对收件人、语言和正文。每批最多 500 人，所有选中的人都会收到同一种语言。预览有效期为 10 分钟。内容或收件人有变动时需重新核对。
3. 确认发送后，每个邮箱单独投递。请在「发送记录」中查看结果。已有相同主题和正文投递记录的地址会跳过。明确失败的邮件可以单独重试，结果不明时请先查服务商记录。

自由通知只用于与受邀用户有关的服务说明和权益通知。发信不会修改任何人的体验期限或额度。仅限已发过邀请的申请邮箱，系统会排除撤销、退信、投诉及已阻止投递的地址。请勿用于推广或加入私密用量、内部备注和邀请链接。

如果要同时调整权益和通知用户，在邀请的「调整」里勾选邮件通知。自动模板可以写版本号、日期和普通数字。保留 `{{daysAdded}} 天` 和相应的 `{{benefits}}` 变量，系统会根据每次操作填写实际新增天数和权益名称。「示例天数」只影响预览。想单独发信时，点「转为自由通知」可以沿用正文，替换其中的天数或权益提示后再发。

## 产品首页

`site/` 是 meetgloss.com 的静态页面：中英双语首页、演示动画、申请试用表单和隐私说明（`site/privacy.html`），不需要构建，也不加载外部资源。部署前改 `site/config.js`：

| 字段 | 作用 |
|---|---|
| `applyEndpoint` | 申请表提交到的网关地址，默认 `https://try.meetgloss.com/v1/invites/apply` |
| `trialUrl` | 「已经有邀请」入口指向 `https://try.meetgloss.com` |
| `webAppUrl` | 在线网页版的链接配置。默认 `{ show: false, url: "https://app.meetgloss.com" }`，保留官网的试用申请和邀请页入口。在线网页版与网关连通后，把 `show` 改为 `true`，首屏和在线网页版卡片就会显示直达按钮。 |
| `contact` | 页面上的联系邮箱 |
| `github.show` | 仓库公开后改为 `true`，才显示 GitHub 链接和“代码开源”的说法 |
| `douyin` | 抖音链接配置，默认隐藏。将 `url` 设为正式抖音主页地址，并将 `show` 改为 `true`，即可在产品首页显示链接。 |

1. 在 Cloudflare Pages 直接发布 `site/`，绑定官网域名 `meetgloss.com`。若通过 VPS 托管官网，可在 Caddyfile 末尾用 `import site.Caddyfile` 加载静态站点模板。模板发布 `/opt/gloss-invite/current/site`，并把 `www` 跳转到主域名。域名和申请网关可用 `GLOSS_SITE_HOST`、`GLOSS_SITE_APPLY_ORIGIN` 设置，默认是 `meetgloss.com` 和 `https://try.meetgloss.com`。
2. 网关设置 `GLOSS_INVITE_APPLY_ORIGINS=https://meetgloss.com`。变更 `applyEndpoint` 时，部署平台的页面 CSP 需允许连接到新地址的 Origin。使用 VPS 模板时更新 `GLOSS_SITE_APPLY_ORIGIN` 即可。

网关启动时及运行期间每 24 小时检查一次保留期。试用到期或撤销满 90 天后，清理该邀请及关联的申请（含选填备注）、客户端和用量记录。待审核的申请从提交起算，已签发却未激活的邀请从签发起算，到 90 天时进入清理范围。

## 默认范围和用量

| 设置 | 默认值 | 作用 |
|---|---|---|
| `GLOSS_INVITE_OPENROUTER_API_KEY` | — | OpenRouter 上游密钥（可选配 `GLOSS_INVITE_OPENROUTER_BASE_URL`） |
| `GLOSS_INVITE_OPENAI_API_KEY` | — | OpenAI 官方密钥（支持对话与 `multipart/form-data` 听写；可选 `GLOSS_INVITE_OPENAI_BASE_URL`） |
| `GLOSS_INVITE_ANTHROPIC_API_KEY` | — | Anthropic 官方密钥（通过 `/v1/messages` 转为标准流式输出；可选 `GLOSS_INVITE_ANTHROPIC_BASE_URL`） |
| `GLOSS_INVITE_GEMINI_API_KEY` | — | Google Gemini 官方 OpenAI 兼容端点密钥（可选 `GLOSS_INVITE_GEMINI_BASE_URL`） |
| `GLOSS_INVITE_CHAT_MODEL` | `google/gemini-2.5-flash-lite` | 默认对话、实时问答与网页翻译模型 |
| `GLOSS_INVITE_TRANSLATE_MODEL` | 跟随 `CHAT_MODEL` | 实时翻译模型 |
| `GLOSS_INVITE_DEEP_MODEL` | 跟随 `CHAT_MODEL` | 完整版的深度回答与会后纪要模型（可选） |
| `GLOSS_INVITE_VISION_MODEL` | 与文字模型相同 | 选用能读 JPEG 的模型，用于会议截图 |
| `GLOSS_INVITE_STT_MODEL` | `qwen/qwen3-asr-0.6b` | 听写模型（OpenRouter 或 OpenAI） |
| `GLOSS_INVITE_PORT` | `4387` | 本机监听端口 |
| `GLOSS_INVITE_DB` | `data/invite-gateway/access.sqlite` | 相对于网关进程工作目录 |
| `GLOSS_INVITE_PER_MINUTE` | `600` | 单份邀请每个 UTC 分钟允许预留的模型请求数 |
| `GLOSS_INVITE_MAX_ACTIVE` | `6` | 单份邀请同时在途的模型请求数 |
| `GLOSS_INVITE_REQUESTS` | `6000` | 单份邀请整个有效期的模型请求数 |

模型变量用 `<provider>::<model>` 指定上游。`provider` 可为 `openrouter`、`openai`、`anthropic`、`gemini`，省略前缀时默认使用 OpenRouter。逗号分隔主备顺序。余额、限流、部分服务故障可触发切换；文本或视觉请求遇到 400、404、422，只有网关能确认是模型不可用、参数不支持或已知地区限制，才尝试下一个目标。

听写配置了备用模型时，当前上游等 3.5 秒还没返回响应头，网关就结束这次等待，把同一段录音交给下一个模型。成功响应的 `Server-Timing` 提供 VPS 处理、排队和上游响应的耗时。

## 直连优先的邀请

配置 `GLOSS_INVITE_DIRECT_CHAT_MODEL` 后，「直连优先」邀请优先使用官方 API，可配置 OpenRouter 作为备用。新邀请保存签发时的模型和额度。完整版的「邀请码试用」可以查看各用途的模型，如有深答额度，可为深度回答选择邀请方允许的模型。「自己配置服务」使用本机已添加的服务和用途配置。

```sh
GLOSS_INVITE_DIRECT_STT_MODEL="openai::gpt-transcribe,openrouter::qwen/qwen3-asr-0.6b"
GLOSS_INVITE_DIRECT_CHAT_MODEL="gemini::gemini-3.5-flash-lite,openrouter::google/gemini-3.5-flash-lite"
GLOSS_INVITE_DIRECT_DEEP_MODEL="openai::gpt-6.2-sol,openrouter::openai/gpt-6.2-sol"
GLOSS_INVITE_DIRECT_DEEP_CHOICES="openai::gpt-5.4-mini;openai::gpt-6.3-astra"
# 可选。仅当旧的直连邀请需要停用以下深度模型时设置
GLOSS_INVITE_DIRECT_RETIRED_DEEP="anthropic::claude-sonnet-5-5;anthropic::claude-haiku-5-5"
```

```sh
ssh vps /opt/gloss-invite/bin/gloss-invite-admin issue-direct
```

直连优先的邀请可另设 `GLOSS_INVITE_DIRECT_TRANSLATE_MODEL` 和 `GLOSS_INVITE_DIRECT_VISION_MODEL`。`GLOSS_INVITE_DIRECT_DEEP_CHOICES` 用分号分隔，补充可选的直连文本模型。会后纪要使用该邀请的默认深度模型，单独选择问答模型不会改变纪要模型。成功响应的 `X-Gloss-Upstream` 和 `X-Gloss-Model` 标识实际接入方和模型。

仅修改默认模型通常只影响新签发的邀请。需要迁移旧邀请时，在 `GLOSS_INVITE_DIRECT_RETIRED_DEEP` 中列出停用的首选接入方和模型。只有默认深度模型命中名单的直连邀请会改用新的默认模型。旧客户端仍可提交该邀请原先允许的旧模型名，网关会在校验用途后路由到新模型。此配置不改写邀请快照、有效期或计数，也不会更改中国大陆路线。重启服务后检查模型列表和实际响应头。移除停用名单并还原原配置即可恢复旧模型，前提是旧服务仍可用。

直连优先的翻译模型与回答模型不同时，翻译链末尾追加回答链中尚未尝试的接入方与模型组合。客户端继续发送邀请指定的翻译模型。

邀请适用于所选模型服务支持的地区。经 OpenRouter 调用时也适用模型方的地区规则。两种邀请的当前模型、自备 API 推荐和延迟见 [模型与延迟指南](model-guide.zh-CN.md)。

## 大陆试用邀请

已有 OpenRouter Key 的网关设置 `GLOSS_INVITE_MAINLAND=1` 后，管理页会出现「7 天试用 · 大陆」。模型使用 Qwen3-ASR、Qwen3.6 Flash 和 Qwen3.6 Plus，经 OpenRouter 转发。文字模型限定 Alibaba Cloud Int.，听写由 OpenRouter 在当前托管商中选择。

每份大陆试用邀请默认累计最多预留 $0.08（签发与追加最高可调整至 $10.00 / 1,000 美分）。网关按目录单价、音频时长、输入大小和输出上限，在转发前预留费用。预留额是保守估算，实际费用以 OpenRouter 账单为准。到达预留上限后可继续查看和导出已经得到的结果。

## 联网查询

网关用管理员配置的搜索服务和 Key，按邀请计次。普通和直连邀请使用 `GLOSS_INVITE_SEARCH` 和 `GLOSS_INVITE_SEARCH_KEY`，大陆邀请使用 `GLOSS_INVITE_SEARCH_MAINLAND` 和 `GLOSS_INVITE_SEARCH_MAINLAND_KEY`。某一档留空时，该档的联网查询关闭。可选服务有 `tavily`、`deepseek`、`brave`、`bocha` 和 `searxng`。SearXNG 需设置对应的 `_URL`，Key 可选。

兑换和状态接口返回邀请的搜索服务标识和剩余次数。使用邀请时，完整版的「AI 服务」显示邀请方提供的联网查询，提问框默认开启可用的邀请搜索。切换到自己的服务后，恢复个人搜索配置。客户端向 `POST /v1/search` 发一句搜索词，网关转给该邀请的搜索服务，返回整理后的前 5 条结果。网关仅在请求期间处理搜索词和结果。

新签发的邀请默认 20 次联网查询，可在签发时修改或在「调整」里追加。早期签发的邀请可在「调整」里补加次数。每次查询也计入总请求。大陆试用使用 DeepSeek 时每次从预算里预留 $0.001，使用其他搜索服务时预留 $0.01。DeepSeek 按成功且返回结果的请求计费。 [DeepSeek Search & Fetch 计费说明](https://api-docs.deepseek.com/guides/search/#billing)

## 请求配额

管理页新发邀请默认从 `invite_settings` 读取配额（初始默认含 120 分钟听写、60 次普通问答、10 次深度问答和最多 6,000 个模型请求，总请求上限可调至 100,000）。翻译、读屏和会后纪要计入总请求。网关按已预留的转发计数，取消、上游失败或重新尝试可能仍占用额度。打开页面、兑换、查看剩余和导出没有模型请求用量。试用者请使用最新版客户端，让网关按具体用途计数。

v2 实时听写使用 `/v1/realtime/session`。每次签发凭据预留一次模型请求。设有语音时长或费用上限的邀请始终通过 `/v1/realtime/proxy` 转发，需要反向代理支持 WebSocket 升级。一次性票据过期后不能新建连接，已连接的会话按时长和费用单独限制。网关按连接时长和已传音频时长中较大的一项估算用量。未设这些上限时默认使用短期凭据直连。设置 `GLOSS_INVITE_REALTIME_MODE=proxy` 可要求无时长和费用上限的邀请也通过网关转发。直连时网关只能统计凭据请求，无法核算实际音频时长。

网关也转发所配模型的流式聊天和短 WAV 听写。聊天最多带一张内联 JPEG 和 128,000 个 UTF-16 文本单元，输出最多 4,096 token。单段听写最长 12 秒，限单声道 PCM16。单个非实时模型请求最多运行 120 秒，响应体上限 4 MiB。资料检索可以使用 Gloss 自带的关键词检索。

请求上限控制的是次数。每次费用还取决于模型单价、音频长度、输入与输出量，因此共享账户的美元支出以 OpenRouter 账单和该专用 key 的消费上限为准。严格预算下可以先选少量测试邀请和较低的累计请求上限。

## 免费验证

```sh
node --experimental-sqlite --experimental-strip-types --test "tests/invite-*.test.mjs"
npx playwright install chromium
node --experimental-sqlite --experimental-strip-types --test --test-concurrency=1 "tests/e2e/invite-*.test.mjs"
```

测试在临时 SQLite 数据库和本机 HTTP 服务上验证并发兑换、幂等重试、七天到期、撤销、用量限制、跨进程句柄、模型目录、流式问答、WAV 听写及客户端停止后的上游取消。跨域测试验证预检、流式和非流式标头，以及白名单外的请求。申请审核测试使用模拟的邮件服务，验证提交、审批、发信重试和邮件链接兑换。Playwright 验证分发台的中英切换、深浅色切换、根路径和旧邀请链接、网页版带码跳转、Windows 下载授权和 CSP。

Windows 安装包保留本机 Gloss 的邀请客户端；网关数据库、管理员签发命令、网关运行文件以及上游 key 都不随安装包分发。
