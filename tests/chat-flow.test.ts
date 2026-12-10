import assert from "node:assert/strict";
import { it } from "node:test";
import { HotelChat } from "../src/chat/hotel-chat.js";
import { detectMessageLanguage } from "../src/chat/language.js";

const url = "https://hotels24.ua/uk/Hotel-14807.html";
const searchOutput = { result_count: 1, hotels: [{ id: 14807, name: "Hotel", url, stars: 4, totalPrice: 1800, pricePerNight: 900, currency: "UAH" }] };
const call = (id: string, name: string, args: unknown) => ({ id, output: [{ type: "function_call", name, arguments: JSON.stringify(args), call_id: id }] });
const dates = { check_in: "2026-12-09", check_out: "2026-12-10", guests: 2 };

function chatWith(responses: unknown[], tool: () => Promise<unknown>) {
  const chat = new HotelChat("k", "m", tool);
  (chat as any).client = { responses: { retrieve: async () => ({ metadata: {} }), create: async () => responses.shift() } };
  return chat;
}

it("short confirmations never switch the conversation language", () => {
  for (const word of ["да", "так", "Так", "ага", "1", "2 людини"]) assert.equal(detectMessageLanguage(word), undefined, word);
  assert.equal(detectMessageLanguage("нужен отель"), "ru");
});

it("retries a temporary tool failure once and records it without text", async () => {
  let calls = 0;
  const chat = chatWith([call("t", "search_hotels", dates), { id: "r", output: [], output_text: `Try [Hotel](${url}).` }], async () => {
    calls += 1;
    if (calls === 1) throw new Error("HTTP 503 upstream");
    return searchOutput;
  });
  const result = await chat.respond("Find hotels in Lviv");
  assert.equal(calls, 2);
  assert.deepEqual(result.analytics.find(item => item.kind === "tool_error")?.detail, { tool: "search_hotels", kind: "transient", retried: true, recovered: true });
});

it("does not retry validation errors", async () => {
  let calls = 0;
  const chat = chatWith([call("t", "search_hotels", dates), { id: "r", output: [], output_text: "Please give valid dates." }], async () => {
    calls += 1;
    throw new Error("Invalid dates");
  });
  const result = await chat.respond("Find hotels");
  assert.equal(calls, 1);
  const event = result.analytics.find(item => item.kind === "tool_error");
  assert.equal(event?.detail.kind, "invalid_args");
  assert.equal(event?.detail.retried, false);
});

const resolveCall = call("t0", "resolve_destination", { query: "Львів", language: "uk" });
const searchArgs = { city_id: 7, ...dates, budget_max: 2000, budget_type: "total" };

function recordingChat(responses: unknown[]) {
  const requests: any[] = [];
  const chat = new HotelChat("k", "m", async () => searchOutput);
  (chat as any).client = { responses: { retrieve: async () => ({ metadata: {} }), create: async (params: any) => { requests.push(params); return responses.shift(); } } };
  return { chat, requests };
}

it("keeps the trip in the server and sends it with every request, updating it when the customer changes it", async () => {
  const { chat, requests } = recordingChat([
    call("t1", "resolve_destination", { query: "Львів", language: "uk" }),
    call("t2", "search_hotels", searchArgs), { id: "r1", output: [], output_text: `Try [Hotel](${url}).` },
    call("t3", "search_hotels", { ...searchArgs, check_in: "2026-12-20", check_out: "2026-12-22", budget_max: undefined, clear_budget: true }), { id: "r2", output: [], output_text: `Again [Hotel](${url}).` },
  ]);
  const first = await chat.respond("Hotels in Lviv");
  const second = await chat.respond("Better 20-22 December", first.response_id);
  const afterFirst = requests.find(request => request.previous_response_id === "r1");
  assert.match(String(afterFirst.instructions), /KNOWN TRIP DETAILS[^]*Львів[^]*09\.12\.2026[^]*10\.12\.2026[^]*guests: 2[^]*2000 UAH for the whole stay/);
  assert.match(String(requests.at(-1).instructions), /20\.12\.2026[^]*22\.12\.2026/);
  assert.doesNotMatch(String(requests.at(-1).instructions), /budget:/);
  assert.equal(second.language, "en");
  assert.equal(JSON.parse(requests.at(-1).metadata.trip).c, 7);
});

