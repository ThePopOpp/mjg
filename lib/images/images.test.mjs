// npm run test:publishing — AI image rules: refused subjects, request shape
// sent to Gemini, response parsing, error wording, key encryption, tool risks.
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.SUPABASE_SERVICE_ROLE_KEY ||= "test-service-role";
const { checkPrompt, buildPrompt, BRAND_STYLE } = await import("./rules.ts");
const g = await import("./gemini.ts");
const { sealSecret, openSecret } = await import("../integrations/secret-box.ts");
const { TOOLS } = await import("../tools/index.ts");

test("refuses Michael, his family, the book cover and real people", () => {
  for (const p of ["Michael Gauthier on stage", "a portrait of Mike Gauthier", "the Gauthier family at dinner", "a new book cover design", "Oprah smiling"]) assert.ok(checkPrompt(p), p);
  for (const p of ["A man named Michael reading at a desk", "an open book on a table at sunrise", "a pastor speaking to a small group"]) assert.equal(checkPrompt(p), null, p);
});

test("prompt gets house style only for new images, safety always", () => {
  assert.ok(buildPrompt("x", { brand: true, kind: "generate" }).includes(BRAND_STYLE));
  assert.ok(!buildPrompt("x", { brand: true, kind: "edit" }).includes(BRAND_STYLE));
  assert.match(buildPrompt("x", { brand: false, kind: "edit" }), /real, identifiable person/);
});

test("request body: text-only prompt is a string; options in response_format", () => {
  const b = g.buildRequestBody({ model: "m", prompt: "p", aspectRatio: "16:9", imageSize: "2K", background: "transparent" });
  assert.equal(b.model, "m");
  assert.equal(b.input, "p");
  assert.deepEqual(b.response_format, { type: "image", mime_type: "image/png", image_size: "2K", background: "transparent", aspect_ratio: "16:9" });
  assert.equal(b.previous_interaction_id, undefined);
});

test("request body: images as parts, chaining, upscale drops text + aspect ratio", () => {
  const e = g.buildRequestBody({ model: "m", prompt: "p", images: [{ mime: "image/png", data: "AAA" }], previousInteractionId: "int_1" });
  assert.deepEqual(e.input, [{ type: "text", text: "p" }, { type: "image", mime_type: "image/png", data: "AAA" }]);
  assert.equal(e.previous_interaction_id, "int_1");
  const u = g.buildRequestBody({ model: "m", prompt: "ignored", images: [{ mime: "image/jpeg", data: "B" }], aspectRatio: "1:1", task: "upscale" });
  assert.deepEqual(u.input, [{ type: "image", mime_type: "image/jpeg", data: "B" }]);
  assert.equal(u.response_format.aspect_ratio, undefined);
  assert.equal(u.response_format.image_size, "4K");
  assert.deepEqual(u.generation_config, { image_config: { task: "upscale" } });
});

test("response parsing reads every model_output image and the id", () => {
  const r = g.parseResponse({ id: "int_9", status: "completed", steps: [{ type: "user_input" }, { type: "model_output", content: [{ type: "text", text: "here" }, { type: "image", mime_type: "image/png", data: "QQ==" }] }] });
  assert.equal(r.interactionId, "int_9");
  assert.equal(r.images.length, 1);
  assert.equal(r.text, "here");
  assert.equal(g.parseResponse({ output_image: { data: "Zg==" } }).images.length, 1);
});

test("errors are explained in plain words", () => {
  assert.equal(g.describeHttpError(403, {}).kind, "auth");
  assert.equal(g.describeHttpError(400, { error: { message: "API key not valid" } }).kind, "auth");
  assert.equal(g.describeHttpError(400, [{ error: { code: 400, message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT" } }]).kind, "auth");
  assert.equal(g.describeHttpError(429, {}).kind, "quota");
  assert.equal(g.describeHttpError(400, { error: { message: "blocked by safety policy" } }).kind, "blocked");
  assert.equal(g.describeHttpError(400, { error: { message: "bad aspect" } }).kind, "invalid");
});

test("API keys are encrypted and tamper-evident", () => {
  const sealed = sealSecret("AIzaSy-example-key-1234567890");
  assert.ok(!sealed.includes("AIza"));
  assert.equal(openSecret(sealed), "AIzaSy-example-key-1234567890");
  const parts = sealed.split(".");
  parts[3] = parts[3].slice(0, -2) + (parts[3].endsWith("A") ? "BB" : "AA");
  assert.equal(openSecret(parts.join(".")), null);
});

test("connector: everyday generation is write; HD and upscale need approval", () => {
  const by = Object.fromEntries(TOOLS.map((t) => [t.name, t.risk]));
  assert.equal(by.media_generate_image, "write");
  assert.equal(by.media_edit_image, "write");
  assert.equal(by.media_generate_image_hd, "high");
  assert.equal(by.media_upscale_image, "high");
  assert.equal(by.media_image_generator_status, "read");
});
