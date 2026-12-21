import test from "node:test";
import assert from "node:assert/strict";
import { classifyAnswerIntent, decideAnswerPolicy } from "../src/lib/answer-policy.mjs";
import { questionScreen } from "../src/lib/question-screen.mjs";
import { quickQuestions } from "../src/lib/quick-questions.mjs";
import { answerBudget } from "../server/answer-continuation.mjs";
import { askSystem } from "../server/prompts.mjs";

const ready = { id: "s1", at: 1, status: "ready" };
const pending = { id: "s2", at: 2, status: "pending", stored: true };
const screens = [ready, pending];
const automatic = { scene: "interview", automatic: true, screenOn: true, candidateScreen: ready };
const decide = (question, options) => decideAnswerPolicy({ ...automatic, question, ...options });

test("both shortcut languages select a pending screen and request the technical prompt without default web", () => {
  for (const scene of ["interview", "lecture"]) {
    const item = quickQuestions(scene).find(q => q.attach && q.mode === "reply");
    for (const question of item.question) {
      const candidateScreen = questionScreen(screens, { question, allowPendingAsset: true });
      const policy = decideAnswerPolicy({
        question, scene, mode: item.mode, screenOn: true, explicitAttach: item.attach,
        trialDefaultWeb: true, candidateScreen,
      });
      assert.deepEqual(policy, {
        intent: "solve", attachImage: true, useWebSearch: false, maxTokens: 1800, bindScreenId: "s2",
      });
      const prompt = askSystem({
        sceneId: scene, mode: item.mode, userLang: "zh", meetingLang: "en", quick: true,
        intent: policy.intent, web: policy.useWebSearch,
      });
      assert.match(prompt, /---REPLY---[\s\S]*---DETAIL---[\s\S]*---FOLLOWUPS---/);
      assert.doesNotMatch(prompt, /WEB RESULTS|---NOTES---/);
    }
  }
});

test("Only referenced stored captures may be selected before their summaries arrive", () => {
  const input = { question: "这道题怎么做？" };
  const optIn = { allowPendingAsset: true };
  assert.equal(questionScreen(screens, input), undefined);
  assert.equal(questionScreen(screens, { ...input, ...optIn }), pending);
  assert.equal(questionScreen(screens, input, optIn), pending);
  assert.equal(questionScreen([ready, { ...pending, stored: false }], input, optIn), undefined);
  assert.equal(questionScreen(screens, { question: "", screenId: pending.id }), undefined);
  assert.equal(questionScreen(screens, { question: "", screenId: pending.id }, optIn), pending);
  assert.equal(questionScreen(screens, { ...input, screenId: pending.id, excludeScreen: true }, optIn), undefined);
  assert.equal(questionScreen(screens, { ...input, at: 1 }, optIn), ready);
  assert.equal(questionScreen(screens, { question: "What did we agree about 2?" }, optIn), undefined);
  for (const question of ["上一页", "previous slide", "previous page", "diapositive précédente", "page précédente"])
    assert.equal(questionScreen(screens, { question }, optIn), ready);
  for (const question of ["这一页", "this slide", "this page", "cette page"])
    assert.equal(questionScreen(screens, { question }, optIn), pending);
  for (const status of ["skipped", "error"])
    assert.equal(questionScreen([ready, { ...pending, status }], input, optIn), ready);
});

test("Chinese, English and French problem references select the same card for policy and capture", () => {
  for (const question of [
    "这道题", "这题", "这个题", "题目", "算法", "代码", "函数", "接口", "报错", "复杂度", "状态转移", "架构图", "公式",
    "this problem", "this question", "this code", "this function", "this bug", "this query", "time complexity",
    "Walk me through your approach.", "Quelle est la complexité en temps ?", "Résoudre ce problème",
    "Pourquoi cette fonction échoue-t-elle ?", "Expliquez-moi votre approche.", "Optimiser cette requête",
  ]) {
    assert.equal(questionScreen([ready], { question }), ready, question);
    assert.deepEqual(classifyAnswerIntent({ question }), { intent: "solve", problemOrVisualRef: true }, question);
    assert.deepEqual(decide(question, { trialDefaultWeb: true }), {
      intent: "solve", attachImage: true, useWebSearch: false, maxTokens: 1800, bindScreenId: ready.id,
    }, question);
  }
});

test("Grounded answers do not send a recent screen on a CV, HR, terms or meeting-history question", () => {
  for (const question of [
    "介绍你做过的推荐系统", "以前的项目里怎么设计接口？", "为什么从上家离职", "你的薪资预期？",
    "合同能承诺 99.99% SLA 吗", "这个接口的报价是多少？", "会上决定用哪个算法？", "我们刚才讨论了哪个算法？",
    "你之前是如何设计这个系统的？", "结合简历介绍你做过的算法项目", "What was your salary figure?",
    "Why did you leave your previous company?", "Tell me about a time you implemented an algorithm.",
    "Pourquoi avez-vous quitté votre entreprise ?", "Quel est votre salaire actuel ?",
  ]) {
    assert.deepEqual(decide(question, { candidateScreen: { ...ready, at: Date.now() } }), {
      intent: "grounded", attachImage: false, useWebSearch: false, maxTokens: 850, bindScreenId: null,
    }, question);
  }
  assert.equal(decide("Why did you leave?", { explicitAttach: true }).attachImage, false);
  assert.equal(decide("Why did you leave?", { automatic: false, explicitAttach: true }).attachImage, true);
});