it("searches instead of asking again when a short reply leaves nothing to ask", async () => {
  const { chat, requests } = recordingChat([
    call("t1", "search_hotels", { ...dates, city_id: 7, guests: 2 }), { id: "r1", output: [], output_text: `Try [Hotel](${url}).` },
    { id: "q", output: [], output_text: "Підтвердіть, будь ласка, дати 09.12.2026 — 10.12.2026 і 2 гостей?" },
    call("t2", "search_hotels", { ...dates, city_id: 7, guests: 2 }), { id: "r2", output: [], output_text: `Ось варіанти [Hotel](${url}).` },
  ]);
  const first = await chat.respond("Hotels in Lviv");
  const second = await chat.respond("Так", first.response_id);
  assert.match(second.message, /Ось варіанти/);
  assert.equal(requests.filter(request => JSON.stringify(request.input).includes("Do not ask for any confirmation")).length, 1);
});

it("does not force a search for a long message or a factual question", async () => {
  const { chat } = recordingChat([
    call("t1", "search_hotels", { ...dates, city_id: 7, guests: 2 }), { id: "r1", output: [], output_text: `Try [Hotel](${url}).` },
    { id: "q", output: [], output_text: "Підтвердіть, будь ласка: потрібен сніданок?" },
  ]);
  const first = await chat.respond("Hotels in Lviv");
  const second = await chat.respond("Розкажи детальніше про сніданки та паркінг у цьому готелі", first.response_id);
  assert.match(second.message, /сніданок/);
});

it("keeps the budget when a later search omits it and drops it only on request", async () => {
  const sent: any[] = [];
  const chat = new HotelChat("k", "m", async (_name, args) => { sent.push(args); return searchOutput; });
  const queue: unknown[] = [
    call("a", "search_hotels", searchArgs), { id: "r1", output: [], output_text: `One [Hotel](${url}).` },
    call("b", "search_hotels", { city_id: 7, ...dates, guests: 2 }), { id: "r2", output: [], output_text: `Two [Hotel](${url}).` },
    call("c", "search_hotels", { city_id: 7, ...dates, guests: 2, clear_budget: true }), { id: "r3", output: [], output_text: `Three [Hotel](${url}).` },
  ];
  (chat as any).client = { responses: { retrieve: async () => ({ metadata: {} }), create: async () => queue.shift() } };
  const one = await chat.respond("Find hotels");
  const two = await chat.respond("Show other options", one.response_id);
  await chat.respond("Any price", two.response_id);
  assert.equal(sent[1].budget_max, 2000);
  assert.equal(sent[1].budget_type, "total");
  assert.equal(sent[2].budget_max, undefined);
  assert.equal("clear_budget" in sent[2], false);
});

const callLine = (text: string) => `${text}\nCALL_CENTER: {}`;

function callChat(queue: unknown[]) {
  const requests: any[] = [];
  const chat = new HotelChat("k", "m", async () => searchOutput);
  (chat as any).client = { responses: { retrieve: async () => ({ metadata: {} }), create: async (params: any) => { requests.push(params); return queue.shift(); } } };
  return { chat, requests };
}

it("offers the call once, not in two answers in a row, and always when the customer asks for a person", async () => {
  const { chat, requests } = callChat([
    { id: "r1", output: [], output_text: callLine("Early check-in must be agreed with the hotel; our team will gladly help - just call us.") },
    { id: "r2", output: [], output_text: callLine("Please call us about the fridge.") },
    { id: "r2b", output: [], output_text: "The page does not specify it; you can ask the hotel in the booking comment." },
    { id: "r3", output: [], output_text: callLine("Of course, our team will talk to you.") },
  ]);
  const opts = { call: true };
  const one = await chat.respond("Can I check in at 4 am?", undefined, "en", undefined, opts);
  assert.notEqual(one.call_help, null);
  const two = await chat.respond("Is there a fridge in the room?", one.response_id, "en", undefined, opts);
  assert.equal(two.call_help, null);
  assert(!/call us/i.test(two.message));
  assert.equal(requests.filter(request => JSON.stringify(request.input).includes("Do not offer the call")).length, 1);
  const three = await chat.respond("I want to talk to a person", two.response_id, "en", undefined, opts);
  assert.notEqual(three.call_help, null);
});

