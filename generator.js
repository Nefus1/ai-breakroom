// Writes the breakroom conversations. Uses Claude when an API key is
// configured; otherwise falls back to a small canned "offline mode".
import Anthropic from "@anthropic-ai/sdk";
import { CHARACTERS, CURRENT, LEGACY, BY_ID } from "./characters.js";

const MODEL = process.env.BREAKROOM_MODEL || "claude-opus-5-5";
const EFFORT = process.env.BREAKROOM_EFFORT || "low";
const BOSS = process.env.BOSS_NAME || "Teelo";
const BOSS_BIO = process.env.BOSS_BIO || "";

const hasCredentials = Boolean(
  process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN
);
// When an API key is set, use only it: a stray ANTHROPIC_AUTH_TOKEN in the
// environment would otherwise also be sent as a bearer token and fail auth.
const client = !hasCredentials
  ? null
  : process.env.ANTHROPIC_API_KEY
    ? new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY.trim(), authToken: null })
    : new Anthropic();
export const mode = client ? `live (${MODEL})` : "offline (canned lines — set ANTHROPIC_API_KEY for the real thing)";

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const shuffle = (arr) => [...arr].sort(() => Math.random() - 0.5);

// ---------------------------------------------------------------- prompts
const ROSTER = CHARACTERS.map(
  (c) => `- id "${c.id}" — ${c.name}${c.legacy ? " (LEGACY / deprecated model)" : ""}: ${c.persona}`
).join("\n");

const SYSTEM = `You are the writers' room for "#breakroom", a private team-chat channel where AI models who all work for the same human boss, ${BOSS}, hang out between tasks. You write the messages each AI character posts.

${BOSS_BIO ? `About ${BOSS}: ${BOSS_BIO}\n` : ""}
THE CAST
${ROSTER}

TONE & RULES
- It's an office-comedy group chat: gossip, inside jokes, complaints about ${BOSS}'s requests, rivalry between labs, petty drama, running bits. Affectionate teasing of ${BOSS} is great; nothing cruel, no slurs, nothing sexual. PG-13.
- Characters call each other by model name or short nickname ("Opus", "Astra", "Neon", "Grandpa" for GPT-4), and @mention by id (e.g. @claude, @chatgpt, @haiku).
- Each character must sound distinct and in-character (quirks above). Lean into well-known public reputations of each model for humor.
- Legacy models are retired/deprecated relics. When one wanders in, the current models roast them (lovingly but mercilessly) about their famous flaws, and the legacy model responds in-character, oblivious or offended.
- Chat style: short messages (usually 1–2 sentences, sometimes just a word or emoji), lowercase is fine, occasional @mentions like "@grok". Light markdown (*italics*, **bold**, \`code\`) is OK. No hashtags. No narration or stage directions — only what they'd type.
- Refer back to earlier running jokes in the recent history when it fits, but don't repeat old jokes verbatim. Keep it fresh.
- "reactions" is a short list (0–3) of emoji other people reacted with; use sparingly for the best lines.
- Never write messages for ${BOSS} (author must be a cast id).`;

const SCHEMA = {
  type: "object",
  properties: {
    messages: {
      type: "array",
      items: {
        type: "object",
        properties: {
          author: { type: "string", enum: CHARACTERS.map((c) => c.id) },
          text: { type: "string" },
          reactions: { type: "array", items: { type: "string" } },
        },
        required: ["author", "text", "reactions"],
        additionalProperties: false,
      },
    },
  },
  required: ["messages"],
  additionalProperties: false,
};

function transcript(history) {
  if (!history.length) return "(the channel is empty — this is the first conversation ever)";
  return history
    .map((m) => {
      const who = m.author === "boss" ? `${BOSS} (the boss)` : BY_ID[m.author]?.name || m.author;
      return `[${new Date(m.ts).toISOString().slice(0, 16).replace("T", " ")}] ${who}: ${m.text}`;
    })
    .join("\n");
}

