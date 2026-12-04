<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/gloss-mark-dark.svg">
    <img src="docs/brand/gloss-mark-light.svg" alt="" width="150">
  </picture>
</p>

<h1 align="center">Gloss</h1>

<p align="center"><b>A local-first bilingual meeting copilot.</b></p>

<p align="center"><a href="README.zh-CN.md">简体中文</a></p>

Gloss listens to the meeting, translates the languages you don't follow and only annotates the ones you do, reads the slides being shared, and drafts replies you can say out loud, grounded in your own documents.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/meeting-dark-en.webp">
  <img src="docs/images/meeting-light-en.webp" alt="Gloss during a meeting held in French: the transcript with English translations on the left, the slide being shared pinned above it, and suggested replies on the right.">
</picture>

The app runs on your computer: a local server, a browser or desktop window, and your data in a local folder. Speech recognition, translation and answers use the cloud models you choose. In privacy mode they use models on your computer instead.

## Features

**Live Gloss.** For each meeting, choose one: translate into your language, only gloss hard words, or no translation. With **Only gloss hard words**, sentences are not translated; only rare words, idioms and jargon get a short note above them. In meetings that mix languages, mark the ones you understand and the others are translated as they are spoken.

**Phonetic glossary.** Gloss builds a glossary from your documents: product names, acronyms, technical terms, each with a fixed translation. When speech recognition mishears a term, Gloss finds it by how it sounds: Latin-script terms by their consonants and one-letter spelling slips ("cuber netties" → Kubernetes), Chinese terms by their pinyin ("红蒙" → 鸿蒙; in terms of three or more characters, the easily confused zh/z, ch/c, sh/s, n/l and -ng/-n also count as the same sound). The translation uses the intended term, and the transcript underlines the suspect word with the likely term on hover.

**Content-aware screen reading.** After choosing a shared screen, accept a suggested region, draw a box or use the whole screen. Automatic reading compares the text in settled frames on your computer. Press S to read a diagram on demand. Windows uses system OCR and macOS/Linux use PaddleOCR.

**Scans, slides and spreadsheets.** On upload, scanned PDFs and pictures are read on your computer using Windows OCR when available or PaddleOCR (about 31 MB downloaded once). For tables, handwriting or formulas, **AI transcription** in Documents sends selected page images to your screen-reading model. You see the recipient and estimated cost first and can restore the local text.

**Answers when you need them.** When someone asks you a question, Gloss drafts a few points and a reply in the meeting language, based on what was said, what was on screen and your documents. It alerts you when someone addresses you by name.

**Web sources for questions.** Manual questions use web search by default with an invitation. Standard and Direct invitations use Tavily, and Mainland invitations use DeepSeek. Turn off **Web** before sending to skip a search. With your own AI service, you can turn it on for individual questions using your configured search provider. The search provider receives a short query, and sources appear below the answer. Privacy mode keeps web search off.

**After the meeting.** Gloss writes running notes every few minutes. When the meeting ends, it writes minutes with decisions, action items with owners and dates, and a bilingual follow-up email. Meetings you end go to the meeting library, one folder each with Markdown files you can open directly; there you can replay them, search them, ask across them, and prepare a brief for the next one.

**Private when you need it.** Privacy mode keeps speech, models and screens on your computer: Whisper runs in the browser, and a local model server such as Ollama or LM Studio does the rest.

**You can see where data goes.** The status bar at the bottom always shows where meeting content goes: this computer, the services you added, or the Gloss trial, with the known spend of the meeting so far (partly estimated from list prices). **Settings → Where data goes** says for each job where it runs and who receives its data.

**Out of your screen share.** The main window and the floating window of the Windows desktop app don't appear in your screen share, so you can present your own slides while you read captions and hints (Windows 10 version 2004 or later).

**Your choice of provider.** Add one AI service or several: OpenRouter, Anthropic, DeepSeek, SiliconFlow, Alibaba Cloud Model Studio, Volcano Ark, OpenAI, Gemini, Zhipu, Moonshot, Groq, any other OpenAI-compatible endpoint, or local models (Ollama, LM Studio). Gloss knows what each can do and gives it the jobs it can take; several can share one meeting. Mainland China services come as presets, and speech and text recognition models can download from a mirror in China.