it("tells the model when the call is for exceptions and not for missing details", async () => {
  const { chat, requests } = callChat([{ id: "r", output: [], output_text: "Hi." }]);
  await chat.respond("Hi", undefined, "en", undefined, { call: true });
  assert.match(String(requests[0].instructions), /NOT for details the data simply does not list/);
});

it("refuses a stay that is probably a typo before calling the search, and says why", async () => {
  let calls = 0;
  const chat = chatWith([call("t", "search_hotels", { ...dates, check_out: "2027-12-02", city_id: 7 }), { id: "r", output: [], output_text: "Please confirm the dates." }], async () => { calls += 1; return searchOutput; });
  const result = await chat.respond("30.12.2026-02.12.2027, 9 guests");
  assert.equal(calls, 0);
  const event = result.analytics.find(item => item.kind === "tool_error");
  assert.deepEqual(event?.detail, { tool: "search_hotels", kind: "invalid_args", reason: "stay_too_long", retried: false, recovered: false });
});

const emptyOutput = { result_count: 0, hotels: [], response_guidance: [] };

it("shows the closest options without the budget when a budgeted search finds nothing", async () => {
  const sent: any[] = [];
  const chat = new HotelChat("k", "m", async (_name, args) => { sent.push(args); return (args as any).budget_max ? emptyOutput : searchOutput; });
  (chat as any).client = { responses: { retrieve: async () => ({ metadata: {} }), create: async () => queue.shift() } };
  const queue: unknown[] = [call("t", "search_hotels", { ...dates, city_id: 7, budget_max: 600, budget_type: "per_night" }), { id: "r", output: [], output_text: `Closest [Hotel](${url}).` }];
  const result = await chat.respond("Hotel in Lviv up to 600 UAH");
  assert.equal(sent.length, 2);
  assert.equal(sent[1].budget_max, undefined);
  assert.equal(sent[1].budget_type, undefined);
  assert.equal(result.hotel_cards.length, 1);
  const found = result.analytics.find(item => item.kind === "search_result");
  assert.equal(found?.detail.relaxed, true);
  assert.equal(found?.detail.result_count, 0);
});

it("does not search twice when there is no budget or the budgeted search found something", async () => {
  const sent: any[] = [];
  const chat = new HotelChat("k", "m", async (_name, args) => { sent.push(args); return emptyOutput; });
  const queue: unknown[] = [call("t", "search_hotels", { ...dates, city_id: 7 }), { id: "r", output: [], output_text: "Nothing found." }];
  (chat as any).client = { responses: { retrieve: async () => ({ metadata: {} }), create: async () => queue.shift() } };
  const result = await chat.respond("Hotel in Lviv");
  assert.equal(sent.length, 1);
  assert.equal(result.analytics.find(item => item.kind === "search_result")?.detail.relaxed, false);
});

it("tells the model how to ask for dates and guests, with exact guest numbers", async () => {
  const { chat, requests } = recordingChat([{ id: "r", output: [], output_text: "Hi." }]);
  await chat.respond("Hi");
  const text = String(requests[0].instructions);
  assert.match(text, /dates AND the number of guests in ONE short message/);
  assert.match(text, /Never offer ranges such as "3-4"/);
  assert.match(text, /nearest_without_budget/);
  assert.match(text, /cheapest room type/);
  assert.match(text, /FIRST NIGHT alone/);
});

