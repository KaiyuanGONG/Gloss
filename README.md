<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/gloss-mark-dark.svg">
    <img src="docs/brand/gloss-mark-light.svg" alt="Gloss" width="132">
  </picture>
  <h1>Gloss</h1>
  <p><b>A local-first bilingual copilot for meetings, lectures, talks and interviews</b></p>
  <p>
    Follow a meeting in a second language and know what to say next. Get live captions, glosses on hard words,<br>
    summaries of the shared screen and replies grounded in your own documents. No bot joins the call.
  </p>
  <p>
    <a href="https://github.com/KaiyuanGONG/Gloss/actions/workflows/ci.yml"><img src="https://github.com/KaiyuanGONG/Gloss/actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0071e3" alt="MIT License"></a>
    <img src="https://img.shields.io/badge/node-%E2%89%A5%2022.12-3c873a?logo=nodedotjs&logoColor=white" alt="Node.js 22.12 or newer">
    <img src="https://img.shields.io/badge/platform-Windows%20Desktop%20App%20%C2%B7%20Web%20App%20(PWA)-555" alt="Windows Desktop App and Web App (PWA)">
    <a href="README.zh-CN.md"><img src="https://img.shields.io/badge/README-%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-ff9500" alt="简体中文"></a>
  </p>
  <p>
    <a href="#why-gloss">Why Gloss</a> ·
    <a href="#session-modes">Session modes</a> ·
    <a href="#editions">Editions</a> ·
    <a href="#quick-start">Quick start</a> ·
    <a href="#where-your-data-goes">Where your data goes</a> ·
    <a href="docs/guide.md">User guide</a>
  </p>
</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/demo-dark-en.svg">
  <img src="docs/images/demo-light-en.svg" alt="Gloss during a talk: hard words in the French captions get a short English gloss, the misheard “cuber netties” is recognized as Kubernetes, the slide cues are ticked off as the presenter says them, and the floating window shows two questions with a reply for each." width="100%">
</picture>

## Why Gloss

<table>
  <tr>
    <td width="50%" valign="top">
      <b>No bot joins the call</b><br>
      Gloss listens on your device through the microphone or a meeting tab. The Windows Desktop App can capture computer audio from any app.
    </td>
    <td width="50%" valign="top">
      <b>Mix 11 languages in one meeting</b><br>
      With Auto-detect, Gloss recognizes the language sentence by sentence, whether you're mixing Chinese and English or switching between English and French. It only glosses hard words in languages you follow and translates unfamiliar languages live, with optional headphone interpretation.
    </td>
  </tr>
  <tr>
    <td valign="top">
      <b>Terms found by how they sound</b><br>
      Gloss builds a glossary from your documents. When speech recognition writes “cuber netties”, it finds Kubernetes by sound (Chinese terms by pinyin), and speakers are told apart on your computer.
    </td>
    <td valign="top">
      <b>Screens read on your computer first</b><br>
      Shared slides go through local OCR; only pages that need it are sent as a screenshot. Scanned documents are read locally too, with AI transcription page by page when you ask for it.
    </td>
  </tr>
  <tr>
    <td valign="top">
      <b>Excluded from screen share</b><br>
      Only the Windows Desktop App keeps the main window and the floating window out of your screen share. Share your slides full screen while keeping captions, cues and question cards on your own display.
    </td>
    <td valign="top">
      <b>Fully offline when you need it</b><br>
      In the Windows Desktop App and Open-Source Local Build, privacy mode runs Whisper on your device and uses a local model through Ollama or LM Studio.
    </td>
  </tr>
</table>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/meeting-dark-en.webp">
  <img src="docs/images/meeting-light-en.webp" alt="A client meeting held in French: glossed captions with a misheard term underlined on the left, the shared slide and its key points in the middle, and suggested replies in French on the right.">
</picture>

Gloss also offers answers that cite your documents, optional web search for typed questions, running notes, a Markdown meeting library with replay and search across meetings, and a pre-meeting brief. The status bar shows where content goes and what the meeting has cost so far. Gloss runs on Node.js, React and Electron.

## Session modes

Pick one on **New meeting**. Each mode sets sensible defaults (automatic answers, the question box, quick questions, the shape of the notes), and every one of them can be changed before or during the session.

