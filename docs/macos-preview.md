# Gloss Preview 2.0.0 R8 · Intel 与 Apple Silicon / Mac device tests

这次内测基于 Gloss 2.0 分支（包版本 `2.0.0 R8`），包含三层解题回答、瞬时抓屏解题、悬浮窗分层阅读与局域网手机副屏。通用包由 macOS 原生选择架构。实机启动、系统授权、音频、原生组件加载与会议软件共享仍要分别在 Intel 与 Apple Silicon Mac 上确认。

This private preview is built from the Gloss 2.0 branch (package version `2.0.0 R8`), including three-layer problem solving, instant screen capture, layered floating HUD and the LAN phone companion. Both CPUs use the same source and macOS selects the native slice of the universal app. Verify launch, permissions, capture, native libraries and screen sharing on each kind of Mac.

## 发给测试者 / For testers

**只发 `SEND/Gloss-Preview-2.0.0-r8-universal.zip`。** 文件过大时，从 `Alternatives` 里选一个。Intel 用 `x64`，M 系列用 `arm64`。保留原始 ZIP，避免经其他系统解压重压丢失链接和可执行权限。不要同时打开多个副本。

**Send just `SEND/Gloss-Preview-2.0.0-r8-universal.zip`.** For a smaller transfer choose one alternative, `x64` for Intel or `arm64` for Apple Silicon. Keep the original ZIP intact to preserve links and permissions. Run only one copy at a time.

1. 在访达双击解压。用 Safari 打开同目录的 **1-Start-Here.html**，右上角可切换中文或 English。把 **Gloss Preview.app** 拖到「应用程序」，从那里打开。保留已有副本，勿直接覆盖。无需终端、Node.js、密钥或开发者账号。
   Unzip in Finder. Open **1-Start-Here.html** in Safari and select 中文 or English. Drag **Gloss Preview.app** to Applications and open it there. Preserve any previous copy separately. The quick check needs no Terminal, Node.js, keys or developer account.
2. 首屏显示实际运行架构、系统版本和语音、图像组件状态。若显示 Rosetta，请用通用包原生打开。应用最低 macOS 13。系统更旧而无法启动时，去苹果菜单 →「关于本机」查看版本，记录后停止。14.2 以下建议先测麦克风和界面，电脑声音可跳过。
   Check the reported CPU, OS, speech and graphics components. If Rosetta appears, reopen the universal app natively. The minimum OS is macOS 13. For older versions, record the version from Apple menu → About This Mac and stop. Below 14.2, prioritise the mic and interface. Computer audio is optional.
3. 点「测试麦克风」读 B，再点「测试电脑声音」选清单所在窗口，在 Safari 播放 A。各路最多检测 10 秒，收到声音后提前停止。没有本机英语音色时可用测试音。结果只说明有无信号。不要使用真实会议或个人资料。
   Select Test microphone and read B. Select Test computer audio, choose the guide window and play A in Safari. Each check stops on signal or after 10 seconds of listening. If no English voice is installed, play the tones. This checks levels only. Keep real meetings and personal data out of the test.
4. 点「复制自检结果」，粘贴到清单第三步。逐项选择通过、异常或跳过。点「复制反馈」后自行发回，刷新或关闭前完成复制。首次进入 Gloss 后下次打开直接进入主界面；随时可在菜单栏「Gloss → 检查这台 Mac…」或「设置 → 使用帮助」重新打开自检。
   Copy check results and paste into step 3. Mark each manual item as passed, an issue or skipped. Copy the report before closing or refreshing and send it yourself. Subsequent launches open Gloss directly; reopen the check anytime from Gloss → Check this Mac… or Settings → Help.

自检不录制、不上传，不需要下载模型。复制的结果仅含版本、架构、组件和收音状态。清单不自动访问剪贴板、不自动发送反馈。出现 `MAC-STARTUP`、`MAC-SERVER` 或 `MAC-WINDOW` 时，记录错误码、系统和芯片即可。进入正式会议界面后，服务和存储遵循所选设置。

The check records and uploads nothing and requires no model download. Its copyable result contains versions, CPU and status only. The guide never reads the clipboard or sends feedback automatically. On `MAC-STARTUP`, `MAC-SERVER` or `MAC-WINDOW`, record only the code, OS and CPU. After entering Gloss, meeting data follows the chosen settings.

