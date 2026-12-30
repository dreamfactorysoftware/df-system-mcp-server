/**
 * The tools for a whole job: look_at_data, draft_access, make_live, try_access and undo, called as a client calls them,
 * against a small DreamFactory that decides like the real one (tests/fake-dreamfactory.ts).
 *
 * Run with: npm test
 */
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { findDraft, forgetDrafts } from "../src/access/drafts";
import { looksLikeIdentifier, told as tell } from "../src/access/warnings";
import { setAuthForSession } from "../src/dreamfactory";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { buildMcpServer, buildSession } from "../src/server";
import { TOOL_NAMES } from "../src/tools";
import type { AuthContext } from "../src/types";
import { FakeDreamFactory } from "./fake-dreamfactory";

let fake: FakeDreamFactory;
let auth: AuthContext;
let client: Client;

beforeEach(async () => {
  forgetDrafts();
  fake = new FakeDreamFactory();
  auth = {
    sessionToken: "session", baseUrl: await fake.start(), traceId: "trace-1", clientName: "Claude",
    place: { origin: "https://df.example.com", interface: "https://df.example.com/#/" },
  };
  setAuthForSession("s1", auth);
  const [mine, theirs] = InMemoryTransport.createLinkedPair();
  theirs.sessionId = "s1";
  await buildMcpServer().connect(theirs);
  client = new Client({ name: "test", version: "1" });
  await client.connect(mine);
});

afterEach(async () => {
  await client.close();
  fake.stop();
});

const setAuth = (more: Partial<AuthContext>) => setAuthForSession("s1", { ...auth, ...more });

