import test from "node:test";
import assert from "node:assert/strict";
import { changedFields, describeVersion, sourceLabel } from "./template-versions-core.ts";

test("changedFields compares tracked fields, treating null and empty alike", () => {
  const prev = { name: "A", subject: "Hi", preheader: null, html_body: "<p>x</p>", text_body: "", category: "general", status: "draft" };
  assert.deepEqual(changedFields(null, prev), []);
  assert.deepEqual(changedFields(prev, { ...prev, preheader: "" }), []);
  assert.deepEqual(changedFields(prev, { ...prev, subject: "Hello", html_body: "<p>y</p>" }), ["subject", "html_body"]);
});

test("describeVersion gives plain-language summaries", () => {
  assert.equal(describeVersion({ version_number: 1, source: "baseline" }), "Original version");
  assert.equal(describeVersion({ version_number: 1, source: "dashboard", note: "Created" }), "Created");
  assert.equal(describeVersion({ version_number: 4, changed_fields: ["status"], status: "archived" }), "Status changed to archived");
  assert.equal(describeVersion({ version_number: 3, changed_fields: ["subject", "html_body"] }), "Subject and body changed");
  assert.equal(describeVersion({ version_number: 3, changed_fields: ["name", "subject", "html_body"] }), "Name, subject and body changed");
  assert.equal(describeVersion({ version_number: 5, source: "restore", note: "Restored from v2", changed_fields: ["subject"] }), "Restored from v2");
});

test("sourceLabel names where a change came from", () => {
  assert.equal(sourceLabel("Claude"), "Claude");
  assert.equal(sourceLabel("ChatGPT"), "ChatGPT");
  assert.equal(sourceLabel("dashboard"), "Dashboard");
  assert.equal(sourceLabel("baseline"), "Original");
  assert.equal(sourceLabel(null), "Other");
  assert.equal(sourceLabel("AI connector"), "AI connector");
});
