# Third-Party Notices

Gloss is released under the [MIT License](LICENSE). It is built on the open-source packages listed below, each under its own license. The license of every package is the one stated in its own `package.json`, which takes precedence over this summary. Full license texts are in each package's folder under `node_modules/` after `npm ci`.

"Shipped" means the package is part of what Gloss distributes: the built web app in `dist/`, or the desktop app made by `npm run app:dist`. "Build and test" means it is only used to build, type-check or test Gloss and is not distributed.

## Direct dependencies

The Windows app and the quick trial use Vosk for provisional English captions. The browser worker comes from `vosk-browser` 0.0.8. The acoustic model is Alpha Cephei's small US English model 0.15. Both use the Apache License 2.0. Gloss checks the official model ZIP against its pinned SHA-256 on download. The Windows build includes it in `resources/asr-preview/`. The standalone server caches it under `data/models/vosk/` on first use. The worker and notices remain in `public/asr-preview/` in the source tree. [Vosk-Browser](https://github.com/ccoreilly/vosk-browser) · [Vosk model catalogue](https://alphacephei.com/vosk/models) · [License](public/asr-preview/COPYING.txt) · [Worker notices](public/asr-preview/NOTICE.txt) · [Model notices](public/asr-preview/MODEL-NOTICE.txt)

### Apache License 2.0

