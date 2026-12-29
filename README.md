<div align="center">
  <picture> <source media="(prefers-color-scheme: dark)" srcset="docs/brand/gloss-mark-dark.svg"> <img src="docs/brand/gloss-mark-light.svg" alt="Gloss owl" width="108"> </picture>
  <h1>Gloss</h1>
  <p><strong>A local-first bilingual copilot for meetings, lectures, talks and interviews</strong></p>
  <p>Follow the conversation, read the shared screen and find the words to reply.</p>
  <p>
    <a href="https://app.meetgloss.com"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/cta-app-dark-en.svg"><img src="docs/images/cta-app-light-en.svg" alt="Open the Web App (PWA)" height="36"></picture></a>
    <a href="https://meetgloss.com/#trial"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/cta-trial-dark-en.svg"><img src="docs/images/cta-trial-light-en.svg" alt="Apply for a free 7-day trial" height="36"></picture></a>
    <a href="https://meetgloss.com"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/cta-site-dark-en.svg"><img src="docs/images/cta-site-light-en.svg" alt="Website and demo" height="36"></picture></a>
    <a href="README.zh-CN.md"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/cta-lang-dark-en.svg"><img src="docs/images/cta-lang-light-en.svg" alt="阅读简体中文版" height="36"></picture></a>
  </p>
  <p>
    <a href="https://github.com/KaiyuanGONG/Gloss/actions/workflows/ci.yml"><img src="https://github.com/KaiyuanGONG/Gloss/actions/workflows/ci.yml/badge.svg" alt="CI build and test workflow"></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MITNC--1.0-15803d" alt="MITNC-1.0"></a>
    <a href="package.json"><img src="https://img.shields.io/badge/Node.js-%E2%89%A5%2022.12-3c873a" alt="Node.js 22.12 or newer"></a>
    <a href="#editions"><img src="https://img.shields.io/badge/platform-Windows%20%26%20Web%20PWA-555" alt="Windows Desktop App and Web App (PWA)"></a>
  </p>
</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/demo-dark-en.svg">
  <img src="docs/images/demo-light-en.svg" alt="A live demo of glosses on hard words, headphone interpretation, sound-alike correction to Kubernetes, talk cues checked off as you speak, and a suggested reply based on your documents." width="100%">
</picture>

**Heard in the meeting** · “Le vrai goulot d’étranglement reste le déploiement en production.”<br>
**Live translation** · “The real bottleneck is still the production rollout.” *Goulot d’étranglement* means “bottleneck.”<br>
**Suggested reply** · “Which rollout step is slowing us down?”

## Choose your setup in 30 seconds

