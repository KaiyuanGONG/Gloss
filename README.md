<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/gloss-mark-dark.svg">
    <img src="docs/brand/gloss-mark-light.svg" alt="Gloss" width="132">
  </picture>
  <h1>Gloss</h1>
  <p><b>A local-first bilingual meeting copilot</b></p>
  <p>
    Follow a meeting in a second language and know what to say next. Get live captions, glosses on hard words,<br>
    summaries of the shared screen and replies grounded in your own documents. Nothing joins the call.
  </p>
  <p>
    <a href="https://github.com/KaiyuanGONG/Gloss/actions/workflows/ci.yml"><img src="https://github.com/KaiyuanGONG/Gloss/actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0071e3" alt="MIT License"></a>
    <img src="https://img.shields.io/badge/node-%E2%89%A5%2022.12-3c873a?logo=nodedotjs&logoColor=white" alt="Node.js 22.12 or newer">
    <img src="https://img.shields.io/badge/platform-Windows%20desktop%20%C2%B7%20cross--platform%20web-555" alt="Windows desktop app and cross-platform web app">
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
      <b>Nothing joins the call</b><br>
      Gloss listens on your device through the microphone, a meeting tab, or all system audio in the Windows desktop app. The other side sees no bot and no extra participant.
    </td>
    <td width="50%" valign="top">
      <b>Live Gloss</b><br>
      In a language you mostly follow, sentences stay as spoken and only rare words, idioms and jargon get a short note above them. Languages you don't follow are translated, and read into your headphones if you like.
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
      <b>Hidden from screen sharing</b><br>
      In the Windows desktop app, the main window and the floating window stay hidden when you share your screen, so captions, cues and question cards remain open while you present.
    </td>
    <td valign="top">
      <b>Fully offline when you need it</b><br>
      In the Windows desktop app and local build, privacy mode runs Whisper on your device and uses a local model through Ollama or LM Studio.
    </td>
  </tr>
</table>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/meeting-dark-en.webp">
  <img src="docs/images/meeting-light-en.webp" alt="A client meeting held in French: glossed captions with a misheard term underlined on the left, the shared slide and its key points in the middle, and suggested replies in French on the right.">
</picture>

Also in the box: answers that cite your documents, optional web search for typed questions, running notes every few minutes, a Markdown meeting library with replay and search across meetings, a pre-meeting brief, 11 meeting languages, and a status bar that always says where content is going and roughly what the meeting has cost so far. No Python to install: it is Node.js, React and Electron.

## Session modes

Pick one on **New meeting**. Each mode sets sensible defaults (automatic answers, the question box, quick questions, the shape of the notes), and every one of them can be changed before or during the session.