### macOS 安全提示 / Security prompts

本包为临时签名，未经 Apple 公证。只有在确认发送者和文件可信、且系统只是提示无法验证开发者或应用时，先尝试打开，再到「系统设置 → 隐私与安全性」找到 Gloss Preview，点「仍要打开」，仅批准这一项。若提示损坏、恶意软件、可能损害电脑，或设备由单位管理、没有此选项，停止并反馈脱敏提示。保持系统防护开启。参见 [Apple 官方说明](https://support.apple.com/zh-cn/102445)。

This ad-hoc build has no Apple notarization. Only for a trusted, verified copy with an unidentified-developer or verification warning, attempt to open it and use System Settings → Privacy & Security → Open Anyway for Gloss Preview alone. Stop for damage, malware, harm warnings, a managed-device restriction or a missing option. Send a redacted prompt. Keep system protection enabled. See [Apple’s instructions](https://support.apple.com/en-us/102445).

录屏与系统音频是分开的授权。收到录屏许可不代表已采到声音。若拒绝后修改权限，请按系统提示彻底退出再开。应用不会承诺悬浮窗在共享时不可见。参考 [Electron 系统音频说明](https://www.electronjs.org/docs/latest/api/desktop-capturer)和[共享可见性限制](https://www.electronjs.org/docs/latest/api/browser-window#winsetcontentprotectionenable-macos-windows)。

Screen and system audio permissions are separate. A screen grant does not establish that audio samples arrived. Quit and reopen after changing denied permissions if prompted. Assume the overlay can appear in shares. See [Electron audio capture](https://www.electronjs.org/docs/latest/api/desktop-capturer) and [screen sharing limitations](https://www.electronjs.org/docs/latest/api/browser-window#winsetcontentprotectionenable-macos-windows).

## 约 15 分钟首测 / 15-minute first pass

首次构建和模型准备时间另计。打开「设置 → 高级 → 识别与翻译」，「听写方式」选「本机 Whisper」，语音管线选 v2。先在「隐私 → 本机语音模型」选择「下载并加载」，就绪后开启隐私模式，关闭翻译。隐私模式下缺少的模型应保持未就绪。不要为了测试而输入真实会议内容或个人凭据。

Allow extra time for building and model setup. Under Settings → Advanced → Recognition & translation, choose On-device Whisper and v2. Select Download and load under Privacy → Local speech model before enabling privacy mode. Turn off translation. Keep actual meetings and personal credentials out of this check.

完整会议测试时，点「开始聆听」后等「暂停」旁边的转圈变成实心方块，再播放 A 或朗读 B。模型准备时说话可能漏掉开头。暂停后等「收尾中」消失，核对最后一句字幕再关闭应用。首次打开的两项声音自检无需准备模型。

For the full meeting test, select Start listening. Wait for the spinner beside Pause to turn into a solid square before playing A or reading B. Speech during model setup can be cut off. After pausing, wait for Finishing to disappear and check the last caption before closing Gloss. The two quick sound checks need no model setup.

| 时间 / Time | 操作和通过条件 | Action and expected result |
|---|---|---|
| 0–3 min | 单独开麦，再选电脑声音和读屏。试一次取消，再试一次拒绝。按提示从系统设置 → 隐私与安全性授权，必要时退出重开。取消不会误报拒绝，缺少唯一音轨不能进入聆听。 | Start with the mic, then request computer audio and screen reading. Cancel once, then deny access. Recover through System Settings → Privacy & Security and relaunch if prompted. Cancellation and denial should differ. No listening should start with the only track unavailable. |
| 3–7 min | 选双路。先播放一句 A，暂停后自己读一句 B，再同时发声。对照两路电平和文字。安静时不应误报拒绝。让一路中断并补选，另一路应持续，重连后没有重复转写。 | Select both inputs. Play phrase A, pause, say B, then overlap. Check both meters and the transcript. Quiet should stay distinct from denial. Disconnect and restore one input while the other continues. Check for duplicate text and echo. |
| 7–10 min | 全屏并切换桌面。用 ⌘⌥⇧G 开关悬浮窗、⌘⌥⇧A 抓屏解题、⌘⌥⇧D 切换思路/代码/字幕、⌘⌥⇧T 切换穿透、⌘⌥⇧B 隐藏和恢复。恢复键被占用时穿透应不可用。可用 Gloss 菜单「恢复悬浮窗鼠标操作」，点 Dock 图标恢复窗口。 | Switch Spaces in a full-screen meeting. Try ⌘⌥⇧G for the overlay, ⌘⌥⇧A to solve from screen, ⌘⌥⇧D to cycle layers, ⌘⌥⇧T for click-through and ⌘⌥⇧B for hide and restore. A conflicting recovery shortcut must disable click-through. Try Restore floating window interaction and the Dock to show hidden windows. |
| 10–13 min | 在会议软件里分别共享单窗和整屏。从另一台设备观察主窗和悬浮窗，再隐藏 Gloss 比对。隐藏窗口时收音仍继续。 | Share one window and then the whole display from the meeting app. Check both Gloss windows on the second device before and after hiding Gloss. Hiding keeps capture running. |
| 13–15 min | 暂停、结束、退出再重开。检查系统采集指示、测试会议和保存选项。没有主动开启原音保存时，应无原音文件。 | Pause, end, quit and reopen. Check capture indicators, the saved meeting and audio preferences. No original audio should be saved without opting in. |

**共享时请假定两个窗口都可见。** 选择单个窗口采集时，电脑声音也可能包含其他应用。电平来自现有音频流的瞬时峰值，诊断本身不保存或发送样本。会议转写和保存仍按设置执行。可参阅 [Electron 的系统音频说明](https://www.electronjs.org/docs/latest/api/desktop-capturer)和[共享保护限制](https://www.electronjs.org/docs/latest/api/browser-window#winsetcontentprotectionenable-macos-windows)。

**Assume both windows may be visible to others.** Computer audio can include other apps even with a single selected window. The meters use short-lived peaks from existing audio. They neither store nor transmit samples. Meeting transcription and storage follow your settings.

## 第二轮 / Second pass

优先复核 1.2.5 字幕。用足量的测试句让字幕超过一屏，向上回看时不应被抢回底部。回到最新字幕、切换窗口再返回，确认继续跟随。暂停后检查末句、重开后检查顺序和重复。此项不等同于长会、远场或云端识别质量验收。

Check 1.2.5 captions first. Fill more than one screen, scroll up and confirm the reading position stays put. Return to the latest captions, switch apps and return. Confirm follow resumes. Check the last sentence on pause, then reopen and check ordering and duplicates. This does not validate long meetings, far-field audio or cloud speech quality.

1. 选择“只在本机”，用无敏感内容的中英文测试页验证 PaddleOCR。用已准备的本机音色朗读一句话。模型准备好后开启隐私模式，断网再试。 / Choose On device only and test PaddleOCR on a bilingual sample. Play a sentence using an installed on-device voice. Repeat offline with privacy mode on and the models cached.
2. 在 v2 中开启“区分对方的不同说话人”，让电脑播放两种声音轮流讲话，检查标签和重开后的记录。另测耳机切换、长静音和睡眠唤醒。 / Enable Tell their voices apart in v2. Alternate two sample voices on computer audio and check labels before and after reopening. Try a headset switch, extended silence and sleep/wake.
3. 仅在愿意保存测试素材时开启原音保存。用秒表计时 60 秒，中途不暂停，在开头和结尾各读一次 B。检查回放时长接近 60 秒、首尾都听得见、语速正常，再验证删除与资料库清理。若启动失败、录音变短、静默丢音、权限异常或资料丢失，先停止扩大测试。
   If you choose to save a synthetic recording, time one uninterrupted minute with a stopwatch. Read B at the start and end. Check that the replay lasts about 60 seconds, contains both sentences and plays at natural speed. Verify deletion and cleanup. Stop expanding the test on launch failures, shortened recordings, silent audio loss, consent errors or lost data.

反馈只需一行，区分模型未准备、原生库加载失败和推理失败。 / Send one line and distinguish missing models, native load errors and inference failures.

`芯片 / macOS / Gloss / 会议软件及版本 / A、B 电平 / 单窗、整屏是否可见 / 首个失败动作和脱敏提示`

`Chip / macOS / Gloss / meeting app and version / A and B levels / window and display visibility / first failed step and redacted message`

## 仅开发者使用 / Developer builds only

### 在真实 Mac 上从源码构建 / Native fallback on a Mac

使用源码快照或相同分支的干净目录，确认来源。需 Apple 命令行工具、原生 Node.js 22.12 及以上和 npm。此途径仅供开发者重建可信源码。系统提示损坏时先停下排查原包。不要修改或强行运行被拦截的副本。

Use a fresh trusted source snapshot or checkout. Install Apple Command Line Tools, native Node.js 22.12 or newer and npm. If macOS reports damage, investigate the original archive. Do not modify or force-open a blocked copy.

```sh
node -p "process.platform + ' ' + process.arch + ' ' + process.version"
npm ci --include=optional
npm run app:dist:mac
```

Intel 应显示 `darwin x64`，M 系列应显示 `darwin arm64`。首次构建需下载依赖、Electron 和约 41 MB 的英语 Vosk 模型。仅构建当前芯片的 DMG，生成到 `release/mac-preview`。脚本会做临时签名、`codesign --verify --deep --strict`、资源检查和隔离启动。成功后再装入「应用程序」，从访达打开。仓库内的 [mac-checklist.html](../mac-checklist.html) 与 ZIP 中的引导相同。

Expect `darwin x64` on Intel and `darwin arm64` on Apple Silicon. The first build downloads dependencies, Electron and the 41 MB English Vosk model. A native DMG for this CPU is built under `release/mac-preview`. The process signs ad hoc, runs `codesign --verify --deep --strict`, verifies resources and launches with an isolated profile. On success install and open in Finder. The source [mac-checklist.html](../mac-checklist.html) matches the ZIP guide.

在真机上可以从已安装依赖的源码目录复查安装后的应用。先退出所有副本。该命令使用独立临时资料目录，不请求媒体权限。
From a source folder with dependencies installed, quit all copies and check the installed app. This check uses a temporary profile and requests no media permissions.

```sh
npm run app:check:mac -- "/Applications/Gloss Preview.app"
```

### 从 Windows 准备三个 ZIP / Prepare all three ZIPs on Windows

在独立工作区使用 Windows x64、Node.js 22.12+、npm、Python 3.11+ 和 WSL 2 的 x86_64 Linux（默认 Ubuntu-24.04，含 Python 3.11+）。需项目依赖。首次准备会校验公开下载的 Electron、Vosk、apple-codesign 及 npm 锁文件。后续构建默认离线。
Use an isolated Windows x64 checkout, Node.js 22.12+, npm, Python 3.11+ and x86_64 Linux in WSL 2 (default Ubuntu-24.04 with Python 3.11+). The first preparation verifies public Electron, Vosk, apple-codesign and locked npm inputs. Subsequent runs use the offline cache.

```powershell
npm.cmd ci --include=optional
npm.cmd run app:preview:mac -- --prepare
npm.cmd run app:preview:mac
```

每次使用新的构建目录。可加 `-- --id R8` 指定未使用的目录名。构建脚本依次生成两套原生依赖、三个隔离 ASAR 和三个 ZIP。它只对本机副本做临时签名，不使用 Apple 账号或时间戳服务。可在 `release/mac-preview/<版本>-<构建目录>/` 查看 `SEND/`、`Alternatives/`、`verification.json` 和 `SHA256SUMS.txt`。

Each run creates a fresh folder. Supply an unused name with `-- --id R8` if desired. The builder makes two native dependency sets, three ASARs and three ZIPs. Signing uses local copies without an Apple account or a timestamp service. The handoff under `release/mac-preview/<version>-<build>/` contains `SEND/`, `Alternatives/`, `verification.json` and `SHA256SUMS.txt`.

Windows Electron 用隔离目录测试内置服务、桌面接口、模拟 Mac 首屏与页面、Silero 推理和 Vosk Worker。离线检查还会核对 Mach-O 架构、签名页、嵌套资源、权限说明、ASAR 文件、模型哈希、框架链接和执行权限。真实系统接受度、硬件行为和模型质量另行验收，公开分发前需要单独处理 Developer ID 与公证。

Windows Electron checks the packaged server, desktop bridge, simulated preflight, UI, Silero inference and Vosk worker using isolated profiles. Offline checks cover Mach-O slices, code pages, nested resource seals, permission descriptions, ASAR contents, model hashes, links and modes. OS acceptance, hardware behaviour and model quality still require real devices. Developer ID signing and notarization are separate public-distribution work.

### 可选的双路录音长测 / Optional recording test for both pipelines

开发者在生成 ZIP 后运行。需本机安装 Playwright Chromium 和含 libflite 的 FFmpeg。把 `R8` 换成本次构建目录名。两轮各 5 分钟，期间避免并行打包或跑其他重任务。测试者无需安装任何工具。

After producing the ZIPs, developers can run the following command with Playwright Chromium and FFmpeg with libflite installed. Replace `R8` with the build directory name. Allow five minutes per pipeline and avoid concurrent builds or heavy workloads. Testers need none of these tools.

```powershell
node --experimental-sqlite tests/e2e/macos-recording.soak.mjs R8
```

脚本先比对源码指纹、通用包的 ASAR 和英语模型，再从 ASAR 加载界面。两路带时间戳的合成句子走真实采集、分句和录音流程。语音服务由本机模拟，全程不需麦克风和 API Key。每 5 秒核对采样量，最后解码录音并核对时长、声音、静音切换与设备释放。观察末尾的 `result` 与退出码。任一轮失败时保留该轮记录，检查系统负载、输入时钟与混音时钟，不能只看平均值。这项测试不验证 Mac 系统权限和实际硬件。

The test checks the source fingerprint, universal ASAR and English model, then serves the packaged UI. Two timestamped synthetic voices exercise real capture, segmentation and recording. A loopback service replaces the online provider. No microphone or API key is needed. It checks samples every five seconds, decodes the final mix and checks duration, signal, quiet transitions and track release. Inspect both `result` lines and the exit code. Keep any failing run and compare system load and clocks alongside the averages. macOS permissions and physical devices still need a separate check.

### 可选的离线转写复测 / Optional offline transcription test

仅供 Windows 开发机使用。测试者在 Mac 上打开引导和应用即可。运行前准备 Playwright Chromium、FFmpeg 和系统英语音色 Microsoft Zira Desktop。将 [Whisper Base 固定版本](https://huggingface.co/onnx-community/whisper-base/tree/27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c) 中[测试脚本](../tests/e2e/macos-whisper.fixture.mjs)列出的 7 个文件按原相对路径放在 `output/mac-dual/whisper-base-27a07b4/`。两份 q8 文件保留在 `onnx/` 子目录。本次工作区已经准备好。脚本只从硬盘读取并核对 SHA-256，缺少文件或内容不匹配即停止。

For Windows development only. Mac testers can skip this section. Install Playwright Chromium, FFmpeg and the Microsoft Zira Desktop voice. Place the seven [pinned Whisper Base](https://huggingface.co/onnx-community/whisper-base/tree/27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c) files listed in the [fixture](../tests/e2e/macos-whisper.fixture.mjs) under `output/mac-dual/whisper-base-27a07b4/`. Keep both q8 models in `onnx/`. The current workspace has the verified files. This command checks their hashes and stops on a missing or unexpected input.

```powershell
node --experimental-sqlite tests/e2e/macos-recording.soak.mjs R8 --whisper
```

两条管线各运行 120 秒，另计加载时间。程序用临时配置从回环地址准备模型，在界面开启隐私模式，关闭模型来源再重载。开始聆听后，两路每 5 秒交替输入示例句。每轮 `Offline transcripts` 的 `final`、`disk`、`session` 均应为 24，`micB` 和 `systemA` 各为 12，且 `reloaded` 为 true。暂停瞬间的 `atPause` 可以小于 24。还需核对退出码为 0。该测试走 CPU 和 WASM，真实 Mac 的 GPU、系统授权和音频硬件需单独验证。

Allow 120 seconds per pipeline plus setup time. The test uses a temporary profile, loads the model from a loopback server, turns on privacy mode in Settings, shuts down the model server, then reloads. A and B alternate every five seconds once listening starts. Check both `Offline transcripts` lines. Expect 24 for each of `final`, `disk` and `session`, 12 each for `micB` and `systemA`, and `reloaded` set to true. The immediate `atPause` count may be lower. Check for exit code 0. This exercises WASM on CPU. Mac GPU, permissions and hardware still need device tests.