Gloss uses sherpa-onnx 2.0.3 with ONNX Runtime for optional offline Mandarin speech. When the user prepares the voices, Gloss downloads the Icefall VITS AISHELL-3 model directly from the sherpa-onnx project's release. The Windows installer contains the inference engine. The model was trained using Beijing Shell Shell Technology Co., Ltd.'s AISHELL-3 speech corpus, listed by OpenSLR under Apache-2.0. The official weight archive has no separate license file. [Model publisher and examples](https://k2-fsa.github.io/sherpa/onnx/tts/pretrained_models/vits.html#aishell3-chinese-multi-speaker-174-speakers) · [AISHELL-3 data](https://www.openslr.org/93/) · [sherpa-onnx source and license](https://github.com/k2-fsa/sherpa-onnx/tree/v2.0.3) · [ONNX Runtime license](https://github.com/microsoft/onnxruntime/blob/main/LICENSE)

| Package | Used for | Shipped | Project |
|---|---|---|---|
| `sherpa-onnx-node` and its matching native package | Mandarin speech synthesis on the user's computer | Yes | [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx/tree/v2.0.3) · [Apache 2.0 text](public/asr-preview/COPYING.txt) |
| `@anthropic-ai/sdk` | Direct Anthropic API calls | Yes | https://github.com/anthropics/anthropic-sdk-typescript |
| `pdfjs-dist` | Text extraction from uploaded PDFs | Yes | https://github.com/mozilla/pdf.js |
| `@huggingface/transformers` | Whisper speech recognition in the browser | Yes | https://github.com/huggingface/transformers.js |
| `class-variance-authority` | Component style variants | Yes | https://github.com/joe-bell/cva |
| `typescript` | Type checking | Build and test | https://github.com/microsoft/TypeScript |
| `playwright` | Rendering the sample slides for the screen benchmark (`npm run bench:fixtures`) and taking the README screenshots (`npm run screenshots`) | Build and test | https://github.com/microsoft/playwright |

### BSD 2-Clause License

| Package | Used for | Shipped | Project |
|---|---|---|---|
| `mammoth` | Text extraction from uploaded DOCX files | Yes | https://github.com/mwilliamson/mammoth.js |

### ISC License

| Package | Used for | Shipped | Project |
|---|---|---|---|
| `lucide-react` | Icons | Yes | https://github.com/lucide-icons/lucide |

### MIT License

| Package | Used for | Shipped | Project |
|---|---|---|---|
| `express` | Local HTTP server | Yes | https://github.com/expressjs/express |
| `multer` | File uploads | Yes | https://github.com/expressjs/multer |
| `onnxruntime-web` | Running the PaddleOCR models that read scanned documents and pictures (WebAssembly, in the local server) | Yes | https://github.com/microsoft/onnxruntime |
| `paddleocr` | The PaddleOCR detection and recognition steps for scanned documents and pictures | Yes | https://github.com/x3zvawq/paddleocr.js |
| `@napi-rs/canvas` | Decoding pictures and drawing scanned PDF pages for text recognition. Its prebuilt binaries include Skia (BSD-3-Clause). | Yes | https://github.com/Brooooooklyn/canvas |
| `jszip` | Reading PowerPoint and Excel files. Dual-licensed MIT OR GPL-3.0-or-later; Gloss uses it under the MIT License. | Yes | https://github.com/Stuk/jszip |
| `react`, `react-dom` | User interface | Yes | https://github.com/react/react |
| `@radix-ui/react-dialog`, `@radix-ui/react-dropdown-menu`, `@radix-ui/react-slot`, `@radix-ui/react-switch`, `@radix-ui/react-tabs`, `@radix-ui/react-tooltip` | Accessible dialog, menu, switch, tab and tooltip primitives | Yes | https://github.com/radix-ui/primitives |
| `zustand` | App state | Yes | https://github.com/pmndrs/zustand |
| `sonner` | Notifications | Yes | https://github.com/emilkowalski/sonner |
| `driver.js` | The first-run tour (one part of the window lit at a time) | Yes | https://github.com/kamranahmedse/driver.js |
| `react-markdown` | Rendering answers | Yes | https://github.com/remarkjs/react-markdown |
| `remark-math`, `rehype-katex` | Math in answers | Yes | https://github.com/remarkjs/remark-math |
| `katex` (including its fonts) | Math typesetting | Yes | https://github.com/KaTeX/KaTeX |
| `clsx` | Class names | Yes | https://github.com/lukeed/clsx |
| `tailwind-merge` | Class names | Yes | https://github.com/dcastil/tailwind-merge |
| `tailwindcss`, `@tailwindcss/vite` | Styles (the generated CSS is shipped) | Yes | https://github.com/tailwindlabs/tailwindcss |
| `tw-animate-css` | Animation utilities | Yes | https://github.com/Wombosvideo/tw-animate-css |
| `electron` | Desktop app runtime | Yes (desktop app) | https://github.com/electron/electron |
| `vite`, `@vitejs/plugin-react` | Development server and build | Build and test | https://github.com/vitejs/vite |
| `electron-builder` | Desktop installers | Build and test | https://github.com/electron-userland/electron-builder |
| `@types/node`, `@types/react`, `@types/react-dom` | Type definitions | Build and test | https://github.com/DefinitelyTyped/DefinitelyTyped |

## Notable indirect dependencies

| Package | License | Pulled in by | Notes |
|---|---|---|---|
| `onnxruntime-web` | MIT | `@huggingface/transformers` (and a direct dependency) | Its WebAssembly runtime is bundled into `dist/assets/` for speech recognition in the browser. https://github.com/microsoft/onnxruntime |
| `pako` | MIT AND Zlib | `jszip` | |
| `sharp` and `@img/sharp-*` | Apache-2.0; the prebuilt libvips binaries are LGPL-3.0-or-later | `@huggingface/transformers` | Installed for development only. It is not part of the browser bundle or the desktop app. |

All other indirect dependencies that Gloss ships are under permissive licenses (MIT, ISC, BSD-2-Clause, BSD-3-Clause, Apache-2.0, 0BSD or Unlicense). Run `npm ls --omit=dev --all` to list them.

## Data

| Data | License | Notes |
|---|---|---|
| Pinyin of the 8,105 characters of the Table of General Standard Chinese Characters (`src/lib/pinyin-data.mjs`) | MIT, Copyright (c) 2016 mozillazg; derived from the Unicode Unihan database (Unicode License v3) | From [mozillazg/pinyin-data](https://github.com/mozillazg/pinyin-data) (`kTGHZ2013.txt`), regenerated with `scripts/make-pinyin-table.mjs`. Used to match Chinese glossary terms by sound. |

## Electron and Chromium

The desktop app includes Electron, which contains Chromium, Node.js, FFmpeg and other components under their own licenses. electron-builder places Electron's license (`LICENSE.electron.txt`) and the Chromium credits (`LICENSES.chromium.html`) next to the app when it is packaged.

## Downloaded at run time, not distributed

- **Whisper speech models** (on-device speech recognition) are downloaded from Hugging Face (`onnx-community/whisper-*`) or the mirror you set, and cached in the browser. Each model is subject to the license on its model card.
- **Models you choose** through the AI services you connect (OpenRouter, Anthropic, any OpenAI-compatible service) or a local model server (such as Ollama or LM Studio) are governed by those providers' terms and the models' licenses.
- **Text recognition on Windows** uses the OCR engine built into Windows (`Windows.Media.Ocr`, `Windows.Data.Pdf`) through Windows PowerShell. Gloss does not include or redistribute it.
- **PaddleOCR text recognition models** (PP-OCRv6 small detection and recognition, by PaddlePaddle, Apache License 2.0) read scanned documents and pictures. They are downloaded the first time they are needed from Hugging Face (`PaddlePaddle/PP-OCRv6_small_det_onnx`, `PaddlePaddle/PP-OCRv6_small_rec_onnx`, at fixed revisions checked against SHA-256) or the mirror you set, and kept in the data folder.

## Acknowledgements

Gloss stands on the work of the open-source projects above and of the communities that maintain them; thank you. The visual and layout direction draws on Apple's Human Interface Guidelines and the layout of macOS System Settings, and on published ideas about interface motion and about writing plain, specific interface copy.

Gloss is an independent codebase written in JavaScript and TypeScript. It does not copy code from GPL- or AGPL-licensed projects. Where a dependency offers a choice of licenses that includes the GPL, Gloss uses the permissive option.
