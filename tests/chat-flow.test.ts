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
  assert.deepEqual(result.analytics.find(item => item.kind === "tool_error")?.detail, { tool: "search_hotels", retried: true, recovered: true });
});

it("does not retry validation errors", async () => {
  let calls = 0;
  const chat = chatWith([call("t", "search_hotels", dates), { id: "r", output: [], output_text: "Please give valid dates." }], async () => {
    calls += 1;
    throw new Error("Invalid dates");
  });
  const result = await chat.respond("Find hotels");
  assert.equal(calls, 1);
  assert.equal(result.analytics.some(item => item.kind === "tool_error"), false);
});