| Mode | You are | During the session | Afterwards |
|---|---|---|---|
| **General** | a participant | Alerts you when you are addressed, with a recap and a reply to say; ask for a reply or an explanation at any time | Minutes: summary, decisions, action items, follow-up email |
| **Interview** | the candidate | For every question, one sentence to say right away plus three keywords from your real experience; first person, nothing invented beyond your CV and documents | Interview debrief and a thank-you note |
| **Business** | your company's voice | Prices, dates and terms come from your documents only; otherwise a polite “we'll confirm after the call”. Headset interpretation for cross-language deals | Deal recap and a client follow-up email |
| **Presentation** | the presenter | Slide-by-slide cues from your deck and speaker notes, ticked off as you say them; a quiet line when a key point is left unsaid or slides are skipped; short replies in Q&A | Presentation recap with promised follow-ups |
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
| **Web app (PWA)** | Current phone and computer browsers | All five session modes and Live Gloss for hard words. Upload slides or a CV to extract terms, or add your script for speaking cues. Photograph a whiteboard on your phone, capture audio and read a shared tab on a supported desktop browser, and keep saved meetings in the browser library. | [app.meetgloss.com](https://app.meetgloss.com) with a 7-day invitation or your own API key. [Request a trial](https://try.meetgloss.com/v1) |
| **Windows desktop app** | Windows 10 / 11 (x64) | All five modes with system audio from any desktop app, a floating window hidden automatically during full-screen sharing, global shortcuts, native Windows OCR and offline operation with local Ollama. | Installer and portable `.exe` on [Releases](https://github.com/KaiyuanGONG/Gloss/releases/latest) |
| **Open-source local build** | Windows, macOS and Linux with Node.js | Run the full app from source on a local Node server, with a Markdown meeting library and privacy mode. | This repository, MIT |
| **macOS desktop app** | macOS | System audio and a notarized `.dmg` | Planned |

<details>
<summary>What each platform can do</summary>

<br>

| | Windows desktop app | Local build (Windows browser) | Local build (macOS / Linux browser) |
|---|:---:|:---:|:---:|
| Live transcription, translation, glosses | ✓ | ✓ | ✓ |
| Answers, notes, minutes, meeting library | ✓ | ✓ | ✓ |
| Microphone | ✓ | ✓ | ✓ |
| Computer audio (the other side of a call) | ✓ any window | when sharing the entire screen or a browser tab | browser tab; system audio depends on the browser and OS |
| Screen reading | System OCR | System OCR | PaddleOCR (downloaded on first use) |
| Scanned PDF pages and pictures read locally | ✓ | ✓ | ✓ (PaddleOCR, about 31 MB downloaded once) |
| Privacy mode | ✓ | ✓ | ✓ (local OCR, optional local vision model) |
| Floating window | always on top, out of screen sharing | Chrome / Edge 116+ | Chrome / Edge 116+ |
| Global shortcuts | ✓ | — | — |

Desktop Chrome and Edge are the primary browsers for tab sharing. A browser's Picture-in-Picture window may appear in a full-screen share. The Windows desktop app can keep its windows out of screen sharing on Windows 10 version 2004 or later.

</details>

## Quick start

**Web app (PWA).** Open the web app on your phone or computer and connect your own API key. If you have an invitation, follow its link and choose **Open the full web app (recommended)**. [Open the web app](https://app.meetgloss.com) · [Request a 7-day trial](https://try.meetgloss.com/v1)

**Windows desktop app.** Download the installer (`Gloss Setup <version>.exe`) or the portable `.exe` from [Releases](https://github.com/KaiyuanGONG/Gloss/releases/latest) and run it. The installers are not code-signed yet, so SmartScreen may ask once: **More info → Run anyway**.

**Open-source local build.** You need [Node.js](https://nodejs.org) 22.12 or newer.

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

On first launch, choose your languages, then either redeem an invitation, add your own AI service (one [OpenRouter](https://openrouter.ai/keys) key covers every job) or point Gloss at a local model server. **See the example first** opens a sample meeting without a single request.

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

Services and their keys are added in the app under **Settings → AI services**: OpenRouter, Anthropic, DeepSeek, SiliconFlow, Alibaba Cloud Model Studio, Volcano Ark, OpenAI, Gemini, Zhipu, Moonshot, Groq, any OpenAI-compatible endpoint, or local models through Ollama and LM Studio. Several can share one meeting, and each job (listening, translation, answers, screens) can use a different one. Mainland China services come as presets, and speech and OCR models can download from a mirror.

Common setups (model names change as providers update them; these were measured on 2026-12-01, with numbers in the [model and latency guide](docs/model-guide.zh-CN.md), in Chinese):

| Setup | Services to add | Who does what |
|---|---|---|
| One key | OpenRouter | Set up for you: speech `nvidia/parakeet-tdt-0.6b-v3` (`qwen/qwen3-asr-0.6b` for Chinese, Japanese, Korean and automatic language), translation `google/gemini-2.5-flash-lite`, answers `google/gemini-3.5-flash-lite`, screens `google/gemini-3.1-flash-lite`, deep answers and minutes `anthropic/claude-sonnet-5.5` |
| Official APIs | OpenAI + Google Gemini + Anthropic | Speech `gpt-transcribe`; translation, answers and screens `gemini-3.5-flash-lite`; deep answers and minutes `claude-sonnet-5-5` |
| Mainland China | OpenRouter, or the SiliconFlow, DeepSeek, Alibaba Cloud Model Studio or Volcano Ark presets | Through OpenRouter: `qwen/qwen3-asr-0.6b`, `qwen/qwen3.6-flash`, `qwen/qwen3.6-plus` |
| All on your computer | Ollama or LM Studio | Whisper in the browser for speech, the local model for the rest (for example `qwen3:8b`; `gemma3` to read charts) |

Keys can also come from `.env` (copy [`.env.example`](.env.example), which lists every variable); a key entered in the app takes precedence.

| Variable | Purpose |
|---|---|
| `OPENROUTER_API_KEY` | Key of the service `openrouter` |
| `OPENROUTER_BASE_URL` | A proxy or relay in front of OpenRouter |
| `ANTHROPIC_API_KEY` | Key of the service `anthropic` |
| `OPENAI_API_KEY`, `GEMINI_API_KEY` | Keys for the OpenAI and Google Gemini presets |
| `GLOSS_SEARCH_API_KEY` | Key of the web search service chosen in Settings |
| `PORT` | Port of the local server, default `3210` |
| `GLOSS_DATA_DIR` | Data folder, default `./data` |
| `GLOSS_LIBRARY_DIR` | Where saved meetings go, default `Gloss` in your Documents folder |

**Privacy mode.** In the Windows desktop app or local build, install [Ollama](https://ollama.com) or LM Studio, pull a model such as `ollama pull qwen3:8b`, then turn privacy mode on under **Settings → Privacy**, pick the model and load a Whisper model.

**Invitations.** The same invitation gives seven days of sponsored access from the first activation. Use it in the full web app, in the gateway's quick trial or in the Windows desktop app. On Windows, paste the invitation link in step 2 of setup or under **Settings → AI services → Add service → Use invitation code**. [Gateway operator instructions (Chinese)](docs/invite-gateway.zh-CN.md)

</details>

## Documentation

- [User guide](docs/guide.md): every feature and setting, the desktop app, documents and data, models, development
- [Model and latency guide](docs/model-guide.zh-CN.md) (Chinese): measured model combinations
- [Contributing](CONTRIBUTING.md) · [Security policy](SECURITY.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)

## Recording consent

Gloss transcribes and analyzes what is said and shown in a meeting. Recording or transcribing other people may require their consent, and the rules differ between countries, states and employers. **Tell the other participants before you use Gloss, and get their consent where the law or your organization requires it.** You are responsible for using Gloss lawfully.

When using cloud models, audio, transcripts, screen text or screenshots and excerpts of your documents go to the model providers handling those requests, under their terms. The Web app (PWA) uses browser storage for its meeting library. The Windows desktop app and local build keep meetings, documents, settings and keys unencrypted on your computer. Their local server listens only on `127.0.0.1` and refuses requests from other websites.

## License

[MIT](LICENSE). Third-party packages and their licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
