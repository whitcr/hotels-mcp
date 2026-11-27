// Replays real conversations (the customer's messages only) through the current assistant and compares them with what happened.
// Needs the BigQuery export (CSV), a build (npm run build) and, for the live run, OPENAI_API_KEY + MCP_AUTH_TOKEN and a running MCP server.
//
//   node scripts/replay-real-chats.mjs export.csv --baseline            # numbers of the recorded conversations only, no credentials
//   OPENAI_API_KEY=... MCP_AUTH_TOKEN=... node scripts/replay-real-chats.mjs export.csv --count 30 --concurrency 3
//
// The customer's recorded messages are sent as they are, so a later message may answer a question the new assistant no longer asks;
// that is expected and is exactly what the "questions per chat" numbers show. The report never stores message text unless --texts is given.
import { readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const argv = process.argv.slice(2);
const file = argv.find(item => !item.startsWith('--'));
const flag = name => argv.includes(`--${name}`);
const option = (name, fallback) => { const at = argv.indexOf(`--${name}`); return at >= 0 && argv[at + 1] ? argv[at + 1] : fallback; };
if (!file) throw new Error('Usage: replay-real-chats.mjs export.csv [--baseline] [--count 30] [--concurrency 3] [--out report.json] [--texts]');
const COUNT = Number(option('count', '30'));
const CONCURRENCY = Number(option('concurrency', '3'));
const OUT = option('out', `replay-report-${Date.now()}.json`);

// ---------------------------------------------------------------- CSV (RFC 4180)
function parseCsv(text) {
  const rows = []; let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '"') { if (text[i + 1] === '"') { cell += '"'; i += 1; } else quoted = false; } else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') { row.push(cell); cell = ''; }
    else if (char === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (char !== '\r') cell += char;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const head = rows.shift();
  return rows.filter(item => item.length === head.length).map(item => Object.fromEntries(head.map((name, at) => [name, item[at]])));
}

const rows = parseCsv(readFileSync(file, 'utf8').replace(/^﻿/, '')).filter(row => row.event_type === 'user_message' || row.event_type === 'assistant_message');
const byChat = new Map();
for (const row of rows.sort((a, b) => a.created_at.localeCompare(b.created_at))) {
  if (!byChat.has(row.chat_id)) byChat.set(row.chat_id, []);
  byChat.get(row.chat_id).push(row);
}

// ---------------------------------------------------------------- what the recorded chat looked like
const hotelFromAnswer = text => {
  const match = /\[([^\]]+)\]\(https:\/\/hotels24\.ua\/[^)]*?-(\d{3,6})(?:\.html)?(?:\?[^)]*)?\)/.exec(text || '');
  return match ? { hotel_name: match[1], hotel_id: Number(match[2]) } : undefined;
};
const chats = [...byChat.entries()].map(([id, items]) => {
  const users = items.filter(item => item.role === 'user').map(item => item.message);
  const answers = items.filter(item => item.role === 'assistant');
  return { id, context: items[0].chat_context, language: items[0].chat_language, users, answers, hotel: items[0].chat_context === 'hotel' ? answers.map(answer => hotelFromAnswer(answer.message)).find(Boolean) : undefined };
}).filter(chat => chat.users.length >= 1);

function pick(list, count) {
  // The longest conversations are where the old assistant struggled; the rest is a seeded spread of ordinary ones.
  const sorted = [...list].sort((a, b) => b.users.length - a.users.length || a.id.localeCompare(b.id));
  const hard = sorted.filter(chat => chat.users.length >= 4).slice(0, Math.ceil(count * 0.5));
  const rest = sorted.filter(chat => !hard.includes(chat));
  let seed = 7; const rand = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const shuffled = rest.map(chat => [rand(), chat]).sort((a, b) => a[0] - b[0]).map(item => item[1]);
  return [...hard, ...shuffled].slice(0, count);
}
const chosen = pick(chats, COUNT);