| Mode | You are | During the session | Afterwards |
|---|---|---|---|
| **General** | a participant | Alerts you when you are addressed, with a recap and a reply to say; ask for a reply or an explanation at any time | Minutes: summary, decisions, action items, follow-up email |
| **Interview** | the candidate | For every question, one sentence to say right away plus three keywords from your real experience; first person, nothing invented beyond your CV and documents | Interview debrief and a thank-you note |
| **Business** | your company's voice | Prices, dates and terms come from your documents only; otherwise a polite “we'll confirm after the call”. Headset interpretation for cross-language deals | Deal recap and a client follow-up email |
| **Presentation** | the presenter | Slide-by-slide cues from your deck and speaker notes, ticked off as you say them. Get a reminder about missed points or skipped slides, and short replies in Q&A. With the Windows Desktop App, the cues stay out of your screen share. | Presentation recap with promised follow-ups |
| **Lecture** | the student | Stays quiet when the lecturer asks the room and alerts you only when you are called on; the question box defaults to **Explain**, with quick questions for the slide, the last part, terms and formulas | Lecture notes: key concepts, exam focus, assignments and deadlines, points to review; an email to the lecturer only if you ask |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/scenes-dark-en.webp">
  <img src="docs/images/scenes-light-en.webp" alt="The New meeting page with the five session modes: General, Interview, Business, Presentation and Lecture.">
</picture>

<table>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/presentation-dark-en.webp">
        <img src="docs/images/presentation-light-en.webp" alt="Presentation mode: the cue card of the current slide with two points ticked as covered and a note about a key point left unsaid on the slide before.">
      </picture>
      <sub><b>Presentation.</b> The cues follow the slide on screen and tick themselves off as you speak.</sub>
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/lecture-notes-dark-en.webp">
        <img src="docs/images/lecture-notes-light-en.webp" alt="Lecture notes after class: key concepts, takeaways and exam focus, assignments with deadlines, and points to review.">
      </picture>
      <sub><b>Lecture.</b> Notes for revision, and a replay where each sentence brings back its slide.</sub>
    </td>
  </tr>
</table>

## Editions