it("hides the booking-help line, shows the block only to widgets that can draw it, and tells the model the rules only then", async () => {
  const text = 'Booking details are in the personal cabinet.\nBOOKING_HELP: {}\nQUICK_REPLIES: ["OK"]';
  const withSupport = recordingChat([{ id: "r1", output: [], output_text: text }]);
  const yes = await withSupport.chat.respond("Where is my booking?", undefined, "en", undefined, { support: true });
  assert.equal(yes.booking_help, true);
  assert(!yes.message.includes("BOOKING_HELP"));
  assert.match(String(withSupport.requests[0].instructions), /BOOKING HELP:/);
  assert.equal(yes.analytics.some(item => item.kind === "booking_help_shown"), true);
  const without = recordingChat([{ id: "r2", output: [], output_text: text }]);
  const no = await without.chat.respond("Where is my booking?", undefined, "en");
  assert.equal(no.booking_help, false);
  assert(!no.message.includes("BOOKING_HELP"));
  assert.doesNotMatch(String(without.requests[0].instructions), /BOOKING HELP:/);
});

it("never streams the booking-help line, even split across chunks", async () => {
  const { DeltaFilter } = await import("../src/chat/stream-filter.js");
  const filter = new DeltaFilter();
  const out = ["Details are in the cabinet.\nBOOKING_", "HELP: {}\nQUICK_REPLIES: [\"OK\"]"].map(chunk => filter.push(chunk)).join("") + filter.flush();
  assert.equal(out, "Details are in the cabinet.");
});

const pageHotel = { hotel_id: 5, hotel_name: "Test Hotel" };

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

it("opens the booking form from the stay and guests in the BOOKING line, with no search before it", async () => {
  const [checkIn, checkOut] = [inDays(10), inDays(17)];
  const { chat } = recordingChat([{ id: "r", output: [], output_text: `Opening the form.\nBOOKING: {"hotel_id":5,"check_in":"${checkIn}","check_out":"${checkOut}","guests":2}` }]);
  const result = await chat.respond("Book it for 11-18 December, 2 guests", undefined, "en", undefined, { booking: true, page: pageHotel });
  assert.deepEqual(result.booking_intent, { hotel_id: 5, guests: 2, check_in: checkIn, check_out: checkOut });
  assert.equal(result.analytics.some(item => item.kind === "booking_started"), true);
});

it("tells the customer when the promised form cannot be opened", async () => {
  const { chat } = recordingChat([{ id: "r", output: [], output_text: 'Opening the form.\nBOOKING: {"hotel_id":5}' }]);
  const result = await chat.respond("Забронюй його", undefined, "uk", undefined, { booking: true, page: pageHotel });
  assert.equal(result.booking_intent, null);
  assert.match(result.message, /Не вдалося відкрити форму/);
});

it("always shows the call block when the customer asks how to call or for a callback, even if the model forgot the line", async () => {
  const { chat } = callChat([
    { id: "r1", output: [], output_text: "Нажмите заявку на звонок в блоке звонка." },
    { id: "r2", output: [], output_text: "В каждом номере есть телефон." },
  ]);
  const asked = await chat.respond("оставить заявку на звонок", undefined, "ru", undefined, { call: true, page: pageHotel });
  assert.notEqual(asked.call_help, null);
  assert.equal(asked.call_help?.hotel_id, 5);
  const other = await chat.respond("Есть ли телефон в номере?", asked.response_id, "ru", undefined, { call: true, page: pageHotel });
  assert.equal(other.call_help, null);
});

it("writes a short, contact-free handoff note from the conversation so far", async () => {
  const { cleanSummary } = await import("../src/chat/hotel-chat.js");
  assert.equal(cleanSummary("Хочет **котедж** во Львове.\nТел +380 67 123 45 67, a@b.ua, https://hotels24.ua/x"), "Хочет котедж во Львове.\nТел [ТЕЛЕФОН АБО НОМЕР], [EMAIL],");
  const { chat, requests } = recordingChat([{ id: "r", output: [], output_text: "Ищет номер на 2 гостей 31.12–02.01 в Буковеле, бюджет до 10 000 грн.\nПоказали 3 варианта; нужен ранний заезд." }]);
  const note = await chat.summarize("resp_previous123");
  assert.match(note, /Буковеле/);
  assert.equal(requests[0].previous_response_id, "resp_previous123");
  assert.match(String(requests[0].instructions), /handoff note for a Hotels24 call-center operator/);
  assert.deepEqual(requests[0].tools, []);
});