// ---------------------------------------------------------------- metrics, the same for recorded and replayed answers
const tail = text => String(text || '').slice(-320);
const asksSomething = text => /\?/.test(tail(text));
const asksConfirmation = text => /\?/.test(tail(text)) && /підтверд|подтверд|confirm|уточн/i.test(tail(text));
const lastQuestion = text => (String(text || '').split(/(?<=[.!?\n])/).filter(part => part.includes('?')).pop() || '').toLowerCase();
const words = text => new Set(text.match(/\p{L}{3,}/gu) || []);
const similar = (a, b) => { const x = words(a), y = words(b); if (!x.size || !y.size) return false; let both = 0; for (const word of x) if (y.has(word)) both += 1; return both / (x.size + y.size - both) >= 0.7; };
const unavailable = text => /тимчасово (не вдається|недоступн)|временно недоступ|temporarily unavailable/i.test(text || '');
const russianLetters = text => /[ыэёъ]/i.test(text || '');

function measure(turns, customerText) {
  let previousQuestion = '', firstResult = null, repeats = 0;
  const customerRussian = customerText.some(russianLetters);
  turns.forEach((turn, at) => {
    const question = asksSomething(turn.text) ? lastQuestion(turn.text) : '';
    if (question && previousQuestion && similar(question, previousQuestion)) repeats += 1;
    previousQuestion = question || previousQuestion;
    if (turn.result && firstResult === null) firstResult = at + 1;
  });
  return {
    turns: turns.length,
    asks_confirmation: turns.filter(turn => asksConfirmation(turn.text)).length,
    asks_any_question: turns.filter(turn => asksSomething(turn.text)).length,
    repeated_question: repeats,
    tool_unavailable: turns.filter(turn => unavailable(turn.text)).length,
    language_flip: !customerRussian && turns.some(turn => russianLetters(turn.text)) ? 1 : 0,
    turns_to_first_result: firstResult,
    median_ms: median(turns.map(turn => turn.ms).filter(Number.isFinite)),
  };
}
function median(values) { if (!values.length) return null; const sorted = [...values].sort((a, b) => a - b); return sorted[Math.floor(sorted.length / 2)]; }

