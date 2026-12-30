/**
 * What a hurried client sends to draft_access and what is read out of it.
 *
 * Run with: npm test
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { caller, callers, names, rules, tables } from "../src/access/input";
import { match, parseActions, parseColumn, parseKind, parseRule, parseTable, ruleWords, sameName } from "../src/access/names";
import { filterFor, linksOf, pathBetween, viewFor } from "../src/access/rows";
import type { Column } from "../src/access/facts";

const column = (name: string, type: string, ref: Column["ref"] = null): Column => ({ name, type, ref, stands: null, kind: null, suspected: false, primary: false, covered: false });

test("lists come as lists, as text, as objects or as JSON in a text", () => {
  assert.deepEqual(names("claims, providers and members"), ["claims", "providers", "members"]);
  assert.deepEqual(names('["claims","providers"]'), ["claims", "providers"]);
  assert.deepEqual(names(undefined), []);
  assert.deepEqual(tables([{ table: "notes", actions: ["read", "create"] }, "claims"]), ["notes: read, create", "claims"]);
  assert.deepEqual(tables({ notes: "read" }), ["notes: read"]);
  assert.deepEqual(rules({ region: ["East", "West"], status: 1 }), ["region in (East, West)", "status = 1"]);
  assert.deepEqual(rules([{ table: "branch", column: "region", value: "East" }]), ["branch.region = East"]);
});

test("fields under other names are read, unknown ones are kept by name, also when it is read twice", () => {
  const once = caller({ title: "Portal", Database: "claims", table: "claims", verbs: "GET", "rate limit": { requests: "1,000", period: "hour" }, colour: "red" }) as Record<string, unknown>;
  for (const one of [once, caller(once) as Record<string, unknown>]) {
    assert.deepEqual([one.name, one.api, one.tables, one.actions, one.calls_per_hour, one.not_understood], ["Portal", "claims", ["claims"], ["GET"], 1000, ["colour"]]);
  }
  assert.equal(callers(undefined, { name: "Portal", tables: "claims", purpose: "x" }).length, 1);
  assert.equal(callers('[{"name":"a"},{"name":"b"}]').length, 2);
});

test("a number of calls is read with its period, and one that is none is kept by name", () => {
  const read = (given: Record<string, unknown>) => {
    const { calls_per_minute: minute, calls_per_hour: hour, calls_per_day: day, not_a_number: wrong } = caller(caller({ name: "x", ...given })) as Record<string, unknown>;
    return [minute, hour, day, wrong];
  };
  assert.deepEqual(read({ calls_per_minute: 60 }), [60, undefined, undefined, undefined]);
  assert.deepEqual(read({ calls_per_minute: "3 per minute" }), [3, undefined, undefined, undefined]);
  assert.deepEqual(read({ calls_per_minute: "100 per hour" }), [undefined, 100, undefined, undefined]);
  assert.deepEqual(read({ calls_per_day: "1,000 calls" }), [undefined, undefined, 1000, undefined]);
  assert.deepEqual(read({ calls_per_minute: "sixty" }), [undefined, undefined, undefined, ['calls_per_minute "sixty"']]);
  assert.deepEqual(read({ rate_limit: "many" }), [undefined, undefined, undefined, ['rate_limit "many"']]);
});

test("a caller that is no object, and a rule that is to take the place of another", () => {
  assert.deepEqual((caller(7) as Record<string, unknown>).tables, []);
  assert.equal((caller({ name: "x", replace_rule: "yes" }) as Record<string, unknown>).drop_old_rule, true);
});

test("actions are read in the words of people and of HTTP", () => {
  assert.deepEqual(parseActions(["GET", "insert", "PATCH", "remove"]), { can: "rcud", unknown: [] });
  assert.deepEqual(parseActions(["read only"]).can, "r");
  assert.deepEqual(parseActions(["fly"]).unknown, ["fly"]);
});

test("names fit in any case, with any separator, singular or plural, and never by a guess", () => {
  const all = ["Appeal Letters", "claims", "claims_archive", "members"];
  assert.equal(match("appeal_letter", all, (one) => one).found, "Appeal Letters");
  assert.equal(match("Claim", all, (one) => one).found, "claims");
  assert.deepEqual(match("membrs", all, (one) => one), { close: ["members"] });
  assert.ok(sameName("branches", "branch") && sameName("Categories", "category") && !sameName("address", "adres"));
  assert.equal(parseTable("notes: read, create").table, "notes");
  assert.deepEqual(parseColumn("borrower.tax id"), { table: "borrower", column: "tax id" });
});

test("the kind of a caller comes from what was said, else from its name", () => {
  assert.equal(parseKind("AI assistant", "x"), "ai_agent");
  assert.equal(parseKind(undefined, "Credit assistants"), "ai_agent");
  assert.equal(parseKind(undefined, "Partner portal"), "key");
  assert.equal(parseKind("spaceship", "x"), null);
});

test("a row rule is one condition; more than that is not understood", () => {
  const read = (given: string) => {
    const rule = parseRule(given);
    return rule && `${rule.table ? `${rule.table}.` : ""}${ruleWords(rule)}`;
  };
  assert.equal(read("branch.region = East"), "branch.region = East");
  assert.equal(read("region is East"), "region = East");
  assert.equal(read("status in ('open', 'new')"), "status is one of open, new");
  assert.equal(read("closed_on is null"), "closed_on is empty");
  assert.equal(read("state = 'x' or 1=1"), null);
  assert.equal(read("the good ones"), null);
});

test("a filter holds the value as it is, or there is none", () => {
  const of = (given: string, type = "varchar") => filterFor(parseRule(given)!, column(given.split(" ")[0], type));
  assert.deepEqual(of("region = East").filter, { name: "region", operator: "=", value: "'East'" });
  assert.deepEqual(of("region contains East").filter, { name: "region", operator: "LIKE", value: "'%East%'" });
  assert.deepEqual(of("amount > 100", "decimal").filter, { name: "amount", operator: ">", value: "100" });
  assert.match(of("amount > many", "decimal").problem ?? "", /amount is a number/);
  assert.match(of("region contains 100%").problem ?? "", /does not work with %/);
  assert.match(filterFor({ column: "region", operator: "=", values: ["O'Hara"] }, column("region", "varchar")).problem ?? "", /quotes, brackets/);
});

test("a view follows the links in both directions and quotes names by the kind of database", () => {
  const all = new Map([
    ["branch", linksOf([column("id", "int")])],
    ["loan", linksOf([column("branch_id", "int", { table: "branch", column: "id" }), column("borrower_id", "int", { table: "borrower", column: "id" })])],
    ["borrower", linksOf([column("id", "int")])],
    ["alone", []],
  ]);
  const rule = parseRule("region = East")!;
  const filter = filterFor(rule, column("region", "varchar")).filter!;
  assert.equal(
    viewFor("mysql", "borrower", rule, filter, pathBetween("borrower", "branch", all)!, ["id", "Full Name"]).sql,
    "CREATE VIEW borrower_east AS SELECT id, `Full Name` FROM borrower WHERE id IN (SELECT borrower_id FROM loan WHERE branch_id IN (SELECT id FROM branch WHERE region = 'East'));",
  );
  assert.equal(pathBetween("alone", "branch", all), null);
});
