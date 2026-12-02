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

**OCR-first screen reading.** On Windows, shared slides and documents are read with the text recognition built into Windows, and only the text goes to the model. Screenshots are sent only for charts, diagrams, photos and screens with little text. On macOS and Linux, Gloss sends the screenshot to a vision model instead.

**Answers when you need them.** When someone asks you a question, Gloss drafts a few points and a reply in the meeting language, based on what was said, what was on screen and your documents. It alerts you when someone addresses you by name.

**After the meeting.** Gloss writes running notes every few minutes. When the meeting ends, it writes minutes with decisions, action items with owners and dates, and a bilingual follow-up email. Meetings you end go to the meeting library, one folder each with Markdown files you can open directly; there you can replay them, search them, ask across them, and prepare a brief for the next one.

**Private when you need it.** Privacy mode keeps speech, models and screens on your computer: Whisper runs in the browser, and a local model server such as Ollama or LM Studio does the rest.

**Your choice of provider.** Add one AI service or several: OpenRouter, Anthropic, DeepSeek, SiliconFlow, Alibaba Cloud Model Studio, Volcano Ark, OpenAI, Gemini, Zhipu, Moonshot, Groq, any other OpenAI-compatible endpoint, or local models (Ollama, LM Studio). Gloss knows what each can do and gives it the jobs it can take. A Hugging Face mirror can be set for downloading speech models.

**JavaScript only.** Node.js, Express, React and Electron. Local speech recognition runs Whisper through Transformers.js in the browser. There is no Python to install.

Also included: separating and naming the voices on the other side, meeting scenes (interview, client call, team sync, presentation), headphone interpretation with text-to-speech, a floating window that stays on top of the meeting app, and an interface size from 90% to 125%.

<img src="docs/images/start-light-en.webp" alt="The New meeting page: what to listen to, the language spoken, translation, meeting type, documents, and the switches for reading the shared screen and answering automatically." width="720">

## Local vs. Cloud: Data Flow & Model Routing

Here is what runs on your computer by default, what goes to cloud APIs, and which switch changes each path:

```mermaid
flowchart LR
  subgraph Input["Meeting Inputs"]
    A["Mic & System Audio"]
    S["Shared Screen"]
    D["Documents & PDFs"]
  end

  subgraph Local["Always-Local Layer"]
    L1["Vosk EN Draft · VAD · Voiceprint Diarization"]
    L2["Windows OCR (Screens & Scanned PDFs) · Phonetic Glossary"]
    L3["Keyword Search · Local Markdown Library"]
  end

  subgraph DefaultCloud["Default Mode (Cloud APIs)"]
    C1["Cloud STT or Browser / Local Whisper"]
    C2["Translate · Live Gloss · Q&A · Notes · Minutes API"]
    C3["Vision API (Charts Only on Windows)"]
    C4["Optional Embeddings API"]
  end

  subgraph PrivacyLocal["Privacy Mode (On-Device Only)"]
    P1["Browser Whisper (ONNX)"]
    P2["Ollama / LM Studio Local Models"]
    P3["Local OCR Text & Local Search"]
  end

  A --> L1
  S --> L2
  D --> L2
  L2 --> L3

  L1 -. "Default" .-> C1
  L1 -. "Default" .-> C2
  L2 -. "Default" .-> C3
  L3 -. "Default" .-> C4

  L1 -- "Privacy Mode" --> P1
  L1 -- "Privacy Mode" --> P2
  L2 -- "Privacy Mode" --> P3
```

### Default Behavior, Switches & Supported Models

