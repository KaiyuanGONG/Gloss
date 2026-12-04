// Where saved meetings are kept, meetings from before they had folders, and
// what the server offers around them: choosing the folder, showing it in the
// file manager, screenshots, questions about one meeting.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os, { tmpdir } from "node:os";
import path from "node:path";
import { fakeFileManager } from "./fake-file-manager.mjs";

const dir = mkdtempSync(path.join(tmpdir(), "gloss-library-test-"));
process.env.GLOSS_DATA_DIR = dir;
process.env.GLOSS_LIBRARY_DIR = path.join(dir, "library");
// Wherever the default place is asked for, it is inside the test's folder.
process.env.GLOSS_DOCUMENTS_DIR = path.join(dir, "Documents");
for (const name of ["OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "OPENAI_COMPAT_API_KEY"]) delete process.env[name];
const library = process.env.GLOSS_LIBRARY_DIR;

// Two meetings as older versions kept them: one JSON file each.
const T = new Date(2026, 9, 12, 14, 30).getTime();
const old = (id, title, extra = {}) => ({
  id,
  title,
  startedAt: T,
  endedAt: T + 600_000,
  utterances: [
    { at: T, en: "We should start the pilot in Singapore.", zh: "我们应该先在新加坡试点。", speaker: "them", spk: "A" },
    { at: T + 600_000, en: "Agreed.", speaker: "me" },
  ],
  screens: [{ at: T + 5_000, n: 1, title: "Pilot plan", summary: "Three regions", points: ["Singapore first"], ocr: "Pilot plan\nSingapore" }],
  checkpoints: [{ from: T, to: T + 600_000, title: "试点安排", points: ["先在新加坡"] }],
  minutes: { title, summary: ["先在新加坡试点"], decisions: ["试点两周"], actions: [], open: [], email: { subject: "", body: "" }, emailTranslation: { subject: "", body: "" } },
  answers: [{ at: T + 60_000, question: "Where first?", raw: "- 新加坡", mode: "explain" }],
  speakers: { A: { name: "Sophie" } },
  ...extra,
});
mkdirSync(path.join(dir, "meetings"));
writeFileSync(path.join(dir, "meetings", "mtg_old_one.json"), JSON.stringify(old("mtg_old_one", "Pilot kickoff")));
writeFileSync(path.join(dir, "meetings", "mtg_old_two.json"), JSON.stringify(old("mtg_old_two", "Budget review", { minutes: null, screens: [], answers: [] })));
writeFileSync(path.join(dir, "meetings", "notes.txt"), "not a meeting");

const { defaultLibraryDir, isFullPath, leavesRoot, libraryDir, libraryInfo, openFolder, setLibraryDir } = await import("../server/library.mjs");
const { getMeeting, listMeetings, migrateMeetings } = await import("../server/history.mjs");
const { createApp } = await import("../server/app.mjs");
const server = await new Promise((resolve) => {
  const s = createApp().listen(0, "127.0.0.1", () => resolve(s));
});
const base = `http://127.0.0.1:${server.address().port}`;
test.after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  if (path.resolve(dir).startsWith(path.resolve(tmpdir()) + path.sep)) rmSync(dir, { recursive: true, force: true });
});
const send = (method) => async (url, body, headers = {}) => {
  const res = await fetch(base + url, { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
const get = send("GET"),
  post = send("POST"),
  put = send("PUT");

test("Meetings saved as single files become folders when the server starts; the old folder is kept", () => {
  const byId = (x, y) => x[0].localeCompare(y[0]);
  assert.deepEqual(listMeetings().map((m) => [m.id, m.title, m.folder]).sort(byId), [
    ["mtg_old_one", "Pilot kickoff", "2026-10-12 1430 Pilot kickoff"],
    ["mtg_old_two", "Budget review", "2026-10-12 1430 Budget review"],
  ]);
  const one = path.join(library, "2026-10-12 1430 Pilot kickoff");
  assert.deepEqual(readdirSync(one).sort(), ["answers.md", "meeting.json", "minutes.md", "screens.md", "transcript.md"]);
  assert.deepEqual(readdirSync(path.join(library, "2026-10-12 1430 Budget review")).sort(), ["meeting.json", "transcript.md"]);
  const meeting = getMeeting("mtg_old_one");
  assert.deepEqual([meeting.format, meeting.utterances.length, meeting.screens[0].title, meeting.minutes.decisions[0], meeting.speakers.A.name], [2, 2, "Pilot plan", "试点两周", "Sophie"]);
  assert.equal(meeting.answers[0].raw, "- 新加坡");
  assert.match(readFileSync(path.join(one, "transcript.md"), "utf8"), /Sophie\*\*  \nWe should start the pilot in Singapore\.  \n我们应该先在新加坡试点。/);
  // The old files are kept, under a name that says they were moved.
  assert.equal(existsSync(path.join(dir, "meetings")), false);
  assert.deepEqual(readdirSync(path.join(dir, "meetings.migrated")).sort(), ["mtg_old_one.json", "mtg_old_two.json", "notes.txt"]);
});

test("Migrating again moves nothing, and a meeting already in the library is not doubled", () => {
  assert.equal(migrateMeetings(), 0);
  mkdirSync(path.join(dir, "meetings"));
  writeFileSync(path.join(dir, "meetings", "mtg_old_one.json"), JSON.stringify(old("mtg_old_one", "Pilot kickoff")));
  writeFileSync(path.join(dir, "meetings", "mtg_old_new.json"), JSON.stringify(old("mtg_old_new", "A third one")));
  assert.equal(migrateMeetings(), 1);
  assert.deepEqual(listMeetings().map((m) => m.id).sort(), ["mtg_old_new", "mtg_old_one", "mtg_old_two"]);
  assert.equal(readdirSync(library).filter((name) => name.includes("Pilot kickoff")).length, 1);
  assert.equal(existsSync(path.join(dir, "meetings")), false);
  assert.equal(readdirSync(dir).filter((name) => name.startsWith("meetings.migrated")).length, 2, "the first backup is not overwritten");
});

test("The save location: the environment first, then the chosen folder, then Documents/Gloss", () => {
  assert.equal(libraryDir(), path.resolve(library));
  assert.deepEqual(libraryInfo(), { dir: path.resolve(library), defaultDir: path.join(dir, "Documents", "Gloss"), fixed: true, custom: true, synced: false });
  assert.throws(() => setLibraryDir(path.join(dir, "elsewhere")), /GLOSS_LIBRARY_DIR/);

  delete process.env.GLOSS_LIBRARY_DIR;
  try {
    assert.equal(libraryDir(), path.join(dir, "Documents", "Gloss"), "the desktop app's Documents folder");
    assert.equal(libraryInfo().fixed, false);
    // A folder of one's own: created, checked for writing, remembered.
    const chosen = path.join(dir, "My meetings", "2026");
    const info = setLibraryDir(` ${chosen} `);
    assert.deepEqual([info.dir, info.custom, info.synced], [chosen, true, false]);
    assert.equal(existsSync(chosen), true);
    assert.deepEqual(readdirSync(chosen), [], "the write test leaves nothing behind");
    assert.equal(libraryDir(), chosen);
    assert.equal(JSON.parse(readFileSync(path.join(dir, "settings.json"), "utf8")).libraryDir, chosen);
    // Not a full path, or not a place a folder can be made.
    for (const bad of ["meetings", "./here", "~/Documents/Gloss"]) assert.throws(() => setLibraryDir(bad), /完整的文件夹路径/, bad);
    writeFileSync(path.join(dir, "a-file"), "");
    assert.throws(() => setLibraryDir(path.join(dir, "a-file", "inside")), /建不出来/);
    assert.equal(libraryDir(), chosen, "a refused change changes nothing");
    // Folders a sync service uploads are pointed out.
    for (const name of ["OneDrive", "Dropbox", "iCloud Drive", "Nutstore Files", "我的坚果云", "Nextcloud"])
      assert.equal(setLibraryDir(path.join(dir, name, "Gloss")).synced, true, name);
    assert.equal(setLibraryDir(path.join(dir, "Plain")).synced, false);
    // "" goes back to the default place.
    const back = setLibraryDir("");
    assert.deepEqual([back.dir, back.custom], [path.join(dir, "Documents", "Gloss"), false]);
    // Without the desktop app: Documents in the home folder when there is one, else the home folder.
    delete process.env.GLOSS_DOCUMENTS_DIR;
    const documents = path.join(os.homedir(), "Documents");
    assert.equal(defaultLibraryDir(), path.join(existsSync(documents) ? documents : os.homedir(), "Gloss"));
  } finally {
    process.env.GLOSS_LIBRARY_DIR = library;
    process.env.GLOSS_DOCUMENTS_DIR = path.join(dir, "Documents");
  }
});

/** Sets the fake file manager for one test; returns what it was asked to open, once there are `lines`. */
function useFileManager(name) {
  const manager = fakeFileManager(dir, name);
  const before = Object.fromEntries(Object.keys(manager.env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, manager.env);
  return {
    wait: async (lines) => {
      for (let i = 0; i < 100 && manager.opened().length < lines; i++) await new Promise((resolve) => setTimeout(resolve, 50));
      return manager.opened();
    },
    restore: () => {
      for (const [key, value] of Object.entries(before)) value === undefined ? delete process.env[key] : (process.env[key] = value);
    },
  };
}

test("Opening a folder starts the file manager with the path alone, and only inside the library", async () => {
  const { wait, restore } = useFileManager("opened");
  try {
    assert.equal((await post("/api/library/open", {})).status, 200);
    // The server opens the real path (no short or linked names), so it is compared with that.
    assert.deepEqual(await wait(1), [`1|${realpathSync(library)}`]);
    const one = await post("/api/library/open", { id: "mtg_old_one" });
    assert.equal(one.status, 200);
    assert.deepEqual((await wait(2))[1], `1|${path.join(realpathSync(library), "2026-10-12 1430 Pilot kickoff")}`);
    assert.equal((await post("/api/library/open", { id: "mtg_nobody" })).status, 404);
    // Names with spaces, quotes and shell characters arrive as one argument
    // (Windows allows no double quotes in names, so cmd's own characters there).
    const odd = path.join(library, process.platform === "win32" ? `odd 'name'; %PATH% ^ & more` : `odd "name"; echo $(whoami) & more`);
    mkdirSync(odd);
    await openFolder(odd);
    assert.equal((await wait(3))[2], `1|${realpathSync(odd)}`);
    // Nothing outside the library, however the path is written.
    await assert.rejects(openFolder(dir), /只能打开会议库里的文件夹/);
    await assert.rejects(openFolder(path.join(library, "..", "settings.json")), /只能打开会议库里的文件夹/);
    await assert.rejects(openFolder(path.join(library, "gone")), /已经不在了/);
    assert.equal((await wait(3)).length, 3);
    // No file manager at all: said plainly.
    process.env.GLOSS_FILE_MANAGER = path.join(dir, "no-such-program");
    const failed = await post("/api/library/open", {});
    assert.equal(failed.status, 400);
    assert.match(failed.body.error, /打不开文件管理器/);
  } finally {
    restore();
  }
});

test("The save location over HTTP, in both interface languages", async () => {
  const info = await get("/api/library");
  assert.deepEqual([info.body.dir, info.body.fixed], [path.resolve(library), true]);
  const refused = await put("/api/library", { dir: path.join(dir, "elsewhere") });
  assert.equal(refused.status, 400);
  assert.match(refused.body.error, /GLOSS_LIBRARY_DIR/);
  assert.match((await put("/api/library", { dir: "x" }, { "X-Gloss-Lang": "en" })).body.error, /^The save location is set by the GLOSS_LIBRARY_DIR/);
});

test("Saving through the server: screenshots on request, served back, and their size told beforehand", async () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
  mkdirSync(path.join(dir, "screens"), { recursive: true });
  writeFileSync(path.join(dir, "screens", "scr_live_01.jpg"), Buffer.concat([jpeg, Buffer.alloc(3000)]));
  writeFileSync(path.join(dir, "screens", "scr_live_02.jpg"), Buffer.concat([jpeg, Buffer.alloc(5000)]));
  const at = Date.now() - 60_000;
  const session = {
    title: "Live one",
    utterances: [{ at, en: "Here is the roadmap.", zh: "这是路线图。", status: "final", speaker: "them" }],
    screens: [
      { id: "scr_live_01", n: 1, status: "ready", at: at + 1000, title: "Roadmap", summary: "Q1 to Q4", points: ["Q1 pilot"], ocr: "Roadmap\nQ1" },
      { id: "scr_live_02", n: 2, status: "ready", at: at + 2000, title: "Roadmap", summary: "Q1 to Q4", points: ["Q1 pilot", "Q2 launch"], ocr: "Roadmap\nQ1\nQ2" },
      { id: "scr_live_03", n: 3, status: "ready", at: at + 3000, title: "", summary: "", points: [], repeatOf: "scr_live_01" },
    ],
    answers: [],
    checkpoints: [],
    minutes: null,
    speakers: {},
  };
  // Before saving: one picture would be kept (the page's last state), and how large it is.
  assert.deepEqual((await post("/api/screens/sizes", { screens: session.screens })).body, { count: 1, bytes: jpeg.length + 5000 });
  assert.deepEqual((await post("/api/screens/sizes", {})).body, { count: 0, bytes: 0 });

  const saved = await post("/api/meetings", { id: "mtg_live_0001", session, saveScreens: true }, { "X-Gloss-Lang": "en" });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual([saved.body.images, saved.body.screens], [1, 2]);
  const folder = path.join(library, saved.body.folder);
  assert.deepEqual(readdirSync(path.join(folder, "screens")), ["002.jpg"]);
  assert.match(readFileSync(path.join(folder, "screens.md"), "utf8"), /## Screen 2 · Roadmap[\s\S]*!\[Screen 2\]\(screens\/002\.jpg\)[\s\S]*<summary>Recognized text<\/summary>/);
  const image = await fetch(`${base}/api/meetings/mtg_live_0001/screens/002.jpg`);
  assert.deepEqual([image.status, image.headers.get("content-type"), (await image.arrayBuffer()).byteLength], [200, "image/jpeg", jpeg.length + 5000]);
  for (const bad of ["001.jpg", "..%2Fmeeting.json", "002.png"]) assert.equal((await fetch(`${base}/api/meetings/mtg_live_0001/screens/${bad}`)).status, 404, bad);
  assert.equal((await fetch(`${base}/api/meetings/mtg_nobody/screens/002.jpg`)).status, 404);

  // What was on the screens can be added to the documents, named after the meeting.
  const doc = await post("/api/meetings/mtg_live_0001/documents", {});
  assert.equal(doc.body.name, "Live one · 画面");
  assert.match(doc.body.text, /## 画面 2 · Roadmap[\s\S]*- Q2 launch[\s\S]*Roadmap\nQ1\nQ2/);
  assert.equal((await post("/api/meetings/mtg_live_0001/documents", {}, { "X-Gloss-Lang": "en" })).body.name, "Live one · Screens");
  assert.match((await post("/api/meetings/mtg_old_two/documents", {})).body.error, /没有画面/);
  assert.equal((await post("/api/meetings/mtg_nobody/documents", {})).status, 404);
});

test("A question about one meeting only reads that meeting", async () => {
  const stream = async (body) => {
    const res = await fetch(`${base}/api/meetings/ask`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return (await res.text()).split("\n\n").filter((l) => l.startsWith("data: ")).map((l) => JSON.parse(l.slice(6)));
  };
  const everywhere = (await stream({ question: "pilot Singapore" })).find((p) => p.type === "sources").sources;
  assert.ok(new Set(everywhere.map((s) => s.meetingId)).size >= 2);
  const one = (await stream({ question: "pilot Singapore", meetingId: "mtg_old_two" })).find((p) => p.type === "sources").sources;
  assert.ok(one.length >= 1);
  assert.deepEqual([...new Set(one.map((s) => s.meetingId))], ["mtg_old_two"]);
  // A meeting that says nothing about it answers without asking any model.
  const none = await stream({ question: "roadmap", meetingId: "mtg_old_two" });
  assert.deepEqual(none.find((p) => p.type === "sources").sources, []);
  assert.match(none.find((p) => p.type === "delta").delta, /^在这场会议里没有找到相关内容。/);
  assert.equal(none.at(-1).type, "done");
  const english = await fetch(`${base}/api/meetings/ask`, { method: "POST", headers: { "Content-Type": "application/json", "X-Gloss-Lang": "en" }, body: JSON.stringify({ question: "roadmap", meetingId: "mtg_old_two" }) });
  assert.match(await english.text(), /Nothing about this was found in this meeting\./);
  assert.match((await stream({ question: "pilot", meetingId: "mtg_nobody" })).at(-1).error, /这场会议不存在/);
});

test("Documents for one meeting are filed with it and leave when it is saved or discarded", async () => {
  const del = send("DELETE");
  // Documents of the tests above are out of the way first.
  for (const doc of (await get("/api/documents")).body) await del(`/api/documents/${doc.id}`);
  const kept = await post("/api/documents", { name: "Company facts", text: "Northline has 140 support agents." });
  const today = await post("/api/documents", { name: "Agenda: Q4 / pricing?", text: "1. Pricing\n2. Rollout plan", scope: "meeting" });
  const other = await post("/api/documents", { name: "Draft offer", text: "Offer: 79 dollars per seat.", scope: "meeting" });
  assert.deepEqual([kept.body.scope, today.body.scope, other.body.scope], [undefined, "meeting", "meeting"]);
  // A sample document is never one meeting's.
  assert.equal((await post("/api/documents", { name: "Sample", text: "A built-in sample.", builtin: true, scope: "meeting" })).body.scope, undefined);

  // "Keep": from this meeting's to one used in every meeting; nothing else can be set.
  assert.equal((await put(`/api/documents/${other.body.id}`, { scope: "library" })).body.scope, undefined);
  assert.equal((await put(`/api/documents/${other.body.id}`, { scope: "meeting" })).status, 400);
  assert.equal((await put("/api/documents/nobody", { scope: "library" })).status, 404);
  assert.deepEqual((await get("/api/documents")).body.map((d) => [d.name, d.scope]), [["Company facts", undefined], ["Agenda: Q4 / pricing?", "meeting"], ["Draft offer", undefined], ["Sample", undefined]]);

  // Saving the meeting files this meeting's documents in its folder, under names any system accepts.
  const at = Date.now() - 30_000;
  const session = { title: "With papers", utterances: [{ at, en: "Let us go through the agenda.", status: "final" }], screens: [], answers: [], checkpoints: [], minutes: null, speakers: {} };
  const saved = await post("/api/meetings", { id: "mtg_papers_001", session });
  assert.equal(saved.body.documents, 1);
  const folder = path.join(library, saved.body.folder);
  assert.deepEqual(readdirSync(path.join(folder, "documents")), ["Agenda Q4 pricing.md"]);
  assert.equal(readFileSync(path.join(folder, "documents", "Agenda Q4 pricing.md"), "utf8"), "1. Pricing\n2. Rollout plan");
  assert.deepEqual(getMeeting("mtg_papers_001").documents, [{ id: today.body.id, name: "Agenda: Q4 / pricing?", file: "documents/Agenda Q4 pricing.md", chars: 26 }]);
  // Saving again does not file it twice.
  await post("/api/meetings", { id: "mtg_papers_001", session });
  assert.deepEqual(readdirSync(path.join(folder, "documents")), ["Agenda Q4 pricing.md"]);

  // Saved, so out of the next meeting already: only the documents kept for every meeting remain.
  assert.deepEqual((await get("/api/documents")).body.map((d) => d.name), ["Company facts", "Draft offer", "Sample"]);
  // Clearing them when a meeting is discarded unsaved.
  await post("/api/documents", { name: "Scratch", text: "Notes nobody keeps.", scope: "meeting" });
  assert.equal((await del("/api/documents")).status, 400, "never every document at once");
  assert.deepEqual((await del("/api/documents?scope=meeting")).body, { removed: 1 });
  assert.deepEqual((await get("/api/documents")).body.map((d) => d.name), ["Company facts", "Draft offer", "Sample"]);
  assert.deepEqual((await del("/api/documents?scope=meeting")).body, { removed: 0 });
  // What was filed stays with the meeting.
  assert.equal(existsSync(path.join(folder, "documents", "Agenda Q4 pricing.md")), true);
});

test("UNC network paths are rejected for the library and path-traversal screen IDs are rejected on archive", async () => {
  const prev = process.env.GLOSS_LIBRARY_DIR;
  delete process.env.GLOSS_LIBRARY_DIR;
  try {
    for (const dirInput of ["\\\\fileserver\\share\\gloss", "/\\fileserver\\share\\gloss"]) {
      const unc = await put("/api/library", { dir: dirInput });
      assert.equal(unc.status, 400);
      assert.match(unc.body.error, /网络共享路径/);
    }
  } finally {
    process.env.GLOSS_LIBRARY_DIR = prev;
  }

  const saved = await post("/api/meetings", {
    id: "mtg_sec_screens_01",
    saveScreens: true,
    session: {
      title: "Screen bounds",
      utterances: [
        { at: Date.now(), en: "Check screen bounds.", zh: "检查屏幕边界。", status: "final" },
        { at: Date.now() + 1000, en: "Drafting translation.", zh: "半截未定", status: "translating" },
      ],
      screens: [
        { id: "../secrets", n: 1, status: "ready", title: "Bad", summary: "Bad", points: [] },
        { id: "scr_valid_001", n: "../../bad", status: "ready", title: "BadN", summary: "BadN", points: [] },
      ],
      answers: [], checkpoints: [], minutes: null, speakers: {},
    },
  });
  assert.equal(saved.status, 200);
  const meeting = getMeeting("mtg_sec_screens_01");
  assert.equal(meeting.utterances[0].zh, "检查屏幕边界。");
  assert.equal(meeting.utterances[1].zh, undefined);
  assert.equal(meeting.utterances[1].draftZh, "半截未定");
  assert.equal(meeting.screens.length, 1);
  assert.equal(meeting.screens[0].n, 1);
  assert.equal(meeting.screens[0].image, undefined);
  assert.equal(existsSync(path.join(library, saved.body.folder, "screens", "001.jpg")), false);
});

test("Two documents with one name are both filed, the number before the extension", async () => {
  const del = send("DELETE");
  for (const doc of (await get("/api/documents")).body) await del(`/api/documents/${doc.id}`);
  const meetingId = "mtg_twins_0001";
  for (const [name, text] of [
    ["agenda.txt", "Agenda from the shared drive."],
    ["agenda.txt", "Agenda from the email thread."],
    ["Agenda.TXT", "Agenda typed by hand, upper case."],
    ["Q1 Plan.pdf", "First plan for the quarter."],
    ["Q1 Plan.pdf", "Second plan for the quarter."],
  ])
    assert.equal((await post("/api/documents", { name, text, scope: "meeting", meetingId })).status, 200);
  const at = Date.now() - 30_000;
  const session = { title: "Twins", utterances: [{ at, en: "Two agendas today.", status: "final" }], screens: [], answers: [], checkpoints: [], minutes: null, speakers: {} };
  const saved = await post("/api/meetings", { id: meetingId, session });
  assert.equal(saved.body.documents, 5);
  const folder = path.join(library, saved.body.folder, "documents");
  assert.deepEqual(readdirSync(folder).sort(), ["Agenda (3).md", "Q1 Plan (2).md", "Q1 Plan.md", "agenda (2).md", "agenda.md"]);
  assert.deepEqual(
    getMeeting(meetingId).documents.map((d) => readFileSync(path.join(library, saved.body.folder, d.file), "utf8")),
    ["Agenda from the shared drive.", "Agenda from the email thread.", "Agenda typed by hand, upper case.", "First plan for the quarter.", "Second plan for the quarter."],
  );
  await post("/api/meetings", { id: meetingId, session });
  assert.equal(readdirSync(folder).length, 5, "saving again files nothing twice");
});

test("A meeting's documents are used in that meeting only, and leave with it when it is saved", async () => {
  const del = send("DELETE");
  for (const doc of (await get("/api/documents")).body) await del(`/api/documents/${doc.id}`);
  await post("/api/documents", { name: "Company facts", text: "Northline has 140 support agents." });
  // Left over from the meeting before: clearing them at the start of this one failed.
  await post("/api/documents", { name: "Old agenda", text: "Last week: the pilot budget.", scope: "meeting", meetingId: "mtg_before_0001" });
  await post("/api/documents", { name: "New agenda", text: "Today: the rollout plan.", scope: "meeting", meetingId: "mtg_today_00001" });
  const sources = async (route, body) => {
    const res = await fetch(base + route, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const events = (await res.text()).split("\n\n").filter((l) => l.startsWith("data: ")).map((l) => JSON.parse(l.slice(6)));
    return (events.find((p) => p.type === "sources")?.sources ?? []).map((s) => s.title.replace(/^\[D\d+\] /, ""));
  };
  const asked = await sources("/api/ask", { question: "What is the plan?", memory: [], meetingId: "mtg_today_00001" });
  assert.deepEqual(asked.sort(), ["Company facts", "New agenda"]);
  const briefed = await sources("/api/brief", { topic: "rollout plan pilot budget support agents", meetingId: "mtg_today_00001" });
  assert.ok(!briefed.includes("Old agenda"), briefed.join(", "));

  // Saving the meeting takes its documents out in the same request.
  const at = Date.now() - 30_000;
  const session = { title: "Today", utterances: [{ at, en: "The rollout plan is ready.", status: "final" }], screens: [], answers: [], checkpoints: [], minutes: null, speakers: {} };
  const saved = await post("/api/meetings", { id: "mtg_today_00001", session });
  assert.equal(saved.body.documents, 1);
  assert.deepEqual((await get("/api/documents")).body.map((d) => d.name).sort(), ["Company facts", "Old agenda"]);
});


test("A full path on Windows starts with a drive or is a network share; elsewhere it starts at /", () => {
  for (const good of ["C:\\Users\\Ana\\Meetings", "d:/meetings", "\\\\server\\share\\Gloss", "//server/share/Gloss"]) assert.equal(isFullPath(good, "win32"), true, good);
  for (const bad of ["/meetings", "\\meetings", "C:meetings", "meetings", ".\\here", "\\\\server"]) assert.equal(isFullPath(bad, "win32"), false, bad);
  for (const good of ["/home/ana/Meetings", "/Volumes/Shared/Gloss"]) assert.equal(isFullPath(good, "linux"), true, good);
  for (const bad of ["meetings", "./here", "~/Documents", "C:\\Users"]) assert.equal(isFullPath(bad, "darwin"), false, bad);
});

test("Only a step up leaves the library; a folder whose name starts with two dots is inside", () => {
  assert.equal(leavesRoot("..", path.posix), true);
  assert.equal(leavesRoot("../settings.json", path.posix), true);
  assert.equal(leavesRoot("..notes", path.posix), false);
  assert.equal(leavesRoot("..notes/2026", path.posix), false);
  assert.equal(leavesRoot("2026-10-12 1430 Pilot", path.posix), false);
  assert.equal(leavesRoot("", path.posix), false, "the library itself");
  assert.equal(leavesRoot("..\\data", path.win32), true);
  assert.equal(leavesRoot("..notes\\a", path.win32), false);
  assert.equal(leavesRoot("D:\\elsewhere", path.win32), true, "another drive");
});

test("A folder in the library whose name starts with two dots can be opened", async () => {
  const folder = path.join(library, "..notes");
  mkdirSync(folder, { recursive: true });
  const { wait, restore } = useFileManager("opened-dots");
  try {
    await openFolder(folder);
    assert.deepEqual(await wait(1), [`1|${realpathSync(folder)}`]);
  } finally {
    restore();
  }
});
