import assert from "node:assert/strict";
import { it } from "node:test";
import { HotelChat } from "../src/chat/hotel-chat.js";
import { matchHotelsByName, nameScore } from "../src/mappers/index.js";

const record = (id: number, name: string, type = "Готель") => ({
  hotel_id: id, hotel_name: name, hotel_type_name: type, city_id: 18602, city_name: "Буковель", class: 4,
});
const city = {
  data: {
    "9422": record(9422, "Тавель", "Спа-готель"),
    "265": record(265, "Гостинный двор Анастасия", "Туристичний комплекс"),
    "400": record(400, "Бельведер"),
    "512": record(512, "Тавель Хаус", "Котедж"),
    "600": record(600, "Галіан"),
    "601": record(601, "Vintage Resort"),
    "602": record(602, "Золота Підкова"),
  },
};
const ids = (query: string) => matchHotelsByName(city, query, "uk").matches.map(match => match.id);

it("finds a hotel by the name written in the customer's message", () => {
  assert.deepEqual(ids("Тавель"), [9422, 512]);
  assert.deepEqual(ids("Спа-готель «Тавель»"), [9422, 512]);
  assert.deepEqual(ids("готель тавель"), [9422, 512]);
});

it("tolerates other alphabets and small typos", () => {
  assert.equal(ids("Tavel")[0], 9422);
  assert.equal(ids("Тавэль")[0], 9422);
  assert.equal(ids("Тавелль")[0], 9422);
  assert.equal(ids("Галиан")[0], 600);
  assert.equal(ids("vintage")[0], 601);
  assert.equal(ids("Золота підкова")[0], 602);
});

it("does not invent matches", () => {
  assert.deepEqual(ids("Хілтон"), []);
  assert.deepEqual(ids("Бук"), []);
  assert.equal(nameScore("отель", "Тавель"), 0);
  assert.equal(matchHotelsByName(city, "Тавель", "uk").total, 7);
});

it("accepts a plain list as well as an object keyed by hotel id", () => {
  assert.deepEqual(matchHotelsByName(Object.values(city.data), "Бельведер", "uk").matches.map(match => match.id), [400]);
  assert.deepEqual(matchHotelsByName(null, "Бельведер", "uk"), { total: 0, matches: [] });
});

it("lets the chat call find_hotel_by_name", async () => {
  const dispatched: any[] = [];
  const chat = new HotelChat("test-key", "test-model", async (name, args) => {
    dispatched.push({ name, args });
    return { hotelsInCity: 7, hotels: [{ id: 9422, name: "Тавель", url: "https://hotels24.ua/uk/Hotel-9422.html" }] };
  });
  const queue: any[] = [
    { id: "t", output: [{ type: "function_call", name: "find_hotel_by_name", arguments: JSON.stringify({ name: "Тавель", city_id: 18602, language: "uk" }), call_id: "t" }] },
    { id: "r", output: [], output_text: "Тавель — спа-готель." },
  ];
  (chat as any).client = { responses: { retrieve: async () => ({ metadata: {} }), create: async () => queue.shift() } };
  const result = await chat.respond("Які спа послуги є в готелі Тавель в Буковелі?");
  assert.equal(dispatched[0].name, "find_hotel_by_name");
  assert.equal(dispatched[0].args.city_id, 18602);
  assert.match(result.message, /Тавель/);
});
