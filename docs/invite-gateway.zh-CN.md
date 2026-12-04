# 给受邀者提供七天的会议 AI 服务

Gloss 是本地优先的双语会议助手。受邀者打开邀请链接后可以选择参会方式，也可在网关的 `/v1` 页面手动输入邀请码。同一邀请码可用于在线网页版、邀请页快速参会、Windows 桌面加强版和接入该网关的开源本机完整版。有效期从首次兑换起算 **168 小时**，各入口共用试用额度。

- **在线网页版（PWA）**。在手机和电脑浏览器使用完整五场景。Live Gloss 只标难词。上传课件或简历可以提取术语，上传讲稿可以提词。手机能拍照读白板，电脑端可在支持的浏览器里收听和读取共享标签页。会议库保存在当前浏览器。用 7 天邀请码或自己的 API Key 即可使用。[打开在线网页版](https://app.meetgloss.com)
- **Windows 桌面加强版**。可内录任意桌面软件的声音，共享整屏时自动隐藏浮窗，支持全局快捷键、Windows 原生 OCR 和本机 Ollama 离线模式。在 Windows x64 上双击下载的 `.exe`，或解压旧版 ZIP 后运行 `Gloss.exe`。在首次启动引导第 2 步，或在「设置 → AI 服务 → 添加服务 → 使用邀请码」粘贴同一条邀请链接。
- **开源本机完整版（自部署）**。在 Windows、macOS 或 Linux 上运行本地 Node.js 服务，使用本地 Markdown 会议库。源码公开后可从邀请页进入 GitHub 自部署说明。
- **macOS 桌面版**。规划中，现可使用在线网页版。

Windows 试用包未签名。若出现 SmartScreen 警告，请先确认文件来自邀请方。如有「更多信息 → 仍要运行」选项，可按提示继续。

## 邀请页快速参会

也可以留在 `/v1`，选好会议语言和字幕语言，点「开始会议」并允许麦克风。会议记录暂存在当前浏览器，结束后可导出。

会中点「拍照」，手机请求后置相机，电脑上选择图片。照片在浏览器里转正、缩到长边 1600 像素以内的 JPEG，经网关发给这份邀请的看图模型。识别出的标题、要点和文字按拍摄时间插进字幕，也会随本场问答和文本导出一起使用。每张照片算一次模型请求，识别失败可点「重新识别」。

支持屏幕常亮的浏览器会在页面可见且麦克风收音期间保持屏幕常亮。断网或麦克风意外断开时，页面暂停收音，已收到的字幕、照片文字和问答仍可导出。网络和设备可用后，点「继续使用麦克风」回到同一场会议。暂停期间的发言不会补录。

手机上可以把试用页装到主屏幕：Android 的 Chrome 选「安装应用」，iPhone 在 Safari 点分享再选「添加到主屏幕」。iPhone 主屏幕上的试用页和 Safari 不共用存储，第一次从主屏幕打开时再粘贴一次邀请链接。安装后只缓存试用页自己的文件，网络不好时也能打开界面；邀请、会议内容和模型请求都不经过缓存。

## 管理员准备

准备有持久磁盘的主机、Node.js 22.12 或更高版本、此版本的 Gloss 源码及依赖。请保持网关时钟同步。从干净的项目目录执行 `npm ci` 安装依赖。网关运行时只需要服务端依赖，可以使用 `npm ci --omit=dev`。

1. 在宿主机的服务环境或 secret manager 设置至少一个上游密钥：单账号可用 **`GLOSS_INVITE_OPENROUTER_API_KEY`**；也可以混搭自己的闲置官方账号：**`GLOSS_INVITE_OPENAI_API_KEY`**、**`GLOSS_INVITE_ANTHROPIC_API_KEY`**、**`GLOSS_INVITE_GEMINI_API_KEY`**（可选对应 `*_BASE_URL`）。这些都是管理员承担费用的 key，只交给网关进程；建议在对应后台设置消费上限（Spend Limit）。
2. 设置 **`GLOSS_INVITE_GATEWAY`** 为实际对外地址，例如 `https://meet.example.org/v1`。设置 **`GLOSS_INVITE_DB`** 为持久卷中的绝对文件路径。网关和管理员命令应运行在能访问同一份 SQLite 数据库的账户下。生产运行时保留此目录及 SQLite 的 WAL 文件，备份应使用一致的 SQLite 快照。
3. 执行 `npm run invite -- serve` 并让宿主机的进程管理器保持服务运行。默认监听 `127.0.0.1:4387`。在同一台主机上用 HTTPS 反向代理将 `/`、`/v1` 和 `/v1/*` 转发到该地址，并保留 `OPTIONS`、Authorization 标头和 SSE 即时转发。网关会把 `GET /` 以 302 跳转到 `/v1`，浏览器会保留链接里的邀请码片段。公网可使用域名证书，或为固定公网 IP 申请并自动续签 IP 证书。单机验证可将网关地址设为 `http://127.0.0.1:4387/v1`。
4. 访问公网地址的 `/v1/models`，未提供邀请令牌时应返回 HTTP 401。能收到此响应说明 DNS、TLS 和网关路由已连通。真实模型和账户余额需要另用一次获准的小额会议请求验证。

### 英语即时草稿模型

邀请页快速参会在正式听写识别到英语后准备本地即时草稿。Windows 桌面加强版在选择英语电脑音频时准备。首次加载显示进度，下载中或失败时正式听写仍可使用。浏览器后续优先使用自己的缓存。

网关发布时以运行服务的账户、使用同一份 `GLOSS_INVITE_DB` 配置执行 `node scripts/prepare-vosk.mjs --gateway`。模型缓存在数据库同级的 `models/vosk/`，可用 `GLOSS_VOSK_MODEL_DIR` 指定持久化目录。离线发布可加 `--source /path/to/vosk-model-small-en-us-0.15.zip`；镜像用 `GLOSS_VOSK_MODEL_URL` 指定 HTTPS 文件地址。脚本和运行时都校验官方 ZIP 的大小与 SHA-256。Windows 的 `npm run app:dist` 会把校验后的同一模型放入安装包。模型和许可证见 [Vosk 官方模型表](https://alphacephei.com/vosk/models)。

## 签发、兑换、撤销

在配置了 `vps` SSH 访问权限的管理员电脑上，双击项目根目录的 `Open-Gloss-Invites.cmd`。启动器会通过 SSH 领取一次性管理员登录码，打开管理页并自动登录，之后可以收藏 `/v1/admin`；浏览器管理会话有效期为 30 天。退出或会话到期后，页面回到登录，再次双击启动器即可。其他操作系统可以运行 `ssh vps /opt/gloss-invite/bin/gloss-invite-admin login`，打开输出中的 `login` 地址，同样会自动登录。此地址仅供管理员本人，10 分钟内可兑换一次。

在项目根目录打开 PowerShell，运行 `.\Open-Gloss-Invites.cmd -Check` 可做无浏览器检查。它会领取一次性登录码、建立独立会话、读取管理总览并登出。通过时输出 `Gloss invitation admin: login and dashboard verified.`。日常查看界面用 `.\Open-Gloss-Invites.cmd`。`.\Start-Gloss.cmd` 和 `.\Stop-Gloss.cmd` 操作的是管理员电脑上的 Gloss 应用，VPS 网关由宿主机服务管理。

管理页顶部是总览：进行中的邀请、已记录费用、OpenRouter Key 剩余额度和待审核的申请。上游返回余额或付款错误时，总览上方会出现橙色横幅。页面每分钟自动刷新一次（标签页在后台时暂停），右上角显示更新时间；刷新失败时保留已有列表，并提示重试。

「最近的上游错误」按时间倒序显示本次网关进程最近 50 条失败，包含状态、接入方、模型、可识别的错误类别或参数。网关重启会清空这个内存列表。请求中的会议文字和上游自由文本错误消息不进入这项记录。

点「签发邀请」打开签发窗口：选「7 天试用 · 直连优先」或「7 天试用 · 大陆」，按需修改份数（每次最多 20 份）、备注和试用额度，再点「生成邀请」。链接和邀请码只在这个窗口显示一次，复制前关闭会先提醒。

邀请列表可按备注、编号、档位和状态查询，每页 50 份。「有效期」一栏写成一句话，例如「已激活 3 天 · 剩 4 天」，鼠标停留可看签发、激活和到期的具体时间。「用量」一栏用短条显示听写、问答、深答、总请求和大陆预算，下面是费用；未激活的邀请只列额度。24 小时内到期、或某项额度用掉八成以上的邀请用橙色标出。每行的「调整」追加额度或延期；「⋯」菜单里可以查看模型配置、复制编号和撤销邀请，撤销前会再确认一次。

「调整」可追加听写、问答、深答和总请求额度，大陆邀请还可以追加美元预算。只有已经激活的邀请可延期。未到期从原到期时间顺延，已到期从调整时起算，仍用原链接。若 Windows 桌面加强版或在线网页版已显示到期，用原链接重新兑换即可刷新。历史较早的邀请按原规则计总请求，独立用途上限仅在签发时已有配置的情况下可追加。

总览统计活跃邀请和累计已记录费用。已用分钟和次数以网关预留量为准，取消或失败也可能计入。费用区分 OpenRouter 响应实报、直连按公开价估算、大陆预算预留及未计价请求。已有历史用量保留，费用自启用统计开始记录。Key 的剩余额度来自 OpenRouter 的消费上限接口；其他上游以最近 24 小时的余额或配额错误提醒为准。 [OpenRouter Key 额度接口](https://openrouter.ai/docs/api/api-reference/api-keys/get-current-api-key)

直连估算使用服务商返回的 token 数或已转发的听写时长，包含网关已配置的常用模型。账单可能另计免费额度、折扣和重试。 [OpenAI 语音模型](https://developers.openai.com/api/docs/models/gpt-transcribe) · [Gemini API 定价](https://aistudio.google.com/docs/pricing#gemini-3.5-flash-lite) · [Claude API 定价](https://platform.claude.com/docs/en/about-claude/pricing)

网关服务配置 `GLOSS_INVITE_ADMIN=1` 和可信的 `GLOSS_INVITE_GATEWAY` 后启用管理页面。管理员登录码和管理会话只以摘要形式存入 SQLite。命令行签发、管理页面和客户端兑换共用同一份邀请数据库。

已部署的 VPS 使用独立系统服务 `gloss-invite` 和 `gloss-invite-https`。运维账户可通过 SSH 运行下列命令。第一条签发一份新的未激活邀请，第二条撤销指定邀请。

```sh
ssh vps /opt/gloss-invite/bin/gloss-invite-admin issue
ssh vps /opt/gloss-invite/bin/gloss-invite-admin revoke <id>
```

配置位于服务器的 `/etc/gloss-invite/gateway.conf`。systemd 从仅 root 可读的文件载入上游凭据，OpenRouter 用 `private/openrouter.env`，三家官方 API 用 `private/providers.env`。持久数据库位于 `/var/lib/gloss-invite/access.sqlite`。Caddy 的证书和续签状态位于 `/var/lib/gloss-invite-edge`，需要保持 80、443 TCP 端口可达。服务文件和 HTTPS 配置模板见 `deploy/invite-vps/`。

完整链接可直接发给一名试用者。打开和预览均保留未激活状态。在邀请页快速参会时，点「开始会议」并允许麦克风后才会兑换。现场音频、翻译与问答所需文本经网关发送到该邀请绑定的模型服务。

会中字幕自动跟随最新一句。说话中可能先显示颜色较浅的草稿，确认后显示正式原文和译文；导出记录使用正式原文。向上翻可以停在旧字幕，点「回到最新」恢复跟随。点「暂停麦克风」会释放麦克风并暂停发送音频。暂停前已发出的片段仍可返回字幕，尚未发出的尾句会在继续或结束会议时处理。点「继续使用麦克风」可接着开同一场会。

点「结束会议」，等最后的原文和译文完成，再点「导出记录」下载文本并清理本场草稿。最近一场的正式字幕、译文、照片识别文字和完整问答会限量暂存在当前浏览器，草稿不会上传到网关。
意外关页或刷新后，重新打开 `/v1` 可在欢迎页点「导出上次记录」或「清除本机草稿」。清除站点数据后可重新打开原链接兑换。

在网关服务配置中设置以下变量，重启网关后生效。

- `GLOSS_INVITE_WINDOWS_EXE` 指向 Windows 安装包，例如 `/opt/gloss-invite/downloads/Gloss Setup 1.1.1.exe`，也可指向便携版 `.exe`。下载沿用原文件名。
- `GLOSS_INVITE_WINDOWS_ZIP` 指向原有 ZIP 包，仅在 EXE 路径留空时生效。下载文件名为 `Gloss-Windows-x64.zip`。
- `GLOSS_INVITE_SHOW_GITHUB=1` 在仓库公开后设置，以便在自部署卡片里显示 GitHub 链接。默认隐藏链接。

网关启动时检查选中的下载路径和扩展名。两种路径均留空时，受邀者可联系邀请方索取客户端。下载需要有效邀请码，下载本身不激活试用，也不消耗额度。

VPS 的 `/opt/gloss-invite/current` 指向当前网关版本目录。各版本使用同一份外部 SQLite 数据库与密钥。网关仅发布网页客户端所需的静态文件和模型接口，本地 Gloss 的会议历史、文件库及设置接口不对外提供。

在源码目录中也可通过 npm 管理邀请。

```sh
npm run invite -- issue
npm run invite -- revoke <签发结果中的id>
```

签发命令输出 `id`、`code`，配置公网地址时还会输出完整的 `invitation`。**管理员保留 id 供撤销，把完整 invitation 发送给一名受邀者。** 地址形如 `https://meet.example.org/v1#invite=…`，邀请码位于片段中。受邀者可以在邀请页快速参会，也可以带着邀请码进入在线网页版。使用 Windows 桌面加强版时可粘贴原链接。客户端事先配置了相同的 `GLOSS_INVITE_GATEWAY` 时也支持短码。

激活时，每个客户端生成自己的访问令牌。网关按邀请码记录第一次兑换时间和用量。换浏览器或从邀请页快速参会切到在线网页版，使用原邀请码即可，仍按首次激活时间到期。撤销邀请码会结束所有入口的试用。

撤销对后续模型请求立即生效，已经发往上游的工作可能产生费用。到期后，网关会拒绝新请求，并让进行中的模型请求最迟在到期时中止。重新授权时请签发新邀请。

## 接入在线网页版（PWA）

部署 `app.meetgloss.com` 时，在网关服务环境中设置下面两项，再重启网关。在线网页版使用 `https://try.meetgloss.com/v1` 作为试用 API 地址。

```sh
GLOSS_INVITE_WEB_ORIGINS=https://app.meetgloss.com
GLOSS_INVITE_WEBAPP_URL=https://app.meetgloss.com
```

- `GLOSS_INVITE_WEB_ORIGINS` 允许列出的浏览器来源跨域访问试用 API。多个精确 Origin 用逗号分隔，例如 `https://app.meetgloss.com,http://localhost:5173`。按浏览器发送的格式填写协议、主机和非默认端口，域名使用 HTTPS，本地测试可用 HTTP 的 `localhost`、`127.0.0.1` 或 `[::1]`。地址末尾省去斜杠，也无需路径、查询参数或片段。留空时不启用这组跨域权限。
- `GLOSS_INVITE_WEBAPP_URL` 指向在线网页版的 HTTPS 入口。配置后，邀请页显示「打开全功能在线网页版（推荐）」。如果当前链接带有邀请码或输入框中已有有效格式的邀请码，按钮会把它作为 `#invite=…` 带到在线网页版。留空时，邀请页仍可用于快速参会。
- 白名单只用于兑换、状态、模型目录、联网查询、对话和听写。允许的预检返回 204，浏览器可读实际响应里的 `X-Gloss-Trial-Remaining`、`X-Gloss-Model`、`X-Gloss-Upstream` 和 `Server-Timing`。兑换和模型请求沿用各自的鉴权及用量规则。官网邮箱申请继续用独立的 `GLOSS_INVITE_APPLY_ORIGINS`。

通过反代检查预检时，可以用下面的请求。预期返回 204，带有 `Access-Control-Allow-Origin: https://app.meetgloss.com` 和 `Vary: Origin`。

```sh
curl -i -X OPTIONS 'https://try.meetgloss.com/v1/invites/redeem' \
  -H 'Origin: https://app.meetgloss.com' \
  -H 'Access-Control-Request-Method: POST' \
  -H 'Access-Control-Request-Headers: content-type'
```

## 邮箱申请与审核

访客在邀请页点「申请试用」，填写邮箱和使用地区。申请进入管理页的「试用申请」标签（标签上的数字是待审核和发送失败的份数），平台同时向品牌邮箱发一封通知。管理员选择直连优先或大陆路线，点「通过并发送」后才签发邀请，沿用所选路线的默认额度。邮件发送失败时点「重试发送」，沿用同一邀请。七天从首次激活起算。

1. 在 ImprovMX 添加 `meetgloss.com`，配置 `trial` 转发到常用收件箱，再使用它实际提供的 MX 和 SPF 记录。 [ImprovMX 接入 Vercel](https://improvmx.com/guides/vercel/)
2. 在 Resend 验证发信域名，为该域名创建仅发信的 API key。将 Resend 提供的发信记录加到 DNS。收信沿用 ImprovMX。 [Resend 域名设置](https://resend.com/docs/dashboard/domains/introduction)
3. 把以下变量放在 VPS 的私有服务环境。已有的 `GLOSS_INVITE_GATEWAY` 继续用于管理登录。`GLOSS_INVITE_PUBLIC_LINK_URL` 用于生成访客收到的链接。

| 变量 | 值 |
|---|---|
| `GLOSS_INVITE_MAIL_FROM` | `trial@meetgloss.com`，同时用作回复地址和申请通知的收件地址 |
| `GLOSS_INVITE_PUBLIC_LINK_URL` | `https://try.meetgloss.com/v1` |
| `GLOSS_INVITE_RESEND_API_KEY` | Resend 的发信密钥 |
| `GLOSS_INVITE_MAIL_SIGNING_KEY` | 独立生成的 32 字节密钥，编码为 64 位十六进制。保留此值供发信重试 |
| `GLOSS_INVITE_APPLY_ORIGINS` | 可选。`https://meetgloss.com`：允许产品首页跨站提交申请，多个用逗号分隔。只有列出的来源能收到 CORS 头 |

品牌域名的反代需要转发 `POST /v1/invites/apply`。启用前，用自己能收到邮件的地址验证申请通知转发、审核发码和回信转发。每 24 小时接收最多 40 条新申请，同一邮箱的待审核或有效邀请会合并。无 Resend 配置时邀请页继续接受邀请码。

## 产品首页

`site/` 是 meetgloss.com 的静态页面：中英双语首页、演示动画、申请试用表单和隐私说明（`site/privacy.html`），不需要构建，也不加载外部资源。部署前改 `site/config.js`：

| 字段 | 作用 |
|---|---|
| `applyEndpoint` | 申请表提交到的网关地址，默认 `https://try.meetgloss.com/v1/invites/apply` |
| `trialUrl` | 「已经有邀请」链接到的试用页 |
| `webAppUrl` | 在线网页版的链接配置。默认 `{ show: false, url: "https://app.meetgloss.com" }`，保留官网的试用申请和邀请页入口。在线网页版与网关连通后，把 `show` 改为 `true`，首屏和在线网页版卡片就会显示直达按钮。 |
| `contact` | 页面上的联系邮箱 |
| `github.show` | 仓库公开后改为 `true`，才显示 GitHub 链接和“代码开源”的说法 |

1. 发布包要带上 `site/`。在 VPS 的 Caddyfile 末尾加 `import site.Caddyfile`（与 `deploy/invite-vps/site.Caddyfile` 同目录），它把 meetgloss.com 指向 `/opt/gloss-invite/current/site`，并把 www 跳转到主域名。域名和申请网关可用 `GLOSS_SITE_HOST`、`GLOSS_SITE_APPLY_ORIGIN` 改，默认是 meetgloss.com 和 https://try.meetgloss.com。
2. 网关设置 `GLOSS_INVITE_APPLY_ORIGINS=https://meetgloss.com`（www 会跳转到主域名，不用另列）。页面的 CSP 只允许连到 `GLOSS_SITE_APPLY_ORIGIN`，改了 `applyEndpoint` 时两处要一致。
3. DNS 把 `meetgloss.com` 和 `www.meetgloss.com` 指到 VPS，Caddy 会自动申请证书。

网关启动时及运行期间每 24 小时检查一次保留期。试用到期或撤销满 90 天后，清理该邀请及关联的申请、客户端和用量记录。待审核的申请从提交起算，已签发却未激活的邀请从签发起算，到 90 天时进入清理范围。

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
| `GLOSS_INVITE_PER_MINUTE` | `120` | 单份邀请每个 UTC 分钟允许预留的模型请求数 |
| `GLOSS_INVITE_MAX_ACTIVE` | `6` | 单份邀请同时在途的模型请求数 |
| `GLOSS_INVITE_REQUESTS` | `6000` | 单份邀请整个有效期的模型请求数 |

模型变量用 `<provider>::<model>` 指定上游。`provider` 可为 `openrouter`、`openai`、`anthropic`、`gemini`，省略前缀时默认使用 OpenRouter。逗号分隔主备顺序。余额、限流、部分服务故障可触发切换；文本或视觉请求遇到 400、404、422，只有网关能确认是模型不可用、参数不支持或已知地区限制，才尝试下一个目标。

听写配置了备用模型时，当前上游等 3.5 秒还没返回响应头，网关就结束这次等待，把同一段录音交给下一个模型。成功响应的 `Server-Timing` 提供 VPS 处理、排队和上游响应的耗时。

## 直连优先的邀请

配置 `GLOSS_INVITE_DIRECT_CHAT_MODEL` 后，「直连优先」邀请优先使用官方 API，可配置 OpenRouter 作为备用。新邀请保存签发时的模型和额度。完整版的「邀请码试用」可以查看各用途的模型，如有深答额度，可为深度回答选择邀请方允许的模型。「自己配置服务」使用本机已添加的服务和用途配置。

```sh
GLOSS_INVITE_DIRECT_STT_MODEL="openai::gpt-transcribe,openrouter::qwen/qwen3-asr-0.6b"
GLOSS_INVITE_DIRECT_CHAT_MODEL="gemini::gemini-3.5-flash-lite,openrouter::google/gemini-3.5-flash-lite"
GLOSS_INVITE_DIRECT_DEEP_MODEL="anthropic::claude-sonnet-5-5,openrouter::anthropic/claude-sonnet-5.5"
```

```sh
ssh vps /opt/gloss-invite/bin/gloss-invite-admin issue-direct
```

直连优先的邀请可另设 `GLOSS_INVITE_DIRECT_TRANSLATE_MODEL` 和 `GLOSS_INVITE_DIRECT_VISION_MODEL`。`GLOSS_INVITE_DIRECT_DEEP_CHOICES` 可用分号分隔，补充允许用户选用的直连文本模型（如 `openai::<模型>`）。会后纪要仍使用签发时的默认纪要模型。`X-Gloss-Upstream` 和 `X-Gloss-Model` 标识成功请求实际使用的接入方和模型。

直连优先的翻译模型与回答模型不同时，翻译链末尾追加回答链中尚未尝试的接入方与模型组合。客户端继续发送邀请指定的翻译模型。

邀请适用于所选模型服务支持的地区。经 OpenRouter 调用时也适用模型方的地区规则。两种邀请的当前模型、自备 API 推荐和延迟见 [模型与延迟指南](model-guide.zh-CN.md)。

## 大陆试用邀请

已有 OpenRouter Key 的网关设置 `GLOSS_INVITE_MAINLAND=1` 后，管理页会出现「7 天试用 · 大陆」。模型使用 Qwen3-ASR、Qwen3.6 Flash 和 Qwen3.6 Plus，经 OpenRouter 转发。文字模型限定 Alibaba Cloud Int.，听写由 OpenRouter 在当前托管商中选择。

每份大陆试用邀请累计最多预留 $0.08。网关按目录单价、音频时长、输入大小和输出上限，在转发前预留费用。预留额是保守估算，实际费用以 OpenRouter 账单为准。到达预留上限后可继续查看和导出已经得到的结果。

## 联网查询

网关用管理员配置的搜索服务和 Key，按邀请计次。普通和直连邀请使用 `GLOSS_INVITE_SEARCH` 和 `GLOSS_INVITE_SEARCH_KEY`，大陆邀请使用 `GLOSS_INVITE_SEARCH_MAINLAND` 和 `GLOSS_INVITE_SEARCH_MAINLAND_KEY`。某一档留空时，该档的联网查询关闭。可选服务有 `tavily`、`deepseek`、`brave`、`bocha` 和 `searxng`。SearXNG 需设置对应的 `_URL`，Key 可选。

兑换和状态接口返回邀请的搜索服务标识和剩余次数。使用邀请时，完整版的「AI 服务」显示邀请方提供的联网查询，提问框默认开启可用的邀请搜索。切换到自己的服务后，恢复个人搜索配置。客户端向 `POST /v1/search` 发一句搜索词，网关转给该邀请的搜索服务，返回整理后的前 5 条结果。网关仅在请求期间处理搜索词和结果。

新签发的邀请默认 20 次联网查询，可在签发时修改或在「调整」里追加。早期签发的邀请可在「调整」里补加次数。每次查询也计入总请求。大陆试用使用 DeepSeek 时每次从预算里预留 $0.001，使用其他搜索服务时预留 $0.01。DeepSeek 按成功且返回结果的请求计费。 [DeepSeek Search & Fetch 计费说明](https://api-docs.deepseek.com/guides/search/#billing)

## 请求配额

管理页新发邀请默认含 120 分钟听写、60 次普通问答、10 次深度问答和最多 6,000 个模型请求。翻译、读屏和会后纪要计入总请求。网关按已预留的转发计数，取消、上游失败或重新尝试可能仍占用额度。打开页面、兑换、查看剩余和导出没有模型请求用量。试用者请使用最新版客户端，让网关按具体用途计数。

网关只转发所配模型的流式聊天和短 WAV 听写。聊天最多带一张内联 JPEG 和 128,000 个 UTF-16 文本单元，输出最多 4,096 token。单段听写最长 12 秒，限单声道 PCM16。单个模型请求最多运行 120 秒，响应体上限 4 MiB。资料检索可以使用 Gloss 自带的关键词检索。

请求上限控制的是次数。每次费用还取决于模型单价、音频长度、输入与输出量，因此共享账户的美元支出以 OpenRouter 账单和该专用 key 的消费上限为准。严格预算下可以先选少量测试邀请和较低的累计请求上限。

## 免费验证

```sh
node --experimental-sqlite --experimental-strip-types --test "tests/invite-*.test.mjs"
```

测试在临时 SQLite 数据库和本机 HTTP 服务上验证并发兑换、幂等重试、七天到期、撤销、用量限制、跨进程句柄、模型目录、流式问答、WAV 听写及客户端停止后的上游取消。跨域测试验证预检、流式和非流式标头，以及白名单外的请求。申请审核测试使用模拟的邮件服务，验证提交、审批、发信重试和邮件链接兑换。

Windows 安装包保留本机 Gloss 的邀请客户端；网关数据库、管理员签发命令、网关运行文件以及上游 key 都不随安装包分发。
