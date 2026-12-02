import test from "node:test";
import assert from "node:assert/strict";
import { repairBrackets, parseLooseJson } from "../src/lib/json-repair.ts";

test("valid JSON is untouched", () => {
  const s = '{"a":[1,{"b":"x}"}],"c":2}';
  assert.equal(repairBrackets(s), s);
});
test("missing inner } before ] (the real Gemini failure)", () => {
  const bad = '{"stops":[{"order":1,"bonus":{"prompt":"hi","points":20}]}';
  assert.deepEqual(parseLooseJson(bad), { stops: [{ order: 1, bonus: { prompt: "hi", points: 20 } }] });
});
test("brackets inside strings are ignored", () => {
  assert.deepEqual(parseLooseJson('{"a":"}]{[","b":[1}'), { a: "}]{[", b: [1] });
});
test("code fences and prose are stripped", () => {
  assert.deepEqual(parseLooseJson('Sure!\n```json\n{"a":1}\n```'), { a: 1 });
});
test("no JSON throws", () => assert.throws(() => parseLooseJson("sorry")));