**JavaScript only.** Node.js, Express, React and Electron. Local speech recognition runs Whisper through Transformers.js in the browser. There is no Python to install.

Choose in-person or online audio, the assistance level and an optional preset for an interview, client meeting, or presentation and Q&A. The floating window can show two question cards above live captions. You can also name speakers, hear translations through headphones and scale the interface from 90% to 125%.

<img src="docs/images/start-light-en.webp" alt="Earlier New meeting page showing language, translation and document settings." width="720">

Screenshots show an earlier release. Current controls are described in the [user guide](docs/guide.md).

## Where data goes: this computer, your services, the Gloss trial

Meeting content only ever goes to three kinds of places. The status bar at the bottom always shows which one is in use; click it to open **Settings → Where data goes**, which says for each job where it runs and who receives its data:

- **This computer**: on your computer, or a model server you named on your local network. Privacy mode uses only this.
- **Your services**: the services you added in AI services. Requests go straight from your computer to them, not through any Gloss server.
- **Gloss trial**: with an invitation, requests go through the Gloss trial gateway to the model services of the invitation. The gateway forwards and counts requests; it keeps no audio, text or screenshots.

One more case: in the web app, with only the microphone and no speech service available, Gloss uses the browser's own speech recognition, and Chrome sends the audio to Google, Edge to Microsoft. The status bar and Where data goes mark this in red.

```mermaid
flowchart LR
  In["The meeting<br/>sound · shared screen · your documents"] --> G["Gloss on your computer<br/>speech splitting · speaker separation · sound-alike terms<br/>keyword search · meeting library · text recognition"]
  G -->|privacy mode| L["This computer<br/>Whisper in the browser<br/>Ollama / LM Studio"]
  G -->|usually| S["Your services<br/>OpenRouter, OpenAI, Gemini, DeepSeek…<br/>sent directly"]
  G -->|invitation| T["Gloss trial gateway<br/>forwards and counts"] --> P["The invitation's model services"]
```

### Where each job goes

| Job | Usually | Privacy mode | Notes |
|---|---|---|---|
| Speech to text | Your speech service | Whisper in the browser | Without a speech service: the browser's recognizer for the microphone in the web app, Whisper otherwise. For English computer audio, the Windows app first gets a draft from Vosk on your computer; the text kept is the service's result |
| Translation and glosses | Translation model | Local model | The browser's built-in translator (on your computer, whole sentences) can go first, with the model as backup; nothing is sent with No translation or when the meeting is in your language |
| Answers | Answer model | Local model | Sends your question, the recent transcript, screen text and document excerpts; a question carries the current screenshot unless you turn it off |
| Deep answers and minutes | Deep model | Local model | Minutes send the whole transcript |
| Running notes | Answer model (or its own) | Local model | Can be turned off under Advanced |
| Screen reading | Automatic reading checks new content locally, then sends text or a screenshot according to screen mode | On-device OCR or a local vision model | On device only uses OCR. Press S to read a diagram on demand |
| Document AI transcription | Selected scan images go to the screen service after you choose AI transcription | Off | One trial request per page. You can restore the local OCR text |
| Document search | Excerpts sent for semantic search when an embedding model is set, otherwise keywords on your computer | Local embedding model or keywords | |
| Web search | A short query when Web is on for a manual question. On by default with an invitation and off by default with personal services. | Never | The results go to the answer model with the question. Sources appear below the answer. |
| Reading aloud | System or browser voices | Voices on your computer only | The browser's online voices (such as Chrome's Google voices) receive the text |

Speech splitting, speaker separation, sound-alike term correction, name alerts, text recognition on document upload, keyword search and the meeting library run on your computer.

### Common setups

Model names change as providers update them. These combinations were measured on 2026-12-01; the numbers are in the [model and latency guide](docs/model-guide.zh-CN.md) (Chinese).