1. **Try it free.** [Apply for a trial](https://meetgloss.com/#trial) with a ready-to-use model allowance. One invitation covers the Web App (PWA) and Windows Desktop App for **7 days from first activation**. Previewing the app and downloading the installer leave all seven days intact.
2. **Bring your own API Key.** [Open the Web App (PWA)](https://app.meetgloss.com) or download the [Windows installer (.exe)](https://github.com/KaiyuanGONG/Gloss/releases/download/v2.0.0/Gloss.Setup.2.0.0.exe) or [portable build (.exe)](https://github.com/KaiyuanGONG/Gloss/releases/download/v2.0.0/Gloss-2.0.0-portable.exe) (also linked on the [invitation page](https://try.meetgloss.com)). Add your key under **Settings → AI services**.
3. **Run it on your computer.** [Start from source](#quick-start) or set up [free offline use with Whisper and a local model](docs/guide.md#privacy-mode).

## What’s new in 2.0.0

Ask about a shared screen, then switch between the approach, code and captions in the floating window. On Windows, customize the global shortcuts or pair a phone on your local network as a second screen. Pairing requires approval on the computer.

Direct invitations now use GPT-6.2 Sol for deep answers and meeting minutes on the hosted gateway. If you have your own OpenAI API Key, choose the deep model in **Settings → AI services**. Existing personal model choices stay in place when you upgrade.

## Why Gloss

Mix 11 languages in one meeting, hear live interpretation through headphones and get replies grounded in your own documents. No bot joins the call.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/compare-dark-en.svg">
  <img src="docs/images/compare-light-en.svg" alt="Gloss features and meeting tools compared, including live glosses on hard words, sound-alike and pinyin correction, headphone interpretation, on-device OCR, personal-document answers and screen-share exclusion on Windows." width="100%">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/meeting-dark-en.webp">
  <img src="docs/images/meeting-light-en.webp" alt="Gloss meeting workspace with live captions and glosses on the left, the current slide and its key points in the middle, and a suggested reply on the right." width="100%">
</picture>

### Share slides with your cues on your own display

Only the **Windows Desktop App** keeps the main window and floating window out of full-screen capture on Windows 10 version 2004 or later. During a full-screen slide show, others see only your slides.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/screen-share-dark-en.svg">
  <img src="docs/images/screen-share-light-en.svg" alt="Full-screen slide sharing on Windows. The audience sees the slide, while the presenter also sees a floating window with captions, checked cues and a suggested reply." width="100%">
</picture>

### Use Gloss on your phone or computer

Photograph a whiteboard, follow captions and open the answers drawer on your phone. On a wide screen, captions, shared material and answers sit side by side.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/devices-dark-en.webp">
  <img src="docs/images/devices-light-en.webp" alt="Gloss on a desktop with three panels, next to the mobile Web App (PWA) with the camera control, live captions and the answers drawer." width="100%">
</picture>

## Session modes

Pick a mode under **New meeting** for cues, questions and notes shaped around the session.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/modes-dark-en.svg">
  <img src="docs/images/modes-light-en.svg" alt="Five modes: General for decisions and action items, Interview for CV-based replies, Business for document-backed terms, Presentation for cues that tick off as you speak, and Lecture for structured study notes." width="100%">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/scenes-dark-en.webp">
  <img src="docs/images/scenes-light-en.webp" alt="The New meeting screen with the five session modes: General, Interview, Business, Presentation and Lecture." width="100%">
</picture>

<details>
<summary>See presentation cues and lecture replay up close</summary>

**Presentation.** Cues follow the slide and tick off as you cover them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/presentation-dark-en.webp">
  <img src="docs/images/presentation-light-en.webp" alt="Presentation cue card with checked speaking points for the current slide." width="100%">
</picture>

**Lecture.** Generate structured notes after class and revisit the matching slide by selecting a line in replay when you kept the screenshots.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/lecture-notes-dark-en.webp">
  <img src="docs/images/lecture-notes-light-en.webp" alt="Lecture notes with key concepts, exam focus, assignments and points to review." width="100%">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/lecture-replay-dark-en.webp">
  <img src="docs/images/lecture-replay-light-en.webp" alt="A saved lecture in replay with the displayed slide linked to the active transcript line." width="100%">
</picture>

</details>

## Editions

- **Web App (PWA)** · [Open on a phone or computer](https://app.meetgloss.com). Meetings stay in the current browser.
- **Windows Desktop App** · Recommended on Windows. System audio from any app and screen-share exclusion. Download from [GitHub Releases](https://github.com/KaiyuanGONG/Gloss/releases/latest) or the [invitation page](https://try.meetgloss.com).
- **Source-Available Local Build** · MITNC-1.0. [Run from source](#quick-start) and save meetings as Markdown.
- **macOS Desktop App (Planned)** · Use the Web App (PWA) or Open-Source Local Build on a Mac today.

<details>
<summary>Platform compatibility and Windows installation</summary>

| Capability | Web App (PWA) | Windows Desktop App | Open-Source Local Build |
| --- | --- | --- | --- |
| Transcription, translation, answers, minutes | All five modes | All five modes | All five modes |
| Audio and shared screen | Microphone, photos on mobile, shared tab on supported desktop browsers | Microphone, computer audio from any app, and shared screen capture | Microphone and shared tab; system audio depends on the browser and OS |
| OCR | On-device OCR for supported browser workflows | Native Windows OCR | Native Windows OCR or PaddleOCR on macOS and Linux |
| Meeting library | Current browser; replay and Markdown export | Local folder with Markdown | Local folder with Markdown |
| Fully offline with local models | Use the Windows Desktop App or Open-Source Local Build | Whisper, Ollama or LM Studio | Whisper, Ollama or LM Studio |
| Floating window | Supported Chrome / Edge desktop browsers | Always on top; excluded from screen share on Windows 10 2004 or later | Supported Chrome / Edge desktop browsers |
| Global shortcuts | — | Available | — |

Chrome and Edge 116+ support the browser floating window on desktop. A browser Picture-in-Picture window may appear in a full-screen share. For the Windows trial, use your invitation link to download the installer and paste the same link into setup. Early installers may trigger SmartScreen because they are unsigned. [Windows installation guide](docs/guide.md#windows-desktop-app)

</details>

## Quick start

Run the Open-Source Local Build from source on Windows, macOS or Linux (GitHub Releases currently provide Windows installers only; macOS and Linux users do not need to download a Release).

**1. Install Node.js**

Install [Node.js](https://nodejs.org/) 22.12 or newer (check with `node -v`).

**2. Get the source code**

```bash
git clone https://github.com/KaiyuanGONG/Gloss.git
cd Gloss
```

Without Git, choose **Code → Download ZIP** on GitHub, unzip it, and open a terminal in that folder.

**3. Start the local server**

**macOS / Linux · Terminal**

```bash
bash scripts/start.sh
```

**Windows · PowerShell**

```powershell
.\Start-Gloss.cmd
```

The launcher installs dependencies, builds Gloss and opens the address it prints. The default is `http://127.0.0.1:3210`. If Windows has reserved that port or another app is using it, Gloss tries `23210`, `33210` and `43210` in order. A custom `PORT` stays fixed. Use desktop Chrome or Edge 116+.

On first launch, follow setup to add an API Key or paste an invitation link. For offline use, configure Whisper and Ollama or LM Studio under **Settings → Privacy**.

Stop the server with `bash scripts/stop.sh` on macOS / Linux or `.\Stop-Gloss.cmd` on Windows.

**Develop and test** from the project directory.

```bash
npm ci
npm run dev
npm run typecheck
npm test
```

## Where your data goes

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/data-flow-dark-en.svg">
  <img src="docs/images/data-flow-light-en.svg" alt="Meeting audio, shared screens and documents go through local preprocessing. Three paths lead to offline models, your own model provider, or the trial gateway." width="100%">
</picture>

- **Fully offline privacy mode.** After model downloads, Whisper and Ollama or LM Studio keep meeting content on your computer or local network.
- **Direct API Key connection.** Your device sends each model request directly to your provider.
- **7-day trial gateway.** Forwards requests and counts usage without retaining meeting audio, text or screenshots. Administrators can look up service issues by invitation. Details are kept for up to 7 days and daily totals for up to 30 days.

Open **Settings → Where data goes** to see your active setup.

<details>
<summary>Where each job runs</summary>

| Job | When using a cloud service | Privacy mode |
| --- | --- | --- |
| Speech recognition | Your speech service, or browser recognition for eligible microphone sessions | Whisper in the browser |
| Translation and glosses | Translation model; the browser translator can go first | Local model |
| Answers | Question, recent transcript, screen text and relevant document excerpts go to the answer model | Local model |
| Deep answers and minutes | Deep model; minutes can send the full transcript | Local model |
| Screen reading | On-device OCR first; the chosen screen mode may send text or a screenshot | On-device OCR or a local vision model |
| AI transcription of scans | Only selected pages, after the recipient and estimated cost are shown | Off |
| Document search | Excerpts for an embedding service you configured, or local keyword search | Local embedding model or keyword search |
| Web search | A short query for a typed question when **Web** is on | Off |
| Read-aloud | System or browser voice | Local voice |

Speech segmentation, speaker separation, sound-alike correction, name alerts, upload OCR, keyword search and the meeting library run on your computer. The Web App (PWA) saves transcripts, screen summaries, minutes and any retained screenshots and recordings in its browser database. A meeting recording is optional: it stays on your device and is kept only when you tick it at the end. The Windows Desktop App and Open-Source Local Build store meetings, documents, settings and API Keys on your computer without encryption. Their local server listens on `127.0.0.1` by default. Chrome or Edge can send microphone audio to its own provider when you use browser speech recognition.

</details>

<details>
<summary>Model combinations and environment variables</summary>

Add providers under **Settings → AI services**. Configure speech, translation, answers and screen reading separately, or start with one service. See the [model and latency guide](docs/model-guide.zh-CN.md) for measured combinations and exact model IDs.

| Setup | Examples |
| --- | --- |
| One API Key | OpenRouter can configure speech, translation, answers, vision and minutes together. |
| Provider APIs | Use OpenAI for speech, Gemini for translation or vision and Anthropic for minutes, or choose your own combination. |
| Mainland China | OpenRouter and presets for SiliconFlow, DeepSeek, Alibaba Cloud Model Studio and Volcano Ark. |
| Fully offline | Whisper for speech and Ollama or LM Studio for other jobs; `qwen3:8b` is one text-model option. |

Copy [`.env.example`](.env.example) to `.env` to configure the local server. API Keys entered in the app take precedence.

| Variable | Purpose |
| --- | --- |
| `OPENROUTER_API_KEY`, `OPENROUTER_BASE_URL` | OpenRouter service key and optional proxy endpoint |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` | Keys for the corresponding provider presets |
| `GLOSS_SEARCH_API_KEY` | Key for the web search service selected in Settings |
| `PORT` | Local server port, default `3210` |
| `GLOSS_DATA_DIR` | Data directory, default `./data` for the local server |
| `GLOSS_LIBRARY_DIR` | Meeting library directory, default `Gloss` under Documents |

**Offline setup.** Install [Ollama](https://ollama.com/) or LM Studio, download a local model, then select it under **Settings → Privacy** and download a Whisper model before enabling privacy mode. See the [privacy mode guide](docs/guide.md#privacy-mode).

**Invitations.** Paste the invitation link during setup or use **Settings → AI services → Add service → Use invitation code**. [Gateway operator instructions](docs/invite-gateway.zh-CN.md) (Chinese)

</details>

## Documentation

[User guide](docs/guide.md) · [Model and latency guide](docs/model-guide.zh-CN.md) (Chinese) · [Brand copy guide](docs/brand/copy.md)

[Contributing](CONTRIBUTING.md) · [Security policy](SECURITY.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)

Demos & updates: [Website](https://meetgloss.com) · [Douyin](https://www.douyin.com/user/MS4wLjABAAAAo4JNqAdKNNSjxgBtYmWVCJbsM8U4nCCoYPKKU6zARZo) · [Xiaohongshu](https://xhslink.cn/o/1QCBXowFFHf)

## Recording consent

**Tell participants before using Gloss to transcribe or analyze a meeting, and obtain consent as required by applicable rules.** Audio, transcripts, screen content and document excerpts needed for cloud requests go to the corresponding providers under their terms.

## License

[MITNC-1.0](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md) for bundled dependencies and their licenses.

Versions previously released under MIT remain available under their original terms.