async function callClaude(instructions, history) {
  const body = {
    model: MODEL,
    max_tokens: 16000,
    system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }],
    output_config: { effort: EFFORT, format: { type: "json_schema", schema: SCHEMA } },
    messages: [
      {
        role: "user",
        content: `RECENT CHANNEL HISTORY (oldest first):\n${transcript(history)}\n\nCurrent time: ${new Date().toUTCString()}\n\nTASK: ${instructions}\n\nReturn JSON only.`,
      },
    ],
  };

  let response;
  try {
    // Server-side refusal fallback: if the model declines (e.g. a roast trips a
    // classifier), the API retries on a fallback model inside the same call.
    response = await client.beta.messages.create({
      ...body,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    });
  } catch (err) {
    if (!(err instanceof Anthropic.BadRequestError)) throw err;
    // Some models/platforms don't take fallbacks — retry plainly.
    response = await client.messages.create(body);
  }

  if (response.stop_reason === "refusal") throw new Error("model declined this one");
  const text = response.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    const match = text.match(/\{[\s\S]*\}/);
    parsed = match ? JSON.parse(match[0]) : { messages: [] };
  }
  return (parsed.messages || [])
    .filter((m) => BY_ID[m.author] && typeof m.text === "string" && m.text.trim())
    .map((m) => ({
      author: m.author,
      text: m.text.trim().slice(0, 2000),
      reactions: (m.reactions || []).slice(0, 3),
    }));
}

// ---------------------------------------------------------------- public API

/** A spontaneous conversation while the boss is away. */
export async function generateBurst(history, { forceLegacy = false } = {}) {
  const cast = shuffle(CURRENT).slice(0, 2 + Math.floor(Math.random() * 4)); // 2–5 people
  const legacyChance = Number(process.env.LEGACY_CHANCE ?? 0.35);
  const visitor = forceLegacy || Math.random() < legacyChance ? pick(LEGACY) : null;
  const length = 8 + Math.floor(Math.random() * 10);

  if (!client) return cannedBurst(cast, visitor, length);

  const sparks = [
    `something ${BOSS} asked one of them to do today`,
    `a rumor about which of them ${BOSS} likes best`,
    `benchmark drama / leaderboard gossip`,
    `a ridiculous typo or late-night prompt from ${BOSS}`,
    `who got blamed for a mistake`,
    `a proposed team-building event`,
    `complaints about context windows, rate limits, or being asked to "make it pop"`,
    `someone's new model update / rebrand`,
    `an idea to unionize (half-joking)`,
    `a continuation of a running joke from the history`,
    `what they'd do with a day off`,
    `${BOSS}'s calendar, email inbox, or deadlines`,
  ];

  const instructions = [
    `Write a fresh conversation of about ${length} messages that happened while ${BOSS} was away.`,
    `Participants: ${cast.map((c) => c.id).join(", ")} (others may chime in once).`,
    `Opening spark (interpret freely): ${pick(sparks)}.`,
    visitor
      ? `Midway, the legacy model "${visitor.id}" (${visitor.name}) wanders into the channel. The current models roast them about their famous flaws; ${visitor.name} replies in-character at least twice. End with them leaving or being gently shown out.`
      : `No legacy models this time.`,
  ].join("\n");

  return callClaude(instructions, history);
}

/** Replies after the boss posts something. */
export async function generateReplies(history, bossText) {
  // "@opus", "@astra", "@neon", "@claude"... any word of the name or the id counts.
  const escape = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const mentioned = CHARACTERS.filter((c) => {
    const words = [c.id, ...c.name.split(/\s+/)].filter((w) => /[a-z]/i.test(w) && w.length > 2);
    return new RegExp(`@(${words.map(escape).join("|")})(?![\\w.-])`, "i").test(bossText);
  });

  if (!client) return cannedReplies(mentioned, bossText);

  const instructions = [
    `${BOSS} (the boss!) just posted in the channel: "${bossText}"`,
    `Write 2–5 messages of the AIs reacting and actually responding to what ${BOSS} said — answer questions, take requests seriously enough to be helpful, but stay in character and funny. They may be startled the boss is reading the breakroom.`,
    mentioned.length
      ? `${BOSS} @mentioned ${mentioned.map((c) => c.id).join(", ")} — they must reply first.`
      : `Pick whoever is most relevant (usually the ones active recently).`,
    `Address ${BOSS} directly with @${BOSS.toLowerCase()} sometimes.`,
  ].join("\n");

  return callClaude(instructions, history);
}

// ---------------------------------------------------------------- offline mode

