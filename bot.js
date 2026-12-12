// Telegram quiz bot. Faqat Node.js 18+ kerak, npm install shart emas.
const fs = require("fs");
const path = require("path");

const LETTERS = "ABCDEFGHIJKL";
// Boshqa variantlarning harfi yoki raqamiga ishora qiladigan javoblar
const ORDERED = /((?<![\p{L}\d])[ABVАБВ]\s+(va|ва)\s+[ABVАБВ](?![\p{L}\d])|\d\s*(va|ва)\s*\d\s*-?\s*(javob|жавоб))/iu;
// Aralashtirganda ham oxirida turishi kerak bo'lgan javoblar
const LAST = /(barcha|hamma|барча|ҳамма|хамма|жавоб йўқ|жавоб йук|javob yo)/iu;

const TOPICS = JSON.parse(fs.readFileSync(path.join(__dirname, "questions.json"), "utf8"));
const sessions = new Map(); // chatId -> test holati
const polls = new Map();    // pollId -> chatId
let TOKEN = "";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function api(method, params = {}) {
  for (let i = 0; i < 3; i++) {
    const res = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(70000),
    });
    const data = await res.json();
    if (data.ok) return data.result;
    if (data.error_code !== 429) throw new Error(`${method}: ${data.description}`);
    await sleep((data.parameters.retry_after + 1) * 1000);
  }
  throw new Error(`${method}: Telegram juda ko'p so'rov dedi`);
}

const bot = { api, sessions, TOPICS };

function send(chat, text, buttons) {
  const extra = buttons ? { reply_markup: { inline_keyboard: buttons } } : {};
  return bot.api("sendMessage", { chat_id: chat, text, ...extra });
}

function showTopics(chat) {
  const rows = TOPICS.map((t, i) => [{ text: `${t.topic} (${t.questions.length})`, callback_data: `t:${i}` }]);
  return send(chat, "Mavzuni tanlang:", rows);
}

function showCounts(chat, topic) {
  const total = TOPICS[topic].questions.length;
  const row = [10, 20, 30].filter((n) => n < total).map((n) => ({ text: String(n), callback_data: `n:${topic}:${n}` }));
  row.push({ text: `Hammasi (${total})`, callback_data: `n:${topic}:${total}` });
  return send(chat, `${TOPICS[topic].topic}\nNechta savol yechasiz?`, [row]);
}

function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function startQuiz(chat, topic, count) {
  const queue = shuffle(TOPICS[topic].questions).slice(0, count);
  sessions.set(chat, { topic, queue, pos: 0, score: 0, poll: null });
  return sendQuestion(chat);
}

// Variantlarni tartiblaydi: variantlar, to'g'ri javob o'rni, harf kerakmi
function arrange(q) {
  let order = q.options.map((_, i) => i);
  const ordered = q.options.some((o) => ORDERED.test(o));
  if (!ordered) {
    order = shuffle(order).sort((a, b) => LAST.test(q.options[a]) - LAST.test(q.options[b]));
  }
  return { options: order.map((i) => q.options[i]), correct: order.indexOf(q.correct), ordered };
}

async function sendQuestion(chat) {
  const s = sessions.get(chat);
  const q = s.queue[s.pos];
  let { options, correct, ordered } = arrange(q);
  const head = `${s.pos + 1}/${s.queue.length}. `;
  let question = head + q.q;
  if (ordered || question.length > 300 || options.some((o) => o.length > 100)) {
    const text = question + "\n\n" + options.map((o, i) => `${LETTERS[i]}) ${o}`).join("\n\n");
    for (let start = 0; start < text.length; start += 4000) {
      await send(chat, text.slice(start, start + 4000));
    }
    question = head + "To'g'ri javobni tanlang";
    options = options.map((_, i) => LETTERS[i]);
  }
  const message = await bot.api("sendPoll", {
    chat_id: chat, question, options: options.map((text) => ({ text })),
    type: "quiz", correct_option_ids: [correct], is_anonymous: false,
  });
  s.poll = { id: message.poll.id, correct };
  polls.set(message.poll.id, chat);
}

function finish(chat, answered) {
  const s = sessions.get(chat);
  sessions.delete(chat);
  if (s.poll) polls.delete(s.poll.id);
  const percent = answered ? Math.round((100 * s.score) / answered) : 0;
  return send(chat, `Test tugadi.\nTo'g'ri javoblar: ${s.score}/${answered} (${percent}%)`, [[
    { text: "Qayta boshlash", callback_data: `t:${s.topic}` },
    { text: "Boshqa mavzu", callback_data: "menu" },
  ]]);
}

async function handle(update) {
  if (update.message) {
    const { chat, text = "" } = update.message;
    if (chat.type !== "private") return;
    if (text.startsWith("/stop")) {
      if (sessions.has(chat.id)) await finish(chat.id, sessions.get(chat.id).pos);
      else await send(chat.id, "Hozir test boshlanmagan. /start");
    } else {
      sessions.delete(chat.id);
      await showTopics(chat.id);
    }
  } else if (update.callback_query) {
    const cq = update.callback_query;
    await bot.api("answerCallbackQuery", { callback_query_id: cq.id }).catch(() => {}); // eski tugma
    const chat = cq.message.chat.id;
    const [kind, topic, count] = cq.data.split(":");
    if (kind === "menu") await showTopics(chat);
    else if (kind === "t") await showCounts(chat, Number(topic));
    else if (kind === "n") await startQuiz(chat, Number(topic), Number(count));
  } else if (update.poll_answer) {
    const { poll_id, option_ids } = update.poll_answer;
    const chat = polls.get(poll_id);
    polls.delete(poll_id);
    const s = sessions.get(chat);
    if (!s || s.poll.id !== poll_id) return;
    if (option_ids.length === 1 && option_ids[0] === s.poll.correct) s.score++;
    s.pos++;
    if (s.pos < s.queue.length) await sendQuestion(chat);
    else await finish(chat, s.pos);
  }
}

function readToken() {
  let token = (process.env.BOT_TOKEN || "").trim();
  const file = path.join(__dirname, "token.txt");
  if (!token && fs.existsSync(file)) token = fs.readFileSync(file, "utf8").replace(/^﻿/, "").trim();
  if (!token) {
    console.error("Token topilmadi. bot.js yoniga token.txt fayl yarating va tokenni ichiga yozing.");
    process.exit(1);
  }
  return token;
}

async function main() {
  TOKEN = readToken();
  const me = await bot.api("getMe");
  console.log(`Bot ishga tushdi: @${me.username} (to'xtatish: Ctrl+C)`);
  let offset = 0;
  while (true) {
    let updates;
    try {
      updates = await bot.api("getUpdates", { offset, timeout: 50, allowed_updates: ["message", "callback_query", "poll_answer"] });
    } catch (e) {
      console.error("Ulanish xatosi:", e.message);
      await sleep(5000);
      continue;
    }
    for (const update of updates) {
      offset = update.update_id + 1;
      try {
        await handle(update);
      } catch (e) {
        console.error("Xato:", e.message);
      }
    }
  }
}

Object.assign(bot, { handle, arrange });
module.exports = bot;
if (require.main === module) {
  main().catch((e) => { console.error("Xato:", e.message); process.exit(1); });
}
require("http").createServer(function(q,r){r.end("ok")}).listen(process.env.PORT);
require("http").createServer(function(q,r){r.end("ok")}).listen(process.env.PORT);
