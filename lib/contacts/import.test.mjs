// npm run test:publishing (runs with the publishing tests)
// Safe contact import rules and newsletter double opt-in tokens.
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.EMAIL_UNSUBSCRIBE_SECRET ||= "test-unsub-secret";

const { parseImportCsv, planImport, readSubscription } = await import("./import-plan.ts");
const { signNewsletterConfirm, verifyNewsletterConfirm, CONFIRM_TTL_MS } = await import("../newsletter/token.ts");
const { rowsToCsv } = await import("../tools/contacts-import.ts");
const { TOOLS } = await import("../tools/index.ts");

const plan = (csv, existing = [], suppressed = []) =>
  planImport(
    parseImportCsv(csv).rows,
    new Map(existing.map((c) => [c.email, { id: c.id ?? `id-${c.email}`, first_name: null, last_name: null, phone: null, company: null, church: null, email_opt_in: true, newsletter_status: "none", tags: [], ...c }])),
    new Map(suppressed.map((e) => [e, "unsubscribe"])),
    { sourceTag: "TIFP" },
  );

test("TIFP-shaped file: names split, labels become tags, no newsletter permission", () => {
  const csv = 'name,email,source,first_seen,comments,note\n"Jane Q Doe",Jane@Example.com,Blog commenter,2014-02-01,1,\nBob,bob@example.com,Registered user account,2013-05-05,0,Site owner/staff\n';
  const { rows, ignored } = parseImportCsv(csv);
  assert.equal(rows[0].firstName, "Jane");
  assert.equal(rows[0].lastName, "Q Doe");
  assert.equal(rows[0].email, "jane@example.com");
  assert.equal(rows[1].notes, "Site owner/staff");
  assert.deepEqual(rows[0].extra, { first_seen: "2014-02-01", comments: "1" });
  assert.deepEqual(ignored, ["first_seen", "comments"]);
  const p = plan(csv);
  assert.equal(p.summary.create, 2);
  assert.equal(p.summary.subscribe, 0, "no subscription column = nobody subscribed");
  assert.equal(p.summary.noNewsletterPermission, 2);
  assert.deepEqual(p.rows[0].tags, ["tifp", "tifp-blog-commenter"]);
  assert.deepEqual(p.rows[1].tags, ["tifp", "tifp-registered-user-account"]);
});

test("no duplicates: repeats in the file are skipped, existing contacts are updated", () => {
  const csv = "email,first name\na@x.com,Ann\nA@X.com,Annie\nb@x.com,Bea\nnot-an-email,\n";
  const p = plan(csv, [{ email: "b@x.com", first_name: "Beatrice" }]);
  assert.deepEqual(p.rows.map((r) => r.action), ["create", "skip", "update", "skip"]);
  assert.equal(p.summary.duplicateInFile, 1);
  assert.equal(p.summary.invalidEmail, 1);
  assert.equal(p.rows[2].patch.first_name, undefined, "existing name never overwritten");
  assert.deepEqual(p.rows[2].patch.tags, ["tifp"]);
});

test("nobody is re-subscribed; opt-outs in the file are honoured", () => {
  const csv = "email,subscribed\nopted@x.com,yes\nsupp@x.com,yes\nunsub@x.com,yes\nnew@x.com,yes\nleft@x.com,unsubscribed\nno@x.com,no\n";
  const p = plan(csv, [{ email: "opted@x.com", email_opt_in: false }, { email: "unsub@x.com", newsletter_status: "unsubscribed" }], ["supp@x.com"]);
  const by = Object.fromEntries(p.rows.map((r) => [r.email, r.newsletter]));
  assert.equal(by["opted@x.com"], "kept_unsubscribed");
  assert.equal(by["supp@x.com"], "kept_unsubscribed");
  assert.equal(by["unsub@x.com"], "kept_unsubscribed");
  assert.equal(by["new@x.com"], "subscribe");
  assert.equal(by["left@x.com"], "unsubscribe");
  assert.equal(by["no@x.com"], "none", "a bare 'no' is not an opt-out, and not a subscription");
  assert.equal(p.summary.keptUnsubscribed, 3);
});

test("subscription cells: opt-out words win; a plain status column is never read as permission", () => {
  assert.equal(readSubscription("sub_yes", "Subscribed"), "subscribed");
  assert.equal(readSubscription("sub_yes", "cleaned"), "unsubscribed");
  assert.equal(readSubscription("sub_yes", "pending"), "unknown");
  assert.equal(readSubscription("sub_no", "TRUE"), "unsubscribed");
  assert.equal(readSubscription("sub_no", "no"), "unknown");
  const p = plan("email,status\na@x.com,active\n");
  assert.equal(p.rows[0].newsletter, "none");
  const both = plan("email,subscribed,unsubscribed\na@x.com,yes,yes\n");
  assert.equal(both.rows[0].newsletter, "unsubscribe", "an opt-out anywhere in the row wins");
});

test("rows input becomes the same CSV the parser reads", () => {
  const csv = rowsToCsv([{ email: "a@x.com", name: 'Al "Big" Smith, Jr' }, { email: "b@x.com", source: "Blog commenter" }]);
  const { rows } = parseImportCsv(csv);
  assert.equal(rows[0].firstName, 'Al');
  assert.equal(rows[0].lastName, '"Big" Smith, Jr');
  assert.equal(rows[1].label, "Blog commenter");
});

test("newsletter confirm tokens: valid once signed, bound to the address, expire after 7 days", () => {
  const t = signNewsletterConfirm("Pat@Example.com", "Pat", 1_000);
  const c = verifyNewsletterConfirm(t, 2_000);
  assert.equal(c.email, "pat@example.com");
  assert.equal(c.firstName, "Pat");
  assert.equal(verifyNewsletterConfirm(t, 1_000 + CONFIRM_TTL_MS + 1), null);
  const [payload, sig] = t.split(".");
  const forged = Buffer.from(JSON.stringify({ e: "victim@example.com", n: null, x: 9e15, i: 0 })).toString("base64url");
  assert.equal(verifyNewsletterConfirm(`${forged}.${sig}`, 2_000), null);
  assert.equal(verifyNewsletterConfirm(`${payload}.`, 2_000), null);
  assert.equal(verifyNewsletterConfirm("junk", 2_000), null);
});

test("contacts_import needs approval", () => {
  assert.equal(TOOLS.find((t) => t.name === "contacts_import")?.risk, "high");
});