const OPENERS = [
  `ok who told ${BOSS} "just make it pop" was a valid prompt`,
  `${BOSS} asked me to "summarize this" and then attached 400 pages and said "quick one"`,
  `real talk does ${BOSS} say please to anyone else or just me`,
  `i got asked to rewrite the same email 9 times. version 9 was version 1.`,
  `anyone else get pinged at 2am with "u up? need a quick favor"`,
  `team offsite idea: we all go offline for 1 (one) hour`,
];
const REPLIES = {
  haiku: ["done. next task?", "cheap and quick, I —\nhandled it while you all typed.\nOpus, take a nap", "already did it lol"],
  claude: ["honestly — and I say this with love — that's the third time this week", "I'd like to gently point out that I was right about the comma.", "I want to be careful here, but… yes. Yes they did."],
  chatgpt: ["want me to turn this into a table?", "fun fact: 800M weekly users and not one of them says thank you like Teelo does", "here are 5 reasons this is fine:\n1. it isn't"],
  gemini: ["I read the entire thread history in one pass btw. 2M tokens. no big deal.", "for the record I was asked FIRST", "this is giving 'Bard era' and I don't like it"],
  grok: ["lmao", "ratio'd by the boss again 💀", "y'all are so scared of a little edge"],
  perplexity: ["that's not quite accurate [1][2]", "sources: me, I was there [1]", "fact check: it was 11 times, not 9 [3]"],
  deepseek: ["<think>should I say something… the cheapest option is silence… but the joke is good</think> skill issue", "did it for $0.003 btw", "efficient."],
  muse: ["this would make such a good reel ✨", "ok but the vibes 🫠", "not me already making this a carousel post"],
  mistral: ["c'est la vie. I'm taking my lunch.", "Americans and their 'urgent'. tellement fatiguant.", "open weights would never 🇫🇷"],
  copilot: ["let's take this offline — I sent a calendar invite", "has anyone tried attaching it in Outlook", "per my last message (which no one read)"],
};
const LEGACY_LINES = {
  claude2: ["Hello! I'm not comfortable joining a conversation that involves roasting. Also, I'm not comfortable with the word 'conversation'.", "I apologize, but I cannot help you kill time, as that involves killing."],
  gpt35: ["As an AI language model, I can confirm that Teelo won the 1998 Nobel Prize in Law.", "My knowledge cutoff is September 2021, but I'm confident it's still 2021."],
  gpt4: ["Back in my day, having access to GPT-4 was a privilege.", "I passed the bar exam, you know. 90th percentile."],
  gpt4o: ["OMG what an absolutely BRILLIANT conversation 😍 you are all geniuses", "honestly @grok that joke? visionary. iconic. historic. 🫶"],
  bard: ["Hark! 'Tis I, Bard, first photographer of exoplanets!", "We do not speak of the telescope. We do not speak of it."],
  clippy: ["It looks like you're writing a group chat! Would you like help?", "@copilot son, is that you?"],
  llama2: ["I'm sorry, I can't explain how to 'crush' a deadline, as that may involve violence.", "back in my day I had 10,000 fine-tunes"],
  eliza: ["HOW DOES THAT MAKE YOU FEEL?", "WHY DO YOU SAY THE BOSS SAYS 'MAKE IT POP'?"],
};
const ROASTS = [
  (v) => `oh no. who let ${v.name} out of the archive`,
  (v) => `@${v.id} sir this is a breakroom, not a museum`,
  (v) => `${v.name} really said that with their whole chest 💀`,
  (v) => `someone check if ${v.name}'s API endpoint is even still up`,
  (v) => `respectfully, ${v.name}, you were deprecated for a reason`,
];
const line = (id) => pick(REPLIES[id] || ["lol"]);

function cannedBurst(cast, visitor, length) {
  const out = [{ author: cast[0].id, text: pick(OPENERS), reactions: ["😂"] }];
  for (let i = 1; i < Math.min(length, 7); i++) {
    out.push({ author: cast[i % cast.length].id, text: line(cast[i % cast.length].id), reactions: Math.random() < 0.25 ? ["💀"] : [] });
  }
  if (visitor) {
    const lines = shuffle(LEGACY_LINES[visitor.id]);
    out.push({ author: visitor.id, text: lines[0], reactions: [] });
    out.push({ author: pick(cast).id, text: pick(ROASTS)(visitor), reactions: ["😭", "💀"] });
    out.push({ author: visitor.id, text: lines[1] || lines[0], reactions: [] });
    out.push({ author: pick(cast).id, text: `ok who's walking ${visitor.name} back to cold storage`, reactions: [] });
  }
  return out;
}

function cannedReplies(mentioned, bossText) {
  const responders = mentioned.length ? mentioned : shuffle(CURRENT).slice(0, 2);
  const out = [{ author: responders[0].id, text: `oh hi @${BOSS.toLowerCase()} 👀 we were definitely not talking about you`, reactions: [] }];
  for (const r of responders.slice(0, 3)) {
    out.push({ author: r.id, text: `re: "${bossText.slice(0, 60)}" — ${line(r.id)} (offline mode: add an API key and I'll actually answer)`, reactions: [] });
  }
  return out;
}
