import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, fakeProvider, launchBrowser, openApp, startGloss } from "./helpers.mjs";
import { startInvitePwa } from "./invite-pwa.mjs";

const browser = await launchBrowser();
const options = { skip: !browser && "no Chrome, Edge or Playwright Chromium", timeout: 90_000 };
test.after(cleanup);

const firstNote = "Backend engineer, final round.";
const secondNote = "Platform engineer, technical round.";
const pref = "Focus on what I did";

async function saveAs(page, button, name) {
  await page.getByRole("button", { name: button, exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Save setup as a preset" });
  await editor.getByRole("textbox", { name: "Preset name" }).fill(name);
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await editor.waitFor({ state: "hidden" });
  return page.getByRole("button", { name, exact: true });
}

function pressed(page, name) {
  return page.getByRole("button", { name, exact: true, pressed: true });
}

function choice(page, group, name, checked) {
  return page.getByRole("radiogroup", { name: group, exact: true }).getByRole("radio", { name, exact: true, checked });
}

for (const web of [false, true]) {
  test(`${web ? "Web App" : "Local build"} saves, applies and manages personalized meeting presets`, options, async t => {
    const gloss = web ? null : await startGloss(await fakeProvider());
    if (gloss) t.after(gloss.stop);
    const url = gloss?.url ?? await startInvitePwa(t);
    const { page, close } = await openApp(browser, url, { uiLang: "en", ...(web && { width: 390, height: 780 }) });
    t.after(close);

    if (web) {
      await page.getByRole("button", { name: "Skip the guide" }).click();
      await page.getByRole("dialog", { name: "Welcome to Gloss" }).waitFor({ state: "hidden" });
    }
    await page.getByRole("heading", { name: "My presets" }).waitFor();
    await page.getByRole("radio", { name: /^Interview\b/ }).click();
    const background = page.getByRole("textbox", { name: "Role and round (optional)" });
    await background.fill(firstNote);
    const capsule = page.getByRole("button", { name: pref, exact: true });
    await capsule.click();
    await capsule.click();
    assert.equal((await background.inputValue()).split(pref).length, 2);
    await choice(page, "Reply length", "Detailed").click();
    await choice(page, "Reply length", "Detailed", true).waitFor();
    await choice(page, "Default answer mode", "Explain").click();
    await choice(page, "Default answer mode", "Explain", true).waitFor();
    if (!web) {
      await choice(page, "Audio source", "Online meeting").click();
      await page.getByRole("switch", { name: "Read the shared screen" }).click();
    }
    await saveAs(page, "Save current setup", "Technical interview");
    await pressed(page, "Technical interview").waitFor();

    await background.fill(secondNote);
    await choice(page, "Reply length", "Concise").click();
    await choice(page, "Reply length", "Concise", true).waitFor();
    await choice(page, "Default answer mode", "Reply").click();
    await choice(page, "Default answer mode", "Reply", true).waitFor();
    if (!web) await choice(page, "Audio source", "In person").click();
    await saveAs(page, "Save as…", "Platform interview");
    await pressed(page, "Platform interview").waitFor();
    await page.getByRole("button", { name: "Technical interview", exact: true }).click();
    await pressed(page, "Technical interview").waitFor();
    assert.match(await background.inputValue(), /Backend engineer, final round\.[\s\S]*Focus on what I did/);
    await choice(page, "Reply length", "Detailed", true).waitFor();
    await choice(page, "Default answer mode", "Explain", true).waitFor();
    if (!web) {
      await choice(page, "Audio source", "Online meeting", true).waitFor();
      await page.getByRole("switch", { name: "Read the shared screen", checked: true }).waitFor();
    }

    await choice(page, "Reply length", "Balanced").click();
    const update = page.getByRole("button", { name: "Update preset", exact: true });
    await update.click();
    await update.waitFor({ state: "hidden" });
    await page.reload({ waitUntil: "networkidle" });
    await pressed(page, "Technical interview").waitFor();
    await choice(page, "Reply length", "Balanced", true).waitFor();
    assert.match(await background.inputValue(), /Focus on what I did/);
    if (!web) await page.getByRole("switch", { name: "Read the shared screen", checked: true }).waitFor();

    await page.getByRole("button", { name: "Manage Technical interview" }).click();
    await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
    const rename = page.getByRole("dialog", { name: "Rename preset" });
    await rename.getByRole("textbox", { name: "Preset name" }).fill("Final round");
    await rename.getByRole("button", { name: "Save", exact: true }).click();
    await pressed(page, "Final round").waitFor();

    await page.locator("header").getByRole("button", { name: "Settings", exact: true }).click();
    const settings = page.getByRole("dialog", { name: "Settings" });
    await settings.getByRole("button", { name: "My presets", exact: true }).click();
    await settings.getByRole("button", { name: "Manage Final round" }).click();
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
    const deletion = page.getByRole("dialog", { name: "Delete preset" });
    await deletion.getByRole("button", { name: "Delete", exact: true }).click();
    await deletion.waitFor({ state: "hidden" });
    await page.reload({ waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Platform interview", exact: true, pressed: false }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Final round", exact: true }).count(), 0);
  });
}

test("saving a preset includes a reply length change still in flight", options, async t => {
  const gloss = await startGloss(await fakeProvider());
  t.after(gloss.stop);
  const { page, close } = await openApp(browser, gloss.url, { uiLang: "en" });
  t.after(close);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  t.after(release.resolve);
  await page.route("**/api/config", async route => {
    const request = route.request();
    if (request.method() === "PUT" && request.postDataJSON().replyStyle === "detailed") {
      entered.resolve();
      await release.promise;
    }
    await route.continue();
  });
  await choice(page, "Reply length", "Detailed").click();
  await entered.promise;
  await page.getByRole("button", { name: "Save current setup", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Save setup as a preset" });
  await editor.getByRole("textbox", { name: "Preset name" }).fill("Queued setup");
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  release.resolve();
  await pressed(page, "Queued setup").waitFor();
  const config = await gloss.api("/api/config");
  assert.equal(config.presets[0]?.replyStyle, "detailed");
  assert.equal(config.replyStyle, "detailed");
});

test("the local answer route sends interview style and background to the model", options, async t => {
  const provider = await fakeProvider();
  const gloss = await startGloss(provider, { scene: "interview", sceneNote: pref, replyStyle: "detailed" });
  t.after(gloss.stop);
  const result = await fetch(gloss.url + "/api/ask", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Gloss-Lang": "en" },
    body: JSON.stringify({ question: "Why do you want this role?", mode: "reply" }),
  });
  assert.match(await result.text(), /"type":"done"/);
  const payload = provider.to("/chat/completions").at(-1)?.body;
  const system = payload?.messages[0]?.content;
  assert.match(system, /SPOKEN REPLY:/);
  assert.match(system, /Under 160 words in total/);
  assert.ok(!system.includes(pref));
  assert.match(JSON.stringify(payload.messages.slice(1)), /MEETING CONTEXT.*Focus on what I did/);
});

for (const web of [false, true]) {
  test(`${web ? "Web App" : "Local build"} exposes always-visible languages, understood chips, and bulk glossary import`, options, async t => {
    const gloss = web ? null : await startGloss(await fakeProvider());
    if (gloss) t.after(gloss.stop);
    const url = gloss?.url ?? await startInvitePwa(t);
    const { page, close } = await openApp(browser, url, { uiLang: "en", ...(web && { width: 390, height: 780 }) });
    t.after(close);

    if (web) {
      await page.getByRole("button", { name: "Skip the guide" }).click();
      await page.getByRole("dialog", { name: "Welcome to Gloss" }).waitFor({ state: "hidden" });
    }

    // 1. Always-visible Languages and translation card (no <details> click required)
    const meetingLang = page.getByRole("combobox", { name: "Meeting language" });
    const myLang = page.getByRole("combobox", { name: "My language" });
    await meetingLang.waitFor();
    await myLang.waitFor();
    if (web) await myLang.selectOption("zh");
    const translationGroup = page.getByRole("radiogroup", { name: "Translation", exact: true });
    await translationGroup.getByRole("radio", { name: /^Translate into Simplified Chinese/, checked: true }).waitFor();

    // Switching meeting language to Auto-detect opens "Languages I understand" chips inline
    await meetingLang.selectOption("auto");
    const frenchChip = page.getByRole("button", { name: "French", exact: true });
    await frenchChip.waitFor();
    await frenchChip.click();
    await pressed(page, "French").waitFor();

    // Changing My language updates translation card label immediately
    await myLang.selectOption("en");
    await translationGroup.getByRole("radio", { name: /^Translate into English/ }).waitFor();

    // 2. Explicit Glossary terms card: save a preset, bulk paste into preset vs global
    await saveAs(page, "Save current setup", "ML Lecture");
    const glossaryCard = page.locator("[data-glossary-card]");
    await glossaryCard.waitFor();
    await glossaryCard.getByRole("button", { name: "Bulk paste", exact: true }).click();
    await glossaryCard.getByRole("textbox", { name: "Paste glossary terms" }).fill("Backpropagation = 反向传播\nEpoch：训练轮次\nLoss\t损失函数");
    await glossaryCard.getByRole("button", { name: "Import", exact: true }).click();
    await glossaryCard.getByText("3 active terms", { exact: true }).waitFor();
    await glossaryCard.getByRole("button", { name: "Preset (3)", exact: true }).click();
    await glossaryCard.getByText("Backpropagation").waitFor();
    await glossaryCard.getByRole("button", { name: "Global (0)", exact: true }).click();
    await page.reload({ waitUntil: "networkidle" });
    await pressed(page, "French").waitFor();
    await page.locator("[data-glossary-card]").getByText("3 active terms", { exact: true }).waitFor();
  });
}

test("Local build extracts glossary candidates for checkable review before saving and isolates by preset", options, async t => {
  const provider = await fakeProvider();
  provider.glossary = () => [
    { term: "Eigenvalue", translation: "特征值", definition: "Scalar factor of an eigenvector" },
    { term: "Misextracted", translation: "误提词", definition: "Should be unchecked" },
  ];
  const gloss = await startGloss(provider, { autoGlossary: false });
  t.after(gloss.stop);
  const { page, close } = await openApp(browser, gloss.url, { uiLang: "en" });
  t.after(close);

  await saveAs(page, "Save current setup", "Linear Algebra");
  await page.getByLabel("Upload documents").setInputFiles({
    name: "linalg.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Eigenvalue and eigenvector decomposition."),
  });
  await page.locator("[data-document]").filter({ hasText: "linalg.txt" }).waitFor({ timeout: 20_000 });

  const glossaryCard = page.locator("[data-glossary-card]");
  await glossaryCard.getByRole("button", { name: "Extract from docs", exact: true }).click();
  const review = page.locator("[data-glossary-review]");
  await review.waitFor({ timeout: 20_000 });
  assert.equal(await review.getByRole("checkbox", { name: "Select Eigenvalue" }).isChecked(), true);
  assert.equal(await review.getByRole("checkbox", { name: "Select Misextracted" }).isChecked(), true);

  await review.getByRole("checkbox", { name: "Select Misextracted" }).uncheck();
  await review.getByRole("textbox", { name: "Translation for Eigenvalue" }).fill("本征值");
  await review.getByRole("button", { name: "Save selected (1)", exact: true }).click();
  await review.waitFor({ state: "hidden" });

  await glossaryCard.getByText("1 active term", { exact: true }).waitFor();
  const savedTerms = (await gloss.api("/api/glossary")).entries;
  assert.equal(savedTerms.length, 1);
  assert.equal(savedTerms[0].term, "Eigenvalue");
  assert.equal(savedTerms[0].translation, "本征值");

  // Switching to another preset hides Linear Algebra's preset-scoped term
  await page.getByRole("radio", { name: /^Interview\b/ }).click();
  await saveAs(page, "Save as…", "Interview Sync");
  await glossaryCard.getByText("0 active terms", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Linear Algebra", exact: true }).click();
  await glossaryCard.getByText("1 active term", { exact: true }).waitFor();
});