| | Runs on | What you get | Availability |
|---|---|---|---|
| **Web App (PWA)** | Current phone and computer browsers | All five session modes and Live Gloss for hard words. Upload slides or a CV to extract terms, or add your script for speaking cues. Photograph a whiteboard on your phone, capture audio and read a shared tab on a supported desktop browser, and keep saved meetings in the browser library. | [app.meetgloss.com](https://app.meetgloss.com) with an invitation or your own API Key. [Request 7 days of access](https://meetgloss.com/#trial) |
| **Windows Desktop App** | Windows 10 / 11 (x64) | All five modes, computer audio from any desktop app, global shortcuts, native Windows OCR and offline operation with Ollama or LM Studio. Screen-share exclusion for the main window and floating window is exclusive to this edition. | Installer and portable `.exe` on [Releases](https://github.com/KaiyuanGONG/Gloss/releases/latest) |
| **Open-Source Local Build** | Windows, macOS and Linux with Node.js | Run the full app from source on a local Node server, with a Markdown meeting library and privacy mode. | This repository, MIT |
| **macOS Desktop App (Planned)** | macOS | System audio and a notarized `.dmg` | Planned |

<details>
<summary>What each platform can do</summary>

<br>

| | Windows Desktop App | Open-Source Local Build (Windows browser) | Open-Source Local Build (macOS / Linux browser) |
|---|:---:|:---:|:---:|
| Live transcription, translation, glosses | ✓ | ✓ | ✓ |
| Answers, notes, minutes, meeting library | ✓ | ✓ | ✓ |
| Microphone | ✓ | ✓ | ✓ |
| Computer audio | System audio from any app | Entire screen or browser tab | Browser tab. System audio depends on the browser and OS. |
| Screen reading | System OCR | System OCR | PaddleOCR (downloaded on first use) |
| Scanned PDF pages and pictures read locally | ✓ | ✓ | ✓ (PaddleOCR, about 31 MB downloaded once) |
| Privacy mode | ✓ | ✓ | ✓ (local OCR, optional local vision model) |
| Floating window | Always on top | Chrome / Edge 116+ | Chrome / Edge 116+ |
| Excluded from screen share | Main window and floating window on Windows 10 version 2004 or later | — | — |
| Global shortcuts | ✓ | — | — |

Desktop Chrome and Edge are the primary browsers for tab sharing. A browser's Picture-in-Picture window may appear in a full-screen share.

</details>

## Quick start

**Web App (PWA).** Open it on your phone or computer and connect your own API Key. If you have an invitation, follow its link and choose the **Web App (PWA)** to bring your invitation with you. The invitation includes a ready-to-use allowance for 7 days from first activation, with no API Key setup. [Open the Web App (PWA)](https://app.meetgloss.com) · [Request 7 days of access](https://meetgloss.com/#trial) · [Open the invitation page](https://try.meetgloss.com)

**Windows Desktop App.** Download the installer (`Gloss Setup <version>.exe`) or the portable `.exe` from [Releases](https://github.com/KaiyuanGONG/Gloss/releases/latest), or get the installer from your invitation page. The installers are not code-signed yet, so SmartScreen may ask once: **More info → Run anyway**.

**Open-Source Local Build.** You need [Node.js](https://nodejs.org) 22.12 or newer.

```bash
git clone https://github.com/KaiyuanGONG/Gloss.git
cd Gloss
```

```powershell
.\Start-Gloss.cmd        # Windows: installs, builds, starts and opens the browser
```

```bash
scripts/start.sh         # macOS / Linux
```

Gloss opens at `http://127.0.0.1:3210`. Stop it with `.\Stop-Gloss.cmd` or `scripts/stop.sh`.

**Development.**

```bash
npm ci
npm run dev          # http://127.0.0.1:3210 with hot reload
npm run typecheck && npm test
npm run test:e2e     # the main paths in a real browser, with a fake model provider
npm run app          # the desktop app from source
```

On first launch, choose your languages. Then redeem an invitation, connect your own AI service or point Gloss at a local model server. One OpenRouter API Key covers every job. **See the example first** opens a sample meeting without a network request. [Get an OpenRouter API Key](https://openrouter.ai/keys)

## Where your data goes

Meeting content only ever goes to one of three places, and the status bar always says which one is in use.

```mermaid
flowchart LR
  In["The meeting<br/>sound · shared screen · your documents"] --> G["Gloss on your computer<br/>speech splitting · speaker separation · sound-alike terms<br/>local OCR · keyword search · meeting library"]
  G -->|privacy mode| L["This computer<br/>Whisper in the browser<br/>Ollama / LM Studio"]
  G -->|usually| S["Your services<br/>OpenRouter, OpenAI, Gemini, DeepSeek…<br/>sent directly, no Gloss server"]
  G -->|invitation| T["Gloss trial gateway<br/>forwards and counts, stores no content"] --> P["The invitation's model services"]
```

- **This computer.** Your machine, or a model server you named on your local network. Privacy mode uses only this.
- **Your services.** The AI services you added. Requests go straight from your computer to them.
- **Gloss trial.** With an invitation, requests pass through the trial gateway, which forwards and counts them and keeps no audio, text or screenshots.

One exception is marked in red in the app: in the web app, a microphone-only meeting without a speech service uses the browser's own recognition, which Chrome sends to Google and Edge to Microsoft. Gloss has no telemetry and no account.

<details>
<summary>Where each job runs</summary>

<br>

| Job | Usually | Privacy mode |
|---|---|---|
| Speech to text | Your speech service | Whisper in the browser |
| Translation and glosses | Translation model (the browser's built-in translator can go first) | Local model |
| Answers | Answer model: your question, the recent transcript, screen text and document excerpts | Local model |
| Deep answers and minutes | Deep model (minutes send the whole transcript) | Local model |
| Screen reading | Checked locally first, then text or a screenshot according to the screen mode | On-device OCR or a local vision model |
| Document AI transcription | Only the scan pages you select, after you see the recipient and the estimated cost | Off |
| Document search | Excerpts for semantic search when an embedding model is set, otherwise keywords on your computer | Local embedding model or keywords |
| Web search | A short query, when **Web** is on for a typed question | Never |
| Reading aloud | System or browser voices | Voices on your computer only |

Speech splitting, speaker separation, sound-alike term correction, name alerts, text recognition on document upload, keyword search and the meeting library always run on your computer. **Settings → Where data goes** lists this for your own setup.

</details>

<details>
<summary>Configuration: AI services, models and <code>.env</code></summary>

<br>

Add services and their API Keys under **Settings → AI services**. Choose from OpenRouter, Anthropic, DeepSeek, SiliconFlow, Alibaba Cloud Model Studio, Volcano Ark, OpenAI, Gemini, Zhipu, Moonshot, Groq, any OpenAI-compatible endpoint, or local models through Ollama and LM Studio. Several can share one meeting, and each job (listening, translation, answers, screens) can use a different one. Mainland China services come as presets, and speech and OCR models can download from a mirror.

Common setups (model names change as providers update them; these were measured on 2026-12-01, with numbers in the [model and latency guide](docs/model-guide.zh-CN.md), in Chinese):

| Setup | Services to add | Who does what |
|---|---|---|
| One API Key | OpenRouter | Set up for you: speech `nvidia/parakeet-tdt-0.6b-v3` (`qwen/qwen3-asr-0.6b` for Chinese, Japanese, Korean and automatic language), translation `google/gemini-2.5-flash-lite`, answers `google/gemini-3.5-flash-lite`, screens `google/gemini-3.1-flash-lite`, deep answers and minutes `anthropic/claude-sonnet-5.5` |
| Official APIs | OpenAI + Google Gemini + Anthropic | Speech `gpt-transcribe`; translation, answers and screens `gemini-3.5-flash-lite`; deep answers and minutes `claude-sonnet-5-5` |
| Mainland China | OpenRouter, or the SiliconFlow, DeepSeek, Alibaba Cloud Model Studio or Volcano Ark presets | Through OpenRouter: `qwen/qwen3-asr-0.6b`, `qwen/qwen3.6-flash`, `qwen/qwen3.6-plus` |
| All on your computer | Ollama or LM Studio | Whisper in the browser for speech, the local model for the rest (for example `qwen3:8b`; `gemma3` to read charts) |

You can also put API Keys in `.env`. An API Key entered in the app takes precedence. [Environment variable examples](.env.example)

| Variable | Purpose |
|---|---|
| `OPENROUTER_API_KEY` | API Key for the `openrouter` service |
| `OPENROUTER_BASE_URL` | A proxy or relay in front of OpenRouter |
| `ANTHROPIC_API_KEY` | API Key for the `anthropic` service |
| `OPENAI_API_KEY`, `GEMINI_API_KEY` | API Keys for the OpenAI and Google Gemini presets |
| `GLOSS_SEARCH_API_KEY` | API Key for the web search service chosen in Settings |
| `PORT` | Port of the local server, default `3210` |
| `GLOSS_DATA_DIR` | Data folder, default `./data` |
| `GLOSS_LIBRARY_DIR` | Where saved meetings go, default `Gloss` in your Documents folder |

**Privacy mode.** In the Windows Desktop App or Open-Source Local Build, install [Ollama](https://ollama.com) or LM Studio, pull a model such as `ollama pull qwen3:8b`, then turn privacy mode on under **Settings → Privacy**, pick the model and load a Whisper model.

**Invitations.** One invitation covers the Web App (PWA) and Windows Desktop App for 7 days from first activation. Previewing the app and downloading the installer leave your 7 days intact. On Windows, paste the invitation link in step 2 of setup or under **Settings → AI services → Add service → Use invitation code**. When you're ready, you can switch to your own API Key or use local models offline for free in the Windows Desktop App or Open-Source Local Build. [Gateway operator instructions (Chinese)](docs/invite-gateway.zh-CN.md)

</details>

## Documentation

- [User guide](docs/guide.md): every feature and setting, the desktop app, documents and data, models, development
- [Brand copy guide](docs/brand/copy.md)
- [Model and latency guide](docs/model-guide.zh-CN.md) (Chinese): measured model combinations
- [Contributing](CONTRIBUTING.md) · [Security policy](SECURITY.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)

## Recording consent

Gloss transcribes and analyzes what is said and shown in a meeting. Recording or transcribing other people may require their consent, and the rules differ between countries, states and employers. **Tell the other participants before you use Gloss, and get their consent where the law or your organization requires it.** You are responsible for using Gloss lawfully.

When using cloud models, audio, transcripts, screen text or screenshots and excerpts of your documents go to the model providers handling those requests, under their terms. The Web App (PWA) uses browser storage for its meeting library. The Windows Desktop App and Open-Source Local Build keep meetings, documents, settings and API Keys unencrypted on your computer. Their local server listens only on `127.0.0.1` and refuses requests from other websites.

## License

[MIT](LICENSE). Third-party packages and their licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
