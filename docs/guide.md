# Gloss user guide

[简体中文](guide.zh-CN.md) · [Back to README](../README.md)

Gloss is a local-first bilingual copilot for meetings, lectures, talks and interviews. It listens through the microphone or computer audio and sends no bot into the call. [Quick start](../README.md#quick-start)

Tell participants before using Gloss to transcribe a meeting and get their consent where required. [Recording consent](../README.md#recording-consent)

## Editions

The Web App (PWA), Windows Desktop App and Open-Source Local Build share the same five session modes.

| Edition | Runs on | What it is |
|---|---|---|
| **Web App (PWA)** | Current phone and computer browsers | All five modes with an invitation or your own API Key. Live Gloss only glosses hard words. Upload slides or a CV to extract terms, or add your script for speaking cues. Photograph a whiteboard on your phone, or capture audio and read a shared tab on a supported desktop browser. Your meeting library stays in the current browser. [Open the Web App (PWA)](https://app.meetgloss.com) |
| **Windows Desktop App** | Windows 10 / 11 (x64) | All five modes, computer audio from any desktop app, global shortcuts, native Windows OCR and offline operation with Ollama or LM Studio. Screen-share exclusion for the main window and floating window is exclusive to this edition. [Windows Desktop App](#windows-desktop-app) |
| **Open-Source Local Build** | Windows, macOS and Linux with Node.js 22.12 or newer | Run the full app from source on a local Node server, with a Markdown meeting library and privacy mode. [Run from source](../README.md#quick-start) |
| **macOS Desktop App (Planned)** | macOS | You can use the Web App (PWA) or Open-Source Local Build on a Mac today. |

Open your invitation link and choose the **Web App (PWA)** to bring the invitation with you, or get the **Windows Desktop App** installer and paste your invitation link in setup. The included allowance is ready to use without an API Key for 7 days from first activation. Previewing the app and downloading the installer leave your 7 days intact. You can switch to your own API Key at any time, or use local models offline for free in the Windows Desktop App or Open-Source Local Build. [Invitation page](https://try.meetgloss.com) · [Request 7 days of access](https://meetgloss.com/#trial)

## Using Gloss

### The first start
On first launch, choose your languages. In step 2, redeem an invitation or connect your own AI service. You can also paste the original link into **Invitation code or link** under **Settings → AI services → Add service → Use invitation code**. An invitation supplies models and, when included, web search. The Web App (PWA) saves meetings in the current browser. In the Windows Desktop App and Open-Source Local Build, confirm the folder during setup.

**See the example first** opens a built-in meeting. It shows how to select an audio source, follow a translation, ask a question, share a screen or take a photo on your phone, and end and save a meeting. The example runs locally and stays out of your library. Open **Settings → Help** to revisit the guide or see keyboard shortcuts, including during a meeting.

### The window
On **New meeting**, apply a saved preset or pick the [session mode](#session-modes), where the sound comes from, how Gloss should help, and the always-visible **Languages and translation** and **Glossary terms** cards, with documents at the bottom. During the meeting the transcript is on the left and answers are on the right. When screen reading is on and the window is wide enough, a screens column opens between them. Drag the dividers to resize and double-click to reset. At narrower widths the slide moves above the captions into **This page**. Below 860 pixels, answers fold into an expandable bottom bar. Select a thumbnail to enlarge a slide or expand its points and recognized text. Change the wide-window behavior under **Settings → Advanced → Screens**.

Use **Start / Pause** to control listening and **End meeting** to open the save or discard dialog. The toolbar also opens the floating window, screen sharing, minutes and settings. **Session** has the same input and assistance choices as **New meeting**. Pause before changing the audio source or spoken language. On narrow windows, hover over the icons for their labels. **More** contains All screens, Documents, Glossary, Pre-meeting brief, Meeting memory and Export Markdown.

### Session modes
Choose a mode under **What kind of session is this?** on **New meeting** or in **Session** during a meeting. A mode says who you are in the session and sets defaults you can change.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/scenes-dark-en.webp">
  <img src="images/scenes-light-en.webp" alt="The New meeting page with the five session modes: General, Interview, Business, Presentation and Lecture.">
</picture>

| Mode | For | Automatic answers | Question box opens on | After the session |
|---|---|---|---|---|
| **General** | Everyday calls and syncs, with no special assumptions | Off. An alert with a suggested reply when you are addressed | Reply | Meeting minutes |
| **Interview** | You are the candidate | On, for every question from the interviewer | Reply | Interview debrief |
| **Business** | Client calls and deals, where you speak for your company | Off. An alert with a suggested reply when you are addressed | Reply | Deal recap |
| **Presentation** | You present, then take questions | Off while **Presenting**, on while **Taking Q&A** | Reply | Presentation recap |
| **Lecture** | Classes, talks and training, where you are in the audience | Off. An alert when you are called on | Explain | Lecture notes |

Choosing a mode sets:

- **Automatic answers, the alert and the question box**, as in the table. The translation you chose stays as it is, **How Gloss helps** can still be set to anything, and going back to **General** brings back its defaults.
- **What the page asks for.** Use the background box to describe the meeting (up to 800 characters are sent with the translation context, and the full note guides answers) and tell Gloss how you want to reply, including the level of detail, emphasis or tone. Select a suggestion to insert it and edit the text as needed. The documents box suggests what to add for each mode.
- **Six quick questions** above the question box, three shown and three under **More** (see [Answers](#answers)).
- **How replies, running notes, briefs and minutes are written.** Running notes mark what matters in that kind of session: ✓ decisions and → to-dos in a meeting, ? questions asked in an interview or by the audience, ★ what a lecturer stressed. Minutes get the sections of the mode (see [Minutes and the meeting library](#minutes-and-the-meeting-library)).

Meetings and settings saved by earlier versions keep working: the earlier client-meeting preset is read as **Business**, and the internal-meeting one as **General**.

**Interview.** A quick answer at the default **Balanced** reply length starts with a direct answer, then gives one or two spoken sentences about what you did and what happened. It ends with three keywords to help you answer in your own words. Choose **Concise** or **Detailed** for a different length. **Deep** structures replies in STAR order (situation, task, action, result). Replies draw on your documents or what you've said in this interview and use figures when the source provides them. If you have no fitting example, Gloss suggests a brief, honest reply. In the Windows Desktop App, choose **Open top-most overlay** for a compact, click-through floating window. It stays out of your screen share.

**My presets.** Select **Save current setup** to name and save the mode, background, reply length, audio source, screen reading, languages, translation, automatic answers, name alerts and default answer mode; you can also keep preset-specific glossary terms that apply alongside global terms (and are removed if you delete the preset). Select a preset to apply it. After edits, update the selected preset or save the current setup under a new name. Rename or delete a preset from its menu or from **Settings → My presets**. The Web App (PWA) saves presets in the current browser. The Windows Desktop App and Open-Source Local Build save them on this computer.

**Business.** Prices, discounts, SLAs, delivery dates and feature commitments come only from your documents or from what you confirmed in this meeting. For anything that is not documented, the reply is a courteous holding line: you will check internally and confirm in writing after the call. For a meeting across languages, the headphones button above the transcript reads the translation to you (see [Headphone interpretation](#headphone-interpretation)).

**Lecture.** A lecturer's questions to the room are usually not yours to answer, so nothing is answered automatically, and you are alerted only when you are called on. Beside a sentence, **Draft class answer** writes a short answer a student could give. Explanations keep what the lecturer said apart from added background, and write formulas in LaTeX. After class the notes have four sections, and an email to the lecturer is written only when you ask for it. To review with the slides, tick **Keep this meeting's screenshots** when you end the session: in replay, clicking a sentence brings back the slide that was on screen.

### Presenting with slide cues
In **Presentation** mode Gloss keeps the cues of your talk in front of you, slide by slide.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/presentation-dark-en.webp">
  <img src="images/presentation-light-en.webp" alt="Presentation mode: the cue card of the current slide with two points marked as covered, and a note about a key point left unsaid on the slide before.">
</picture>

**Where the cues come from.** Add your deck on the New meeting page:

- **PowerPoint (PPTX)**: each slide's title, text and speaker notes; hidden slides are left out, and a long paragraph of notes is cut into its sentences.
- **PDF**: one slide per page.
- A deck gives up to six points per slide, and points with figures start as key points.
- **Edit slide cues** opens the outline of every slide. Start a slide with `# number title` (`Slide 3`, `P3` and `第 3 页` work too), then write one point per line; a point starting with `*` is a key point. You can also paste an outline with a blank line between slides. **Extract again from…** brings back the deck's own cues.

**During the talk.** The cue card sits at the top of **Answers** and at the top of the floating window:

- **It follows the screen.** With screen reading on, each screen that is read moves the card to the slide it shows, matched by its text. The arrows on the card move it by hand.
- **It ticks off what you said.** What you say is compared with the cues of the current slide. A point is marked **Covered** once most of its words were said, including one of its figures when it has any. In an online meeting only your microphone counts, not the computer's sound. Click a point to tick it yourself, or to take the tick back.
- **It says a quiet word when something is left behind.** Moving on with a key point unsaid shows "1 key point left on slide 3: …" on the card, and a screen that jumps ahead shows "Jumped to slide 7 (skipped 5–6)". The line stays for 15 seconds or until you dismiss it. It is never a popup and never a sound.
- **Presenting / Taking Q&A.** While **Presenting**, nothing is answered automatically. Switch to **Taking Q&A** and questions from the audience get a reply of at most three sentences, tied to the current slide and to what you have already said; the cues fold away to make room. If a figure is not in your materials, the reply says you will follow up after the talk.

In the Windows Desktop App, the main window and floating window stay out of your screen share. Share your slides full screen while keeping the cues on your own display.

### Input

Choose **In person** to use the room microphone. Choose **Online meeting** for computer audio. Your microphone is included by default and can be turned off separately. Enable **Read the shared screen** when slides matter, before or during a meeting. You can also add a picture or paste a screenshot.

- **Microphone:** recognized by the service set for listening when one of your AI services can transcribe. Without one, the web app uses the browser's live speech recognition for a microphone-only meeting (interim captions; Chrome and Edge send this audio to Google's or Microsoft's speech service), and Whisper on your computer otherwise. To fix one way, choose it under **Settings → Advanced → Recognition & translation → How speech is recognized**: Automatic, Cloud model, Built into the browser, or On-device Whisper (its model is downloaded the first time, with progress shown in the checks before listening). Allow microphone access the first time.
- **Computer audio** comes from a meeting tab or screen. In Chrome or Edge, check **Also share audio** in the browser picker. For Zoom or Teams on the desktop, choose the entire screen if required for system audio. If the share has no audio track, choose **Add computer audio** to select a source while keeping the meeting open. The Windows Desktop App has its own picker and captures system audio through loopback.
- **Microphone + computer audio:** both are transcribed. Computer audio is labeled **Other** and the microphone **Me**, and only the other side's questions are answered automatically. Without headphones, the same sentence picked up twice is merged; headphones work best.
- **Example meeting** is a link beside the input choices. It loads a scripted English sales meeting with five slides. Enable screen reading, choose the assistance level, then press **Start** to try transcription, translation, screens and answers with your configured models. The cost depends on the services and usage.

### Live captions and limits

When live recognition is available, words appear as you speak. Once a phrase is complete, the translation appears below it. A later correction updates the same line. Services that transcribe individual clips show text after a pause. A warning appears if samples stop arriving or the device falls behind. Keep the page in the foreground and check the selected input.

When you return from the camera or another app, Gloss tries to resume microphone capture. In a microphone-only meeting, if the browser still supplies no usable audio frames after about six seconds in the foreground, Gloss pauses and keeps the existing captions. Close other apps using the microphone and select **Start listening** to continue the same meeting. A quiet room alone does not trigger a pause. If several audio segments produce no text, check the meeting language and move the microphone closer to the speaker.

Under **Settings → Advanced → Recognition & translation → Recognition plan**, the automatic plan can show text as you speak and refine it on the same line. In translation-only view, the original stays visible until the translation starts. Scroll up to read older lines and select **Jump to latest** to follow the speaker again. Browser recognition requires one meeting language. If it is unavailable, choose another recognition method before starting.

Live transcription counts connection time and actual audio duration. When an exact match for already metered live speech arrives for refinement on the same invitation within 15 seconds, the overlapping speech time is credited once. The gateway briefly holds keyed digests and audio packet lengths in memory for matching. Clips that arrive first, silent audio and unmatched clips are counted separately, so a meeting may use more than one minute of allowance per minute. Request counts and upstream costs remain separate. Gloss tries to renew a live connection when it reaches its time limit. If the connection fails and a second speech model is available, Gloss can keep listening and show sentences after a pause.

For a temporary rate limit, Gloss shows a countdown and tries again automatically. Audio buffering is limited. The recovery notice identifies when speech may have been missed. If repeated failures pause listening, check the service and select **Start listening**. Contact the inviter if the speech allowance runs out. Switching recognition or translation services pauses listening so you can confirm the new destination before resuming.

### Languages
Choose the **language spoken in the meeting**, **My language**, and **Translation** (**Translate into** your language, **Only gloss hard words**, or **No translation**) right in the always-visible **Languages and translation** card on the New meeting page or in **Session** (stop listening first to change the spoken language mid-meeting; supported spoken languages: English, French, Chinese, German, Spanish, Italian, Portuguese, Dutch, Russian, Japanese or Korean). **My language** is also under **Settings → Languages**; it is the language of points, explanations and minutes, while replies written by **Help me reply** are in the meeting language. When the meeting is in your own language there is nothing to translate and the choice is disabled.

- **Auto-detect** recognizes the language sentence by sentence when you mix any of the 11 supported languages in one meeting, including Chinese with English or switches between English and French. It uses cloud recognition (passing up to four candidate language hints when supported). Gloss only glosses hard words in the languages you've marked as familiar and translates unfamiliar languages live; once the main script of the meeting is established, very short noise clips (under 1.2 seconds) misrecognized in a completely foreign script are dropped so they do not clutter captions.
- **English + French** supplies both language hints when the speech service supports them. If everyone is speaking English, you can select English regardless of the speakers’ accents.
- Chinese, Japanese and Korean meetings automatically use a cloud model that recognizes them (Qwen3 ASR), because the default Parakeet model covers European languages only.
- Questions in French and Chinese are recognized too, including ones without a question mark ("est-ce que…", "……吗"). Chinese captions are split by character and do not rely on spaces.

### Languages you follow
When you mostly follow the meeting language, choose **Only gloss hard words** under **Translation** on the New meeting page: sentences are not translated as a whole; only rare words, idioms and jargon get a small note above them, at one of two levels (**Fewer** / **More**) set under **Settings → Advanced → Recognition & translation**. Every sentence also has a **Translate** button. With **Auto-detect**, the language of each sentence is judged separately: click **Languages I understand** in **Languages and translation** on the New meeting page (or pick **Auto-detect** to expand the chips in place, also mirrored under **Settings → Advanced → Recognition & translation**) and tick the languages you can follow (English, for example) so their sentences are only glossed, while other languages are translated as usual.

### Watching the screen
Choose **Share screen** and select a source. In **Which area should Gloss read?**, accept a suggested area, drag your own box and click **Read this area**, or choose **Use the whole screen**. Gloss remembers a choice for identifiable sources. Use **Change area** during the meeting to adjust it.

**Reading text on this computer first** (**Settings → Advanced → Screens → How screens are read**):
- **Smart** reads text on this computer first. A text-heavy page can send just its text, while a page that needs visual interpretation can send an image. Each card shows **Text only**, **Screenshot sent** or **On device**. Expand it to see the text recognized here.
- **Always screenshot:** every screen is sent to the screen model as a screenshot.
- **On device only:** nothing is sent. The title and points come straight from the recognized text, and questions do not include a screenshot.
- The recognized text (numbers, tables) also goes into the meeting memory, so answers can quote it. Missing recognition languages can be added in Windows Settings → Time & language → Language.
- Windows uses the system text recognizer. macOS and Linux use PaddleOCR locally after an initial model download.

- Automatic reading compares a settled frame and its recognized text with the last page. Similar text, frames without readable text and moving camera tiles hold off a model call. New text after scrolling can trigger a read once it settles. For a diagram without text, press **S** or select **Read now**.
- Each screen gets a title, a summary and points. The latest one is shown in **This page** (click **key points** to open them); all of them are under **All screens**. They are added to the meeting memory, and the transcript gets a "Screen 3 · title" marker that opens that screen's summary, points and **Ask about this** in place.
- Select **Change area** to exclude a chat sidebar or camera tiles. Select the thumbnail for a larger view. The ⋯ menu of **This page** also lets you import an image and stop sharing.
- You can also **paste a screenshot with Ctrl+V** or drop an image onto **All screens**.
- Screens that show only the desktop, a blank page or Gloss itself are skipped.
- Under **Settings → Advanced → Screens**, adjust the change sensitivity or enable **Only read when I ask**. You can switch to manual reading during the meeting. The screen controls show a read count and an estimated cost when pricing is available.

**Choosing a source.** For a meeting in the browser, share the meeting tab and include its audio. For a desktop meeting app, select the entire screen with system audio if your browser requires it, then draw a box around the slides.

### Meeting memory and running notes
What was said (by you, by the other side and by each of their speakers) and the summary of every screen build up in order, and go to the model together with your documents when it answers. **More → Meeting memory** shows the full text the model reads and an estimate of its tokens. New content is only appended at the end, so models such as Claude and Gemini can reuse their prompt cache.

**Running notes:** every 2 minutes (adjustable from 1 to 5) and when the slide changes, the notes model writes the latest discussion as two or three points in the transcript (✓ marks a decision, → a to-do). The floating window shows the latest one at the top, and the notes button at the top of the transcript writes one right away. For answers, older parts of the meeting are replaced by their notes, so a quick answer in a long meeting reads only the last 24,000 characters or so of transcript plus all the notes: faster and cheaper.

### Alerts when you are addressed
Enter your names under **Settings → Name & alerts**. Enter or a comma adds a name tag. Pasting several names splits and deduplicates them, and × removes a tag. When you are addressed, the floating window shows a question card while the captions keep updating. On Windows the taskbar flashes and the floating window can open without taking focus. Adjust the alert scope and sound on the same settings page.

### Glossary
Manage active terms right below **Languages and translation** in the **Glossary terms** card on the New meeting page (or under **More → Glossary**): check active term counts, switch between **This preset** and global terms, use **Bulk paste** (`term = translation`, `:`, `->` or tab-separated lines, deduplicated while keeping existing definitions), or run **Extract from docs** / **Extract from documents** so the notes model proposes up to 40 technical terms, product names and acronyms per document (a fixed translation and a one-line definition each, usually under one US cent) in **Review extracted terms**, where you can untick false hits and edit translations before saving. From then on:
- translations follow the active glossary (global plus the active preset's terms, alongside up to 800 characters of meeting background) and keep your name as written;
- misrecognized terms are found by how they sound, underlined with a wavy line in the transcript, with "probably Kubernetes" on hover:
  - Latin-script terms by their consonants and one-letter spelling slips ("cuber netties" → Kubernetes);
  - Chinese terms by their pinyin ("红蒙" → 鸿蒙). Two-character terms need the same syllables and at least one right character; in longer terms, zh/z, ch/c, sh/s, n/l and -ng/-n also count as the same sound. The pinyin table covers the 8,105 characters of the Table of General Standard Chinese Characters;
- terms in the transcript get a dotted underline; hover to see the translation and definition.

**More → Glossary** lets you search, bulk paste, extract and review, add and edit terms (yours take precedence). Deleting a document deletes the terms taken from it. With Groq's Whisper models, the active terms are also passed to speech recognition as a hint.

### Answers
- Choose **How Gloss helps** on **New meeting** or in **Session**. Pick **Captions and translations only**, keep the default **Alert me and suggest a reply when addressed**, or select **Answer every question from others** for talking points and a reply in the meeting language. You can also select **Draft a reply** beside a question in the transcript.
- **The question box** (press / to focus, Enter to send):
  - **Help me reply:** points and a reply, for "they asked me this; what do I say?"
  - **Help me follow:** an explanation in your language of what is being discussed, the key points of the screen, terms and numbers. In **Lecture** mode the box opens on this.
  - **Deep** uses the model selected for deep answers. Hosted direct invitations default to GPT-6.2 Sol with GPT-6.3 Astra available as an alternative. Meeting minutes use the invitation’s default deep model. With your own OpenAI API Key, choose your model in **Settings → AI services**. An active invitation takes precedence until you switch back to your own services.
  - **Web** controls search for the current question. With an eligible invitation, manual questions have Web on by default. Turn it off before sending to skip the search for that question. With your own services, turn it on when needed. The search provider receives a short query, and the answer model receives the results with the question. Source markers such as [W1] link to pages below the answer. Automatic replies do not trigger searches. If search fails, the answer explains which material it used. Privacy mode hides the switch.
  - The screen menu defaults to **Auto**. “What does the blue line on the left show?” uses the screen at the time of the question. “When is delivery due?” uses the conversation. You can also attach a particular screenshot, attach only its text, or choose **Use speech only**. Select **Ask about this** on an earlier screen to refer to it. Recorded screens remain available when you stop sharing.
  - Quick questions follow the [session mode](#session-modes): three are shown, three more are under **More**. They are about the session so far, so they wait until it has started; a typed question is answered at any time.

    | Mode | Shown | Under More |
    |---|---|---|
    | General | What should I say? · What did I miss? · What's on screen? | Explain terms · What could I ask? · Recap so far |
    | Interview | Answer from my CV · Give a STAR example · What are they testing? | Good questions for them · Make it shorter · Honest pivot reply |
    | Business | Reply from our docs · Polite follow-up reply · Read this slide | Their main concern · Questions to qualify · Agreed points so far |
    | Presentation | Short Q&A reply · What did I skip here? · Bridge to next slide | What are they really asking? · Back this up with data · Recap Q&A so far |
    | Lecture | Explain this slide · Explain the last part · Terms & formulas | Key takeaways so far · How do I answer this? · Quiz me on this |
- Below each answer: time to first token, total time, cost (estimated for calls to Anthropic's own API), cache hits and the model. Document excerpts that were used can be expanded. Without documents, no [1]-style citations appear.
- Points and replies render LaTeX; dollar signs in prices are shown as plain text.

### Speakers
- **Speakers.** Gloss assigns A, B and other labels on this computer. Your separate personal microphone is labeled **Me**. A shared room microphone can distinguish multiple speakers. Very short fragments under 0.65 s without a clear voice match stay uncertain so they do not merge into the previous speaker's caption or trigger name suggestions, and a new label needs repeated voice evidence; translation context also carries speaker tags so the model can tell same-speaker continuations from interjections. When a speaker introduces themself ("my name is…", "je m'appelle…", "我叫…"), Gloss suggests the name beside the label; it is used only after you confirm it. Select a label to rename, merge or correct a sentence. Final grouping respects manual edits. **Settings → Advanced → Speakers** offers a separation setting and an optional **Expected speakers** limit for new labels.

### Minutes and the meeting library

The Web App (PWA) stores the saved transcript, screen summaries and minutes in the current browser's local database. Screenshots and recordings are saved there when you choose to keep them. Replay meetings or export them as Markdown from the meeting library. Export a copy before clearing site data or moving to a different browser. Folder controls are available in the Windows Desktop App and Open-Source Local Build.

- **Minutes** include a summary, decisions, action items with owners and due dates, open questions and a bilingual follow-up email. Their sections are named for the [session mode](#session-modes):

  | | General | Interview | Business | Presentation | Lecture |
  |---|---|---|---|---|---|
  | Title | Meeting minutes | Interview debrief | Deal recap | Presentation recap | Lecture notes |
  | 1 | Summary | Overview | Summary | Core narrative | Key concepts |
  | 2 | Decisions | Interviewer signals & role notes | Client needs & agreed points | Audience Q&A | Takeaways & exam focus |
  | 3 | Action items | Next steps | Commitments & next steps | Promised follow-ups | Assignments & deadlines |
  | 4 | Open questions | Questions to refine | Open terms & risks | Deferred questions | Points to review |
  | Email | Follow-up email | Thank-you note | Client follow-up email | Thank-you & Q&A follow-up | Email to lecturer / TA, on request |

  Lecture notes come without an email. **Draft email to lecturer / TA** at the bottom of the notes writes a short bilingual one about the points to review, when you want it. Under **Minutes and email template** you can write this session's minutes in another mode's shape, or keep **Use meeting scene**; the saved meeting is the same either way. The time on an action item takes you to the original remark. Ending and saving a meeting writes the available records to the library first. With automatic minutes enabled, generation continues in the background. For an older meeting, open **Minutes** in replay and choose **Generate minutes from saved records**. Choose **Retry minutes** after an error or interruption.
- **Ending a meeting.** Choose **End meeting** in the toolbar, then confirm **Save and start new**. Gloss saves the transcript, screen text, notes, answers, minutes and speaker names to the **meeting library** and starts a new meeting. A meeting with only questions and answers can be saved too. Tick **Keep this meeting's screenshots** to save the pictures. The box shows their number and size. Tick **Keep this meeting's recording** to save what was recorded during the meeting; the box shows about how large it is. **Remember my choice** makes your selection the default. A page that filled in step by step is kept once, in its last state. You can also discard the meeting. Gloss clears the meeting after saving it. On a folder-based build, if some screenshots cannot be copied, Gloss keeps the meeting and screenshots and offers **Try again** or **Save the text only**. A recording that cannot be saved is handled the same way: try again, or untick it. If the browser captured audio, you can save the recording even with no captions. Clearing the screenshot option removes pictures already autosaved for this meeting while keeping the screen text.
- **Where meetings are saved:** **Settings → Save location** shows the folder, opens it, and changes it (meetings already saved stay where they are). The default is `Gloss` in your Documents folder; the `GLOSS_LIBRARY_DIR` environment variable overrides it. On Windows the folder must start with a drive letter (`D:\Meetings`) or be a network share (`\\server\share\Gloss`). Changing it from the library shows the new folder and its meetings right away. Each meeting is a folder named by date, time and title, with `transcript.md`, `minutes.md`, `answers.md` and `screens.md` to read in any editor, `meeting.json` for Gloss, `screens/` when screenshots were kept, `audio.webm` (`audio.m4a` in Safari) when the recording was kept, and `documents/` when documents were added for that meeting only. Renaming or deleting these folders by hand is fine.
- Open the **meeting library** with **Library** on the left of the toolbar. Each row shows the date, title, duration, number of transcript lines and screens, whether it has minutes, and who took part. You can open a meeting, export it as Markdown, add its screens to your documents, or delete it. In the Windows Desktop App and Open-Source Local Build, you can also open its folder, and deleting the meeting removes that folder. At the top, search everything said, every screen, decision and action item across meetings (Chinese works too). A result opens the matching sentence or screen, even in a meeting without a transcript. Results from the meeting in progress are marked **This meeting** and lead back to the match. Speakers, screens and result types are named in the interface language. **Ask** has the model read the matches and answer with sources. **Current meeting** takes you back to your ongoing meeting.
- **Replay:** a meeting opened from the library has the same layout as a live one, read-only: **This page** and the transcript with its screen markers and notes on the left, **Answers** and **Minutes** on the right. Click a line or a screen marker and **This page** shows what was on screen then (the picture when screenshots were kept, otherwise what Gloss read from it), and the right-hand column scrolls to the answer closest in time. The box at the bottom right asks about this meeting only; those questions are not written back to it.
- **Listening to a line:** a meeting saved with its recording has a bar under the transcript (play/pause, position, current and total time, 1x / 1.25x / 1.5x speed). Point at a line to show its ▶: it plays the recording from just before that line. The line being heard is highlighted, and its icon becomes ⏸ to pause; select it again to resume. Paused stretches are not in the recording, so lines are found by meeting time. To drop it later, choose **Delete this meeting's recording** in the ⋯ menu; the transcript and everything else stay.
- **Where recordings are kept:** during a meeting, Gloss keeps a compressed recording (about 24 kbps, roughly 11 MB an hour) temporarily on this computer (in the Web App, in this browser), only so you can decide at the end whether to keep it. It is not kept by default; **Settings → Save location** can make keeping it the default. Unticked, or when the meeting is cleared, it is deleted at once. The recording is never sent to any cloud service and works in privacy mode too. When the microphone is heard by the browser's own recognizer, it is not recorded.
- **Brief** (**Brief** on the New meeting page, also under **More**): describe the next meeting's topic and participants, and Gloss writes a one-page brief from the meeting library, open action items and your documents (where things stand, to-dos, key numbers, likely questions with suggested answers, useful phrases). The brief is saved with the new meeting, shown at the top of **Answers** and on the New meeting page, and used by every answer that follows.

### Headphone interpretation
Turn on the headphones button above the transcript to hear the translation. Live captions can change as you speak. Interpretation waits for a confirmed translation. The arrow beside the headphones opens voice selection, speed and preview. To test with your own microphone, turn off **Only their lines**. If more than six translations are waiting, Gloss shows a notice and skips older audio. The captions keep the full text.

The Web App (PWA) uses voices available in your browser. The Windows Desktop App and Open-Source Local Build also offer two offline Mandarin voices after a one-time download of about 30 MiB. Voices marked **Online** send the text to their provider. Privacy mode permits local voices only. Wear headphones so the microphone does not pick up playback.

### Floating window
Choose **Floating window** in the toolbar or press **P**. Both Compact and Full views keep captions and translations visible beneath the question cards. Two cards can stay open in speaking order. Select **earlier questions** to expand the others. Each card closes 30 seconds after its answer finishes. Hover to pause or pin to keep it. Adjust the timer under **Settings → Appearance** to 15, 30 or 60 seconds, or keep questions visible. In **Presentation** mode the cue card of the current slide is at the top of the window (see [Presenting with slide cues](#presenting-with-slide-cues)).

Select **Full** to return to the scrolling captions, latest answer, notes and question box. Windows remembers the selected layout. In the Compact view, drag any window edge to resize freely without an 80% screen cap: dragging height locks the height and scrolls captions inside the window, while **Auto height** (**Reset auto height**) in the header returns to content-fit sizing; both Full and Compact sizes persist across restarts. Both views support opacity and click-through. Press **Ctrl+Alt+Shift+T** to restore interaction when moving or resizing. Chrome and Edge use Picture-in-Picture, which may appear in a full-screen share. Screen-share exclusion for the main window and floating window is exclusive to the Windows Desktop App.

### Ask about a screen and use a phone as a companion

Share a window you have permission to share. Use **Solve from screen** to ask about the current image. Where the answer includes code, you can switch between the approach, code and captions in the floating window.

On Windows or in the Open-Source Local Build, connect both devices to the same trusted network. Open **Companion**, select the network interface and start it. Scan the QR code. If the phone warns about the certificate, compare the SHA-256 fingerprint with the one on the computer before proceeding. Approve only the device you recognize. It can view current captions, answers and cues, step through slides and request a screen answer. Stop the companion to close the connection. Privacy mode blocks it by default. The Web App (PWA) cannot host a companion.

### Privacy mode

Download Whisper and any optional OCR, voice or translation packs before turning on privacy mode. While it is on, Gloss uses cached models and blocks missing downloads. In **Settings → Privacy**, select **Load from cache** to check Whisper before the meeting.

In the Windows Desktop App and Open-Source Local Build, turn on **Settings → Privacy** to keep model requests on your device or local network. Speech is recognized in the browser with Whisper (Tiny, Base or Small; downloaded from Hugging Face on first use and cached, then usable offline; WebGPU when a GPU is available). Translation, answers, notes and minutes go to a local model server (Ollama at `http://127.0.0.1:11434/v1` by default, LM Studio at `http://127.0.0.1:1234/v1`). Only `localhost`, `[::1]` and full IPv4 addresses in 127.x, 10.x, 172.16–31.x and 192.168.x are accepted, so a name that merely starts with them (`127.0.0.1.nip.io`) is refused; an address saved earlier that does not qualify is not used, and **Settings → Privacy** says so. A local server that answers with a redirect is not followed. Screens use only local text recognition or a local vision model, and documents use keyword search unless the local service has an embedding model (under its **Edit** in **Settings → AI services**); scanned documents and pictures are read on your computer too. The server refuses every cloud model call, and cloud services are not even checked: their **Check** is off, and their model lists are not read. Turning privacy mode on during a meeting stops listening at once; start again to listen the private way. The toolbar shows **On-device**, and so does **Settings → AI services**. **Settings → Privacy** has three status lines (speech, translation and answers, screens), each saying **Ready** or what is missing, with a **Check** button.

To set it up, install [Ollama](https://ollama.com) and run, for example, `ollama pull qwen3:8b` (`gemma3:12b` can also read charts). Then under **Settings → Privacy**, click **Check**, pick the model, and **Download and load** a speech model. Quality and speed depend on your computer and the model; without a local model, Gloss only transcribes and reads screen text.

- **Local embedding model** (optional): for example `nomic-embed-text` or `bge-m3` (pull it in Ollama first), for semantic search over your documents in privacy mode.
- **Download mirror** (optional): when downloading Whisper models or the text recognition models for scans is slow, for example in mainland China, turn on **Slow downloads? Use a mirror** under **Settings → Advanced → Document search & downloads** (hf-mirror.com by default; the address can be changed).

### Where data goes, and the status bar
The status bar at the bottom of the window (shown when the window is at least 860 pixels wide) always says where meeting content goes:

- **This computer** (green): your computer, or a model server you named on your local network. Privacy mode uses only this.
- **Your services** (blue): the services you added in Settings → AI services, reached straight from your computer, not through any Gloss server.
- **Gloss trial** (orange) forwards requests through the Gloss trial gateway to the model services of the invitation. It records usage without keeping meeting audio, text or screenshots. For service issues the gateway records invitation and request IDs, times, features, providers, error categories and recovery outcomes. Details are kept for up to 7 days and daily totals for up to 30 days. An administrator may send an email about extra trial days or features to the address linked to the invitation. These emails omit usage figures.
- **Browser service** (red): when the web app uses the browser's own speech recognition, Chrome sends the audio to Google, Edge to Microsoft.

On a wide window the bar also names who does speech, translation, answers and screens; on the right are the known spend of the meeting (partly estimated from list prices) and, during a trial, the days and speech minutes left. Click the bar to open Settings → Where data goes, which says for each job where it runs and who receives its data, and what always stays on your computer. The page follows unsaved changes in the dialog, so you can see what privacy mode would change before you save. Narrow windows have no status bar; the On-device or Trial badge stays in the top bar.

### Appearance and controls
- **Interface size** (**Settings → Appearance**): Small (90%), Standard (100%), Large (110%) or Extra large (125%). The whole interface grows or shrinks together and the layout follows the room that is left; the caption size applies on top of it. Kept in this browser, and in the desktop app.
- Light, dark or system theme (**Settings → Appearance**, or T), with a transition when switching.
- Interface language: Chinese, English or system (**Settings → Languages**).
- Five caption sizes (A− / A+ at the top of the transcript), and **Caption display**: Both, Translation or Original.
- Shortcuts (when the focus is not in a text box): L start/pause, / ask, Ctrl+Enter quick help ("What should I say?"), S read the screen now, P floating window, T theme, Esc stop generating, ? show all.
- When the system asks for reduced motion, animations are turned off.

### Export
**More → Export Markdown** exports the minutes, notes, screen summaries, the bilingual transcript (with speaker names) and the answers.

Cloud translation, answers, semantic search and speech recognition need an internet connection.

## Windows Desktop App

The Windows Desktop App shares the five-mode interface and adds system integration.

- **Excluded from screen share** (Windows 10 version 2004 and later). The main window and floating window stay out of your screen share. When Gloss reads the screen, it skips its own interface.
- Gloss's own picker for choosing a screen or window. When computer audio is needed, it **captures all sound the computer plays**, even when you pick a single window.
- A frameless, always-on-top floating window. Transcription and screen reading are not throttled when the window is in the background.
- **Global shortcuts** can be changed in Settings. If another app owns a key, choose a different combination. Click-through requires a working shortcut to restore mouse interaction.
  - Ctrl+Alt+Shift+G: show / hide the floating window
  - Ctrl+Alt+Shift+H: quick help, with the answer in the floating window
  - Ctrl+Alt+Shift+A asks about the current screen
  - Ctrl+Alt+Shift+D cycles through the approach, code and captions
  - Ctrl+Alt+Shift+PageUp or PageDown scrolls the floating window
  - Ctrl+Alt+Shift+S: read the screen now
  - Ctrl+Alt+Shift+L: start / pause
  - Ctrl+Alt+Shift+T: floating window click-through on / off
- When you are addressed, the taskbar button flashes, and the floating window opens without taking focus if it was closed. The floating window has adjustable opacity and click-through.
- The desktop app uses your listening service or local Whisper for the microphone. Privacy mode uses local Whisper.
- Windows' native OCR runs on your computer. Use [privacy mode](#privacy-mode) with Ollama or LM Studio for offline model calls.
- Start the Open-Source Local Build first to share its server and `data/` with the Windows Desktop App. On Windows the default port is 3210. If it is reserved or occupied, check the address printed at startup (23210, 33210 or 43210). Otherwise the app starts its own server and keeps separate settings in its user profile. Enter API Keys under **Settings → AI services**.

To package it yourself, run `npm run app:dist`; the installer and the portable version are written to `release/`. They are not code-signed, so on first run Windows may show "Windows protected your PC": click "More info → Run anyway". During development, `npm run app` opens it directly.

## Documents and data

Supported: PDF, Word (DOCX), PowerPoint (PPTX), Excel (XLSX), pictures (PNG, JPG, WEBP), web pages (HTML), TXT, MD, CSV, JSON and LOG files, or text pasted in any language. Each document can be up to 20 MB or 400,000 characters, with up to 32 documents in total. Documents are never silently cut short.

- **PowerPoint**: the text, tables and speaker notes of every slide, in show order; hidden slides are marked.
- **Excel**: every sheet row by row, cells separated by tabs, dates shown as dates. Up to 2,000 rows per sheet are kept; when there are more, Gloss says how many were left out.
- **Web pages**: the title and the visible text only; scripts, styles and hidden code are not read.
- **Pictures**: their text is read on your computer, as for scans below.

There are two kinds. A document added on the New meeting page is **for this meeting**: it is used in this meeting only, goes into `documents/` in the meeting's folder when you end and save, and no longer takes part in answers once a new meeting begins: saving the meeting takes it out in the same step, and a document left over from an earlier meeting is never used in the next (it is deleted with the meeting if you discard it). Two documents with the same name are both filed, as `agenda.md` and `agenda (2).md`. **Keep** next to it turns it into a document **kept for every meeting**. Documents added under **More → Documents**, and every document added before, are kept ones.

**Scanned PDFs and pictures** are read on your computer on upload. A PDF page with fewer than 20 visible characters counts as a scan. Up to 40 scans are read on the first pass, and the text is kept in page order.

- **Windows**: the text recognition built into Windows reads first. The recognition language follows the text of the other pages; when every page is scanned, Gloss reads the first page to choose between the meeting language, your language and English.
- **PaddleOCR** (PP-OCRv6, which reads Chinese, English, French and some 50 languages) reads the rest: scans and pictures on macOS and Linux, documents in a language Windows has no recognition language for (Chinese, for example), and pages Windows could not read.
- **PaddleOCR's models** take about 31 MB. They are downloaded from Hugging Face the first time they are needed and checked against fixed hashes; after that they work offline, in privacy mode too. The server's download does not go through the system proxy, so in mainland China turn on **Slow downloads? Use a mirror** first.
- **Speed**: a page takes a few seconds, and the memory is freed after three minutes without work.

Under **More → Documents**, each scan shows how many pages were read locally. For tables, columns, handwriting or formulas, review the recipient, vision model and estimated cost beside **AI transcription**. Choose all scans or an individual page. Clicking the button sends only those page images, with one trial request per page and up to three in flight. You can cancel, retry unfinished pages or **Restore local text** for selected pages. Requests already sent may incur a charge. Changes update the search index. Re-select the original file for older documents or pages beyond the first batch. Privacy mode hides AI transcription.

Short documents go into the answer context as they are. Long documents get a multilingual semantic index when they are added, and questions use semantic and keyword search together. When the index service is unavailable, Gloss says so, keeps the full text and falls back to keyword search; searching across languages then works less well. An index belongs to the embedding model that built it: after the embedding model changes, older documents are searched by keywords and **More → Documents** offers **Index again** for each. Once you upload documents of your own, the built-in sample is no longer used for answers.

The Windows Desktop App and Open-Source Local Build keep their files on your computer. The Web App (PWA) uses browser storage.

- `data/documents.json`: document text and semantic vectors (the kept documents, and those of the meeting in progress).
- `data/document-scans/` holds local page images for optional transcription. Removing the document removes its images.
- `data/glossary.json`: the glossary.
- `data/session.json`: the current meeting: up to 3,000 transcript lines, 400 screens and 100 answers, plus notes, minutes, speaker names and the brief.
- `data/meetings.migrated/`: meetings saved by an earlier version, one file each. They were converted to folders in the save location on the first start, and the files are kept here untouched.
- `data/meetings.unreadable/`: old meeting files that could not be converted (empty, damaged, or with nothing in them), set aside so the others still move. They are not deleted.
- `data/screens/`: screenshots of screens that were read (the latest 400, deleted when the meeting ends).
- `data/settings.json`: AI services, which model does each job, languages, alerts, scenes and privacy settings.
- `data/secrets.json` holds the API Keys by service ID. The interface shows only the last four characters of each one.
- `data/settings.v1.json`, `data/secrets.v1.json`: the files of an earlier version, kept untouched when they were converted.
- `data/server.log`, `data/server-error.log`: logs.

Appearance (theme, interface language, caption size, column widths) and the interpretation voice are kept in the browser. Everything is restored after a refresh or restart; a sudden power cut may lose the last few unsaved moments. Saved meetings are not in `data`: they are in the save location (see above). Back up the `data` folder and that folder to keep everything.

## Models

These defaults apply when you add OpenRouter. Upgrading preserves your existing model choices. Any other service uses the models you chose when adding it: one text model for translation, answers and notes, and optionally a vision, a speech and an embedding model.

| Use | Default model (OpenRouter) |
|---|---|
| Translation | `google/gemini-2.5-flash-lite` |
| Answers (automatic and normal questions) | `google/gemini-3.5-flash-lite`, fastest effort |
| Deep thinking (**Deep** in the question box) | `openai/gpt-6.2-sol`, medium effort |
| Screen reading (screenshots or recognized text) | `google/gemini-3.1-flash-lite` |
| Notes (glossary, running notes) | `google/gemini-3.5-flash-lite` |
| Minutes, briefs | The deep-thinking model at low effort |
| Word glosses | The translation model |
| Listening (cloud) | `nvidia/parakeet-tdt-0.6b-v3` (`qwen/qwen3-asr-0.6b` for Chinese, Japanese, Korean or auto-detect) |
| Semantic index for long documents | `openai/text-embedding-3-small` (512 dimensions) |
| Privacy mode | The local service's models, and Whisper in the browser for speech |

**Settings → AI services** has two parts.

**Connected services.** Each row shows the service name, what it can do (Text, Vision, Speech, Embeddings), the last four characters of its API Key, whether it is connected, **Check**, and a ⋯ menu to edit or delete it. Follow the three steps under **Add a service**.

1. Choose it: OpenRouter, Anthropic, DeepSeek, SiliconFlow, Alibaba Cloud Model Studio, Volcano Ark, OpenAI, Google Gemini, Zhipu, Moonshot, Groq, Ollama, LM Studio, or **Other (OpenAI-compatible)**.
2. Paste your API Key and press **Check**. Gloss reads only the model list, so this check costs nothing. It shows the number of models and what the service can do. If there's a problem, it reports an invalid API Key, an unreachable service or a missing model list. For a service with no model list, enter the model IDs manually. You can change the prefilled address under **Advanced**. Gloss uses the address as written, with or without `/v1`.
3. Choose its default models: a text model (required), and a vision, speech and embedding model where the service has them (suggested from its list). The text model is filled in when the service lists only one, or one Gloss recognizes by name (deepseek-chat, gpt-4.1-mini, glm-4-flash…); otherwise it is left for you.

In the English interface a service from the list is saved under its English name. Adding OpenRouter as the service that answers also sets a separate model for deep answers (GPT-6.2 Sol). When adding a service, Gloss sends only the API Key you entered for that service.

API Keys are stored on your computer. You can connect several services of the same kind at once.

**Jobs.** Four rows (listening, translation, answers, screen reading), each showing the service and model it really uses. **Change** opens the model list, grouped by service, with only the models that can do that job; the first choice is **Automatic**, which takes the first connected service, in order, that has a model for the job. A job no service can do says **Not ready** and what to add. Where a service reports them, each model in the list shows its price ("Input $0.10 · Output $0.40 / M tokens"), image input, forced reasoning and context length; a model ID can also be typed in. **Test** sends one real request (screen reading uses a sample slide). Deep answers use the answer model unless you tick **Use another model for deep answers**. The listening row also says how speech is recognized now: a cloud model, the browser's own recognition, or on-device Whisper. The notes model, the embedding model and the effort of answers (fastest, low, medium, high) are under **Advanced**.

Requests to OpenRouter follow the capabilities it reports for each model; requests to the Anthropic API go through the official SDK, with adaptive thinking, effort and prompt caching, and their cost is estimated from list prices. When a service is rate-limited or busy, the request is retried once before any output. A request fails only when the model stalls: with the fastest effort it must start answering within 25 seconds (retried once if it does not), and once it streams, no pause may last 30 seconds; a long answer that keeps arriving is not cut off.

Translation keeps short and unfinished sentences as they were recognized. When the same speaker finishes an unfinished sentence within a few seconds, both lines are translated again as one passage: the translation moves under the second line at once and grows there, so it is shown (and spoken) only once. When a translation runs far longer than the original or is cut off, it is discarded and retried once with another model.

### The search service for web search
Under **Settings → AI services → Web search**, an invitation shows its search provider. Standard and Direct invitations default to Tavily. Mainland invitations default to DeepSeek. The trial gateway supplies the API Key and uses the invitation’s search allowance. The settings show when an invitation expires, runs out of searches, or has no search provider. Gloss keeps personal search credits separate.

With your own AI service selected, pick a search service, enter its API Key and select **Save**. You can also put the selected cloud provider's API Key in `.env` as `GLOSS_SEARCH_API_KEY`, restart Gloss and select the provider with the API Key field blank. **Check** uses one search of your allowance.

- Get a **Tavily** or **Brave Search** API Key on the provider's site. Each provider sets its own pricing and usually includes a small free allowance.
- Use a **DeepSeek** API Key to call its standalone web search endpoint.
- **Bocha**: a search service for mainland China.
- **SearXNG** is open-source search you can host yourself without an API Key. Enter its address (such as `http://127.0.0.1:8080`) and allow the JSON format in its `settings.yml`.

Gloss stores your search API Key on this computer. The search service receives a short query.

A web-assisted question usually calls the answer model to write the search query and again to answer from the results. The gateway counts these requests separately. On invitations with an answer allowance, both model calls can count toward it. Switching back to your own services restores your saved personal search configuration.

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
npm run dev        # open the loopback address printed at startup
npm run build
npm start          # serve the built app
npm run typecheck
npm test
npm run test:e2e   # the main paths in a real browser
npm run app        # desktop app (development)
npm run app:dist   # package the desktop app
npm run screenshots  # redo the pictures of the README and this guide
```

The development and production servers use the same port, so stop one before starting the other. `PORT` can be set in `.env`; the start scripts (`Start-Gloss.cmd` on Windows, `scripts/start.sh` on macOS and Linux) read the same port.

`npm run screenshots` builds the app and makes the pictures from made-up sessions in `scripts/fixtures/readme-meeting.scenes.*.json`: the screenshots in `docs/images/`, the animated demo at the top of the README (an SVG animated with CSS only) and the social preview. Add `-- --only=shots`, `-- --only=demo` or `-- --only=social` to redo one kind, and `-- --lang=en` or `-- --lang=zh` for one language.

Every push to `main` and every pull request runs `npm run typecheck` and `npm test` on Node.js 22 (`.github/workflows/ci.yml`). See [CONTRIBUTING.md](../CONTRIBUTING.md) before sending a change.

`npm test` runs on any system. The real scanned-PDF test (the last one in `tests/ocr-pdf.test.mjs`) runs only on Windows with an English recognition language installed, and is skipped elsewhere. The real PaddleOCR tests (`tests/ocr-local.test.mjs`) run when `GLOSS_OCR_MODEL_DIR` points at a folder with `det.onnx`, `rec.onnx` and `rec.yml`, and are skipped otherwise.

To compare the two recognizers on Windows, `GLOSS_DOC_OCR=local` reads scans and pictures with PaddleOCR only, and `GLOSS_DOC_OCR=system` with the recognition built into Windows only (as before).

`npm run test:e2e` builds the app and drives it in a browser (Playwright's Chromium, or the installed Edge or Chrome): a fake microphone plays generated audio and every model request goes to a fake provider on this computer, so it needs no key and costs nothing. Without a browser its tests are skipped.

React, Vite and Tailwind provide the shared front end. The Open-Source Local Build serves `/api` with Express and the Windows Desktop App wraps the same code in Electron. On these builds, Windows screen text recognition runs on the local server through system OCR (`server/ocr.ps1`, one long-running Windows PowerShell process). It also renders and reads scanned PDF pages (`Windows.Data.Pdf`), three pages at a time, so a screen waiting to be read waits for one batch at most. PaddleOCR runs in a worker thread of the server (`server/ocr-local-worker.mjs`, ONNX Runtime's WebAssembly build; PDF pages are drawn with pdf.js and @napi-rs/canvas), off the main thread, and its models are downloaded to `models/ocr/` in the data folder. Local speech recognition runs Transformers.js in a Web Worker; the ONNX runtime is bundled with the app, not loaded from a CDN.

**Live captions** can show a provisional transcript while someone is speaking. Preview translations keep stable clauses where possible and remain visible until the confirmed translation arrives. The Windows Desktop App installer includes a verified Vosk model for English computer-audio drafts. Confirmed speech recognition continues while the draft model is loading or if it is unavailable.

**Speech segmentation** tracks volume and room noise in 20 ms windows. Cloud recognition normally confirms short utterances after about 0.52 seconds of silence. Longer utterances allow about 0.88 seconds for hesitation. After about 9.4 seconds of continuous speech, the recorder looks for a quiet place to split. Privacy mode and local Whisper keep their previous segmentation.

References: [OpenRouter streaming](https://openrouter.ai/docs/faq), [provider routing](https://openrouter.ai/docs/guides/routing/provider-selection), [speech to text](https://openrouter.ai/docs/guides/overview/multimodal/stt), [reasoning tokens](https://openrouter.ai/docs/guides/best-practices/reasoning-tokens), [Document Picture-in-Picture](https://developer.chrome.com/docs/web-platform/document-picture-in-picture), [Electron setContentProtection](https://www.electronjs.org/docs/latest/api/browser-window).
