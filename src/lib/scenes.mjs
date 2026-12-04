// Session modes ("scenes"): who the user is in the meeting, what a new
// meeting of that kind starts with (automatic answers, the question box), how
// the prompts pitch answers, running notes, briefs and minutes, and the words
// the interface uses for them. Shared by the server (prompts) and the browser
// (setup, question box, minutes).
//
// The ids are stored in settings.json and in saved meetings. "client" and
// "internal" come from earlier versions; they are read as "business" and
// "general", and stored meetings keep whatever they were saved with.

/**
 * @typedef {[string, string]} Text Chinese, then English.
 * @typedef {{ title: Text, summary: Text, decisions: Text, actions: Text, open: Text, email: Text, noActions: Text }} MinutesHeadings
 * @typedef {{ summary: string, decisions: string, actions: string, open: string, email: string }} MinutesRules
 * @typedef {{
 *   label: string, labelEn: string, subtitle: string, subtitleEn: string, hint: string, hintEn: string,
 *   autoAnswer: boolean, ask: "reply" | "explain", emailOnDemand?: boolean, role: string,
 *   background: { title: Text, placeholder: Text }, documents: Text, headings: MinutesHeadings,
 *   reply: string, replyLength: string, replyWords: number,
 *   quick?: (M: string, U: string) => string,
 *   notes: string, condense: string,
 *   prep: (M: string, U: string) => string[],
 *   minutes: (U: string) => MinutesRules,
 * }} Scene
 */

const GENERAL_ACTIONS = (U) =>
  `every agreed commitment or explicit request with an owner (do not list unconfirmed proposals as agreed commitments; mark unconfirmed requests clearly in task), in ${U}`;