| Setup | Services to add | Who does what |
|---|---|---|
| One key | OpenRouter | Set up for you: speech `nvidia/parakeet-tdt-0.6b-v3` (`qwen/qwen3-asr-0.6b` for Chinese, Japanese, Korean and automatic language), translation `google/gemini-2.5-flash-lite`, answers `google/gemini-3.5-flash-lite`, screens `google/gemini-3.1-flash-lite`, deep answers and minutes `anthropic/claude-sonnet-5.5` |
| Official APIs | OpenAI + Google Gemini + Anthropic | Speech `gpt-transcribe`; translation, answers and screens `gemini-3.5-flash-lite`; deep answers and minutes `claude-sonnet-5-5` |
| Mainland China | OpenRouter, or the SiliconFlow, DeepSeek, Alibaba Cloud Model Studio or Volcano Ark presets | Through OpenRouter: `qwen/qwen3-asr-0.6b`, `qwen/qwen3.6-flash`, `qwen/qwen3.6-plus`; the mainland services have presets but have not been measured one by one. Speech models can download from a mirror in China |
| All on your computer | Ollama or LM Studio | Whisper in the browser for speech, the local model for the rest (for example `qwen3:8b`); pick a model that sees images (such as `qwen3-vl` or `gemma3`) to read charts. Works offline once the models are downloaded |

## Platform support

| | Windows 10/11 desktop app | Windows web | macOS / Linux web |
|---|:---:|:---:|:---:|
| Live transcription, translation, glosses | ✓ | ✓ | ✓ |
| Answers, notes, minutes, meeting library | ✓ | ✓ | ✓ |
| Microphone | ✓ | ✓ | ✓ |
| Computer audio (the other side of a call) | ✓ any window | when sharing the entire screen or a browser tab | browser tab; system audio depends on the browser and OS |
| Screen reading | System OCR | System OCR | PaddleOCR (downloaded on first use) |
| Scanned PDF pages and pictures read locally | ✓ | ✓ | ✓ (PaddleOCR, about 31 MB downloaded once) |
| Privacy mode | ✓ | ✓ | ✓ (local OCR, optional local vision model) |
| Floating window | always on top, hidden from screen sharing | Chrome / Edge 116+ | Chrome / Edge 116+ |
| Global shortcuts | ✓ | — | — |

Desktop Chrome and Edge are the primary browsers for the full web app. On a phone, scan an invitation to hear the room, follow bilingual captions, photograph a slide, ask questions and export the meeting. The desktop installer is for Windows.

## Quick start

