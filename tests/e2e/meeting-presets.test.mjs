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