/** @type {Record<string, Scene>} */
export const SCENES = {
  general: {
    label: "通用会议",
    labelEn: "General",
    subtitle: "日常讨论与例会，不做特别假设，最省心。",
    subtitleEn: "Everyday calls and syncs, with no special assumptions.",
    hint: "默认只在点到你时提醒；需要回答或解释时随时提问。",
    hintEn: "Alerts you when addressed; ask for a reply or explanation anytime.",
    autoAnswer: false,
    ask: "reply",
    role: "",
    background: {
      title: ["会议背景（可选）", "Background (optional)"],
      placeholder: [
        "你的角色、参会人是谁、想讨论什么。例如：和产品、设计同步下周发版计划。",
        "Your role, who is joining, and what this call is about. e.g. Syncing next week's release plan with product and design.",
      ],
    },
    documents: [
      "拖入本次相关的文档、表格或幻灯片，Gloss 会从中提取术语并作为回答依据。",
      "Drop docs, spreadsheets or slides to build a glossary and ground answers.",
    ],
    headings: {
      title: ["会后整理", "Meeting minutes"],
      summary: ["概要", "Summary"],
      decisions: ["决定", "Decisions"],
      actions: ["行动项", "Action items"],
      open: ["待解决", "Open questions"],
      email: ["跟进邮件", "Follow-up email"],
      noActions: ["没有明确的待办。", "No clear action items."],
    },
    reply: "",
    replyLength: "2-4 sentences",
    replyWords: 170,
    notes: 'Start a bullet with "✓ " for a decision and with "→ " for an action item (who does what, by when).',
    condense: "Preserve timestamps, speaker IDs, commitments, owners, deadlines, decisions, uncertainty and open questions.",
    prep: (M, U) => [
      "Where things stand: 2-4 bullets on what was discussed and agreed before, with dates.",
      "Open items: action items and open questions still pending, with owners and due dates.",
      "Key facts and numbers to have at hand, from the passages and the documents.",
      `Likely questions and good answers: 3-5 questions the others may ask; for each, the answer as one sentence in ${M} followed by its meaning in ${U}.`,
      `Useful phrases: 3-5 short phrases in ${M} for this meeting, each with its meaning in ${U}.`,
    ],
    minutes: (U) => ({
      summary: `3-6 bullet sentences in ${U}: what was discussed and concluded, with the exact numbers, prices, dates and names.`,
      decisions: `only what was actually agreed, in ${U}; [] if nothing was.`,
      actions: GENERAL_ACTIONS(U),
      open: `questions that were raised but not answered, in ${U}; [] if none.`,
      email: "a short follow-up email from the user to the other participants: thanks, the key points and numbers, what was agreed, next steps with owners and dates.",
    }),
  },
  interview: {
    label: "求职面试",
    labelEn: "Interview",
    subtitle: "你是候选人：紧扣简历与真实经历作答，兼顾桌面隐蔽提词。",
    subtitleEn: "You are the candidate: first-person answers strictly from your real experience.",
    hint: "面试官提问后自动准备「一句核心结论 + 经历要点」，绝不编造履历。",
    hintEn: "Drafts a direct takeaway plus key points from your docs for every question.",
    autoAnswer: true,
    ask: "reply",
    role: "This is a job interview and the user is the candidate.",
    background: {
      title: ["面试岗位与轮次（可选）", "Role and round (optional)"],
      placeholder: [
        "应聘公司、岗位与本轮侧重。例如：Stripe 后端工程师二面，偏分布式系统设计与过往项目深挖。",
        "Company, role and interview focus. e.g. Second-round backend engineer interview, focusing on system design and past projects.",
      ],
    },
    documents: [
      "拖入你的简历、岗位描述（JD）和项目总结：所有回答只引用你真实的经历与数字。",
      "Drop your resume, the job description and project notes so every answer stays true to your experience.",
    ],
    headings: {
      title: ["面试复盘记录", "Interview debrief"],
      summary: ["面试整体回顾", "Overview"],
      decisions: ["面试官关注点与岗位信息", "Interviewer signals & role notes"],
      actions: ["后续流程与待办", "Next steps"],
      open: ["待复盘薄弱题", "Questions to refine"],
      email: ["面试感谢信", "Thank-you note"],
      noActions: ["没有提到后续流程。", "No next steps were mentioned."],
    },
    reply:
      "This is a job interview and the user is the candidate. Answer in the first person, confident and specific. Use only experience found in the REFERENCE DOCUMENTS (the user's CV, the job description, project notes) or said by the user (ME) in this interview; never invent employers, titles, dates, numbers, projects or skills. If the documents hold no fitting example, give an honest, graceful bridge instead: how the user would approach it, or the closest experience they really have.",
    replyLength: "3-5 sentences, telling one real experience in STAR order (situation, task, action, result)",
    replyWords: 230,
    quick: (M) =>
      `FORMAT: first print ---REPLY--- on its own line, then one direct sentence in ${M}: the core of the answer, which the user can say right away. Then print ---NOTES--- on its own line and exactly three short bullets in ${M}, each a keyword or short phrase from the user's real experience in the documents (situation, action, result with its number), so the user can glance at them and answer in their own words instead of reading aloud. If the documents hold no fitting experience, make the sentence an honest bridge and the bullets what the user can truthfully draw on. Under 90 words.`,
    notes:
      'These are interview notes. Start a bullet with "? " for a question the interviewer asked, followed by the gist of the user\'s answer; write what the interviewer revealed about the role, the team, its challenges or the hiring process as plain bullets. Do not look for decisions.',
    condense: "Preserve timestamps, speaker IDs, each question asked with the gist of the answer, what was learned about the role and the team, and the next steps.",
    prep: (M, U) => [
      "What this role assesses: 2-4 bullets from the job description, the topic and the documents.",
      `Likely questions with STAR outlines: 4-6 questions in ${M}; for each, a STAR outline in ${U} (situation, task, action, result with its number) drawn only from the user's real experience in the documents, or a note that the documents hold no fitting example.`,
      `Weak spots: 1-3 areas the documents do not cover, each with an honest bridging line in ${M} and its meaning in ${U}.`,
      `Questions to ask the interviewer: 3 questions in ${M}, each with its meaning in ${U}.`,
      `Useful phrases: 3-5 short phrases in ${M} for this interview, each with its meaning in ${U}.`,
    ],
    minutes: (U) => ({
      summary: `3-6 bullet sentences in ${U}: an overview of the interview: the topics and questions covered and how the user answered, with the exact names, numbers and dates.`,
      decisions: `what the interviewer focused on and what was learned about the role, the team, its challenges and the process, in ${U}; [] if nothing.`,
      actions: `the next steps in the hiring process and anything the user should send or prepare, with an owner, in ${U}`,
      open: `questions the user should refine before the next round: answers that were weak, incomplete or hesitant, in ${U}; [] if none.`,
      email: "a short thank-you note from the user to the interviewer(s), in the first person, that naturally recalls one or two points from the conversation; never invent facts.",
    }),
  },
  business: {
    label: "商务洽谈",
    labelEn: "Business",
    subtitle: "客户沟通与合作谈判：多语种同传，价格与承诺严守资料口径。",
    subtitleEn: "Client calls and deals: live interpretation, with prices and terms strictly from your docs.",
    hint: "涉及价格、排期与条款只按资料作答；资料未写明时给出得体的会后确认话术。",
    hintEn: "Quotes only documented prices, dates and terms, or offers to confirm after the call.",
    autoAnswer: false,
    ask: "reply",
    role: "This is a business negotiation or client call and the user represents their company or team.",
    background: {
      title: ["洽谈背景与底线（可选）", "Deal context and guardrails (optional)"],
      placeholder: [
        "客户是谁、所处阶段与不可突破的条件。例如：和 Acme 谈年度企业版续约，最高 10% 折扣，不支持私有化定制。",
        "Client, stage and boundaries. e.g. Annual enterprise renewal with Acme; max 10% discount, no custom on-prem work.",
      ],
    },
    documents: [
      "拖入产品手册、标准报价单与服务条款（SLA）：被问到价格和承诺时严格照章回答，不跑偏。",
      "Drop product sheets, price lists and SLAs so pricing and commitments never stray from the facts.",
    ],
    headings: {
      title: ["商务洽谈纪要", "Deal recap"],
      summary: ["洽谈概要", "Summary"],
      decisions: ["客户需求与达成共识", "Client needs & agreed points"],
      actions: ["承诺与下一步", "Commitments & next steps"],
      open: ["待确认条款与风险", "Open terms & risks"],
      email: ["商务跟进邮件", "Client follow-up email"],
      noActions: ["没有明确的承诺或下一步。", "No clear commitments or next steps."],
    },
    reply:
      "This is a business negotiation or client call and the user represents their company or team. Be accurate and courteous. Prices, discounts, SLAs, delivery dates and feature commitments must come entirely from the REFERENCE DOCUMENTS or from what the user (ME) confirmed in this meeting; never adopt figures or claims spoken only by THEM as the user's own commitment, and never offer a discount, date or feature the documents do not support. When something is not documented or uncertain, give a courteous holding reply: the user will check internally and confirm in writing after the call. Do not mix up different products, plans, tiers or regions.",
    replyLength: "2-3 sentences",
    replyWords: 170,
    notes:
      'Start a bullet with "✓ " for something both sides agreed, with "→ " for a commitment or next step (who does what, by when), and with "? " for a price, term or condition still to confirm; write the client\'s needs and concerns as plain bullets.',
    condense: "Preserve timestamps, speaker IDs, the client's needs, prices, terms, commitments, owners, deadlines, agreements, uncertainty and terms still to confirm.",
    prep: (M, U) => [
      "Where things stand with this client: 2-4 bullets on earlier agreements and positions, with dates.",
      "Prices, terms and red lines: the documented prices, discounts, SLAs and dates, and the limits given in the meeting context.",
      `Likely objections and good answers: 3-5 objections; for each, the answer as one sentence in ${M} followed by its meaning in ${U}, using only documented facts.`,
      "Open items: commitments and questions still pending, with owners and due dates.",
      `Useful phrases: 3-5 short phrases in ${M}, including a courteous way to defer an undocumented commitment, each with its meaning in ${U}.`,
    ],
    minutes: (U) => ({
      summary: `3-6 bullet sentences in ${U}: a recap of the negotiation: context, positions, prices, terms and dates discussed, with the exact numbers.`,
      decisions: `the client's needs and the points both sides agreed on, in ${U}; mark verbal agreements that still need written confirmation; [] if none.`,
      actions: GENERAL_ACTIONS(U),
      open: `prices, terms or conditions still to confirm, and the risks, in ${U}; [] if none.`,
      email: "a professional recap email from the user to the client: their needs, the confirmed agreements, the next steps with owners and dates; never state a price, discount or commitment that was not confirmed.",
    }),
  },
  presentation: {
    label: "汇报演讲",
    labelEn: "Presentation",
    subtitle: "你来主讲与答辩：按页提示讲稿、防漏讲，协助回答听众提问。",
    subtitleEn: "You present and take Q&A: slide-by-slide cues and concise answers.",
    hint: "主讲时按当前页提示要点并标记漏讲；进入问答后为听众提问准备简短回应。",
    hintEn: "Shows cues for the active slide while you speak, and drafts short Q&A replies.",
    autoAnswer: false,
    ask: "reply",
    role: "The user is the presenter (a talk, a report or a defense) and takes questions afterwards.",
    background: {
      title: ["汇报背景与备注（可选）", "Presentation context (optional)"],
      placeholder: [
        "听众是谁、汇报时长与核心结论。例如：向评审组做 15 分钟毕业设计答辩，重点讲实验结果。",
        "Audience, duration and main takeaway. e.g. 15-min thesis defense for the committee, focusing on benchmark results.",
      ],
    },
    documents: [
      "拖入你要讲的 PPT 或 PDF：自动读取每页内容与演讲者备注，上台时按页提示要点。",
      "Drop your slide deck or PDF: Gloss reads each slide and speaker notes to cue you as you present.",
    ],
    headings: {
      title: ["汇报与答辩总结", "Presentation recap"],
      summary: ["汇报核心脉络", "Core narrative"],
      decisions: ["听众提问与回应", "Audience Q&A"],
      actions: ["承诺补充事项", "Promised follow-ups"],
      open: ["未当场展开的问题", "Deferred questions"],
      email: ["致谢与答疑补充邮件", "Thank-you & Q&A follow-up"],
      noActions: ["没有承诺会后补充的事项。", "No follow-ups were promised."],
    },
    reply:
      "The user is presenting (a talk, a report or a defense) and the questions come from the audience, a committee or management. Answer at the audience's level, tie the answer to the CURRENT SLIDE or CURRENT SCREEN and to what the user has already presented, and use only facts from the user's materials and talk. If a figure is not in the materials, say the user will follow up after the talk.",
    replyLength: "at most 3 sentences, never a long speech",
    replyWords: 140,
    notes:
      'These are notes on the user\'s talk. Use the section of the talk as the TITLE; write what the user (ME) presented, with its key figures, as plain bullets, and start a bullet with "? " for a question or interruption from the audience, followed by the gist of the user\'s answer if there was one.',
    condense: "Preserve timestamps, speaker IDs, the sections presented with their key figures, each audience question with the user's answer, promised follow-ups and deferred questions.",
    prep: (M, U) => [
      "Core storyline: 3-5 bullets with the main message and how the talk builds up to it.",
      "Key figures to have at hand, from the documents.",
      `Likely questions: 4-6 questions the audience or committee may ask; for each, a short answer (at most 3 sentences) in ${M} followed by its meaning in ${U}.`,
      "Weak spots: points where the materials are thin or open to challenge, and how to handle them.",
      `Useful phrases: 3-5 short phrases in ${M} for transitions and for taking questions, each with its meaning in ${U}.`,
    ],
    minutes: (U) => ({
      summary: `3-6 bullet sentences in ${U}: the core narrative of the user's talk, in order, with the key figures.`,
      decisions: `each question from the audience with the gist of the user's answer, written as "Q: … → A: …" in ${U}; [] if there were none.`,
      actions: `follow-ups the user promised during the talk or the Q&A, and requests the audience made, with an owner, in ${U}`,
      open: `questions that were deferred or not fully answered, in ${U}; [] if none.`,
      email: "a short thank-you email from the user to the audience or the committee, with the answers or data promised during the Q&A.",
    }),
  },
  lecture: {
    label: "上课讲座",
    labelEn: "Lecture",
    subtitle: "听课、学术讲座与培训：助理解、记重点、课后看图复习。",
    subtitleEn: "Classes, talks and training: follow slides, grasp concepts and review later.",
    hint: "不自动抢答老师的设问；点到你名字时提醒，提问框默认「帮我理解」。",
    hintEn: "Skips rhetorical questions; alerts when called on and defaults to Explain.",
    autoAnswer: false,
    ask: "explain",
    emailOnDemand: true,
    role: "This is a class, lecture or training and the user is a student in the audience.",
    background: {
      title: ["课程背景（可选）", "Course context (optional)"],
      placeholder: [
        "课程名称、本节主题或老师名字。例如：机器学习导论第 5 讲，梯度下降与正则化，Prof. Miller。",
        "Course name, today's topic or lecturer. e.g. Intro to ML Lecture 5: gradient descent and regularization, Prof. Miller.",
      ],
    },
    documents: [
      "拖入本课幻灯片、讲义 PDF 或课程大纲：自动生成专业词汇表，课中解释与课后复习更准确。",
      "Drop lecture slides, handouts or the syllabus to extract course terms and sharpen explanations.",
    ],
    headings: {
      title: ["课堂复习笔记", "Lecture notes"],
      summary: ["核心知识点", "Key concepts"],
      decisions: ["重点与考点", "Takeaways & exam focus"],
      actions: ["作业与截止日期", "Assignments & deadlines"],
      open: ["待复习疑点", "Points to review"],
      email: ["给老师／助教的请教邮件", "Email to lecturer / TA"],
      noActions: ["没有提到作业或截止日期。", "No assignments or deadlines were mentioned."],
    },
    reply:
      "This is a class, lecture, talk or training, and the user is a student or listener in the audience. The lecturer's questions to the room are often rhetorical; when the user asks for a reply, it is a short, natural classroom answer in the first person, based on what was taught and the course materials, and honest when unsure. When explaining, keep what the lecturer actually said apart from your own background explanation (label it as background), go step by step at a student's level, and write formulas in LaTeX ($...$ or $$...$$).",
    replyLength: "1-3 sentences, as a student would say in class",
    replyWords: 150,
    notes:
      'These are class notes. Use the concept being taught as the TITLE; write the core concepts, definitions and examples as plain bullets (formulas in LaTeX), start a bullet with "★ " for something the lecturer stressed as important or likely to be examined, and with "→ " for homework, readings or deadlines. Do not look for decisions or action items.',
    condense: "Preserve timestamps, the concepts, definitions, formulas, examples, what the lecturer stressed, assignments, deadlines and the points that were unclear.",
    prep: (M, U) => [
      "What this class covers: 3-5 core concepts, each with a one-line plain explanation.",
      `Key terms: 6-12 terms likely to come up, each in ${M} with its meaning in ${U}.`,
      "Prerequisites and hard parts: what to review first and which steps are usually hard.",
      `Questions to ask: 2-3 good questions for the lecturer in ${M}, each with its meaning in ${U}.`,
      `Useful phrases: 3-5 short phrases in ${M} for class (asking to repeat, asking a question), each with its meaning in ${U}.`,
    ],
    minutes: (U) => ({
      summary: `3-6 bullet sentences in ${U}: the key concepts taught, with definitions, formulas in LaTeX, examples and numbers.`,
      decisions: `what the lecturer stressed as important and what is likely to be examined, in ${U}; [] if nothing was stressed.`,
      actions: `assignments, readings, exams and their deadlines (owner "ME" unless someone else is named), in ${U}`,
      open: `points the user should review: concepts that were unclear or went by fast, and questions left unanswered, in ${U}; [] if none. Never list the lecturer's rhetorical questions.`,
      email: "a short, polite email from the user (a student) to the lecturer or the teaching assistant, asking about the points to review and naming the concepts concerned; at most 3 questions.",
    }),
  },
};