| Capability | Default Runtime | Switch to Change It | Models & Notes |
|---|---|---|---|
| **English live draft** (instant words) | **On-device** (bundled Vosk WASM) | Automatic for English meetings | Always local `en-us-0.15`; never leaves your machine |
| **Formal speech transcription (STT)** | **Auto-routed** (`sttEngine: auto`): **Cloud API** if a speech service exists; otherwise **browser speech** for mic-only web meetings (sent to Google/Microsoft) or **on-device Whisper** on desktop/system audio | **Settings → Advanced → How speech is recognized** or **Settings → Privacy → Privacy mode** | Cloud: OpenRouter (`nvidia/parakeet-tdt-0.6b-v3`; non-European switches to `qwen/qwen3-asr-0.6b`), OpenAI, Groq, SiliconFlow; Local: ONNX Whisper (`tiny` / `base` / `small`) |
| **Live translation & Live Gloss** | **Cloud API** (`translateMode: full`) | Choose **No translation** on the meeting page; **Advanced → Prefer on-device translation**; or **Privacy mode** | Cloud: OpenRouter defaults to `google/gemini-2.5-flash-lite`, or Gemini / OpenAI / DeepSeek direct; Local: Chrome built-in Translator API or Ollama / LM Studio |
| **Screen reading** | **Hybrid (OCR-first)**: Windows runs **local WinRT OCR** first, sends text-only pages as text to the **API**, and sends JPEG only for charts/diagrams; macOS/Linux sends screenshots | **Advanced / Screen → Screen mode** (`Smart`, `Always send screenshot`, `Local only`); or **Privacy mode** | Cloud: OpenRouter defaults to `google/gemini-3.1-flash-lite` or any vision model; Local: `Local only` outputs WinRT OCR directly, or Ollama vision (`qwen3-vl` / `gemma3`) in privacy mode |
| **Quick Q&A** | **Cloud API** (`qaEffort: none`) | **Auto-answer** toggle; **Settings → AI services → Jobs**; or **Privacy mode** | Cloud: OpenRouter defaults to `google/gemini-3.5-flash-lite` or any fast text model; Local: Ollama / LM Studio |
| **Deep answers, running notes, minutes & auto-glossary** | **Cloud API** (deep `medium` effort) | Toggles under **Advanced**; **AI services → Jobs** per-role override; or **Privacy mode** | Cloud: OpenRouter deep defaults to `anthropic/claude-sonnet-5.5` (notes/minutes follow Answer), or Claude / GPT flagship direct; Local: Ollama / LM Studio |
| **Document search & scanned PDFs** | **Embeddings API** if configured, otherwise **local keyword search**; scanned PDFs use **local WinRT OCR** on Windows | Toggle **Embeddings** capability on a service; or **Privacy mode** | Cloud: OpenAI `text-embedding-3-small`, Volcano Ark, OpenRouter; Local: Ollama (`bge-m3`) or keyword fallback |
| **Phonetic glossary matching, voiceprint diarization, name alerts, TTS interpretation & library** | **100% On-device** | Feature toggles | Always local algorithms + browser `speechSynthesis`; never sent to cloud APIs |

### Four Recommended Model Recipes

| Setup | Services | Suggested Role Assignment |
|---|---|---|
| **Single-Key Turnkey** | **OpenRouter** only | One key populates speech, translation, vision, Q&A, deep reasoning, and embeddings automatically |
| **Direct Multi-Provider Mix** | **OpenAI** + **Google Gemini** + **Anthropic** | OpenAI for STT (`gpt-4o-mini-transcribe`) & embeddings; Gemini Flash-Lite (thinking off) for fast translation & screens; Claude or GPT for deep Q&A & minutes |
| **Mainland China Direct** | **SiliconFlow** + **DeepSeek** / **Alibaba Model Studio** / **Volcano Ark** | SiliconFlow for STT (`SenseVoiceSmall`) & embeddings; DeepSeek / Qwen / Doubao for translation, Q&A & minutes; enable HF mirror for local Whisper |
| **Zero-Cost Offline Privacy** | **Browser Whisper** + **WinRT OCR** + **Ollama / LM Studio** | Works offline: e.g. `whisper-base` + `qwen3:8b` + `bge-m3` (add a local vision model like `qwen3-vl` for offline chart reading) |