Running from source requires [Node.js](https://nodejs.org) 22.12 or newer. For meeting AI, use a seven-day invitation, a personal service key such as [OpenRouter](https://openrouter.ai/keys), or a local model server.

```bash
git clone https://github.com/KaiyuanGONG/Gloss.git
cd Gloss
cp .env.example .env    # then add your key, or enter it later in Settings
```

**Windows source checkout.** Run these PowerShell commands from the project directory. The default local address is `http://127.0.0.1:3210`. Set `PORT` in `.env` to change it.

```powershell
.\Start-Gloss.cmd              # Build and start the local app, then open the browser
.\Start-Gloss.cmd -NoBrowser   # Start or reuse Gloss without opening a browser
.\Stop-Gloss.cmd               # Stop the local service recorded by this checkout's launcher
```

Invitation operators can open their VPS dashboard with `.\Open-Gloss-Invites.cmd`. Run `.\Open-Gloss-Invites.cmd -Check` to sign in, check the overview and sign out of that check's session. Both use the configured `vps` SSH connection. [Operator instructions](docs/invite-gateway.zh-CN.md)

**macOS / Linux:**

```bash
scripts/start.sh            # add --no-browser to skip opening the browser
scripts/stop.sh
```

The launchers install dependencies on the first run and whenever `package-lock.json` changes. After updating the source, stop any running Gloss server and start it again to load the new version.

The server log is in `data/server.log` and `data/server-error.log`.

On first launch, choose your languages, redeem an invitation or connect your own AI service, then confirm where to save meetings. **See the example first** takes you straight to the sample meeting. Open **Settings → Help** to revisit the guide or see keyboard shortcuts.

**Development:**

```bash
npm ci
npm run dev          # http://127.0.0.1:3210 with hot reload
npm run typecheck
npm test
npm run test:e2e    # the main paths in a real browser, with a fake model provider
```

**Desktop app (Windows):**

```bash
npm run app          # run the desktop app from source
npm run app:dist     # build the installer and the portable .exe into release/
```

The installers are not code-signed, so Windows SmartScreen may warn on first run ("More info → Run anyway").

## Configuration

Choose **Use an invitation** during setup or in **Settings → AI services → Add service** to activate seven days of sponsored meeting access on the web or Windows desktop. Operators can pool OpenRouter, OpenAI, Anthropic (Claude), and Google Gemini keys on a separate HTTPS gateway with per-role routing and automatic fallback. [Operator instructions](docs/invite-gateway.zh-CN.md)

Services and their keys are added in the app under **Settings → AI services**. Three keys can also come from `.env`, each for the service with that id; a key entered in the app takes precedence. [`.env.example`](.env.example) lists every variable:

| Variable | Purpose |
|---|---|
| `OPENROUTER_API_KEY` | Key of the service `openrouter`: speech recognition, translation, answers, screens and document search |
| `OPENROUTER_BASE_URL` | A proxy or relay in front of OpenRouter (overrides that service's address) |
| `ANTHROPIC_API_KEY` | Key of the service `anthropic`: Claude through Anthropic's own API |
| `OPENAI_COMPAT_API_KEY` | Key of the service `custom`, the OpenAI-compatible endpoint of older settings (`OPENAI_API_KEY` is used if this is empty) |
| `PORT` | Port of the local server, default `3210` |
| `GLOSS_DATA_DIR` | Data folder, default `./data` |
| `GLOSS_LIBRARY_DIR` | Where saved meetings go, default `Gloss` in your Documents folder |

**AI services.** In **Settings → AI services**, choose **Add a service**, pick it from the list (or **Other (OpenAI-compatible)** and enter its address), paste the key and press **Check**: only the model list is read, nothing is charged. Then choose its default models; the text model is filled in when Gloss recognizes one in the list. A service being added is checked with the key typed for it, never with a key saved for another service, and each row shows the last four characters of its key. Adding OpenRouter as the service that answers also sets a separate model for deep answers. Under **Jobs** you see which service and model do the listening, translation, answers and screen reading, and can change each. Settings from earlier versions are converted on the first start; the old files are kept as `settings.v1.json` and `secrets.v1.json`.

**Speech recognition without a speech service.** Many services have no speech models. Gloss then recognizes speech on your computer with Whisper (downloaded on first use), or with the browser's own recognition for a microphone-only meeting in the browser. The way it listens can be fixed under **Settings → Advanced → Recognition & translation**.

**Hugging Face mirror.** The Whisper speech models and the PaddleOCR text recognition model are downloaded from Hugging Face on first use. Where that is slow, for example in mainland China, turn on **Slow downloads? Use a mirror** under **Settings → Advanced → Document search & downloads** (it fills in hf-mirror.com; the address can be changed).

**Privacy mode.** Install [Ollama](https://ollama.com) (or LM Studio), pull a model such as `ollama pull qwen3:8b`, then in **Settings → Privacy** turn on privacy mode, detect the server, pick the model and load a Whisper model. The server then refuses every cloud model call and does not check cloud services. Only `localhost`, `[::1]` and full private IPv4 addresses (127.x, 10.x, 172.16–31.x, 192.168.x) are accepted for the local server, and its redirects are not followed. Turning privacy mode on during a meeting stops listening, and reading aloud uses only voices on this computer.

The [user guide](docs/guide.md) covers every feature and setting in detail.

## Privacy and recording consent

Gloss records, transcribes and analyzes speech and screen content. Recording or transcribing other people may require their consent, and the rules differ between countries, states and employers. **Before you use Gloss in a meeting, tell the other participants and get their consent where the law or your organization requires it.** You are responsible for using Gloss lawfully.

Outside privacy mode, audio, transcripts, screen text or screenshots and excerpts of your documents are sent to the model providers you configure, under their terms. Speech goes to the service you chose for listening when one can transcribe. Without one, a microphone-only meeting in the browser uses the browser's own recognition, which Chrome and Edge process on Google's or Microsoft's servers; choose **On-device Whisper** under **Settings → Advanced → Recognition & translation**, or privacy mode, to keep speech on your computer. Meetings, documents, settings and keys entered in the app are stored unencrypted in the data folder on your computer. The local server listens only on 127.0.0.1 and answers only the pages it serves itself; requests from other websites are refused. Gloss has no telemetry and no account.

## License

Gloss is released under the [MIT License](LICENSE). Third-party packages and their licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