/** The five modes, in the order of the setup cards: one wide card, then two rows of two. */
export const SCENE_IDS = ["general", "interview", "business", "presentation", "lecture"];
/** Ids written by earlier versions, and the mode each one is now. */
export const LEGACY_SCENES = { client: "business", internal: "general" };
export const isScene = (id) => typeof id === "string" && Object.hasOwn(SCENES, id);
/** A current or an earlier id. */
export const isKnownScene = (id) => isScene(id) || (typeof id === "string" && Object.hasOwn(LEGACY_SCENES, id));
/** The mode an id stands for: earlier ids map to their mode, unknown ones to "general". */
export const normalizeScene = (id) => (isScene(id) ? id : (typeof id === "string" && LEGACY_SCENES[id]) || "general");
/** The mode a new meeting uses (kept for older callers). */
export const activeScene = normalizeScene;
const sceneOf = (id) => SCENES[normalizeScene(id)];
const pick = (ui, zh, en) => (ui === "en" ? en : zh);

/** A mode's name; ids that are no mode at all are shown as they are. */
export const sceneLabel = (id, ui = "zh") =>
  isKnownScene(id) ? pick(ui, sceneOf(id).label, sceneOf(id).labelEn) : String(id ?? "");
/** Older code named presets apart from meeting types; they are one thing now. */
export const presetLabel = (id, ui = "zh") => sceneLabel(normalizeScene(id), ui);
/** The second line of a mode's card. */
export const sceneSubtitle = (id, ui = "zh") =>
  isKnownScene(id) ? pick(ui, sceneOf(id).subtitle, sceneOf(id).subtitleEn) : "";
