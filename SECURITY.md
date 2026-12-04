# Security policy

## Supported versions

Security fixes go into the latest release and the `main` branch. Please update before reporting, in case the problem is already fixed.

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Write to **trial@meetgloss.com** with "Security" in the subject, and include:

- what the problem is and what an attacker could do with it;
- the edition (Windows desktop app, local build, web app) and the version or commit;
- steps to reproduce it, or a proof of concept;
- whether you would like to be credited.

You can expect an answer within a week. We will tell you what we found, agree on a date for the fix with you, and credit you in the release notes if you wish. Please give us reasonable time to release a fix before you publish details.

## What is in scope

- The local server: it listens only on `127.0.0.1` and must refuse requests from other websites.
- Privacy mode: with it on, no meeting content may reach a cloud service.
- Where content goes: nothing may be sent to a destination that **Settings → Where data goes** does not show.
- The Windows desktop app, including what it keeps out of screen sharing.
- The invitation gateway and its admin page (`server/invite-*`), including its promise to keep no audio, text or screenshots of a meeting.
- Documents and files that Gloss reads: a file must not be able to run code or read other files.

## What is out of scope

- Model and search providers you connect yourself, and how they handle what you send them.
- Attacks that need an account on the same computer or physical access to it. Meetings, documents, settings and keys are stored unencrypted in the data folder by design.
- The SmartScreen warning: the Windows installers are not code-signed yet.

## Good to know

Gloss has no telemetry and no account. Keys entered in the app stay in `data/secrets.json` on your computer, and the interface only ever shows their last four characters.
