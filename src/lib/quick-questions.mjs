// The quick questions under the question box: one tap during a meeting beats
// typing a prompt. Each mode has its own six; the first three are always on
// show and the rest sit under "More". A question's `mode` is how it is asked,
// whatever tab the box is on ("How do I answer this?" in a lecture drafts a
// reply although the box defaults to explaining).
import { normalizeScene } from "./scenes.mjs";

/**
 * @typedef {{ id: string, label: [string, string], question: [string, string],
 *   mode: "reply" | "explain", attach?: boolean }} QuickQuestion
 */

/** How many are always shown; the others are under "More". */
export const QUICK_SHOWN = 3;

/** @type {Record<string, QuickQuestion[]>} */
export const QUICK_QUESTIONS = {
  general: [
    { id: "reply", label: ["我该怎么说？", "What should I say?"], question: ["根据刚才的讨论，我现在该怎么回应？", "Based on what was just said, how should I reply now?"], mode: "reply" },
    { id: "missed", label: ["我错过了什么？", "What did I miss?"], question: ["最近几分钟讲了什么？我可能错过了哪些要点？", "What was covered in the last few minutes and what key points did I miss?"], mode: "explain" },
    { id: "screen", label: ["这页讲什么？", "What's on screen?"], question: ["当前画面的重点是什么？", "What are the key points of the current screen?"], mode: "explain", attach: true },
    { id: "terms", label: ["解释术语", "Explain terms"], question: ["解释刚才提到的专业术语、缩写和数字。", "Explain the jargon, acronyms, and numbers just mentioned."], mode: "explain" },
    { id: "followup", label: ["可以追问什么？", "What could I ask?"], question: ["给我 3 个可以追问对方的问题，用会议语言写出来，并附上中文意思。", "Give me 3 follow-up questions I could ask, in the meeting language, each with a translation."], mode: "explain" },
    { id: "recap", label: ["到目前为止", "Recap so far"], question: ["总结到目前为止的会议：讨论了什么、做了哪些决定、还有哪些待办和未决问题？", "Summarize the meeting so far: topics, decisions, action items, and open questions."], mode: "explain" },
  ],
  lecture: [
    { id: "slide", label: ["这页讲什么？", "Explain this slide"], question: ["用通俗的话讲解当前这页课件：核心概念、推导思路和要点。", "Explain the current slide in plain words: the core concept, the reasoning and the key points."], mode: "explain", attach: true },
    { id: "last-part", label: ["没听懂刚才那段", "Explain the last part"], question: ["刚才老师讲的那一段我没听懂，请用简单的话重新解释，分清老师的原话和补充解释。", "I didn't follow the last part. Explain it again simply, keeping what the lecturer said apart from extra background."], mode: "explain" },
    { id: "formulas", label: ["解释术语与公式", "Terms & formulas"], question: ["解释刚才出现的专业术语和公式：每个符号是什么意思，公式在说什么。", "Explain the terms and formulas just mentioned: what each symbol means and what the formula says."], mode: "explain" },
    { id: "takeaways", label: ["本节重点是什么？", "Key takeaways so far"], question: ["到目前为止，这节课的核心概念是什么？老师强调了哪些重点、可能的考点？", "What are the core concepts so far, and what did the lecturer stress or hint might be on the exam?"], mode: "explain" },
    { id: "class-answer", label: ["屏幕上这题怎么答？", "Solve what's on screen"], question: ["屏幕上这道题，我在课堂上该怎么简短讲清思路？再给我具体步骤。", "How can I briefly explain my approach to this problem on screen in class? Then show the steps."], mode: "reply", attach: true },
    { id: "quiz", label: ["出 2 道题考考我", "Quiz me on this"], question: ["根据刚才讲的内容出 2 道小题考考我，答案和解析放在最后。", "Give me 2 short questions on what was just taught, with the answers and explanations at the end."], mode: "explain" },
  ],
  presentation: [
    { id: "short-reply", label: ["这题怎么简短答？", "Short Q&A reply"], question: ["听众刚才的提问，我该怎么用三句话以内简短回答？紧扣当前这页和我已经讲过的内容。", "How do I answer the audience's last question in at most three sentences, tied to the current slide and what I've covered?"], mode: "reply" },
    { id: "skipped", label: ["这页还差哪点没讲？", "What did I skip here?"], question: ["对照这页的讲稿要点和我刚才说的话，还有哪些要点没讲到？", "Comparing this slide's cues with what I just said, which points haven't I covered yet?"], mode: "explain" },
    { id: "bridge", label: ["帮我顺一句过渡话", "Bridge to next slide"], question: ["帮我想一句自然的过渡话，从这页过渡到下一页。", "Give me one natural sentence to bridge from this slide to the next."], mode: "reply" },
    { id: "real-question", label: ["听众真正关心什么？", "What are they really asking?"], question: ["听众刚才这个问题背后真正关心的是什么？我该抓住哪个重点回应？", "What is the audience really asking about behind that question, and which point should my answer focus on?"], mode: "explain" },
    { id: "data", label: ["用数据支撑怎么说？", "Back this up with data"], question: ["用我资料里的具体数据支撑我刚才的观点，该怎么说？", "How can I back up my last point with specific figures from my materials?"], mode: "reply" },
    { id: "qa-recap", label: ["总结刚才的提问", "Recap Q&A so far"], question: ["总结到目前为止听众提了哪些问题、我是怎么回应的、还有哪些需要会后补充。", "Summarize the audience's questions so far, how I answered, and what I need to follow up on."], mode: "explain" },
  ],
  interview: [
    { id: "cv", label: ["按简历怎么答？", "Answer from my CV"], question: ["面试官刚才的问题，按我简历里的真实经历该怎么答？", "How should I answer the interviewer's last question using real experience from my CV?"], mode: "reply" },
    { id: "star", label: ["给个项目例子", "Give a STAR example"], question: ["从我的资料里找一个真实的项目例子，用 STAR（情境、任务、行动、结果）回答刚才的问题。", "Give me a real project example from my documents to answer the last question, using STAR (situation, task, action, result)."], mode: "reply" },
    { id: "testing", label: ["看屏讲思路", "Solve what's on screen"], question: ["针对屏幕上这道题的考点，我该怎么向面试官讲清思路？再给我具体解法。", "How should I explain my approach to this problem on screen, highlighting what the interviewer is testing? Then show the solution."], mode: "reply", attach: true },
    { id: "ask-back", label: ["这个问题怎么追问/反问？", "Good questions for them"], question: ["结合这个岗位和刚才的对话，给我 3 个可以反问面试官的好问题，用会议语言写出来，并附上中文意思。", "Based on the role and the conversation, give me 3 good questions to ask the interviewer, in the meeting language, each with a translation."], mode: "explain" },
    { id: "shorter", label: ["换个更简短的说法", "Make it shorter"], question: ["把我对刚才这个问题的回答换成更简短的说法。", "Give me a shorter way to answer the last question."], mode: "reply" },
    { id: "pivot", label: ["如果我不会怎么接话？", "Honest pivot reply"], question: ["如果我不会这个问题，怎样诚实又得体地接话，并引到我真实做过的相关经历？", "If I don't know this one, how can I respond honestly and gracefully, and pivot to related experience I really have?"], mode: "reply" },
  ],
  business: [
    { id: "docs", label: ["核对资料怎么回？", "Reply from our docs"], question: ["对方刚才的问题，严格按我们资料里的价格、条款和功能该怎么回答？", "How should I answer their last question strictly from our documented prices, terms and features?"], mode: "reply" },
    { id: "hold", label: ["拿不准怎么缓兵？", "Polite follow-up reply"], question: ["这个问题资料里没写或我拿不准，怎样得体地回应，并承诺会后核实再书面确认？", "This isn't in our documents or I'm not sure. How do I respond politely and promise to confirm in writing after the call?"], mode: "reply" },
    { id: "read-slide", label: ["这页数据怎么解读？", "Read this slide"], question: ["当前画面上的数据和条款怎么解读？对我们有什么影响？", "How should I read the figures and terms on the current screen, and what do they mean for us?"], mode: "explain", attach: true },
    { id: "concern", label: ["客户核心顾虑是什么？", "Their main concern"], question: ["到目前为止，客户最核心的诉求和顾虑是什么？", "So far, what are the client's core needs and concerns?"], mode: "explain" },
    { id: "qualify", label: ["可以追问客户什么？", "Questions to qualify"], question: ["给我 3 个可以追问客户、弄清需求和预算的问题，用会议语言写出来，并附上中文意思。", "Give me 3 questions to ask the client to clarify their needs and budget, in the meeting language, each with a translation."], mode: "explain" },
    { id: "agreed", label: ["汇总目前已达成共识", "Agreed points so far"], question: ["汇总到目前为止双方已达成的共识、待确认的条款和下一步。", "Summarize what both sides have agreed so far, the terms still to confirm and the next steps."], mode: "explain" },
  ],
};

/** The six quick questions of a mode (earlier ids count as their mode). */
export const quickQuestions = (scene) => QUICK_QUESTIONS[normalizeScene(scene)];