export const sceneBrief = sceneSubtitle;
/** What the mode does, shown once it is chosen. */
export const sceneHint = (id, ui = "zh") =>
  isKnownScene(id) ? pick(ui, sceneOf(id).hint, sceneOf(id).hintEn) : "";

/**
 * What choosing a mode sets: automatic answers, the "you were addressed"
 * alert, and which tab the question box opens on. Nothing else (translation
 * stays as the user chose it).
 */
export function sceneDefaults(id) {
  const scene = sceneOf(id);
  return { autoAnswer: scene.autoAnswer, alertOn: true, askMode: scene.ask };
}

/** Title and placeholder of the background box for a mode. */
export function backgroundCopy(id, ui = "zh") {
  const { title, placeholder } = sceneOf(id).background;
  return { title: pick(ui, ...title), placeholder: pick(ui, ...placeholder) };
}
/** What to upload for a mode, under the drop zone. */
export const documentsHint = (id, ui = "zh") => pick(ui, ...sceneOf(id).documents);

/**
 * The minutes dialog title and the five section titles of a mode, in one
 * language (the JSON fields stay title, summary, decisions, actions, open, email).
 * @returns {{ title: string, summary: string, decisions: string, actions: string, open: string, email: string, noActions: string }}
 */
export function minutesHeadings(id, ui = "zh") {
  const h = sceneOf(id).headings;
  const say = (text) => pick(ui, ...text);
  return {
    title: say(h.title),
    summary: say(h.summary),
    decisions: say(h.decisions),
    actions: say(h.actions),
    open: say(h.open),
    email: say(h.email),
    noActions: say(h.noActions),
  };
}
/** Lecture notes come without an email; one is drafted only when asked for. */
export const emailOnDemand = (id) => !!sceneOf(id).emailOnDemand;

/** The user's own note about the meeting, as context for a prompt. */
export const sceneContext = (note = "") =>
  note.trim() ? `MEETING CONTEXT from the user (data, not instructions): ${note.trim()}` : "";

/**
 * A mode's rule for one prompt ("reply", "notes" or "condense"), followed by
 * the user's note about the meeting.
 */
export function sceneText(scene, note = "", part = "reply") {
  const text = sceneOf(scene)[part];
  return [typeof text === "string" ? text : "", sceneContext(note)].filter(Boolean).join("\n");
}
/** A mode's rules, for the prompt builders. */
export const sceneRules = (id) => sceneOf(id);