const recorded = chosen.map(chat => ({
  id: chat.id,
  ...measure(chat.answers.map(answer => ({ text: answer.message, ms: Number(answer.response_ms), result: /\]\(https:\/\/hotels24\.ua\//.test(answer.message) && /\d[\d\s]*UAH|грн/i.test(answer.message) })), chat.users),
}));

function summarize(list) {
  const sum = key => list.reduce((total, item) => total + (item[key] || 0), 0);
  const turns = sum('turns') || 1;
  const reached = list.filter(item => item.turns_to_first_result !== null);
  return {
    chats: list.length, answers: sum('turns'),
    confirmation_questions_per_100_answers: Math.round(100 * sum('asks_confirmation') / turns),
    questions_per_100_answers: Math.round(100 * sum('asks_any_question') / turns),
    repeated_questions: sum('repeated_question'), tool_unavailable: sum('tool_unavailable'), language_flips: sum('language_flip'),
    chats_that_reached_a_result: `${reached.length}/${list.length}`,
    avg_turns_to_first_result: reached.length ? +(reached.reduce((total, item) => total + item.turns_to_first_result, 0) / reached.length).toFixed(1) : null,
    median_answer_ms: median(list.map(item => item.median_ms).filter(Number.isFinite)),
  };
}

const report = { created_at: new Date().toISOString(), chats: chosen.map(chat => ({ id: chat.id.slice(0, 8), context: chat.context, user_turns: chat.users.length })), recorded: { summary: summarize(recorded), per_chat: recorded } };
console.log('RECORDED (what actually happened)', JSON.stringify(report.recorded.summary, null, 2));

if (!flag('baseline')) {
  const env = process.env;
  if (!env.OPENAI_API_KEY || !env.MCP_AUTH_TOKEN) throw new Error('OPENAI_API_KEY and MCP_AUTH_TOKEN must be supplied through the environment (or use --baseline)');
  const base = (env.CHAT_EVAL_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');
  const endpoint = new URL(base);
  if (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname))) throw new Error('Use HTTPS or a loopback endpoint');
  const { HotelChat } = await import('../dist/src/chat/hotel-chat.js');
  const model = env.OPENAI_MODEL || 'gpt-6-luna';
  const headers = { 'content-type': 'application/json', authorization: `Bearer ${env.MCP_AUTH_TOKEN}`, accept: 'application/json, text/event-stream' };
  const deadline = setTimeout(() => { writeFileSync(OUT, JSON.stringify({ ...report, aborted: 'deadline' }, null, 2)); process.exit(2); }, Number(env.REPLAY_DEADLINE_MIN || 90) * 60 * 1000);

  async function callTool(name, args) {
    const response = await fetch(base + '/mcp', { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: randomUUID(), method: 'tools/call', params: { name, arguments: args } }), signal: AbortSignal.timeout(60000) });
    if (!response.ok) throw new Error(`tool HTTP ${response.status}`);
    const line = (await response.text()).split('\n').find(item => item.startsWith('data: '));
    if (!line) throw new Error('invalid tool response');
    const rpc = JSON.parse(line.slice(6));
    if (rpc.error || rpc.result?.isError) throw new Error(rpc.error?.message || rpc.result?.content?.[0]?.text || 'tool failed');
    return rpc.result?.structuredContent ?? rpc.result?.content;
  }

  async function replay(chat) {
    const chatClient = new HotelChat(env.OPENAI_API_KEY, model, callTool, { reasoningEffort: env.OPENAI_REASONING_EFFORT || undefined });
    const page = chat.hotel ? { type: 'hotel', hotel_id: chat.hotel.hotel_id, hotel_name: chat.hotel.hotel_name } : undefined;
    const turns = []; let previous;
    let toolErrors = 0, toolCalls = 0;
    for (const text of chat.users) {
      const started = Date.now();
      try {
        // The widget's own question text carries the page; only the customer's words are replayed.
        const result = await chatClient.respond(text, previous, chat.language === 'ru' || chat.language === 'en' ? chat.language : 'uk', undefined, { cards: true, call: true, page });
        previous = result.response_id;
        toolErrors += result.analytics.filter(item => item.kind === 'tool_error').length;
        turns.push({ text: result.message, ms: Date.now() - started, result: result.hotel_cards.length > 0, call_offered: Boolean(result.call_help), language: result.language, user: flag('texts') ? text : undefined });
      } catch (error) {
        turns.push({ text: `ERROR ${String(error.message).slice(0, 120)}`, ms: Date.now() - started, result: false, failed: true });
        break;
      }
    }
    return { id: chat.id, ...measure(turns, chat.users), call_offered: turns.filter(turn => turn.call_offered).length, failed_turns: turns.filter(turn => turn.failed).length, tool_retries: toolErrors, ...(flag('texts') ? { texts: turns.map(turn => ({ user: turn.user, assistant: turn.text })) } : {}) };
  }

  const results = []; let next = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next < chosen.length) {
      const chat = chosen[next++];
      const done = await replay(chat);
      results.push(done);
      console.log(`done ${results.length}/${chosen.length}: ${chat.id.slice(0, 8)} answers=${done.turns} confirm=${done.asks_confirmation} result_at=${done.turns_to_first_result}`);
    }
  }));
  clearTimeout(deadline);
  report.replayed = { model, summary: summarize(results), per_chat: results, call_offered: results.reduce((total, item) => total + item.call_offered, 0), failed_turns: results.reduce((total, item) => total + item.failed_turns, 0), tool_retries: results.reduce((total, item) => total + item.tool_retries, 0) };
  console.log('REPLAYED (current assistant)', JSON.stringify(report.replayed.summary, null, 2));
}
writeFileSync(OUT, JSON.stringify(report, null, 2), { mode: 0o600 });
console.log('report saved to', OUT);
