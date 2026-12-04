# Contributing to Gloss

Thanks for wanting to help. Bug reports, ideas, documentation fixes and code are all welcome, in English or Chinese. 欢迎用中文提 Issue 和 Pull Request。

## Before you start

- **Bugs and ideas** go to [Issues](https://github.com/KaiyuanGONG/Gloss/issues), through the bug or feature form.
- **Larger changes** (a new feature, a new dependency, anything that changes where data goes): open an issue first, so we can agree on the shape before you write it.
- **Security problems** are reported privately. See [SECURITY.md](SECURITY.md).

## Setup

You need [Node.js](https://nodejs.org) 22.12 or newer. There is no Python and no database to install.

```bash
git clone https://github.com/KaiyuanGONG/Gloss.git
cd Gloss
npm ci
npm run dev          # http://127.0.0.1:3210 with hot reload
```

The app works without any key: **See the example first** shows a sample meeting, and the browser tests bring their own fake model provider. For real meetings, add an AI service under **Settings → AI services** or put a key in `.env` (copy `.env.example`).

## Checks

```bash
npm run typecheck    # TypeScript, and undefined names in the server scripts
npm test             # unit tests, on any system
npm run test:e2e     # the main paths in a real browser; needs Chromium, Edge or Chrome
```

CI runs the first two on every pull request. Please run the browser tests too when you touch the interface or the meeting flow, and add a test for what you fix or add.

## Where things are

| Path | What is there |
|---|---|
| `src/` | The interface: React, Zustand, Tailwind. Shared logic is in `src/lib/*.mjs` so the server can use it too |
| `server/` | The local Express server: model calls, documents, OCR, the meeting library |
| `electron/` | The Windows desktop app around the same code |
| `tests/`, `tests/e2e/` | Unit tests and browser tests |
| `scripts/` | Launchers, benchmarks and `readme-screenshots.mjs` |
| `docs/` | The user guide, images and brand files |
| `site/` | The product website |

The [user guide](docs/guide.md#development) has more on how the parts work together.

## What we look for

- **Local-first.** Anything that can run on the user's computer should. A change that sends content to a new place must show under **Settings → Where data goes** and must stay off in privacy mode; the privacy tests guard this.
- **Two languages.** Every interface text is written in Chinese and English (`t("中文", "English")`). When a change shows in the README or the guide, update both languages.
- **Few dependencies.** JavaScript only, and no new runtime dependency without a word in the issue first.
- **Plain words.** Interface text and documentation say what happens, for people who are not engineers.
- **Fresh pictures.** After changing the interface, run `npm run screenshots` to redo the pictures of the README and the guide.

## Pull requests

1. Branch from `main` and keep the change to one thing.
2. Write the commit message as a sentence that says what changes, for example "Keep the cue card open while taking questions".
3. Fill in the pull request template: what changes, how you checked it.
4. Never commit keys, real meeting content or personal data. Fixtures and screenshots use made-up meetings.

By contributing, you agree that your contribution is released under the [MIT License](LICENSE).