test("A design task alone needs no screenshot, while technical and visual references can use it", () => {
  for (const question of ["如何设计一个推荐系统", "Design a distributed cache.", "Comment concevoir un système de recommandation ?"])
    assert.deepEqual(decide(question), {
      intent: "solve", attachImage: false, useWebSearch: false, maxTokens: 1800, bindScreenId: null,
    }, question);
  for (const question of [
    "这道题先说说你的思路", "这个函数为什么超时", "请解读这个图表", "Explain this chart.",
    "Why did you choose this algorithm?", "How would you improve the user experience of this function?",
    "Comment améliorer l’expérience utilisateur de cette fonction ?",
  ]) {
    assert.equal(decide(question).intent, "solve");
    assert.equal(decide(question).attachImage, true);
  }
  for (const question of ["这一页讲了什么？", "What's on the screen?", "Que montre cette diapositive ?"]) {
    assert.equal(decide(question).intent, "grounded");
    assert.equal(decide(question).attachImage, true);
  }
  assert.equal(decide("What's your approach?").attachImage, true);
  assert.equal(decide("What's your approach?", { candidateScreen: null }).attachImage, false);
  assert.equal(decide("What's your approach to teamwork?").attachImage, false);
});

test("Only an explicit request to use experience for the problem selects the mixed track", () => {
  for (const question of [
    "结合你以前的项目，讲讲这里怎么优化",
    "结合你的项目经验，给这道题一个解法",
    "Using your past experience, how would you optimize this query?",
    "D’après vos projets précédents, comment optimiser cette requête ?",
  ]) {
    assert.deepEqual(decide(question), {
      intent: "mixed", attachImage: true, useWebSearch: false, maxTokens: 1800, bindScreenId: ready.id,
    }, question);
    assert.equal(decide(question, { explicitSolve: true }).intent, "solve");
  }
  assert.equal(decide("结合你以前的项目谈谈真实经历").intent, "grounded");
});

test("Every capture guard applies to automatic answers, including forced solves and manual overrides", () => {
  for (const options of [
    { excludeScreen: true }, { screenOn: false }, { choosingCrop: true }, { manualScreenCapture: true },
    { screenMode: "local" }, { privacy: true }, { modelSupportsVision: false }, { explicitAttach: false },
  ]) {
    const policy = decide("这道题", { explicitSolve: true, explicitAttach: true, ...options });
    assert.equal(policy.attachImage, false, JSON.stringify(options));
  }
  assert.equal(decide("这题", { excludeScreen: true }).bindScreenId, null);
  assert.equal(decide("这题", { modelSupportsVision: false }).bindScreenId, ready.id);
  assert.equal(decide("这题", { candidateScreen: null }).bindScreenId, null);
  const local = decide("这题", { privacy: true, localVisionAllowed: true, webRequested: true });
  assert.equal(local.attachImage, true);
  assert.equal(local.useWebSearch, false);
});

test("Web requests override the trial default except in privacy mode", () => {
  const trial = { trialDefaultWeb: true };
  assert.equal(decide("What happened?", trial).useWebSearch, true);
  assert.equal(decide("What happened?", { ...trial, webRequested: false }).useWebSearch, false);
  assert.equal(decide("这题", trial).useWebSearch, false);
  assert.equal(decide("这题", { ...trial, webRequested: true }).useWebSearch, true);
  assert.equal(decide("这题", { ...trial, webRequested: true, privacy: true }).useWebSearch, false);
  const forced = decide("介绍你做过的推荐系统", { ...trial, screenOn: false, explicitSolve: true });
  assert.equal(forced.intent, "solve");
  assert.equal(forced.useWebSearch, false);
});

test("First and continuation calls share the output budget, including the old positional API", () => {
  assert.equal(answerBudget("reply", false, false), 850);
  assert.equal(answerBudget("explain", false, true), 1100);
  for (const [question, options, expected] of [
    ["上家离职原因", {}, 850], ["上家离职原因", { webRequested: true }, 900],
    ["会议内容", { mode: "explain" }, 1100], ["这题", { mode: "explain" }, 1500],
    ["这题", { mode: "addressed" }, 500], ["这题", {}, 1800],
    ["结合以往经验分析这道题", {}, 1800], ["会议内容", { deep: true }, 1800],
    ["这题", { deep: true, webRequested: true }, 2400],
  ]) {
    const { intent, maxTokens, useWebSearch } = decide(question, options);
    assert.equal(maxTokens, expected);
    assert.equal(answerBudget(options.mode ?? "reply", !!options.deep, useWebSearch, intent), expected);
  }
});