## Platform support

| | Windows 10/11 desktop app | Windows web | macOS / Linux web |
|---|:---:|:---:|:---:|
| Live transcription, translation, glosses | ✓ | ✓ | ✓ |
| Answers, notes, minutes, meeting library | ✓ | ✓ | ✓ |
| Microphone | ✓ | ✓ | ✓ |
| Computer audio (the other side of a call) | ✓ any window | when sharing the entire screen or a browser tab | browser tab; system audio depends on the browser and OS |
| Screen reading | OCR first | OCR first | screenshots to a vision model |
| Scanned PDF pages read locally | ✓ | ✓ | — |
| Privacy mode | ✓ | ✓ | ✓ (screens need a local vision model) |
| Floating window | always on top, hidden from screen sharing | Chrome / Edge 116+ | Chrome / Edge 116+ |
| Global shortcuts | ✓ | — | — |

The web app needs Chrome or Edge. The desktop app is built for Windows only.

## Quick start

Running from source requires [Node.js](https://nodejs.org) 22.12 or newer. For meeting AI, use a seven-day invitation, a personal service key such as [OpenRouter](https://openrouter.ai/keys), or a local model server.

```bash
git clone https://github.com/KaiyuanGONG/Gloss.git
cd Gloss
cp .env.example .env    # then add your key, or enter it later in Settings
```

**Windows:** double-click `Start-Gloss.cmd`. It installs dependencies on the first run, builds the app, starts the server and opens http://127.0.0.1:3210. `Stop-Gloss.cmd` stops the server.

**macOS / Linux:**

```bash
scripts/start.sh            # add --no-browser to skip opening the browser
scripts/stop.sh
```

The server log is in `data/server.log` and `data/server-error.log`.

On a first start, a guide of three steps asks for your languages, one AI service and where meetings are saved, then tours an example meeting. **See the example first** skips straight to the example and keeps the default save location.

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

**Hugging Face mirror.** The Whisper speech models are downloaded from Hugging Face on first use. Where that is slow, for example in mainland China, turn on **Slow downloads? Use a mirror** under **Settings → Advanced → Document search & downloads** (it fills in hf-mirror.com; the address can be changed).

**Privacy mode.** Install [Ollama](https://ollama.com) (or LM Studio), pull a model such as `ollama pull qwen3:8b`, then in **Settings → Privacy** turn on privacy mode, detect the server, pick the model and load a Whisper model. The server then refuses every cloud model call and does not check cloud services. Only `localhost`, `[::1]` and full private IPv4 addresses (127.x, 10.x, 172.16–31.x, 192.168.x) are accepted for the local server, and its redirects are not followed. Turning privacy mode on during a meeting stops listening, and reading aloud uses only voices on this computer.

The [user guide](docs/guide.md) covers every feature and setting in detail.

## Privacy and recording consent

Gloss records, transcribes and analyzes speech and screen content. Recording or transcribing other people may require their consent, and the rules differ between countries, states and employers. **Before you use Gloss in a meeting, tell the other participants and get their consent where the law or your organization requires it.** You are responsible for using Gloss lawfully.

Outside privacy mode, audio, transcripts, screen text or screenshots and excerpts of your documents are sent to the model providers you configure, under their terms. Speech goes to the service you chose for listening when one can transcribe. Without one, a microphone-only meeting in the browser uses the browser's own recognition, which Chrome and Edge process on Google's or Microsoft's servers; choose **On-device Whisper** under **Settings → Advanced → Recognition & translation**, or privacy mode, to keep speech on your computer. Meetings, documents, settings and keys entered in the app are stored unencrypted in the data folder on your computer. The local server listens only on 127.0.0.1 and answers only the pages it serves itself; requests from other websites are refused. Gloss has no telemetry and no account.

## License

Gloss is released under the [MIT License](LICENSE). Third-party packages and their licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