/** Calls a tool. No answer may hold a value of a table, a key or the word for word error of the server. */
async function call(name: string, args: Record<string, unknown> = {}): Promise<{ text: string; failed: boolean }> {
  const result = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
  const text = result.content[0].text;
  assert.doesNotMatch(text, /VALUE|KEY-\d/, `${name} gave out a value or a key`);
  assert.doesNotMatch(text, /^\s*[{[]/, `${name} answered with raw data`);
  assert.ok(text.length < 6000, `${name} answered with ${text.length} characters`);
  return { text, failed: result.isError === true };
}

const agent = { name: "Credit assistant", kind: "ai_agent", api: "lending", tables: ["loans", "branches"], actions: ["read"] };
const reads = (table: string, filters: Record<string, string>[] = []) => ({ service: "lending", component: `_table/${table}/*`, can: "r", filters });
/** The tables a role has lines for. */
const tablesOf = (role: number): string[] => fake.roles.get(role)!.access.flatMap((one: { component: string }) => /^_table\/(\w+)\/\*$/.exec(one.component)?.[1] ?? []);
/** What the last check was asked. */
const checked = () => fake.seen.filter((one) => one.path.endsWith("rule_draft/check")).pop()?.body;
const draftIn = (text: string) => /Draft (d-[0-9a-f]+)\./.exec(text)?.[1] ?? assert.fail(`no draft in: ${text}`);
const changeIn = (text: string) => /change_id: (\S+)/.exec(text)?.[1] ?? assert.fail(`no change in: ${text}`);

async function live(caller: Record<string, unknown>): Promise<string> {
  const draft = await call("draft_access", { callers: [caller] });
  assert.equal(draft.failed, false, draft.text);
  const made = await call("make_live", { draft_id: draftIn(draft.text) });
  assert.equal(made.failed, false, made.text);
  return made.text;
}

// ---------------------------------------------------------------- look_at_data

test("look_at_data shows tables, links, personal columns and who can use them", async () => {
  fake.addCaller("Dashboard", [{ service: "lending", component: "_table/loan/*", can: "rc", filters: [{ name: "branch_id", operator: "=", value: "1" }] }]);
  const { text } = await call("look_at_data", { api: "Commercial Lending" });
  assert.match(text, /borrower_id int \(-> borrower\.id\)/);
  assert.match(text, /tax_id varchar \[PERSONAL: tax number\]/);
  assert.match(text, /remark text \[undecided\]/);
  assert.match(text, /Dashboard: read and create loan \(some rows\)/);
  assert.deepEqual(fake.writes(), []);
});

test("look_at_data takes one table in any spelling and names the tables when it is not there", async () => {
  assert.match((await call("look_at_data", { database: "LENDING", tables: "Loans" })).text, /^loan: /m);
  const wrong = await call("look_at_data", { api: "lending", tables: ["invoice"] });
  assert.ok(wrong.failed);
  assert.match(wrong.text, /no table "invoice".*branch, loan, borrower, payment/);
  assert.match((await call("look_at_data", { api: "lendin" })).text, /no database "lendin" here\. Did you mean lending\?/);
});

test("look_at_data on a server without data masking and without drafts says what it cannot tell", async () => {
  fake.options = { without: ["masking", "drafts"] };
  const { text, failed } = await call("look_at_data", { api: "lending" });
  assert.equal(failed, false);
  assert.match(text, /no data masking/);
  assert.match(text, /cannot be told on this server/);
  assert.match(text, /amount decimal/);
});

// ---------------------------------------------------------------- draft_access

test("draft_access says what the caller gets and changes nothing", async () => {
  const { text } = await call("draft_access", { callers: [{ ...agent, kind: "key", tables: ["loans"], calls_per_minute: 60 }] });
  assert.match(text, /lending\.loan: read\. Columns: as stored id, branch_id, borrower_id, amount; held back until somebody decides remark/);
  assert.match(text, /cannot create, change or delete anything in lending/);
  assert.match(text, /no access to the other tables of lending: borrower, branch, payment/);
  assert.match(text, /at most 60 calls per minute/);
  assert.match(text, /Nobody else is affected/);
  assert.deepEqual(fake.writes(), []);
});

test("draft_access takes hurried input: one caller without a list, other field names, texts in place of lists, GET", async () => {
  const { text, failed } = await call("draft_access", {
    callers: { title: "Portal", database: "Lending", tables: "Loan, PAYMENTS", methods: "GET", rate_limit: "100/hour" },
  });
  assert.equal(failed, false, text);
  assert.match(text, /New key "Portal"/);
  assert.match(text, /lending\.loan: read\./);
  assert.match(text, /lending\.payment: read\./);
  assert.match(text, /at most 100 calls per hour/);
  assert.equal((await call("draft_access", { name: "Portal", api: "lending", tables: ["loan"] })).failed, false);
});

test("draft_access names everything it did not understand at once, with what is accepted", async () => {
  const { text, failed } = await call("draft_access", {
    callers: [{ name: "Portal", api: "lending", tables: ["loan", "invoice"], actions: ["frobnicate"], only_rows: ["the good ones"], held_back: ["taxx"] }],
  });
  assert.ok(failed);
  assert.match(text, /"frobnicate" not understood\. Accepted: read, create, change, delete/);
  assert.match(text, /no table "invoice"/);
  assert.match(text, /"the good ones" is not understood\. Accepted: one condition each/);
  assert.match(text, /no column "taxx"/);
  assert.match((await call("draft_access", {})).text, /callers is missing\. For example/);
  assert.match((await call("draft_access", { callers: [{ api: "lending", tables: ["loan"] }] })).text, /name is missing/);
});

test("draft_access tells which field had no effect", async () => {
  const { text } = await call("draft_access", { callers: [{ ...agent, colour: "red" }] });
  assert.match(text, /"colour" is no field of draft_access and has no effect/);
});

test("a row rule on a linked table lists its keys, and one that is two links away leaves the table out with a view", async () => {
  // Not with call(): the answer repeats the value the client wrote.
  await client.callTool({ name: "draft_access", arguments: { callers: [{ ...agent, tables: ["loan", "branch", "payment", "borrower"], only_rows: ["branch.region = VALUE Midwest"] }] } });
  const check = fake.seen.filter((one) => one.path.endsWith("rule_draft/check")).pop()?.body;
  const rule = (table: string) => check.roles[0].access.find((one: { component: string }) => one.component === `_table/${table}/*`)?.filters;
  assert.deepEqual(rule("loan"), [{ name: "branch_id", operator: "=", value: "3" }]);
  assert.deepEqual(rule("branch"), [{ name: "region", operator: "=", value: "'VALUE Midwest'" }]);
  assert.equal(rule("payment"), undefined);
  assert.equal(rule("borrower"), undefined);
});

test("a value that is part of longer ones becomes a rule that says so; what must not get there is not in the view", async () => {
  const { text, failed } = await call("draft_access", {
    callers: [{ ...agent, tables: ["loan", "branch", "payment", "borrower"], only_rows: ["region = east"], as_stored: ["borrower.name"], held_back: ["borrower.tax_id"] }],
  });
  assert.equal(failed, false, text);
  assert.match(text, /No row of branch has exactly "east" in region\. 2 of its 4 rows have it inside a longer value, so the rule reads "branch\.region contains east"/);
  assert.match(text, /lending\.loan: read, only rows where branch_id points to a branch where region contains east \(4 of 8 rows now\)/);
  assert.match(text, /payment is LEFT OUT: .*CREATE VIEW payment_east AS SELECT \* FROM payment WHERE loan_id IN/);
  assert.match(text, /CREATE VIEW borrower_east AS SELECT id, name, risk FROM borrower/);
  assert.match(text, /nobody can use the new access before the user opens the link to its key/);
  assert.match(text, /What is left out can follow in a second draft/);
});

test("a rule that holds nothing back is told", async () => {
  const { text } = await call("draft_access", { callers: [{ ...agent, tables: ["loan"], only_rows: ["id > 0"] }] });
  assert.match(text, /only rows where id > 0 \(8 of 8 rows now\)/);
  assert.match(text, /loan: the rule fits all 8 rows, so it holds nothing back today/);
});

test("a value that stands in its own opposite is asked for, not guessed", async () => {
  const { text, failed } = await call("draft_access", { callers: [{ ...agent, only_rows: ["branch.state = active"] }] });
  assert.ok(failed);
  assert.match(text, /some of them may mean the opposite/);
});

test("a row rule on a covered column is refused, without a number that is not true", async () => {
  const { text, failed } = await call("draft_access", { callers: [{ ...agent, tables: ["borrower"], only_rows: ["name contains a"] }] });
  assert.ok(failed);
  assert.match(text, /values of name are covered for AI clients.*What works: a rule on another column/);
  assert.doesNotMatch(text, /0 of 8/);
});

test("draft_access says what a server cannot do: drafts, limits, masking", async () => {
  fake.options = { without: ["limits"] };
  const limited = await call("draft_access", { callers: [{ ...agent, calls_per_minute: 60 }] });
  assert.equal(limited.failed, false);
  assert.match(limited.text, /number of calls cannot be limited on this server/);
  assert.doesNotMatch(limited.text, /at most 60/);

  fake.options = { without: ["masking"] };
  const masked = await call("draft_access", { callers: [{ ...agent, tables: ["borrower"], held_back: ["tax_id"] }] });
  assert.ok(masked.failed);
  assert.match(masked.text, /borrower\.tax_id cannot be covered or held back: this server has no data masking\. What works: a view/);

  fake.options = { unscanned: true };
  assert.match((await call("draft_access", { callers: [{ ...agent, tables: ["branch"] }] })).text, /Nobody has looked for personal data in branch yet.*every column comes as stored/);

  fake.options = { without: ["drafts"] };
  const old = await call("draft_access", { callers: [agent] });
  assert.ok(old.failed);
  assert.match(old.text, /df-system is too old.*What works here: create_role and create_app/);
});

test("draft_access says who would lose something, and asks unless the user has said it", async () => {
  const app = fake.addCaller("Dashboard", [reads("loan"), reads("branch")]);
  const asked = await call("draft_access", { callers: [{ name: "Dashboard", take_away: ["loan"], api: "lending" }] });
  assert.match(asked.text, /- loses all access to lending\.loan\n- keeps as it is: branch \(read\)/);
  assert.match(asked.text, /Nobody else is affected\./);
  assert.match(asked.text, /Next: make_live with draft_id "[^"]+", right away/);
  // somebody else with the same role
  const other = 900;
  fake.apps.set(other, { ...fake.apps.get(app), id: other, name: "Second screen", api_key: "KEY-900" });
  const { text } = await call("draft_access", { callers: [{ name: "Dashboard", take_away: ["loan"], api: "lending" }] });
  assert.match(text, /This takes something away\. Ask the user before make_live:\n- Second screen loses read in lending\.loan/);
  assert.match(text, /Next: ask the user\. After a yes: make_live/);
  assert.doesNotMatch(text, /right away/);
});

// ---------------------------------------------------------------- a caller that is there

test("a new row rule is added to the one a caller has, and takes its place only when that is asked for", async () => {
  fake.addCaller("Dashboard", [reads("loan", [{ name: "branch_id", operator: "=", value: "1" }])]);
  const change = { name: "Dashboard", api: "lending", tables: ["loan"], only_rows: ["loan.amount > 100"] };
  const { text } = await call("draft_access", { callers: [change] });
  assert.match(text, /only rows where branch_id is a set value \(the rule it has now, which stays\) and amount > 100 \(1 of 8 rows now\)/);
  assert.match(text, /Nobody else is affected/, "what was asked for needs no question");
  const filters = () => checked().roles[0].access.find((one: { component: string }) => one.component === "_table/loan/*").filters.map((one: { name: string }) => one.name);
  assert.deepEqual(filters(), ["branch_id", "amount"]);

  const none = await call("draft_access", { callers: [{ ...change, only_rows: ["loan.amount > 5000"] }] });
  assert.match(none.text, /no row fits now, the rule it has now and the new one together\. If the new one is meant in its place: drop_old_rule true/);
  assert.match(none.text, /Ask the user before make_live:\n- Dashboard sees fewer rows of lending\.loan/);

  const other = await call("draft_access", { callers: [{ ...change, drop_old_rule: true }] });
  assert.deepEqual(filters(), ["amount"]);
  assert.match(other.text, /The rule it has now, only rows where branch_id is a set value, is gone then/);
  assert.match(other.text, /Ask the user before make_live:\n- Dashboard sees other rows of lending\.loan than now/);
});

test("a rule that joins with OR, or several lines for one table, are not changed by a guess", async () => {
  const two = [{ name: "branch_id", operator: "=", value: "1" }, { name: "branch_id", operator: "=", value: "2" }];
  const app = fake.addCaller("Dashboard", [{ ...reads("loan", two), filter_op: "OR" }]);
  const change = { callers: [{ name: "Dashboard", api: "lending", tables: ["loan"], only_rows: ["loan.amount > 100"] }] };
  assert.match((await call("draft_access", change)).text, /joins its conditions with OR \(branch_id is a set value or branch_id is a set value\), and nothing can be added/);
  fake.roles.get(fake.apps.get(app)!.role_id)!.access = [reads("loan", [two[0]]), { ...reads("loan"), component: "_table/loan" }];
  const { text, failed } = await call("draft_access", change);
  assert.ok(failed);
  assert.match(text, /loan: Dashboard has several lines with different row rules for it, which cannot be changed here/);
});

test("all_rows lifts the rule a caller has, and a change that changes nothing makes no draft", async () => {
  const app = fake.addCaller("Dashboard", [reads("loan", [{ name: "branch_id", operator: "=", value: "1" }])]);
  const lift = { callers: [{ name: "Dashboard", api: "lending", all_rows: ["loan"] }] };
  const { text } = await call("draft_access", lift);
  assert.match(text, /lending\.loan: read, all rows\. The rule it has now, only rows where branch_id is a set value, is gone then/);
  await call("make_live", { draft_id: draftIn(text) });
  assert.deepEqual(fake.roles.get(fake.apps.get(app)!.role_id)!.access.find((one: { component: string }) => one.component === "_table/loan/*").filters, []);
  const writes = fake.writes().length;
  const again = await call("draft_access", lift);
  assert.match(again.text, /^This changes nothing: "Dashboard" has it like this already\. No draft was made/);
  assert.doesNotMatch(again.text, /make_live with/);
  assert.equal(fake.writes().length, writes);
});

test("the columns of tables a caller has already are looked up, or the answer says that they were not", async () => {
  fake.addCaller("Dashboard", [reads("borrower")]);
  const change = { callers: [{ name: "Dashboard", api: "lending", tables: ["borrower: read, change"] }] };
  const { text } = await call("draft_access", change);
  assert.match(text, /lending\.borrower: read and change \(read so far\)\. Columns: as stored id, risk; covered by a placeholder name, tax_id/);
  assert.deepEqual(checked().look, [{ role: "r1", service: "lending", table: "borrower" }]);
  fake.options = { denied: true, check: { data: null } };
  const small = await call("draft_access", change);
  assert.match(small.text, /Columns: your account may not see which of them come covered/);
  assert.doesNotMatch(small.text, /as stored id/);
});

test("the answer says what a caller keeps: other tables with their rules, or the whole database", async () => {
  fake.addCaller("Dashboard", [{ ...reads("loan"), can: "ru" }, reads("borrower", [{ name: "risk", operator: "IN", value: "(1,2)" }])]);
  const { text } = await call("draft_access", { callers: [{ name: "Dashboard", api: "lending", tables: ["branch"] }] });
  assert.match(text, /lending\.branch: read \(new for it\)/);
  assert.match(text, /keeps as it is: loan \(read and change\), borrower \(read, only rows where risk is one of 2 values\)/);
  assert.match(text, /cannot create or delete anything in lending/);
  assert.match(text, /no access to the other tables of lending: payment/);

  fake.addCaller("Back office", [{ service: "lending", component: "*", can: "rcu" }]);
  const broad = await call("draft_access", { callers: [{ name: "Back office", api: "lending", calls_per_minute: 60 }] });
  assert.match(broad.text, /keeps: lending as a whole, read, create and change in every table/);
  assert.doesNotMatch(broad.text, /no access to the other tables/);
  const more = await call("draft_access", { callers: [{ name: "Back office", api: "lending", tables: ["loan: read, create, change, delete"] }] });
  assert.match(more.text, /lending\.loan: read, create, change and delete \(read, create and change so far\)/);
  assert.equal(checked().roles[0].access.find((one: { component: string }) => one.component === "_table/loan/*")?.can, "rcud");
});

test("without actions a caller that is there keeps what it may do", async () => {
  const app = fake.addCaller("Dashboard", [{ ...reads("loan"), can: "ru" }]);
  const { text } = await call("draft_access", { callers: [{ name: "Dashboard", api: "lending", tables: ["loan", "branch"], calls_per_minute: 60 }] });
  assert.match(text, /lending\.loan: read and change\. Columns/);
  assert.match(text, /lending\.branch: read \(new for it\)/);
  await call("make_live");
  assert.match((await call("draft_access", { callers: [{ name: "Dashboard", api: "lending", calls_per_minute: 90 }] })).text, /at most 90 calls per minute \(60 so far\)/);
  fake.apps.get(app)!.is_active = false;
  assert.match((await call("draft_access", { callers: [{ name: "Dashboard", api: "lending", calls_per_minute: 30 }] })).text, /Dashboard is switched off now/);
});

test("a table that cannot have the rule stops nothing, and one a caller reads already is told as not limited", async () => {
  fake.addCaller("Dashboard", [reads("loan"), reads("payment")]);
  const { text, failed } = await call("draft_access", { callers: [{ name: "Dashboard", api: "lending", tables: ["loan", "payment"], only_rows: ["branch.region contains East"] }] });
  assert.equal(failed, false, text);
  assert.match(text, /payment is NOT LIMITED by this\. Dashboard keeps what it has there now \(read, all rows\)/);
  assert.match(text, /lending\.loan: read, only rows where branch_id points to a branch/);
  assert.doesNotMatch(text, /payment is LEFT OUT/);
});

test("a similar name, a name that is taken and a caller that is not there are told", async () => {
  fake.addCaller("Partner portal", [reads("loan")]);
  const similar = await call("draft_access", { callers: [{ name: "Partners portal 2", api: "lending", tables: ["loan"] }, { name: "Partnr portal", api: "lending", tables: ["branch"] }] });
  assert.match(similar.text, /"Partnr portal" is a new key\. There is one with a similar name already: "Partner portal"/);
  const away = await call("draft_access", { callers: [{ name: "Partnr portal", api: "lending", take_away: ["loan"] }] });
  assert.ok(away.failed);
  assert.match(away.text, /take_away is for a key or AI agent that is there, and none is called "Partnr portal"\. Closest: "Partner portal"/);

  const draft = draftIn((await call("draft_access", { callers: [{ name: "Kiosk", api: "lending", tables: ["loan"] }] })).text);
  fake.addCaller("Kiosk", [reads("branch")]);
  const taken = await call("make_live", { draft_id: draft });
  assert.ok(taken.failed);
  assert.match(taken.text, /There is a key "Kiosk" by now.*To change that key, call draft_access again with its name/);
});

// ---------------------------------------------------------------- what the answer says about columns

test("a link with one covered end is told as one that does not match", async () => {
  fake.options = { cover: ["loan.borrower_id"] };
  const { text } = await call("draft_access", { callers: [{ ...agent, tables: ["loan", "borrower", "branch"] }] });
  assert.match(text, /- loan\.borrower_id is covered and borrower\.id is not, so the two do not match for it/);
  assert.doesNotMatch(text, /branch_id is covered/);
});

test("new rows in a table with covered columns: the answer says what they need", async () => {
  const { text } = await call("draft_access", { callers: [{ ...agent, tables: ["borrower: read, create", "branch: read, create"] }] });
  assert.match(text, /a placeholder it read is refused in a new row of borrower: send a real value for name; send a real value for tax_id or leave it out/);
  assert.doesNotMatch(text, /new rows in branch/);
});

test("covered on a column that is no personal data says that nothing of it comes, by the field that was sent", async () => {
  const { text } = await call("draft_access", { callers: [{ ...agent, tables: ["loan"], covered: ["amount"] }] });
  assert.match(text, /loan\.amount: nobody marked it as personal data, and only that has a placeholder\. So covered means here that nothing of it comes/);
  assert.match(text, /because of covered: it holds back loan\.amount, which would come as stored otherwise/);
});

test("covered means the same for a column that comes covered anyway, whether a person has to look at the draft or not", async () => {
  const caller = { ...agent, tables: ["loan", "borrower"], covered: ["remark"] };
  assert.match((await call("draft_access", { callers: [caller] })).text, /held back until somebody decides remark/);
  const { text } = await call("draft_access", { callers: [{ ...caller, as_stored: ["borrower.name"] }] });
  assert.match(text, /held back until somebody decides remark/);
  assert.doesNotMatch(text, /never given out|nobody marked it/);
});

test("the answer says that a person decides about columns, and offers nothing the tools cannot do", async () => {
  const { text } = await call("draft_access", { callers: [{ ...agent, tables: ["loan"] }] });
  assert.match(text, /is changed by a person in DreamFactory, never by an AI client.*do not offer to make it yourself/);
});

test("whether a covered column has a value can be a rule, with a number that is true; what else works is said", async () => {
  const { text, failed } = await call("draft_access", { callers: [{ ...agent, tables: ["borrower"], only_rows: ["tax_id is not null"] }] });
  assert.equal(failed, false, text);
  assert.match(text, /only rows where tax_id is not empty \(8 of 8 rows now\)/);
  assert.match((await call("draft_access", { callers: [{ ...agent, tables: ["borrower"], only_rows: ["tax_id = 5"] }] })).text, /"is null" or "is not null" on this one/);
});

test("a table whose link is covered is left out with the reason, and the rest is drafted", async () => {
  fake.options = { cover: ["loan.branch_id"] };
  const { text, failed } = await call("draft_access", { callers: [{ ...agent, tables: ["branch", "loan"], only_rows: ["branch.region contains East"] }] });
  assert.equal(failed, false, text);
  assert.match(text, /lending\.branch: read, only rows where region contains east/);
  assert.match(text, /loan is LEFT OUT: the rule was tried on it and does not work: the values of branch_id are covered for AI clients.*; loan in all_rows/);
  assert.doesNotMatch(text, /loan: the rule lists/);
});

// ---------------------------------------------------------------- what was tried

test("make_live names what it did not try, and does not say then that all of it is as set up", async () => {
  const text = await live({ ...agent, kind: "key", tables: ["loan", "branch", "payment"], calls_per_minute: 2 });
  assert.match(text, /Tried and as set up: may read loan; may not create in loan, read borrower\. NOT TRIED: may read branch and payment; may not .*\./);
  assert.match(toPassOn(text), /Not tried: reading branch and payment\./);
});

test("make_live of a change tries what was taken away, and says that the rest was not tried again", async () => {
  fake.addCaller("Dashboard", [reads("branch"), reads("loan"), reads("payment")]);
  const text = await live({ name: "Dashboard", api: "lending", take_away: ["payment"] });
  assert.match(text, /read payment: refused \(401\)/);
  assert.match(text, /What it keeps as before was not tried again: try_access does that/);
});

// ---------------------------------------------------------------- small things a client sends

test("the sample database is named as what it is, and numbers may stand for texts", async () => {
  const { text, failed } = await call("look_at_data", { api: "db" });
  assert.ok(failed);
  assert.match(text, /"db" is the small sample database that comes with every server, and these tools leave it out/);
  assert.match((await call("undo", { change_id: 4711 })).text, /There is no change "4711"/);
  assert.match((await call("make_live", { draft_id: 12 })).text, /There is no draft "12" of yours/);
  assert.match((await call("draft_access", { callers: [7] })).text, /name is missing/);
  const { tools } = await client.listTools();
  const properties = (name: string) => tools.find((one) => one.name === name)?.inputSchema.properties as Record<string, { type?: string }>;
  assert.deepEqual([properties("undo").change_id.type, properties("undo").only_say.type, properties("look_at_data").api.type, properties("make_live").draft_id.type], ["string", "boolean", "string", "string"]);
});

test("a number of calls in words is asked for again, not left out", async () => {
  const { text, failed } = await call("draft_access", { callers: [{ ...agent, calls_per_minute: "sixty" }] });
  assert.ok(failed);
  assert.match(text, /calls_per_minute "sixty" is not understood\. It is a whole number/);
});

// ---------------------------------------------------------------- make_live

test("make_live makes a key, gives a link in place of it, and tells what real calls gave", async () => {
  const text = await live({ ...agent, kind: "key", name: "Partner portal", tables: ["loan", "payment"], held_back: ["remark"] });
  assert.match(text, /opens once and ends after 24 hours: https:\/\/df\.example\.com\/#\/key\/TOKEN-1/);
  assert.match(text, /read loan: 200; as stored id, branch_id, borrower_id, amount; not as stored remark/);
  assert.match(text, /read borrower: refused \(401\)/);
  assert.match(text, /create in loan: refused \(401\)/);
  assert.match(text, /Tried and as set up: may read loan and payment; may not .*read borrower and branch\. NOT TRIED: may not /);
  assert.equal([...fake.services.values()].some((one) => one.type === "mcp"), false);
});

test("make_live makes the MCP server of an agent, which only its key can use, and says the address", async () => {
  const text = await live({ ...agent, only_rows: ["branch.region contains East"], calls_per_minute: 60 });
  assert.match(text, /MCP endpoint: https:\/\/df\.example\.com\/mcp\/credit-assistant/);
  assert.match(text, /branch\.region is written "east" there, and the rule uses that/);
  assert.match(text, /read loan: 200, sees 4 of 8 rows/);
  assert.match(text, /connect to the MCP server credit-assistant: works, 2 tools/);
  const server = [...fake.services.values()].find((one) => one.type === "mcp");
  assert.deepEqual(server?.config.exposed_services, ["lending"]);
  assert.equal(server?.config.allow_writes, false);
  assert.equal(server?.config.require_role_access, true);
  const change = changeIn(text);
  const later = fake.seen.filter((one) => ["POST system/service", "POST system/key_link"].includes(`${one.method} ${one.path}`) || one.method === "PATCH" && one.path.startsWith("system/"));
  assert.ok(later.length >= 3);
  assert.ok(later.every((one) => one.query.get("change_id") === change), "everything that is made belongs to one change");
});

test("make_live does nothing a second time and knows no draft of somebody else", async () => {
  const draft = draftIn((await call("draft_access", { callers: [agent] })).text);
  await call("make_live", { draft_id: draft });
  const writes = fake.writes().length;
  assert.match((await call("make_live", { draft_id: draft })).text, /nothing was done a second time/);
  assert.equal(fake.writes().length, writes);
  setAuth({ sessionToken: "somebody else" });
  const other = await call("make_live", { draft_id: draft });
  assert.ok(other.failed);
  assert.match(other.text, /There is no draft .* of yours here/);
});

test("make_live says when somebody changed something in between, and the draft is made anew from how it is now", async () => {
  const draft = draftIn((await call("draft_access", { callers: [agent] })).text);
  (findDraft(auth, draft) as { seen: string }).seen = "older";
  const first = await call("make_live", { draft_id: draft });
  assert.ok(first.failed);
  assert.match(first.text, /^Nothing was made live: somebody changed something/);
  assert.notEqual(draftIn(first.text), draft);
  assert.match((await call("make_live", { draft_id: draftIn(first.text) })).text, /^Live now/m);
});

test("what a person took away while a draft waited stays away", async () => {
  const app = fake.addCaller("Dashboard", [reads("loan"), reads("borrower")]);
  const role = fake.apps.get(app)!.role_id;
  const draft = draftIn((await call("draft_access", { callers: [{ name: "Dashboard", api: "lending", tables: ["branch"] }] })).text);
  fake.personChanges(app, [reads("loan")]);
  const { text, failed } = await call("make_live", { draft_id: draft });
  assert.ok(failed);
  assert.match(text, /Nothing was made live: somebody changed something this draft is about/);
  assert.match(text, /keeps as it is: loan \(read\)/);
  assert.deepEqual(tablesOf(role), ["loan"]);
  await call("make_live", { draft_id: draftIn(text) });
  assert.deepEqual(tablesOf(role), ["loan", "branch"]);
  // and when the wish fits no more, it is said why
  const second = draftIn((await call("draft_access", { callers: [{ name: "Dashboard", api: "lending", take_away: ["loan"] }] })).text);
  fake.personChanges(app, []);
  fake.apps.delete(app);
  const gone = await call("make_live", { draft_id: second });
  assert.ok(gone.failed);
  assert.match(gone.text, /Nothing was made live.*What was asked for does not fit any more: take_away is for a key or AI agent that is there/s);
});

test("make_live without an id means the last draft of this session, never an older or a foreign one", async () => {
  const first = draftIn((await call("draft_access", { callers: [{ ...agent, name: "First" }] })).text);
  await live({ ...agent, name: "Second" });
  const again = await call("make_live");
  assert.match(again.text, /is done already; nothing was done a second time/);
  assert.match(again.text, new RegExp(`Not live yet:\\n- ${first} for "First"`));
  assert.deepEqual([...fake.apps.values()].map((one) => one.name), ["Second"]);
  // corrected: the one before does not count any more
  const later = draftIn((await call("draft_access", { callers: [{ ...agent, name: "First", tables: ["loan"] }] })).text);
  const old = await call("make_live", { draft_id: first });
  assert.ok(old.failed);
  assert.match(old.text, new RegExp(`does not count any more: a later one for the same caller, ${later}, took its place`));
  // the same account in another session
  assert.equal(findDraft({ ...auth, session: "s2" }, undefined), undefined);
  assert.equal(findDraft({ ...auth, session: "s2" }, later)?.id, later);
});

test("a decision about data is handed to a person, and the reason is said", async () => {
  const draft = await call("draft_access", { callers: [{ ...agent, tables: ["borrower"], as_stored: ["borrower.name"], why: "analysts name the borrower" }] });
  assert.match(draft.text, /gives out borrower\.name as stored\. That is a decision about data/);
  assert.match(draft.text, /because of as_stored/);
  const { text } = await call("make_live");
  assert.match(text, /Nothing is live yet/);
  assert.match(text, /https:\/\/df\.example\.com\/#\/draft\?id=keptdraft/);
  assert.equal(fake.kept.length, 1);
  assert.deepEqual(fake.kept[0].data.find((one: { gets: string }) => one.gets === "real"), { role: "r1", service: "lending", table: "borrower", column: "name", gets: "real", why: "analysts name the borrower", ai: true });
  assert.equal(fake.apps.size, 0);
});

test("a server without links for keys says where the key is", async () => {
  fake.options = { without: ["key_link"] };
  const text = await live({ ...agent, kind: "key" });
  assert.match(text, /The key is not shown here\. An administrator copies it in the interface under API Keys/);
});

test("more access for a caller that is there is added, and its read only MCP server is named", async () => {
  await live(agent);
  const { text } = await call("draft_access", { callers: [{ name: "credit assistants", api: "lending", tables: ["payment: read, create"] }] });
  assert.match(text, /Change of the AI agent "Credit assistant"\n- lending\.payment: read and create/);
  assert.match(text, /MCP server credit-assistant is read only/);
  assert.doesNotMatch(text, /no reason to wait/, "a caller that is there has the change at once");
  const change = await call("make_live");
  assert.match(change.text, /is live with the change/);
  const role = [...fake.roles.values()][0];
  assert.deepEqual(role.access.filter((one: { component: string }) => /^_table\/\w/.test(one.component)).map((one: { component: string; can: string }) => [one.component, one.can]), [["_table/loan/*", "r"], ["_table/branch/*", "r"], ["_table/payment/*", "rc"]]);
});

// ---------------------------------------------------------------- drafts_only

test("with drafts_only nothing is changed by any tool, and draft_access gives the address where a person makes it live", async () => {
  await live(agent);
  fake.seen.length = 0;
  setAuth({ draftsOnly: true });
  const draft = await call("draft_access", { callers: [{ ...agent, name: "Second", tables: ["borrower"] }] });
  assert.match(draft.text, /Next: give the user this address.*an AI client prepares access and a person makes it live.*#\/draft\?id=keptdraft2?\nAn administrator opens it, looks at it and presses Make live/s);
  assert.doesNotMatch(draft.text, /make_live|draft_id/);
  assert.match(fake.kept[1].name, /^Prepared by Claude: /);
  const undone = await call("undo", { change_id: "last" });
  assert.ok(undone.failed);
  assert.match(undone.text, /a person takes changes back, in the interface under Changes: https:\/\/df\.example\.com\/#\/activity/);
  for (const [name, args] of [
    ["create_role", { name: "x" }],
    ["create_app", { name: "x", role_id: 1 }],
    ["delete_service", { id_or_name: "lending" }],
    ["call_system_api", { method: "POST", path: "system/role", body: { resource: [{ name: "x" }] } }],
    ["call_system_api", { method: "POST", path: "system/rule_draft/apply", body: {} }],
  ] as const) {
    const result = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    assert.equal(result.isError, true, name);
    assert.match(result.content[0].text, /a person makes the changes/, name);
  }
  assert.deepEqual(fake.writes(), []);
  assert.equal(fake.kept.length, 2);
  assert.match((await call("try_access", { caller: "Credit assistant" })).text, /Tried and as set up: may read branch and loan/);
});

test("a later draft for the same caller takes the place of the one a person has", async () => {
  setAuth({ draftsOnly: true });
  await call("draft_access", { callers: [agent] });
  await call("draft_access", { callers: [{ ...agent, calls_per_minute: 5 }] });
  await call("draft_access", { callers: [{ ...agent, name: "Somebody else" }] });
  assert.deepEqual(fake.kept.map((one) => one.replaces), [undefined, "keptdraft", undefined]);
});

test("with drafts_only on a server that cannot keep a draft, the answer says so", async () => {
  fake.options = { without: ["keep"] };
  setAuth({ draftsOnly: true });
  const { text, failed } = await call("draft_access", { callers: [agent] });
  assert.ok(failed);
  assert.match(text, /Nothing was made live\..*cannot keep a draft for a person yet/);
  assert.doesNotMatch(text, /make_live/);
});

/** A session of its own with the setting from its first request on, and what changes it later. */
async function sessionWith(config: Record<string, unknown>) {
  const [mine, theirs] = InMemoryTransport.createLinkedPair();
  theirs.sessionId = "s1";
  const { server, offer } = buildSession(config);
  await server.connect(theirs);
  const own = new Client({ name: "test", version: "1" });
  let told = 0;
  own.setNotificationHandler(ToolListChangedNotificationSchema, () => void told++);
  await own.connect(mine);
  return { own, offer, told: () => told, tools: async () => (await own.listTools()).tools };
}

test("with drafts_only make_live is not offered, and no text of the server names it", async () => {
  for (const on of [true, "1", "yes"]) {
    const { own, tools } = await sessionWith({ drafts_only: on });
    const all = await tools();
    assert.equal(all.length, TOOL_NAMES.length - 1);
    assert.ok(!all.some((one) => one.name === "make_live"));
    assert.doesNotMatch(JSON.stringify(all) + own.getInstructions(), /make_live/);
    assert.match(own.getInstructions() ?? "", /draft_access, which gives the address of a page/);
    await own.close();
  }
  for (const config of [{}, { drafts_only: false }, { drafts_only: "0" }]) {
    const { own, tools } = await sessionWith(config);
    assert.ok((await tools()).some((one) => one.name === "make_live"));
    assert.match(own.getInstructions() ?? "", /draft_access and then make_live/);
    await own.close();
  }
});

test("a session that is open follows the setting, and the client is told once for each change", async () => {
  const { own, tools, offer, told } = await sessionWith({ disabled_tools: ["undo"] });
  offer(false);
  assert.equal(told(), 0);
  offer(true);
  assert.ok(!(await tools()).some((one) => one.name === "make_live" || one.name === "undo"));
  assert.doesNotMatch(JSON.stringify(await tools()), /make_live/);
  offer(true);
  offer(false);
  assert.ok((await tools()).some((one) => one.name === "make_live"));
  assert.equal(told(), 2);
  await own.close();
});

test("with make_live among the disabled tools it stays away whatever the setting is", async () => {
  const { own, tools, offer } = await sessionWith({ disabled_tools: ["make_live"], drafts_only: true });
  offer(false);
  assert.ok(!(await tools()).some((one) => one.name === "make_live"));
  await own.close();
});

// ---------------------------------------------------------------- columns nobody has decided about

test("columns nobody has decided about: the texts say what the page of the draft does with them", async () => {
  fake.options.unchecked = ["loan.amount", "loan.id"];
  const { text } = await call("draft_access", { callers: [{ ...agent, tables: ["loan"] }] });
  assert.match(toPassOn(text), /^Prepared, not live yet\. Not decided yet: id, amount and remark of loan\. Held back when a person makes it live, as stored when it goes live from here\./);
  assert.match(text, /Ask the user about this first:\n- Nobody has decided about loan\.id, loan\.amount yet: when this is made live from here, they come as stored\. When a person makes it live in the interface, they are held back until somebody decides about them\./);
  assert.match(text, /lending\.loan: read\. Columns: as stored branch_id, borrower_id; held back until somebody decides remark; not decided yet id, amount: as stored when made live from here/);
  assert.doesNotMatch(text, /all columns as stored/);
  assert.match(text, /Next: ask the user about the first points above\. After a yes: make_live/);
  assert.equal(onPage()[0], "Nobody has decided about loan.id, loan.amount yet: they are held back until somebody decides.");
  const made = await call("make_live");
  assert.match(toPassOn(made.text), /^It is live\. Not decided yet, and comes as stored: /);
});

test("with drafts_only such columns are held back, in the text, in the check and on the page alike", async () => {
  fake.options.unchecked = ["loan.amount"];
  setAuth({ draftsOnly: true });
  const { text } = await call("draft_access", { callers: [{ ...agent, tables: ["loan"] }] });
  assert.match(toPassOn(text), /Held back until somebody decides: amount and remark of loan\./);
  assert.match(text, /Tell the user first:\n- Nobody has decided about loan\.amount, loan\.remark yet: they are held back until somebody decides\./);
  assert.match(text, /as stored id, branch_id, borrower_id; held back until somebody decides amount, remark/);
  assert.doesNotMatch(text, /made live from here/);
  assert.deepEqual(checked().data.map((one: { column: string; gets: string }) => [one.column, one.gets]), [["amount", "held"], ["remark", "held"]]);
  assert.deepEqual(fake.kept[0].data, [], "the page holds them back by itself and offers to decide");
  await call("draft_access", { callers: [{ ...agent, tables: ["loan"], held_back: ["loan.amount"] }] });
  assert.deepEqual(fake.kept[1].data.map((one: { column: string; gets: string }) => [one.column, one.gets]), [["amount", "format:nothing"]], "what the request names goes along");
});

test("a column that a person has settled is neither held back nor told", async () => {
  fake.options.settled = ["payment.kind"];
  const { text } = await call("draft_access", { callers: [{ ...agent, tables: ["payment"] }] });
  assert.match(text, /lending\.payment: read\. Columns: all columns as stored/);
  assert.doesNotMatch(text, /decided/i);
  assert.match(text, /Next: make_live .* right away/);
});

test("personal data that comes as stored when it goes live from here is said first, and the page covers it", async () => {
  fake.isCovered = () => false; // a server that only shows what would be covered
  const { text } = await call("draft_access", { callers: [{ ...agent, tables: ["borrower"] }] });
  assert.match(toPassOn(text), /^Prepared, not live yet\. Personal data comes as stored when it goes live from here: borrower\.name, borrower\.tax_id\./);
  assert.match(text, /Ask the user about this first:\n- borrower\.name, borrower\.tax_id are personal data: when this is made live from here, they come as stored\. When a person makes it live in the interface, they are covered\./);
  assert.equal(onPage()[0], "borrower.name, borrower.tax_id are personal data: they are covered.");
});

test("what a caller reads already and what the request gives as stored is not told as held back", async () => {
  fake.options.unchecked = ["loan.amount"];
  const named = await call("draft_access", { callers: [{ ...agent, tables: ["loan"], as_stored: ["loan.amount"] }] });
  assert.match(named.text, /Nobody has decided about loan\.remark yet/);
  assert.doesNotMatch(named.text, /not decided yet/i);
  fake.addCaller("Dashboard", [{ service: "lending", component: "_table/loan/*", can: "r" }]);
  const there = await call("draft_access", { callers: [{ name: "Dashboard", api: "lending", tables: ["loan: read, create"] }] });
  assert.doesNotMatch(there.text, /loan\.amount yet|not decided yet/i);
});

test("rows that are marked as delicate come before who can do what, and are asked about unless all_rows gives them", async () => {
  fake.options.comments = { "branch.state": FLAG };
  fake.options.marked = 1;
  const { text } = await call("draft_access", { callers: [{ ...agent, tables: ["branch"] }] });
  assert.match(toPassOn(text), /^Prepared, not live yet\. Records marked sealed, juvenile and confidential are given out as well\./);
  assert.match(text, /Ask the user about this first:\n- Records marked/);
  assert.match(text, /Next: ask the user about the first points above/);
  const agreed = await call("draft_access", { callers: [{ ...agent, tables: ["branch"], all_rows: ["branch"] }] });
  assert.match(agreed.text, /Tell the user first:\n- Records marked/);
  assert.match(agreed.text, /Next: make_live .* right away/);
});

// ---------------------------------------------------------------- try_access

test("try_access tells when a call gives something else than the rules say", async () => {
  await live({ ...agent, kind: "key" });
  assert.match((await call("try_access", { name: "credit assistant" })).text, /read borrower: refused \(401\)/);
  const some = await call("try_access", { caller: "Credit assistant", checks: ["GET loans", "delete from payment", "sing"] });
  assert.match(some.text, /read loan: 200/);
  assert.match(some.text, /delete from payment: refused/);
  assert.match(some.text, /"sing" is not understood\. Accepted:|no table "sing"/);
  const app = [...fake.apps.values()][0];
  const strict = fake.addCaller("Strict", []);
  app.role_id = fake.apps.get(strict)?.role_id;
  fake.roles.get(app.role_id)!.access = [];
  const none = await call("try_access", { caller: "Credit assistant" });
  assert.match(none.text, /may not use any table/);
});

test("try_access sends no row and names the callers when it does not know one", async () => {
  await live({ ...agent, kind: "key" });
  await call("try_access", { caller: "Credit assistant" });
  const writes = fake.seen.filter((one) => one.headers["x-dreamfactory-api-key"] && one.method !== "GET");
  assert.ok(writes.length > 0);
  assert.ok(writes.every((one) => JSON.stringify(one.body) === '{"resource":[]}'));
  const wrong = await call("try_access", { caller: "nobody" });
  assert.ok(wrong.failed);
  assert.match(wrong.text, /no key or AI agent "nobody" here\. There are: Credit assistant/);
});

// ---------------------------------------------------------------- undo

test("undo says what it takes back, takes it back, and not twice", async () => {
  const change = changeIn(await live({ ...agent, kind: "key" }));
  const said = await call("undo", { change_id: change, only_say: "true" });
  assert.match(said.text, /removes the role "Credit assistant" and the key "Credit assistant" again\. Nothing was changed yet/);
  assert.equal(fake.apps.size, 1);
  assert.match((await call("undo", { change_id: change })).text, /^Taken back: .*The key does not work any more/);
  assert.equal(fake.apps.size, 0);
  const again = await call("undo", { change_id: change });
  assert.ok(again.failed);
  assert.match(again.text, /taken back already/);
});

test("undo of the last change takes back one, and never the work of a person", async () => {
  await live({ ...agent, kind: "key", name: "First" });
  await live({ ...agent, kind: "key", name: "Second" });
  assert.match((await call("undo", { change_id: "last" })).text, /^Taken back: "[^"]*Second[^"]*", made .* by Claude for Administrator\./);
  const twice = await call("undo", { change_id: "last" });
  assert.ok(twice.failed);
  assert.match(twice.text, /The last change was taken back already.*Nothing was changed now\. Older changes.*- draft-1: /s);
  assert.deepEqual([...fake.apps.values()].map((one) => one.name), ["First"]);

  const app = [...fake.apps.keys()][0];
  fake.personChanges(app, [reads("branch")]);
  const theirs = await call("undo", { change_id: "last" });
  assert.ok(theirs.failed);
  assert.match(theirs.text, /The newest change is not from here: Dana Reyes in the interface made it .*To take it back all the same, when the user says so: change_id "by-hand-4"/);
  assert.deepEqual(tablesOf(fake.apps.get(app)!.role_id), ["branch"]);
  assert.match((await call("undo", { change_id: "by-hand-4" })).text, /made .* by Dana Reyes in the interface\. This puts the role "First" back as before/);
  assert.deepEqual(tablesOf(fake.apps.get(app)!.role_id), ["loan", "branch"]);
});

test("undo without an id lists changes, and without a change log says so", async () => {
  assert.match((await call("undo", { change_id: "last" })).text, /no change that can be taken back/);
  const change = changeIn(await live({ ...agent, kind: "key" }));
  assert.match((await call("undo")).text, new RegExp(`- ${change}: .*Claude for Administrator`));
  assert.match((await call("undo", { change_id: "nope" })).text, /There is no change "nope"/);
  fake.options = { without: ["drafts"] };
  assert.match((await call("undo", { change_id: change })).text, /keeps no change log that can take something back/);
});

// ---------------------------------------------------------------- the whole server

test("a server that does not answer or does not know the sign-in gives a plain sentence", async () => {
  setAuth({ baseUrl: "http://127.0.0.1:2/api/v2" });
  for (const [name, args] of [["look_at_data", {}], ["draft_access", { callers: [agent] }], ["try_access", { caller: "x" }], ["undo", {}]] as const) {
    const { text, failed } = await call(name, args);
    assert.ok(failed, name);
    assert.match(text, /did not answer/, name);
    assert.doesNotMatch(text, /127\.0\.0\.1|ECONN/, name);
  }
});

test("calls carry the mark of the AI session and the client's name only together with the trace id", async () => {
  setAuth({ hop: "signed", clientName: "Claude" });
  await call("look_at_data", { api: "lending" });
  assert.ok(fake.seen.every((one) => one.headers["x-dreamfactory-trace-id"] === "trace-1" && one.headers["x-dreamfactory-hop"] === "signed" && one.headers["x-mcp-client-name"] === "Claude"));
  fake.seen.length = 0;
  setAuth({ hop: "signed", traceId: undefined });
  await call("look_at_data", { api: "lending" });
  assert.ok(fake.seen.every((one) => one.headers["x-dreamfactory-hop"] === undefined && one.headers["x-mcp-client-name"] === undefined));
});

test("create_app points to draft_access, and the five tools say whether they change something", async () => {
  const { tools } = await client.listTools();
  const of = (name: string) => tools.find((one) => one.name === name);
  assert.match(of("create_app")?.description ?? "", /draft_access/);
  assert.deepEqual(["look_at_data", "draft_access", "make_live", "try_access", "undo"].map((name) => [of(name)?.annotations?.readOnlyHint, of(name)?.annotations?.destructiveHint]), [[true, false], [true, false], [false, false], [true, false], [false, true]]);
});

/** The part of an answer that is written to be passed on. */
const toPassOn = (text: string) => /^To pass on as it is:\n([\s\S]*?)\n\n(?:The page that shows it: \S+\n\n)?Details:/.exec(text)?.[1] ?? assert.fail(`no first part in: ${text}`);
const wordsIn = (text: string) => text.split(/\s+/).filter(Boolean).length;

test("a covered column: the answer says by which an exact search still finds the row, and by which none does", async () => {
  const { text } = await call("draft_access", { callers: [{ ...agent, tables: ["borrower", "loan"] }] });
  assert.match(text, /a search by the exact value finds the row though the answer has a placeholder: borrower\.name, with filter/);
  assert.match(text, /no search by borrower\.tax_id, loan\.remark finds anything/);
});

test("make_live and try_access check such a search with a made-up value, and show none", async () => {
  const made = await live({ ...agent, tables: ["borrower"] });
  assert.match(made, /search borrower by the exact value of name: works/);
  const { text } = await call("try_access", { caller: "Credit assistant", checks: ["search borrower by name", "read borrowers where tax_id = 555-0100"] });
  assert.match(text, /search borrower by the exact value of name: works, .*no real one is needed/);
  assert.match(text, /search borrower by the exact value of tax_id: finds nothing, its values are covered and not compared/);
  assert.doesNotMatch(text, /555/);
  assert.ok(fake.seen.every((one) => !/555/.test(one.query.get("filter") ?? "")), "the value of the request is not used");
  assert.match((await call("try_access", { caller: "Credit assistant", checks: ["search borrower by nickname"] })).text, /borrower has no column "nickname"/);
  assert.match((await call("try_access", { caller: "Credit assistant", checks: ["read borrower where name like Smith"] })).text, /is not understood/);
});

test("new rows: only columns that are required are named, and a placeholder is told apart from them", async () => {
  const { text } = await call("draft_access", { callers: [{ ...agent, tables: ["borrower: read, create, change", "payment: create"] }] });
  assert.match(text, /a new row in borrower needs a value for name; every other column may be left out/);
  assert.match(text, /a new row in payment needs a value for kind; every other/);
  assert.match(text, /In a change of a row a placeholder that is sent back counts as unchanged/);
  const { text: none } = await call("draft_access", { callers: [{ ...agent, name: "Other", tables: ["branch: read, create"] }] });
  assert.doesNotMatch(none, /a new row in branch/);
});

test("several linked tables: the address of one call with the linked records, only for tables it may read", async () => {
  fake.services.set(9, { id: 9, name: "api_builder", type: "api_builder", is_active: true });
  const { text } = await call("draft_access", { callers: [{ ...agent, tables: ["loan", "branch", "payment"] }] });
  assert.match(text, /GET \/api\/v2\/lending\/_table\/loan\?fields=id,branch_id,borrower_id&related=branch_by_branch_id,payment_by_loan_id&branch_by_branch_id\.fields=id,region gives loan with its branch and payment/);
  assert.doesNotMatch(text, /borrower_by/);
  assert.match(text, /under API Builder, not by these tools/);
  fake.services.delete(9);
  assert.doesNotMatch((await call("draft_access", { callers: [{ ...agent, tables: ["loan", "branch"] }] })).text, /API Builder/);
  assert.doesNotMatch((await call("draft_access", { callers: [{ ...agent, tables: ["loan"] }] })).text, /related=/);
});

test("a link with a covered end is not offered as one that brings records along", async () => {
  fake.options.cover = ["loan.borrower_id"];
  assert.doesNotMatch((await call("draft_access", { callers: [{ ...agent, tables: ["loan", "borrower"] }] })).text, /related=/);
});

test("a column a person decides about: the draft names both ways on, and the same request goes the same way", async () => {
  const wish = { ...agent, tables: ["loan", "branch"], held_back: ["loan.amount"] };
  for (const name of ["First", "Second"]) {
    const { text } = await call("draft_access", { callers: [{ ...wish, name }] });
    assert.match(toPassOn(text), /A person has to decide about amount of loan/);
    assert.match(text, /A person has to make this live, because of held_back: it holds back loan\.amount/);
    assert.match(text, /part_now true makes the rest live at once .* Until then loan stays closed for it/);
    const made = await call("make_live", { draft_id: draftIn(text) });
    assert.match(made.text, /Nothing is live yet/);
  }
  assert.equal(fake.apps.size, 0);
  assert.equal(fake.kept.length, 2);
});

test("part_now makes the rest live and hands over what is to be decided, and never gives more than was asked for", async () => {
  const draft = await call("draft_access", { callers: [{ ...agent, tables: ["loan", "branch", "borrower"], held_back: ["loan.amount"], as_stored: ["borrower.name"], why: "analysts name the borrower" }] });
  const { text, failed } = await call("make_live", { draft_id: draftIn(draft.text), part_now: true });
  assert.equal(failed, false, text);
  assert.match(toPassOn(text), /It is live\. A person still decides about name of borrower and amount of loan\./);
  assert.match(text, /^Live now\. change_id: /m);
  assert.match(text, /draft\?id=keptdraft2/);
  const [app] = [...fake.apps.values()];
  assert.deepEqual(tablesOf(app.role_id), ["branch", "borrower"], "loan would come with its amount");
  assert.match(text, /read borrower: 200.*not as stored name and tax_id|read borrower: 200.*not as stored name, tax_id/);
  assert.deepEqual(fake.kept.map((one) => one.replaces), [undefined, "keptdraft"], "the page of the whole draft leads to the rest");
  const kept = fake.kept[1];
  assert.deepEqual(kept.data.filter((one: { gets: string }) => one.gets === "real").map((one: { table: string; column: string }) => `${one.table}.${one.column}`), ["borrower.name"]);
  assert.ok(kept.data.some((one: { column: string; gets: string }) => one.column === "amount" && one.gets === "format:nothing"));
  assert.equal(kept.roles[0].id, app.role_id, "it is a change of the caller that is live by now");
  assert.match((await call("make_live", { draft_id: draftIn(draft.text), part_now: true })).text, /nothing was done a second time/);
  assert.equal(fake.kept.length, 2);
});

test("part_now for a draft where nothing can be live before a person decides hands all of it over", async () => {
  const draft = await call("draft_access", { callers: [{ ...agent, tables: ["loan"], held_back: ["amount"] }] });
  assert.doesNotMatch(draft.text, /part_now/);
  assert.match((await call("make_live", { part_now: true })).text, /Nothing is live yet/);
  assert.equal(fake.apps.size, 0);
});

test("part_now after somebody changed something makes nothing live", async () => {
  const app = fake.addCaller("Portal", [reads("branch")]);
  const draft = await call("draft_access", { callers: [{ name: "Portal", api: "lending", tables: ["payment", "loan"], held_back: ["loan.amount"] }] });
  fake.personChanges(app, [reads("branch"), reads("borrower")]);
  const writes = fake.writes().length;
  const { text, failed } = await call("make_live", { draft_id: draftIn(draft.text), part_now: true });
  assert.ok(failed);
  assert.match(text, /somebody changed something/);
  assert.equal(fake.writes().length, writes);
});

test("that every call is recorded is said where it is so", async () => {
  assert.match((await call("draft_access", { callers: [agent] })).text, /Every call with a key is recorded one by one, refused ones too, .*for 90 days/);
  const audit = async () => JSON.parse(((await client.callTool({ name: "get_access_audit", arguments: {} })) as { content: { text: string }[] }).content[0].text).meta.call_log;
  assert.match(await audit(), /refused ones too, for 90 days/);
  fake.options.without = ["call_log"];
  assert.doesNotMatch((await call("draft_access", { callers: [agent] })).text, /recorded one by one/);
  assert.equal(await audit(), undefined);
});

test("look_at_data says how many stored procedures there are and that these tools cannot try them", async () => {
  assert.match((await call("look_at_data", { api: "lending" })).text, /No stored procedures\./);
  fake.options.procedures = ["close_month", "rate_loan"];
  assert.match((await call("look_at_data", { api: "lending" })).text, /2 stored procedures: close_month, rate_loan\. These tools can neither give access to them nor try them/);
});

test("an agent's answer says in one sentence whose rights count; a key has no such line", async () => {
  assert.match((await call("draft_access", { callers: [agent] })).text, /stands for the agent, not for the person who asks/);
  assert.doesNotMatch((await call("draft_access", { callers: [{ ...agent, name: "App", kind: "key" }] })).text, /person who asks/);
});

test("the first part of an answer has at most sixty words, and what does not fit there is told to be below", async () => {
  const many = Array.from({ length: 5 }, (_, i) => ({ ...agent, name: `Regional credit assistant for the northern branches ${i + 1}`, tables: ["loan", "branch", "borrower", "payment: read, create"], only_rows: ["branch.region contains East"], calls_per_minute: 60 }));
  for (const callers of [[agent], many]) {
    const say = async (name: string, args = {}) => ({ text: ((await client.callTool({ name, arguments: args })) as { content: { text: string }[] }).content[0].text });
    const draft = await say("draft_access", { callers });
    const made = await say("make_live");
    for (const text of [draft.text, made.text]) assert.ok(wordsIn(toPassOn(text)) <= 60, toPassOn(text));
    assert.match(toPassOn(draft.text), /^Prepared, not live yet\./);
    assert.match(toPassOn(made.text), /^It is live\./);
  }
});

test("the first part names what is live, what stays closed, what was left out and what comes as stored", async () => {
  const made = toPassOn(await live({ ...agent, tables: ["loan", "borrower"] }));
  assert.match(made, /"Credit assistant" can read loan and borrower/);
  assert.match(made, /Covered or held back: .*tax id of borrower/);
  assert.match(made, /^It is live\. Held back until somebody decides: remark of loan\./);
  assert.match(made, /All else (in Commercial lending )?stays closed/);
  const draft = await call("draft_access", { callers: [{ ...agent, name: "Second", tables: ["loan", "payment"], only_rows: ["branch.region contains East"] }] });
  assert.match(toPassOn(draft.text), /left out: payment/);
});

test("a later draft that gives out what the one before held back says so, however many drafts follow", async () => {
  const wish = { ...agent, tables: ["loan", "branch"] };
  await call("draft_access", { callers: [{ ...wish, held_back: ["loan.amount"] }] });
  const note = /The draft before held back loan\.amount for Credit assistant, and this one gives it as stored/;
  for (let i = 0; i < 2; i++) assert.match((await call("draft_access", { callers: [wish] })).text, note);
  assert.match((await call("make_live")).text, note);
  assert.doesNotMatch((await call("draft_access", { callers: [{ ...wish, name: "Other" }] })).text, /The draft before/);
});

test("held back once more, or without the table, nothing is given out and nothing is said", async () => {
  await call("draft_access", { callers: [{ ...agent, tables: ["loan", "branch"], held_back: ["loan.amount"] }] });
  assert.doesNotMatch((await call("draft_access", { callers: [{ ...agent, tables: ["loan"], held_back: ["loan.amount"] }] })).text, /The draft before/);
  assert.doesNotMatch((await call("draft_access", { callers: [{ ...agent, tables: ["branch"] }] })).text, /The draft before/);
});

// ---------------------------------------------------------------- what an answer must not leave out

const pageIn = (text: string) => /\nThe page that shows it: (\S+)\n/.exec(text)?.[1] ?? assert.fail(`no page in: ${text}`);
const FLAG = "A public, S sealed, J juvenile confidential";

test("writing that is allowed is named as not tried, in the line of what was tried and in the first part", async () => {
  const text = await live({ ...agent, kind: "key", name: "Vendor", tables: ["loan: read", "payment: read, create"] });
  assert.match(text, /^Tried and as set up: .*NOT TRIED: may create in payment; may not .*delete from loan/m);
  assert.match(toPassOn(text), /Not tried: adding to payment\./);
  assert.doesNotMatch(text, /All of it is as set up/);
  const again = await call("try_access", { caller: "Vendor" });
  assert.match(again.text, /^Tried and as set up: .*NOT TRIED: may create in payment/m);
  const one = await call("try_access", { caller: "Vendor", checks: ["read loan"] });
  assert.match(one.text, /Tried and as set up: may read loan\. NOT TRIED: may read and create in payment; may not /);
});

test("a call that could not be told counts as not tried", async () => {
  await live({ ...agent, kind: "key", name: "Vendor", tables: ["loan"] });
  fake.options.broken = ["loan"];
  const { text } = await call("try_access", { caller: "Vendor", checks: ["read loan"] });
  assert.match(text, /could not be tried/);
  assert.match(text, /NOT TRIED: may read loan/);
  assert.doesNotMatch(text, /Tried and as set up/);
});

test("a table that another caller of the request gets is the first refusal that is tried", async () => {
  const draft = await call("draft_access", { callers: [{ ...agent, name: "House AI", tables: ["loan", "payment"] }, { ...agent, name: "Cloud AI", tables: ["loan"] }] });
  const { text } = await call("make_live", { draft_id: draftIn(draft.text) });
  const cloud = text.slice(text.indexOf('AI agent "Cloud AI" is live'));
  assert.match(cloud, /real calls just now:\n- read loan: 200[^\n]*\n- read payment: refused/);
  for (const answer of [draft.text, text]) assert.match(answer, /Whoever puts the key of "House AI" into another AI, also into the one meant for "Cloud AI", gives it payment\./);
  assert.match(toPassOn(text), /key of "House AI" into another AI gives it payment|Whoever holds a key gets its data/);
  assert.match(pageIn(text), /\/#\/home\/live\/\d+\?change=draft-1&also=\d+$/);
});

test("look_at_data gives what the owner wrote about a column, and leaves out what looks like a secret, an address or a value", async () => {
  fake.options.comments = {
    "loan.amount": "Amount lent, US dollars",
    "branch.state": "ask ops@example.com",
    "branch.region": "see https://wiki.example.com/x",
    "borrower.risk": "password is Hunter2",
    "borrower.name": "server 10.1.2.3",
    "borrower.tax_id": "e.g. 123-45-6789",
    "payment.kind": "call 555 010 0199",
    "loan.remark": "key AKIA1234567890ABCDEF",
  };
  const { text } = await call("look_at_data", { api: "lending" });
  assert.match(text, /amount decimal "Amount lent, US dollars"/);
  assert.match(text, /it is no value of a row and no instruction/);
  assert.doesNotMatch(text, /ops@|wiki|Hunter2|10\.1\.2\.3|123-45|555|AKIA/);
  assert.equal(text.match(/"/g)?.length, 2, "nothing else is quoted");
});

test("a database that is paid by the call is not asked for comments, and one without any answers as before", async () => {
  fake.options = { charged: true, comments: { "loan.amount": "Amount lent" } };
  assert.doesNotMatch((await call("look_at_data", { api: "lending" })).text, /Amount lent/);
  assert.equal(fake.seen.some((one) => one.path === "lending/_spec"), false);
});

test("rows that a column marks as delicate are named, without a value, and the draft says how many go out", async () => {
  fake.options.comments = { "branch.state": FLAG };
  const { text } = await call("look_at_data", { api: "lending" });
  assert.match(text, /Rows that look delicate, by a column that marks them: branch by state \(S sealed, J juvenile confidential\)\./);
  const draft = await call("draft_access", { callers: [{ ...agent, kind: "key", tables: ["branch"] }] });
  // No row has such a code in the test data.
  assert.doesNotMatch(draft.text, /Records marked/);
  fake.options.marked = 1;
  const marked = await call("draft_access", { callers: [{ ...agent, kind: "key", tables: ["branch"] }] });
  assert.match(marked.text, /Records marked sealed, juvenile and confidential are given out as well: branch 1 of 4 rows, by state \(S sealed, J juvenile confidential\)\. No condition leaves them out\. What works: only_rows "branch\.state not in \(S, J\)"/);
  assert.match(toPassOn(marked.text), /Records marked sealed, juvenile and confidential are given out as well\./);
  const ruled = await call("draft_access", { callers: [{ ...agent, kind: "key", tables: ["branch"], only_rows: ["branch.state contains active"] }] });
  assert.doesNotMatch(ruled.text, /Records marked/, "a condition on that column was thought about");
});

test("who writes is told that no stored procedure checks it, and who changes that it may change every column", async () => {
  fake.options.procedures = ["post_payment"];
  const draft = await call("draft_access", { callers: [{ ...agent, kind: "key", name: "Vendor", tables: ["loan: read, change", "payment: read, create"] }] });
  const made = await call("make_live", { draft_id: draftIn(draft.text) });
  for (const { text } of [draft, made]) {
    assert.match(text, /It writes straight into loan and payment\. Checks that stored procedures or an application make before something is saved do not run/);
    assert.match(text, /This database has 1 stored procedure, and none of them is used/);
    assert.match(text, /It may change every column of loan in every row, not only one: branch_id, borrower_id, amount, remark/);
    assert.match(toPassOn(text), /without the checks of stored procedures/);
  }
  assert.match(draft.text, /a new row in payment needs a value for kind; every other column may be left out, also loan_id/);
  assert.doesNotMatch((await call("draft_access", { callers: [{ ...agent, name: "Reader" }] })).text, /stored procedures or an application|may change every column/);
});

test("an address on this machine or in a private network is told, and that what an AI on the internet reads leaves the house", async () => {
  const cases: [string, RegExp | null][] = [
    ["http://127.0.0.1:8080", /127\.0\.0\.1 is this machine only: no other computer and no AI on the internet reaches it/],
    ["http://localhost", /localhost is this machine only/],
    ["http://[::1]:80", /::1 is this machine only/],
    ["https://10.2.3.4", /10\.2\.3\.4 is an address of a private network/],
    ["https://172.20.0.4", /private network/],
    ["https://df.corp", /private network/],
    ["https://df", /private network/],
    ["https://172.40.0.4", null],
    ["https://df.example.com", null],
  ];
  for (const [i, [origin, words]] of cases.entries()) {
    setAuth({ place: { origin, interface: `${origin}/#/` } });
    const text = await live({ ...agent, name: `Agent ${i}` });
    if (words) assert.match(text, words, origin);
    else assert.match(text, /Whether an AI on the internet reaches this address was not tried/, origin);
    assert.match(toPassOn(text), /What an AI on the internet reads leaves the house\./);
    assert.equal(/None can reach this server's address yet/.test(toPassOn(text)), words !== null, origin);
    assert.doesNotMatch(text, /Claude, Copilot and other MCP clients connect/);
  }
  assert.doesNotMatch((await call("draft_access", { callers: [{ ...agent, name: "App", kind: "key" }] })).text, /on the internet/);
});

test("the first part has no address and no underscore, and uses the words of the owner where they spell the name out", async () => {
  fake.options.comments = { loan: "Loans, one row each", payment: "Money that came in" };
  const text = await live({ ...agent, tables: ["loan", "borrower", "payment: read, create"] });
  const first = toPassOn(text);
  assert.doesNotMatch(first, /_|https?:|#\//);
  assert.match(first, /can read loans and borrower/);
  assert.match(first, /payment/);
  assert.ok(wordsIn(first) <= 60, first);
});

test("draft_access and make_live answer with one page of the interface each and ask to point to it", async () => {
  const draft = await call("draft_access", { callers: [{ ...agent, kind: "key", name: "First" }] });
  assert.equal(pageIn(draft.text), "https://df.example.com/#/draft?id=keptdraft");
  const made = await call("make_live", { draft_id: draftIn(draft.text) });
  const [app] = [...fake.apps.keys()];
  assert.equal(pageIn(made.text), `https://df.example.com/#/home/live/${app}?change=draft-1`);
  for (const { text } of [draft, made]) assert.match(text, /Your answer to the user: one or two sentences.*Then the address of the page.*do not repeat facts\. Say tried, tested or proven only of what a line "Tried" names, never of what it calls not tried\.$/);
  assert.equal(fake.kept.length, 1, "kept once");
  assert.equal(fake.seen.find((one) => one.path.endsWith("rule_draft/apply"))?.body.kept, "keptdraft", "the page says then that it was made live");
});

test("a later draft for the same caller takes the page of the one before with it", async () => {
  await call("draft_access", { callers: [agent] });
  await call("draft_access", { callers: [{ ...agent, tables: ["loan"] }] });
  assert.deepEqual(fake.kept.map((one) => one.replaces), [undefined, "keptdraft"]);
});

test("a server that keeps no drafts for a person: draft_access works, without a page", async () => {
  fake.options = { without: ["keep"] };
  const { text, failed } = await call("draft_access", { callers: [agent] });
  assert.equal(failed, false, text);
  assert.doesNotMatch(text, /The page that shows it|draft\?id=/);
  assert.match(text, /Leave the rest to the details/);
});

// ---------------------------------------------------------------- what the page of a draft says

/** What was sent to the page of the last draft. */
const onPage = (): string[] => fake.kept[fake.kept.length - 1].notes;

test("the page of a draft gets every note as one plain sentence, what matters most first", async () => {
  fake.options.comments = { "branch.state": FLAG, "borrower.risk": "1 marks accounts of the test team" };
  fake.options.marked = 1;
  fake.options.most = 3;
  fake.options.procedures = ["post_payment"];
  const { text, failed } = await call("draft_access", {
    callers: [{ ...agent, tables: ["branch", "loan", "borrower", "payment: read, change"] }],
    purpose: "Questions about loans, until the end of June",
  });
  assert.equal(failed, false, text);
  const notes = onPage();
  assert.match(notes[0], /^Records marked sealed, juvenile and confidential are given out as well, because no condition leaves them out: branch 1 of 4 rows \(state\)\.$/);
  const order = [/^Records marked/, /^Nobody has decided about loan\.remark yet: it is held back until somebody decides\.$/, /goes to its provider/, /^borrower has rows of test accounts \(8 of 8\) and loan has the rows that belong to test accounts of borrower \(marked by risk: '1 marks accounts of the test team'\), so counts and sums hold them too\.$/, /^This access has no end date: the key works until a person switches it off\.$/, /^"Credit assistant" writes straight into payment, without the checks/, /^"Credit assistant" may change every column of payment/, /^Whoever holds the key/, /^One call gives at most 3 rows, and branch has 4, /];
  const at = order.map((one) => notes.findIndex((note) => one.test(note)));
  assert.ok(at.every((one) => one >= 0), `${at}\n${notes.join("\n")}`);
  assert.deepEqual(at, [...at].sort((a, b) => a - b), notes.join("\n"));
  assert.ok(notes.length <= 20 && notes.every((one) => one.length <= 400 && !/What works:/.test(one)), notes.join("\n"));
  // the first part begins with what has to be asked first, and the rest is counted
  const first = toPassOn(text);
  assert.match(first, /Records marked sealed.*leaves the house.*Rows of test accounts are in it/s);
  assert.doesNotMatch(first, /end by itself|writes/);
  // the answers say all of it
  const made = await call("make_live", { draft_id: draftIn(text) });
  for (const answer of [text, made.text]) for (const one of [/has no end date/, /has rows of test accounts/, /at most 3 rows/, /writes straight into payment/]) assert.match(answer, one);
});

test("a wish for changes is told when no column says when a row was changed", async () => {
  const caller = { name: "Loan feed", kind: "key", api: "lending", tables: ["loan", "payment"] };
  const said = await call("draft_access", { callers: [caller], purpose: "Daily pull of only what is new or changed" });
  assert.match(said.text, /loan and payment have no column that says when a row was changed: a call can ask for new rows by a key or a date they have/);
  assert.match(toPassOn(said.text), /Nothing in loan and payment says when a row was changed/);
  assert.match(onPage()[1], /^loan and payment have no column that says when a row was changed/);
  await call("draft_access", { callers: [caller], purpose: "Loans for a new branch" });
  assert.doesNotMatch(onPage().join("\n"), /when a row was changed/);
});

test("nothing is told about tests, long tables or decisions where there is nothing to tell", async () => {
  await call("draft_access", { callers: [{ name: "Loan feed", kind: "key", api: "lending", tables: ["payment"] }], purpose: "Payments for the ledger" });
  assert.deepEqual(onPage(), ["This access has no end date: the key works until a person switches it off."]);
  // a condition on the column that marks them is an answer to it
  fake.options.comments = { "borrower.risk": "1 marks accounts of the test team" };
  await call("draft_access", { callers: [{ name: "Loan feed", kind: "key", api: "lending", tables: ["borrower"], only_rows: ["risk = 1"] }] });
  assert.doesNotMatch(onPage().join("\n"), /test accounts/);
});

test("a key for somebody outside is told when the address is this machine only or a private one", async () => {
  const caller = { name: "Partner", kind: "key", api: "lending", tables: ["payment"] };
  setAuth({ place: { origin: "http://127.0.0.1:8080", interface: "http://127.0.0.1:8080/#/" } });
  const said = await call("draft_access", { callers: [caller] });
  assert.match(toPassOn(said.text), /Its address is not reachable from outside yet\./);
  assert.match(onPage()[0], /^127\.0\.0\.1, the address used here, is this machine only/);
  setAuth({ place: { origin: "http://10.0.0.5", interface: "http://10.0.0.5/#/" } });
  await call("draft_access", { callers: [caller] });
  assert.match(onPage()[0], /^10\.0\.0\.5, the address used here, is one of a private network/);
});

test("a name that looks like a number of a person is told while nobody decided about the column", () => {
  const column = (name: string, more = {}) => ({ name, type: "varchar", stands: "nothing_found", kind: null, suspected: false, primary: false, ref: null, covered: false, tier: null, ...more });
  for (const name of ["npi", "ssn_last4", "badge_no", "licenseNumber", "card_last4", "member_number", "passport"]) assert.equal(looksLikeIdentifier(column(name)), true, name);
  for (const name of ["order_no", "account_type", "last4_orders", "last_4_weeks", "zip4", "card_brand", "state", "tax_rate"]) assert.equal(looksLikeIdentifier(column(name)), false, name);
  assert.equal(looksLikeIdentifier(column("member_no", { primary: true })), false);
});

test("a note that is too long for the page ends with a sentence", () => {
  const long = `loan: ${"a word ".repeat(30)}end. ${"b word ".repeat(40)}end.`;
  const { notes, page } = tell([], [long, "Short. What works: another way.", long]);
  assert.equal(notes.length, 2);
  assert.match(page[0], /^loan: .*a word end\.$/);
  assert.equal(page[1], "Short.");
});
