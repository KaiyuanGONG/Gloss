# Gloss user guide

[简体中文](guide.zh-CN.md) · [Back to README](../README.md)

For installation and starting Gloss, see the [README](../README.md#quick-start). This guide goes through the interface, the settings, where data is kept and how to develop Gloss.

## Using Gloss

### The first start
On a first start with nothing set up, a guide of three steps opens: your language and the language of most of your meetings; connecting one AI service (the same three steps as **Settings → AI services → Add a service**); and where saved meetings go (shown, and open to change unless the `GLOSS_LIBRARY_DIR` environment variable sets it). **See the example first**, on the second step, goes straight to the example: meetings are then saved in the default place until you change it under **Settings → Save location**. **Skip the guide** closes it. After the guide comes a tour of four stops on a built-in example meeting: the Start button, the captions, the answers and Share screen. The whole example is on screen from the first stop, and one part of the window is lit at a time, with **Next** and **Skip**; the notice asking for an AI service is hidden meanwhile. The example comes from what is built into Gloss: nothing is sent to any service, and it is never saved. The tour can be seen again from **More → Guided tour** whenever Gloss is not listening.

### The window
The window has two columns. On the left is what happens in the meeting: before it starts, the **New meeting** page (everything decided per meeting, top to bottom: what to listen to, the language spoken, translation, the meeting type and its background, documents, the switches for reading the shared screen and answering automatically, and **Start listening** at the bottom); once you start, the live transcript. On the right are the **answers** and the question box. The right-hand column follows the width of the window; drag the divider to resize it and double-click to reset. However it was dragged, it never takes more than half the window, and the transcript keeps at least 360 pixels: the dragged width comes back when the window is wide enough again. Below 860 pixels only the transcript is shown and the answers fold into a bar at the bottom ("Answers · 3" and a question box) that comes up when a new answer arrives or when you click it, and folds away again; while it is open, **This page** folds to one row to leave the captions room. While a screen is shared, or once there are screens, **This page** is pinned above the transcript: a thumbnail, the title and the summary, with **key points**, **All screens** and a ⋯ menu on the right. **All screens** (also under **More**) opens over the right-hand column and closes with Esc; to keep it in view on a very wide window, pin it as a third column in **Settings → Advanced → Screens** (off by default). On narrow windows **This page** puts its buttons on a row of their own so the title stays readable, and a screen without key points can still be opened to its full summary and recognized text.

The toolbar, from left to right: the **Current meeting | Library** switch (under **More** when the window is narrower than 860 pixels); the status (listening, **Paused** once you stop with something already in the meeting, or not started); in privacy mode an **On-device** mark (the shield alone on narrow windows); **Session** (the arrow next to the title, for changes in the middle of a meeting: input, language, translation, meeting type, reading the shared screen and answering automatically; the input and the meeting language can only be changed while Gloss is not listening); **Share screen**, with **How best to share** (?) beside it (under **More** on narrow windows); **Minutes** (once there is something to write up); the **More** menu (this meeting's usage, Floating window, All screens, Documents, Glossary, Pre-meeting brief, Meeting memory, Export Markdown, End and save, light or dark appearance, interface language, Keyboard shortcuts, Guided tour); **Settings**; and **Start** / **Stop** on the far right. The library and a replay have no **Share screen** or **Start**: they belong to the meeting in progress. Above 1280 pixels every button has its text; narrower windows keep the icons, with a tooltip. If the local service stops responding, a notice appears under the toolbar.

### Input

Choose **In person** when everyone is in the room. Gloss asks for your microphone and lets you add a single image when needed. Online audio can also include your microphone. The browser asks which tab or screen to share for computer audio, and automatic slide reading runs in **Online · audio + screen**. Keep the page open until the meeting finishes saving.

- **Microphone:** recognized by the service set for listening when one of your AI services can transcribe. Without one, the web app uses the browser's live speech recognition for a microphone-only meeting (interim captions; Chrome and Edge send this audio to Google's or Microsoft's speech service), and Whisper on your computer otherwise. To fix one way, choose it under **Settings → Advanced → Recognition & translation → How speech is recognized**: Automatic, Cloud model, Built into the browser, or On-device Whisper (its model is downloaded the first time, with progress shown in the checks before listening). Allow microphone access the first time.
- **Computer audio** (what plays through your speakers or headphones): in the web app, when you share, choose **Entire screen** with system audio for the Zoom or Teams desktop apps; for a meeting in the browser, sharing just that tab is enough. On Windows, sharing a single window usually carries no sound (the desktop app does not have this limitation). If no sound arrives, Gloss tells you what to change for the kind of share you picked.
- **Microphone + computer audio:** both are transcribed. Computer audio is labeled **Other** and the microphone **Me**, and only the other side's questions are answered automatically. Without headphones, the same sentence picked up twice is merged; headphones work best.
- **Demo** (choose **Demo** as the input): a scripted English sales meeting with five client slides. Turn on **Read the shared screen** and press **Start** to see transcription, translation, screen reading and automatic answers end to end. These are real model calls (about one US cent per run). When the document library is empty, a sample Northline brief is added.

### Languages
Choose the **language spoken in the meeting** on the New meeting page or in **Session** (stop listening first to change it mid-meeting) (English, French, Chinese, German, Spanish, Italian, Portuguese, Dutch, Russian, Japanese or Korean), then what to do with it under **Translation**: **Translate into** your language, **Only gloss hard words**, or **No translation**. **My language** is changed under **Settings → Languages**; it is also the language of points, explanations and minutes, while replies written by **Help me reply** are in the meeting language. When the meeting is in your own language there is nothing to translate and the choice is disabled.

- **Auto-detect** suits meetings that mix languages. It switches to cloud recognition, detects the language of each segment, and does not translate sentences that are already in your language.
- Chinese, Japanese and Korean meetings automatically use a cloud model that recognizes them (Qwen3 ASR), because the default Parakeet model covers European languages only.
- Questions in French and Chinese are recognized too, including ones without a question mark ("est-ce que…", "……吗"). Chinese captions are split by character and do not rely on spaces.

### Languages you follow
When you mostly follow the meeting language, choose **Only gloss hard words** under **Translation** on the New meeting page: sentences are not translated as a whole; only rare words, idioms and jargon get a small note above them, at one of two levels (**Fewer** / **More**) set under **Settings → Advanced → Recognition & translation**. Every sentence also has a **Translate** button. With **Auto-detect**, the language of each sentence is judged separately: under **Settings → Advanced → Recognition & translation**, tick the languages you can follow (English, for example) and their sentences are only glossed, while other languages are translated as usual.

### Watching the screen
Turn on **Share screen** in the toolbar and start, or click **Share a screen and start watching** under **More → All screens**. The question mark next to the button explains how best to share. If the input is computer audio, one share provides both sound and picture, so you pick only once.

**Reading text on this computer first** (**Settings → Advanced → Screens → How screens are read**):
- **Smart** (default): the text recognition built into Windows reads the screen on this computer (with a Chinese interface, both the Chinese and the English engines), and only the text goes to the screen model. This is faster and cheaper, and the screenshot stays on your computer. A screenshot is sent only for charts, pictures, photos or screens with little text. Each card is marked **Text only**, **Screenshot sent** or **On device**, and can expand **Text read on this computer**.
- **Always screenshot:** every screen is sent to the screen model as a screenshot.
- **On device only:** nothing is sent. The title and points come straight from the recognized text, and questions do not include a screenshot.
- The recognized text (numbers, tables) also goes into the meeting memory, so answers can quote it. Missing recognition languages can be added in Windows Settings → Time & language → Language.
- macOS and Linux have no local text recognition: **Smart** sends screenshots instead, and **On device only** is not available.

- The screen is compared about every 0.75 seconds and read **once new content has stayed still for about a second**. The mouse, a blinking cursor, camera thumbnails and video areas are ignored; scrolling is read once it stops. Going back to an earlier page costs nothing and is recorded as "Back to screen 3".
- Each screen gets a title, a summary and points. The latest one is shown in **This page** (click **key points** to open them); all of them are under **All screens**. They are added to the meeting memory, and the transcript gets a "Screen 3 · title" marker that opens that screen's summary, points and **Ask about this** in place.
- The ⋯ menu of **This page** has: read the screen now (or S), **Read only this part** (box the slides and leave out the chat and cameras), add a screenshot, and stop sharing. Click the thumbnail to view the screen larger.
- You can also **paste a screenshot with Ctrl+V** or drop an image onto **All screens**.
- Screens that show only the desktop, a blank page or Gloss itself are skipped.
- Set **Screen change sensitivity** under **Settings → Advanced → Screens**. Choose **Larger changes** to read fewer screens or **Smaller changes** to include subtle edits once the picture settles. Each screen card shows its cost and processing time.

**How best to share:** if you only need the picture, share the meeting app's window or the meeting's browser tab; Gloss itself is not captured. If you also need computer audio, the web app has to share the **entire screen**; then use the floating window, or use **Read only this part** so that only the slides are read. The desktop app has none of these constraints.

### Meeting memory and running notes
What was said (by you, by the other side and by each of their speakers) and the summary of every screen build up in order, and go to the model together with your documents when it answers. **More → Meeting memory** shows the full text the model reads and an estimate of its tokens. New content is only appended at the end, so models such as Claude and Gemini can reuse their prompt cache.

**Running notes:** every 2 minutes (adjustable from 1 to 5) and when the slide changes, the notes model writes the latest discussion as two or three points in the transcript (✓ marks a decision, → a to-do). The floating window shows the latest one at the top, and the notes button at the top of the transcript writes one right away. For answers, older parts of the meeting are replaced by their notes, so a quick answer in a long meeting reads only the last 24,000 characters or so of transcript plus all the notes: faster and cheaper.

### Alerts when you are addressed
Under **Settings → Name & alerts**, enter what colleagues call you (English name, French pronunciation, Chinese name, any of them). When someone says your name or asks for your view ("what do you think", "qu'en pensez-vous", "你怎么看"), the floating window flashes and switches to answers, the title bar flashes, and in the desktop app the taskbar button flashes and the floating window opens without taking focus. The answer card gives a **two-line recap of the last 45 seconds** and **a reply you can say right away**. Names may contain spaces and accents and tolerate one misrecognized letter; "what do you think, Marc?" asked of someone else does not alert you. With the microphone only, only your name triggers an alert. What counts and the alert sound are under **Settings → Advanced → Alerts**; the sound is off by default.

### Glossary
When you add a document, the notes model picks up to 40 technical terms, product names and acronyms from it (a fixed translation and a one-line definition each), with one request per document, usually under one US cent. From then on:
- translations follow the glossary and keep your name as written;
- misrecognized terms are found by how they sound, underlined with a wavy line in the transcript, with "probably Kubernetes" on hover:
  - Latin-script terms by their consonants and one-letter spelling slips ("cuber netties" → Kubernetes);
  - Chinese terms by their pinyin ("红蒙" → 鸿蒙). Two-character terms need the same syllables and at least one right character; in longer terms, zh/z, ch/c, sh/s, n/l and -ng/-n also count as the same sound. The pinyin table covers the 8,105 characters of the Table of General Standard Chinese Characters;
- terms in the transcript get a dotted underline; hover to see the translation and definition.

**More → Glossary** lets you search, add and edit terms (yours take precedence). Deleting a document deletes the terms taken from it. With Groq's Whisper models, the terms are also passed to speech recognition as a hint.

### Answers
- **Auto-answer:** with the **Auto-answer** switch at the top of **Answers** on (it is also in **Session**), the other side's questions are answered automatically: first points in your language, then a reply **you can say out loud** in the meeting language. Copy it, or play it with the speaker icon to hear the pronunciation (use headphones). With auto-answer off, questions in the transcript get a **Draft a reply** button.
- **The question box** (press / to focus, Enter to send):
  - **Help me reply:** points and a reply, for "they asked me this; what do I say?"
  - **Help me follow:** an explanation in your language of what is being discussed, the key points of the screen, terms and numbers.
  - **Deep:** uses the deep-thinking model (Claude Sonnet 5.5 at medium effort by default): slower, more thorough.
  - **Web** (shown once a search service is set up): searches the web once for this question. Gloss has the answer model turn the question into a short search query, sends only that query to the search service, and gives the top 5 results to the answer model with the question; the answer marks its sources [W1], [W2], and the pages are linked under it. It turns itself off after sending, so each search is a choice. If the search fails, the answer still comes and says it used only the meeting and the documents. There is no Web switch in privacy mode.
  - **Screen 3:** on by default: the screenshot of the current screen is sent with the question. Click it to send only the screen's text summary. When the model cannot read images, the summary is used and the answer says so. **Ask about this** under **Screens** switches to an earlier screen. Every sentence in the transcript also has **Ask about this**.
  - Quick questions: What should I say? / What did I miss? / What's on screen?, and under **More**: Explain terms / What could I ask? / Recap so far. They are about the meeting so far, so they wait until it has started; a typed question is answered at any time.
- Below each answer: time to first token, total time, cost (estimated for calls to Anthropic's own API), cache hits and the model. Document excerpts that were used can be expanded. Without documents, no [1]-style citations appear.
- Points and replies render LaTeX; dollar signs in prices are shown as plain text.

### Speakers and meeting types
- **Speakers:** different voices in the computer audio are labeled A, B, C (in different colors) by their voiceprint, computed on your computer. Click a label to name the speaker, merge two labels that are the same person, or correct one sentence. Introductions ("I'm Marc", "je m'appelle Hélène", "我是王经理") name speakers automatically. Names are used in answers, notes and minutes. Very short sentences ("Yes.") are not assigned. Results depend on how different the voices are: similar voices may be split or merged; adjust **Settings → Advanced → Speakers → Separation**.
- **Meeting types** (five cards on the New meeting page, also in **Session**): General, Interview, Client Call, Team Sync, Presentation. The type sets the tone and length of replies (an interview answers in the first person, STAR-structured, using only experience found in your documents; a client call never promises prices or dates the documents do not support), whether questions are answered automatically, and what the follow-up email is. Under the cards there is a **Background** field for the meeting (your role, who the others are, your limits).

### Minutes and the meeting library
- **Minutes:** after you stop listening (a meeting of at least 2 minutes and 8 sentences), the deep model reads the whole meeting and writes a summary, decisions, **action items (owner and due date; "next Friday" becomes a date)**, open questions and a **bilingual follow-up email** (in the meeting language with a version in your language). Copy it or open it in your mail app; the time on an action item jumps to where it was said. **Minutes** in the toolbar writes them at any time.
- **Ending a meeting:** **More → End and save** saves the meeting to the **meeting library** as a folder of its own (transcript, screen text, notes, answers, minutes, speaker names) and starts a new one. A meeting with only questions and answers is saved too. Tick **Keep this meeting's screenshots** to save the pictures too; the box says how many there are and how large, and **Remember my choice** makes it the default. A page that filled in step by step is kept once, in its last state. You can also discard the meeting instead. The meeting is cleared only once it is saved. If some screenshots cannot be copied into the folder, the meeting and its screenshots stay where they are and Gloss offers **Try again** or **Save the text only**. When there is nothing to save (no transcript, no screen that was read, no finished answer), the dialog says so and only offers **Clear**.
- **Where meetings are saved:** **Settings → Save location** shows the folder, opens it, and changes it (meetings already saved stay where they are). The default is `Gloss` in your Documents folder; the `GLOSS_LIBRARY_DIR` environment variable overrides it. On Windows the folder must start with a drive letter (`D:\Meetings`) or be a network share (`\\server\share\Gloss`). Changing it from the library shows the new folder and its meetings right away. Each meeting is a folder named by date, time and title, with `transcript.md`, `minutes.md`, `answers.md` and `screens.md` to read in any editor, `meeting.json` for Gloss, `screens/` when screenshots were kept, and `documents/` when documents were added for that meeting only. Renaming or deleting these folders by hand is fine.
- **Meeting library** (**Library** on the left of the toolbar): every saved meeting, each row with its date, title, length, number of lines and screens, whether it has minutes, and who took part. Open a meeting, open its folder, export it as Markdown, add its screens to the documents, or delete it (the whole folder is deleted). At the top, search everything said, every screen, decision and action item across meetings (Chinese works too); a result opens that meeting at that sentence, or at that screen when it is a screen, even in a meeting without a transcript. Results from the meeting in progress are searched too, marked **This meeting**, and lead back to that sentence in it. Speakers, screens and the kind of each result are named in the interface language. **Ask** has the model read the passages found and answer with sources. The meeting in progress is not disturbed; **Current meeting** goes back to it.
- **Replay:** a meeting opened from the library has the same layout as a live one, read-only: **This page** and the transcript with its screen markers and notes on the left, **Answers** and **Minutes** on the right. Click a line or a screen marker and **This page** shows what was on screen then (the picture when screenshots were kept, otherwise what Gloss read from it), and the right-hand column scrolls to the answer closest in time. The box at the bottom right asks about this meeting only; those questions are not written back to it.
- **Brief** (**Brief** on the New meeting page, also under **More**): describe the next meeting's topic and participants, and Gloss writes a one-page brief from the meeting library, open action items and your documents (where things stand, to-dos, key numbers, likely questions with suggested answers, useful phrases). The brief is saved with the new meeting, shown at the top of **Answers** and on the New meeting page, and used by every answer that follows.

### Headphone interpretation
The headphones button at the top of the transcript reads each of the other side's sentences aloud with a system voice once it is translated, skipping older sentences when it falls behind. Choose the voice, the speed and whether to read only the other side under **Settings → Advanced → Spoken translation**. In privacy mode only voices that run on this computer are used (online voices would send the text out); with none for your language, reading aloud is off and says why. Use headphones; the reading picked up again through computer audio is ignored.

### Floating window
**More → Floating window**, or **P**, opens an always-on-top window. Windows starts in compact view with the current utterance. In the Interview scene, turn on Auto-answer to see the question and a single opening sentence you can say. Pin a question to keep reading it or select Captions to follow the conversation again. When screen reading is enabled, select the timestamped slide thumbnail to expand its summary.

Select **Full** to return to the scrolling captions, latest answer, notes and question box. Windows remembers the selected layout. Both views support opacity and click-through. Press **Ctrl+Alt+Shift+T** to restore clicks. The local browser app uses Chrome or Edge Picture-in-Picture, which may be visible to others when you share your entire screen.

### Privacy mode
With privacy mode on under **Settings → Privacy**, **nothing goes to the cloud**. Speech is recognized in the browser with Whisper (Tiny, Base or Small; downloaded from Hugging Face on first use and cached, then usable offline; WebGPU when a GPU is available). Translation, answers, notes and minutes go to a local model server (Ollama at `http://127.0.0.1:11434/v1` by default, LM Studio at `http://127.0.0.1:1234/v1`). Only `localhost`, `[::1]` and full IPv4 addresses in 127.x, 10.x, 172.16–31.x and 192.168.x are accepted, so a name that merely starts with them (`127.0.0.1.nip.io`) is refused; an address saved earlier that does not qualify is not used, and **Settings → Privacy** says so. A local server that answers with a redirect is not followed. Screens use only local text recognition or a local vision model, and documents use keyword search unless the local service has an embedding model (under its **Edit** in **Settings → AI services**); scanned documents and pictures are read on your computer too. The server refuses every cloud model call, and cloud services are not even checked: their **Check** is off, and their model lists are not read. Turning privacy mode on during a meeting stops listening at once; start again to listen the private way. The toolbar shows **On-device**, and so does **Settings → AI services**. **Settings → Privacy** has three status lines (speech, translation and answers, screens), each saying **Ready** or what is missing, with a **Check** button.

To set it up, install [Ollama](https://ollama.com) and run, for example, `ollama pull qwen3:8b` (`gemma3:12b` can also read charts). Then under **Settings → Privacy**, click **Check**, pick the model, and **Download and load** a speech model. Quality and speed depend on your computer and the model; without a local model, Gloss only transcribes and reads screen text.

- **Local embedding model** (optional): for example `nomic-embed-text` or `bge-m3` (pull it in Ollama first), for semantic search over your documents in privacy mode.
- **Download mirror** (optional): when downloading Whisper models or the text recognition models for scans is slow, for example in mainland China, turn on **Slow downloads? Use a mirror** under **Settings → Advanced → Document search & downloads** (hf-mirror.com by default; the address can be changed).

### Where data goes, and the status bar
The status bar at the bottom of the window (shown when the window is at least 860 pixels wide) always says where meeting content goes:

- **This computer** (green): your computer, or a model server you named on your local network. Privacy mode uses only this.
- **Your services** (blue): the services you added in Settings → AI services, reached straight from your computer, not through any Gloss server.
- **Gloss trial** (orange): with an invitation, through the Gloss trial gateway to the model services of the invitation. The gateway forwards and counts requests; it keeps no audio, text or screenshots.
- **Browser service** (red): when the web app uses the browser's own speech recognition, Chrome sends the audio to Google, Edge to Microsoft.

On a wide window the bar also names who does speech, translation, answers and screens; on the right are the known spend of the meeting (partly estimated from list prices) and, during a trial, the days and speech minutes left. Click the bar to open Settings → Where data goes, which says for each job where it runs and who receives its data, and what always stays on your computer. The page follows unsaved changes in the dialog, so you can see what privacy mode would change before you save. Narrow windows have no status bar; the On-device or Trial badge stays in the top bar.

### Appearance and controls
- **Interface size** (**Settings → Appearance**): Small (90%), Standard (100%), Large (110%) or Extra large (125%). The whole interface grows or shrinks together and the layout follows the room that is left; the caption size applies on top of it. Kept in this browser, and in the desktop app.
- Light, dark or system theme (the **More** menu, **Settings → Appearance**, or T), with a transition when switching.
- Interface language: Chinese, English or system (**Settings → Languages**, or the **More** menu).
- Five caption sizes (A− / A+ at the top of the transcript), and **Caption display**: Both, Translation or Original.
- Shortcuts (when the focus is not in a text box): L start/stop, / ask, Ctrl+Enter quick help ("What should I say?"), S read the screen now, P floating window, T theme, Esc stop generating, ? show all.
- When the system asks for reduced motion, animations are turned off.

### Export
**More → Export Markdown** exports the minutes, notes, screen summaries, the bilingual transcript (with speaker names) and the answers.

Gloss runs on your computer. Outside privacy mode, translation, answers and semantic search need the internet (the AI services you connect), and so does recognition unless it is set to On-device Whisper.

## Desktop app

Same interface as the web app, plus:

- **Every Gloss window is hidden from screen sharing** (Windows 10 version 2004 and later): others do not see it, and Gloss does not read its own interface when it watches the screen.
- Gloss's own picker for choosing a screen or window. When computer audio is needed, it **captures all sound the computer plays**, even when you pick a single window.
- A frameless, always-on-top floating window. Transcription and screen reading are not throttled when the window is in the background.
- **Global shortcuts** (they work inside the meeting app and avoid the keys Teams and Zoom use):
  - Ctrl+Alt+Shift+G: show / hide the floating window
  - Ctrl+Alt+Shift+H: quick help, with the answer in the floating window
  - Ctrl+Alt+Shift+S: read the screen now
  - Ctrl+Alt+Shift+L: start / stop
  - Ctrl+Alt+Shift+T: floating window click-through on / off
- When you are addressed, the taskbar button flashes, and the floating window opens without taking focus if it was closed. The floating window has adjustable opacity and click-through.
- The microphone always uses cloud recognition (the desktop app has no browser speech service; in privacy mode it uses local Whisper).
- If the web app's server is already running, the desktop app connects to it and shares its `data/`. Otherwise it starts its own server in the background and keeps data in `%APPDATA%\Gloss\data`; enter API keys under **Settings → AI services**.

To package it yourself, run `npm run app:dist`; the installer and the portable version are written to `release/`. They are not code-signed, so on first run Windows may show "Windows protected your PC": click "More info → Run anyway". During development, `npm run app` opens it directly.

## Documents and data

Supported: PDF, Word (DOCX), PowerPoint (PPTX), Excel (XLSX), pictures (PNG, JPG, WEBP), web pages (HTML), TXT, MD, CSV, JSON and LOG files, or text pasted in any language. Each document can be up to 20 MB or 400,000 characters, with up to 32 documents in total. Documents are never silently cut short.

- **PowerPoint**: the text, tables and speaker notes of every slide, in show order; hidden slides are marked.
- **Excel**: every sheet row by row, cells separated by tabs, dates shown as dates. Up to 2,000 rows per sheet are kept; when there are more, Gloss says how many were left out.
- **Web pages**: the title and the visible text only; scripts, styles and hidden code are not read.
- **Pictures**: their text is read on your computer, as for scans below.

There are two kinds. A document added on the New meeting page is **for this meeting**: it is used in this meeting only, goes into `documents/` in the meeting's folder when you end and save, and no longer takes part in answers once a new meeting begins: saving the meeting takes it out in the same step, and a document left over from an earlier meeting is never used in the next (it is deleted with the meeting if you discard it). Two documents with the same name are both filed, as `agenda.md` and `agenda (2).md`. **Keep** next to it turns it into a document **kept for every meeting**. Documents added under **More → Documents**, and every document added before, are kept ones.

**Scanned PDFs and pictures:** each page is judged on its own, and a page with fewer than 20 characters of text counts as scanned. Scanned pages and pictures are read on your computer, and nothing is sent to the cloud (up to 40 pages per document, put back in page order).

- **Windows**: the text recognition built into Windows reads first. The recognition language follows the text of the other pages; when every page is scanned, Gloss reads the first page to choose between the meeting language, your language and English.
- **PaddleOCR** (PP-OCRv6, which reads Chinese, English, French and some 50 languages) reads the rest: scans and pictures on macOS and Linux, documents in a language Windows has no recognition language for (Chinese, for example), and pages Windows could not read.
- **PaddleOCR's models** take about 31 MB. They are downloaded from Hugging Face the first time they are needed and checked against fixed hashes; after that they work offline, in privacy mode too. The server's download does not go through the system proxy, so in mainland China turn on **Slow downloads? Use a mirror** first.
- **Speed**: a page takes a few seconds, and the memory is freed after three minutes without work.

If recognition fails, the pages with text are saved as usual and Gloss tells you which pages could not be read.

Short documents go into the answer context as they are. Long documents get a multilingual semantic index when they are added, and questions use semantic and keyword search together. When the index service is unavailable, Gloss says so, keeps the full text and falls back to keyword search; searching across languages then works less well. An index belongs to the embedding model that built it: after the embedding model changes, older documents are searched by keywords and **More → Documents** offers **Index again** for each. Once you upload documents of your own, the built-in sample is no longer used for answers.

Data on your computer:

- `data/documents.json`: document text and semantic vectors (the kept documents, and those of the meeting in progress).
- `data/glossary.json`: the glossary.
- `data/session.json`: the current meeting: up to 3,000 transcript lines, 400 screens and 100 answers, plus notes, minutes, speaker names and the brief.
- `data/meetings.migrated/`: meetings saved by an earlier version, one file each. They were converted to folders in the save location on the first start, and the files are kept here untouched.
- `data/meetings.unreadable/`: old meeting files that could not be converted (empty, damaged, or with nothing in them), set aside so the others still move. They are not deleted.
- `data/screens/`: screenshots of screens that were read (the latest 400, deleted when the meeting ends).
- `data/settings.json`: AI services, which model does each job, languages, alerts, scenes and privacy settings.
- `data/secrets.json`: the keys of the services, by service id (the interface only ever shows the last 4 characters).
- `data/settings.v1.json`, `data/secrets.v1.json`: the files of an earlier version, kept untouched when they were converted.
- `data/server.log`, `data/server-error.log`: logs.

Appearance (theme, interface language, caption size, column widths) and the interpretation voice are kept in the browser. Everything is restored after a refresh or restart; a sudden power cut may lose the last few unsaved moments. Saved meetings are not in `data`: they are in the save location (see above). Back up the `data` folder and that folder to keep everything.

## Models

The defaults below are those of an OpenRouter service. Any other service uses the models you chose when adding it: one text model for translation, answers and notes, and optionally a vision, a speech and an embedding model.

| Use | Default model (OpenRouter) |
|---|---|
| Translation | `google/gemini-2.5-flash-lite` |
| Answers (automatic and normal questions) | `google/gemini-3.5-flash-lite`, fastest effort |
| Deep thinking (**Deep** in the question box) | `anthropic/claude-sonnet-5.5`, medium effort |
| Screen reading (screenshots or recognized text) | `google/gemini-3.1-flash-lite` |
| Notes (glossary, running notes) | `google/gemini-3.5-flash-lite` |
| Minutes, briefs | The deep-thinking model at low effort |
| Word glosses | The translation model |
| Listening (cloud) | `nvidia/parakeet-tdt-0.6b-v3` (`qwen/qwen3-asr-0.6b` for Chinese, Japanese, Korean or auto-detect) |
| Semantic index for long documents | `openai/text-embedding-3-small` (512 dimensions) |
| Privacy mode | The local service's models, and Whisper in the browser for speech |

**Settings → AI services** has two parts.

**Connected services.** Each row is a service: its name, what it can do (Text, Vision, Speech, Embeddings), the last four characters of its key, whether it is connected, **Check**, and a ⋯ menu to edit or delete it. **Add a service** takes three steps:

1. Choose it: OpenRouter, Anthropic, DeepSeek, SiliconFlow, Alibaba Cloud Model Studio, Volcano Ark, OpenAI, Google Gemini, Zhipu, Moonshot, Groq, Ollama, LM Studio, or **Other (OpenAI-compatible)**.
2. Paste the key and press **Check**. Only the service's model list is read, so nothing is charged. It answers with the number of models and what the service can do, or with what is wrong: the key is not valid, the service cannot be reached, or the service has no model list (then model IDs are typed in). The address is filled in for you and can be changed under **Advanced**; it is used as written, with or without `/v1`.
3. Choose its default models: a text model (required), and a vision, speech and embedding model where the service has them (suggested from its list). The text model is filled in when the service lists only one, or one Gloss recognizes by name (deepseek-chat, gpt-4.1-mini, glm-4-flash…); otherwise it is left for you.

In the English interface a service from the list is saved under its English name. Adding OpenRouter as the service that answers also sets a separate model for deep answers (Claude Sonnet 5.5). A service being added only uses the key typed for it; a key saved for another service is never sent to it.

Keys stay on your computer. Several services of the same kind can be connected at once.

**Jobs.** Four rows (listening, translation, answers, screen reading), each showing the service and model it really uses. **Change** opens the model list, grouped by service, with only the models that can do that job; the first choice is **Automatic**, which takes the first connected service, in order, that has a model for the job. A job no service can do says **Not ready** and what to add. Where a service reports them, each model in the list shows its price ("Input $0.10 · Output $0.40 / M tokens"), image input, forced reasoning and context length; a model ID can also be typed in. **Test** sends one real request (screen reading uses a sample slide). Deep answers use the answer model unless you tick **Use another model for deep answers**. The listening row also says how speech is recognized now: a cloud model, the browser's own recognition, or on-device Whisper. The notes model, the embedding model and the effort of answers (fastest, low, medium, high) are under **Advanced**.

Requests to OpenRouter follow the capabilities it reports for each model; requests to the Anthropic API go through the official SDK, with adaptive thinking, effort and prompt caching, and their cost is estimated from list prices. When a service is rate-limited or busy, the request is retried once before any output.

Translation keeps short and unfinished sentences as they were recognized. When a translation runs far longer than the original or is cut off, it is discarded and retried once with another model.

### The search service for web search
At the bottom of Settings → AI services, under **Web search (optional)**, pick a search service, enter its key and **Save**, then **Check** to try one search (it uses one search of your allowance):

- **Tavily**, **Brave Search**: get a key on their sites; they charge their own prices and usually include a small free allowance.
- **Bocha**: a search service for mainland China.
- **SearXNG**: open-source search you host yourself; enter its address (such as `http://127.0.0.1:8080`) and allow the JSON format in its `settings.yml`; no key needed.

The key stays on this computer; it can also go in `.env` as `GLOSS_SEARCH_API_KEY`. The search service receives a short search query, never the transcript, screens or documents.

With an invitation and no search service of your own, Web uses the trial's search: the query goes through the Gloss trial gateway to the operator's search service and counts as one of the trial's web searches (20 for a new invitation, shown under the remaining allowance in Settings → AI services). Once you set up your own service, Gloss uses yours.

## Comparing models (speed, accuracy, price)

To find out which model reads your screens and which answers your questions best, test with your own meeting screenshots:

1. Put screenshots (PNG or JPG) in `bench/screens/` and write questions with expected answers in `bench/questions.json`. `npm run bench:fixtures` creates five sample slides and questions to start from. `bench/` is not committed to git.
2. `npm run bench:screen` shows the test plan and the number of requests first (free).
3. `npm run bench:screen -- --yes` runs it. Options:
   - `--recognizers google/gemini-3.1-flash-lite,anthropic/claude-haiku-5.5`
   - `--answerers google/gemini-3.5-flash-lite@none,anthropic/claude-sonnet-5.5@medium,claude-sonnet-5-5@low` (the effort follows `@`; write a model as `<service id>::<model id>`, or as a bare ID, which goes to OpenRouter, or to Anthropic when it has no `/`)
   - `--image both|on|off`: whether answers get the screenshot
   - `--rounds 2`: repeat each item to smooth out network noise
4. Reports (Markdown and full JSON) are saved in `output/screen-bench/`, with time to first token, total time, cost and accuracy (the share of answers containing the expected facts) for each recognizer and each recognizer → answerer pair.

The format of `questions.json`:

```json
[
  {
    "image": "budget.png",
    "question": "What is the budget cap for the first year?",
    "mode": "explain",
    "expect": ["190", ["31 March", "3月31日"]],
    "context": ["We have set aside up to 190 thousand."],
    "reference": "Optional: the document text this question should use"
  }
]
```

A nested array in `expect` means "any one of these counts".

## Development

```bash
npm ci
npm run dev        # development server at http://127.0.0.1:3210
npm run build
npm start          # serve the built app
npm run typecheck
npm test
npm run test:e2e   # the main paths in a real browser
npm run app        # desktop app (development)
npm run app:dist   # package the desktop app
npm run screenshots  # redo the README screenshots and the social preview
```

The development and production servers use the same port, so stop one before starting the other. `PORT` can be set in `.env`; the start scripts (`Start-Gloss.cmd` on Windows, `scripts/start.sh` on macOS and Linux) read the same port.

`npm test` runs on any system. The real scanned-PDF test (the last one in `tests/ocr-pdf.test.mjs`) runs only on Windows with an English recognition language installed, and is skipped elsewhere. The real PaddleOCR tests (`tests/ocr-local.test.mjs`) run when `GLOSS_OCR_MODEL_DIR` points at a folder with `det.onnx`, `rec.onnx` and `rec.yml`, and are skipped otherwise.

To compare the two recognizers on Windows, `GLOSS_DOC_OCR=local` reads scans and pictures with PaddleOCR only, and `GLOSS_DOC_OCR=system` with the recognition built into Windows only (as before).

`npm run test:e2e` builds the app and drives it in a browser (Playwright's Chromium, or the installed Edge or Chrome): a fake microphone plays generated audio and every model request goes to a fake provider on this computer, so it needs no key and costs nothing. Without a browser its tests are skipped.

The front end is React, Vite and Tailwind; the back end is a local Express server; the desktop app wraps the same code in Electron. The browser only calls the local `/api` (except for downloading Whisper models in privacy mode; the browser's own speech recognition is handled by the browser vendor). Screen text recognition runs on the server through the OCR built into Windows (`server/ocr.ps1`, one long-running Windows PowerShell process). It also renders and reads scanned PDF pages (`Windows.Data.Pdf`), three pages at a time, so a screen waiting to be read waits for one batch at most. PaddleOCR runs in a worker thread of the server (`server/ocr-local-worker.mjs`, ONNX Runtime's WebAssembly build; PDF pages are drawn with pdf.js and @napi-rs/canvas), off the main thread, and its models are downloaded to `models/ocr/` in the data folder. Local speech recognition runs Transformers.js in a Web Worker; the ONNX runtime is bundled with the app, not loaded from a CDN.

**Live captions** can show a provisional transcript while the speaker is talking. The in-person invitation page requests cloud drafts during longer utterances and short pauses. For online meetings explicitly set to English, Windows can generate drafts of the remote speaker on the device using the bundled English model. Gloss uses the confirmed transcript for translation, meeting history and interview answers. Numbers, negation and the end of a question can change what an early draft means.

**Speech segmentation** tracks volume and room noise in 20 ms windows. Cloud recognition normally confirms short utterances after about 0.52 seconds of silence. Longer utterances allow about 0.88 seconds for hesitation. After about 9.4 seconds of continuous speech, the recorder looks for a quiet place to split. Privacy mode and local Whisper keep their previous segmentation.

References: [OpenRouter streaming](https://openrouter.ai/docs/faq), [provider routing](https://openrouter.ai/docs/guides/routing/provider-selection), [speech to text](https://openrouter.ai/docs/guides/overview/multimodal/stt), [reasoning tokens](https://openrouter.ai/docs/guides/best-practices/reasoning-tokens), [Document Picture-in-Picture](https://developer.chrome.com/docs/web-platform/document-picture-in-picture), [Electron setContentProtection](https://www.electronjs.org/docs/latest/api/browser-window).
