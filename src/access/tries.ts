import { callWithKey, dreamFactoryFetch, type KeyCall } from "../dreamfactory";
import type { AuthContext } from "../types";
import { columns as columnsOf, inTurns, pickApi, pickTable, sensitiveFirst, sentence, serversOf, sheet as readSheet, Told, type Caller } from "./facts";
import { isSearchable } from "./facts";
import { and, match, parseActions, parseTable, some } from "./names";
import type { PlannedCaller } from "./plan";

/**
 * Real calls with the key of a caller, made by this server. An answer says what came back: the status, names of columns,
 * which of them did not come as stored, and numbers of rows. No value of a table is read out of it, and no call is made
 * that could write something.
 */

const MOST_ALLOWED = 12;
const MOST_REFUSED = 3;
const MOST_FIRST = 8;
const MOST_CALLS = 30;
const MOST_SEARCHES = 2;

type Action = "r" | "c" | "u" | "d";

/** One thing a caller may do or may not do. A table it may not use at all is one, whatever the action. */
export interface Permission {
  api: string;
  table: string;
  action: Action;
  allowed: boolean;
}

/** What the real calls with one key showed. */
export interface Proof {
  text: string;
  /** Something came back that is not as set up. */
  isWrong: boolean;
  /** A table was read. */
  hasRead: boolean;
  untried: Permission[];
}

interface Try {
  api: string;
  table: string;
  action: Action;
  /** What it should be by the rules of the server; undefined when that is not known. */
  allowed?: boolean;
  rule?: { all?: number };
  hidden?: string[];
  /** A search by the exact value of a column. `works` is what is known about it: undefined when it is not. */
  search?: { column: string; type: string; works?: boolean };
}

interface Tried {
  line: string;
  /** Null when it could not be told. */
  asSetUp: boolean | null;
}

const VERBS = { r: "GET", c: "POST", u: "PATCH", d: "DELETE" } as const;
const WORDS = { r: "read", c: "create in", u: "change", d: "delete from" } as const;

/** A value nobody has: whether a condition is compared at all shows without one that is there. */
function madeUp(type: string): string {
  if (/int|dec|num|float|double|real|serial|money/i.test(type)) return "-1";
  if (/date|time/i.test(type)) return "'1800-01-01'";
  if (/uuid|uniqueid/i.test(type)) return "'00000000-0000-0000-0000-000000000000'";
  return "'no such value'";
}

function decoded(name: string): string {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

async function runSearch(auth: AuthContext | undefined, key: string, agent: boolean, { api, table, allowed, search }: Try & { search: NonNullable<Try["search"]> }): Promise<Tried> {
  const { column, type, works } = search;
  const what = `search ${table} by the exact value of ${column}`;
  const call = await callWithKey(auth, key, "GET", `${encodeURIComponent(api)}/_table/${encodeURIComponent(table)}`, { agent, query: { limit: 1, filter: `(${column} = ${madeUp(type)})` } });
  if (call.status === 401 || call.status === 403) return { line: `- ${what}: refused (${call.status})`, asSetUp: allowed === undefined ? null : !allowed };
  if (call.status !== 200) return { line: `- ${what}: could not be tried (${call.status || "no answer"})`, asSetUp: null };
  const left = (call.rewrites ?? []).filter((one) => one.startsWith("filter:")).map((one) => decoded(one.slice(7)).toLowerCase());
  if (left.includes("*")) return { line: `- ${what}: could not be tried, the server does not read a condition on a column with such a name`, asSetUp: null };
  const compared = !left.includes(column.toLowerCase());
  return {
    line: `- ${what}: ${compared ? "works, the value is compared with what is stored (tried with a made-up value, no real one is needed)" : "finds nothing, its values are covered and not compared"}`,
    asSetUp: works === undefined ? null : works === compared,
  };
}

async function run(auth: AuthContext | undefined, key: string, agent: boolean, one: Try): Promise<Tried> {
  if (one.search) return runSearch(auth, key, agent, { ...one, search: one.search });
  const path = `${encodeURIComponent(one.api)}/_table/${encodeURIComponent(one.table)}`;
  const what = `${WORDS[one.action]} ${one.table}`;
  const call =
    one.action === "r"
      ? await callWithKey(auth, key, "GET", path, { agent, query: { limit: 1, ...(one.rule ? { include_count: true } : {}) } })
      : // An empty list of rows: refused or not is decided before it is looked at, and there is nothing to write.
        await callWithKey(auth, key, VERBS[one.action], path, { agent, body: { resource: [] } });
  const refusal = call.status === 401 || call.status === 403;
  if (refusal) return { line: `- ${what}: refused (${call.status})`, asSetUp: one.allowed === undefined ? null : !one.allowed };
  if (call.status === 429) return { line: `- ${what}: not tried, the limit on calls is reached`, asSetUp: null };
  if (call.status === 0 || call.status >= 500) return { line: `- ${what}: could not be tried, ${call.status === 0 ? "the server did not answer" : "the database behind it did not answer"}`, asSetUp: null };
  if (one.action !== "r") return { line: `- ${what}: allowed (tried without a row, so nothing was written)`, asSetUp: one.allowed === undefined ? null : one.allowed };
  if (call.status !== 200) return { line: `- ${what}: ${call.status}`, asSetUp: null };
  return { ...readings(one, call, what), asSetUp: one.allowed === false ? false : uncovered(one, call).length === 0 };
}

const firstRow = (call: KeyCall): Record<string, unknown> | undefined => {
  const all = (call.data as { resource?: unknown } | null)?.resource;
  return Array.isArray(all) && all[0] && typeof all[0] === "object" ? (all[0] as Record<string, unknown>) : undefined;
};

/** Columns that should not come as stored and do. */
function uncovered(one: Try, call: KeyCall): string[] {
  const row = firstRow(call);
  if (!row || !one.hidden) return [];
  return one.hidden.filter((name) => row[name] !== null && row[name] !== undefined && !call.maskedFields.includes(name));
}

function readings(one: Try, call: KeyCall, what: string): { line: string } {
  const row = firstRow(call);
  const total = (call.data as { meta?: { count?: unknown } } | null)?.meta?.count;
  const seen = typeof total === "number" ? `, sees ${total}${one.rule?.all !== undefined ? ` of ${one.rule.all}` : ""} rows` : "";
  if (!row) return { line: `- ${what}: 200${seen || ", no row came back"}` };
  const names = Object.keys(row);
  const hidden = names.filter((name) => call.maskedFields.includes(name));
  const real = names.filter((name) => !call.maskedFields.includes(name));
  const wrong = uncovered(one, call);
  return {
    line:
      `- ${what}: 200${seen}; as stored ${some(real, 20) || "nothing"}${hidden.length ? `; not as stored ${some(hidden, 20)}` : ""}` +
      (wrong.length ? `. WRONG: ${and(wrong)} should not come as stored` : ""),
  };
}

async function keyOf(auth: AuthContext | undefined, appId: number): Promise<{ key: string; agent: boolean }> {
  const result = await dreamFactoryFetch("GET", `system/app/${appId}`, { auth, query: { fields: "id,api_key,description,is_active" } });
  const { api_key: key, description, is_active: active } = (result.ok ? result.data : {}) as { api_key?: unknown; description?: unknown; is_active?: unknown };
  if (!result.ok) throw new Told(`Its key could not be read, so nothing was tried. ${sentence(result)}`);
  if (active === false) throw new Told("Its key is switched off, so every call is refused. Nothing was tried.");
  if (typeof key !== "string" || key === "" || /^\*+$/.test(key)) throw new Told("Your account may not read this key, so nothing was tried.");
  return { key, agent: /\bAI agent\b/i.test(String(description ?? "")) };
}

/** Connects to the MCP server of an agent as its client does. */
async function tryServer(auth: AuthContext | undefined, key: string, name: string): Promise<Tried> {
  const post = (method: string, params: unknown, id?: number, session?: string) =>
    callWithKey(auth, key, "POST", `../../mcp/${encodeURIComponent(name)}`, {
      agent: true,
      body: { jsonrpc: "2.0", method, params, ...(id ? { id } : {}) },
      headers: { Accept: "application/json, text/event-stream", ...(session ? { "Mcp-Session-Id": session } : {}) },
    });
  const start = await post("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "DreamFactory access test", version: "1" } }, 1);
  if (start.status !== 200 || !(start.data as { result?: unknown } | null)?.result) return { line: `- connect to the MCP server ${name}: ${start.status === 401 || start.status === 403 ? `refused (${start.status})` : `did not work (${start.status || "no answer"})`}`, asSetUp: start.status === 0 ? null : false };
  await post("notifications/initialized", {}, undefined, start.session);
  const list = await post("tools/list", {}, 2, start.session);
  const tools = (list.data as { result?: { tools?: unknown[] } } | null)?.result?.tools;
  if (start.session) void callWithKey(auth, key, "DELETE", `../../mcp/${encodeURIComponent(name)}`, { agent: true, headers: { "Mcp-Session-Id": start.session } });
  return { line: `- connect to the MCP server ${name}: works${Array.isArray(tools) ? `, ${tools.length} tools` : ""}`, asSetUp: true };
}

/** Everything the caller may do with these tables and everything it may not. */
const permissions = (api: string, tables: readonly { table: string; can: string }[]): Permission[] =>
  tables.flatMap(({ table, can }) => (can ? ([..."rcud"] as Action[]) : (["r"] as Action[])).map((action) => ({ api, table, action, allowed: can.includes(action) })));

const NAMED = 20;

/** "read loan and payment, create in payment" */
function permissionWords(all: readonly Permission[]): string {
  const isOne = new Set(all.map((one) => one.api)).size < 2;
  const by = new Map<string, Set<string>>();
  for (const { api, table, action } of all) by.set(WORDS[action], (by.get(WORDS[action]) ?? new Set()).add(isOne ? table : `${api}.${table}`));
  const same = new Map<string, string[]>();
  for (const [action, tables] of by) {
    const names = tables.size > NAMED ? some([...tables], NAMED) : and([...tables]);
    same.set(names, [...(same.get(names) ?? []), action]);
  }
  return [...same].map(([tables, actions]) => `${and(actions)} ${tables}`).join(", ");
}

/**
 * What the calls gave, and in one line what they prove and every permission nobody tried, so that the second is not lost
 * when somebody passes on the first. A call that could not be told counts as not tried.
 */
function verdict(name: string, calls: { one?: Try; tried: Tried }[], every: readonly Permission[]): Proof {
  const place = ({ api, table, action }: { api: string; table: string; action: Action }) => `${api}.${table} ${action}`;
  const isClosed = new Set(every.filter((one) => one.action === "r" && !every.some((other) => other.api === one.api && other.table === one.table && other.action !== "r")).map((one) => `${one.api}.${one.table}`));
  const at = (one: Try) => place({ ...one, action: isClosed.has(`${one.api}.${one.table}`) ? "r" : one.action });
  const told = calls.filter(({ tried }) => tried.asSetUp !== null);
  const done = new Set(told.flatMap(({ one }) => (one && !one.search ? [at(one)] : [])));
  const good = every.filter((one) => told.some((call) => call.one && !call.one.search && call.tried.asSetUp === true && at(call.one) === place(one)));
  const untried = every.filter((one) => !done.has(place(one)));
  const wrong = told.filter(({ tried }) => tried.asSetUp === false).length;
  const both = (all: readonly Permission[], may: string, not: string) =>
    [[true, may], [false, not]].flatMap(([allowed, words]) => {
      const those = all.filter((one) => one.allowed === allowed);
      return those.length ? [`${words} ${permissionWords(those)}`] : [];
    }).join("; ");
  const end = [
    wrong ? `${wrong} of these ${wrong === 1 ? "is" : "are"} NOT as set up. Tell the user.` : "",
    good.length ? `Tried and as set up: ${both(good, "may", "may not")}.` : "",
    untried.length ? `NOT TRIED: ${both(untried, "may", "may not")}.` : good.length && !wrong ? "Nothing was left untried." : "",
  ];
  return {
    text: [`Tried with the key of ${name}, real calls just now:`, ...calls.map(({ tried }) => tried.line), end.filter(Boolean).join(" ")].filter(Boolean).join("\n"),
    isWrong: wrong > 0,
    hasRead: good.some((one) => one.allowed && one.action === "r"),
    untried,
  };
}

/** Tables it may read as far as they are tried: with a small limit on its calls the caller needs them itself. */
const mostFor = (limits: PlannedCaller["limits"]) => Math.min(MOST_ALLOWED, ...limits.map(({ calls }) => Math.max(1, Math.floor(calls / 2))));

/** After make_live: the tables it may read, some it may not, and one write. Of a change, what is in the change. */
export async function tryCaller(
  auth: AuthContext | undefined,
  { appId, name, planned, others = [], server, hidden, searchable }: { appId: number; name: string; planned: PlannedCaller; others?: readonly PlannedCaller[]; server: string | null; hidden?: Map<string, string[]>; searchable?: Map<string, string[]> },
): Promise<Proof> {
  const { key, agent } = await keyOf(auth, appId);
  const all: Try[] = [];
  const every: Permission[] = [];
  let left = mostFor(planned.limits);
  for (const { api, tables, refused, away } of planned.apis) {
    for (const { table, can, rows } of tables) {
      if (!can.includes("r") || left-- > 0) all.push({ api, table, action: "r", allowed: can.includes("r"), ...(rows ? { rule: { all: rows.all } } : {}), hidden: hidden?.get(`${planned.ref}:${api}.${table}`) });
    }
    const found = tables.flatMap(({ table, columns }) => (searchable?.get(`${planned.ref}:${api}.${table}`) ?? []).slice(0, 1).map((column) => ({ table, column, type: columns.find((one) => one.name === column)?.type ?? "" })));
    for (const { table, column, type } of found.slice(0, MOST_SEARCHES)) if (left-- > 0) all.push({ api, table, action: "r", allowed: true, search: { column, type, works: true } });
    // What was taken away, and what another caller of the same request gets and this one does not: that is what was meant.
    const theirs = others.flatMap((one) => one.apis.filter((other) => other.api === api).flatMap((other) => other.tables.map(({ table }) => table)));
    const first = refused.filter((table) => away.includes(table) || theirs.includes(table));
    const order = [...first, ...refused.filter((table) => !first.includes(table))];
    for (const table of order.slice(0, Math.max(MOST_REFUSED, away.length, Math.min(first.length, MOST_FIRST)))) all.push({ api, table, action: "r", allowed: false });
    every.push(...permissions(api, [...tables, ...refused.map((table) => ({ table, can: "" }))]));
    const write = noWrite(tables.map(({ table, can }) => ({ table, can })));
    if (write) all.push({ api, ...write, allowed: false });
  }
  const isAgent = agent || planned.kind === "ai_agent";
  const calls: { one?: Try; tried: Tried }[] = await inTurns(all, 4, async (one) => ({ one, tried: await run(auth, key, isAgent, one) }));
  if (server) calls.push({ tried: await tryServer(auth, key, server) });
  const keeps = planned.apis.some(({ kept }) => kept?.whole || kept?.tables.length) || (planned.elsewhere?.length ?? 0) > 0;
  const proof = verdict(`"${name}"`, calls, every);
  return keeps ? { ...proof, text: `${proof.text} What it keeps as before was not tried again: try_access does that.` } : proof;
}

/** Something the caller may not write. What it may write is not tried. */
function noWrite(tables: { table: string; can: string }[]): { table: string; action: "c" | "u" | "d" } | null {
  for (const action of ["c", "u", "d"] as const) {
    const one = tables.find(({ can }) => can.includes("r") && !can.includes(action));
    if (one) return { table: one.table, action };
  }
  return null;
}

/** The key that is meant, by its name or id. */
function pickCaller(asked: string, all: Caller[]): Caller {
  const keys = all.filter((one) => one.appId !== null);
  const names = () => (keys.length ? `There are: ${some(keys.map((one) => one.name), 12)}.` : "There are none yet: draft_access makes one.");
  if (!asked.trim()) throw new Told(`Which caller? ${names()}`);
  const byId = keys.find((one) => one.id === asked.trim() || String(one.appId) === asked.trim());
  const { found, several, close } = match(asked, keys, (one) => one.name);
  const one = byId ?? found;
  if (one) return one;
  if (several) throw new Told(`Several keys are called like "${asked}": ${and(several.map((s) => `${s.name} (${s.id})`))}. Use the id.`);
  throw new Told(`There is no key or AI agent "${asked}" here. ${close.length ? `Closest: ${and(close.map((c) => c.name))}. ` : ""}${names()}`);
}

export async function tryAccess(auth: AuthContext | undefined, asked: string, checks: string[]): Promise<string> {
  const folded = await readSheet(auth);
  if (!folded) throw new Told("This DreamFactory server cannot tell who may do what (its df-system is too old), so there is nothing to compare a call with. Nothing was tried.");
  const caller = pickCaller(asked, folded.callers);
  const role = String(caller.roleId);
  const own = await readSheet(auth, { role: caller.roleId, tables: 1 });
  const { key, agent } = await keyOf(auth, caller.appId as number);
  // the tables of each database it may use, and of the only one there is
  const may = await inTurns((own ?? folded).apis, 4, async (api) => ({ api, sheet: await readSheet(auth, { service: api.name, role: caller.roleId }) }));
  const used = may.filter(({ sheet }) => sheet?.tables.some((one) => one.can[role]));
  const all: Try[] = [];
  const every: Permission[] = used.flatMap(({ api, sheet }) => permissions(api.name, (sheet?.tables ?? []).map((one) => ({ table: one.table, can: one.can[role] ?? "" }))));
  const problems: string[] = [];
  if (checks.length > 0) {
    for (const check of checks) {
      const wanted = readCheck(check);
      if (!wanted) {
        problems.push(`"${check}" is not understood. Accepted: "read members", "change claims", "delete from claims", "create in claims", or "search members by phone" for a search by an exact value, which needs no value.`);
        continue;
      }
      const of = wanted.api ? [pickApi(wanted.api, folded.apis).name] : (used.length ? used : may).map(({ api }) => api.name);
      const hits = may.filter(({ api }) => of.includes(api.name)).flatMap(({ api, sheet }) => {
        const names = sheet?.tables.map((one) => one.table) ?? [];
        const { table, problem } = pickTable(wanted.table, names, api.name);
        if (!table && of.length === 1) problems.push(problem ?? "");
        return table ? [{ api: api.name, table, can: sheet?.tables.find((one) => one.table === table)?.can[role] ?? "" }] : [];
      });
      if (hits.length === 0 && of.length > 1) problems.push(`No database of this caller has a table "${wanted.table}".`);
      for (const { api, table, can } of hits) {
        if (!wanted.column) for (const action of wanted.actions) all.push({ api, table, action, allowed: can.includes(action) });
        else {
          const columns = (await columnsOf(auth, api, [table], false)).tables.get(table) ?? [];
          const { found, close } = match(wanted.column, columns, (one) => one.name);
          if (!found) problems.push(`${table} has no column "${wanted.column}". ${close.length ? `Closest: ${and(close.map((one) => one.name))}.` : `Its columns: ${some(columns.map((one) => one.name), 30)}.`}`);
          else all.push({ api, table, action: "r", allowed: can.includes("r"), search: { column: found.name, type: found.type, ...(isSearchable(found, "covered") || !found.covered ? { works: true } : {}) } });
        }
      }
    }
  } else {
    for (const { api, sheet } of used) {
      const tables = (sheet?.tables ?? []).map((one) => ({ table: one.table, can: one.can[role] ?? "", ruled: one.filtered.includes(role) }));
      const readable = tables.filter(({ can }) => can.includes("r"));
      const allowed = readable.slice(0, MOST_ALLOWED);
      for (const one of allowed) all.push({ api: api.name, table: one.table, action: "r", allowed: true, ...(one.ruled ? { rule: {} } : {}) });
      const closed = tables.filter(({ can }) => !can).map(({ table }) => table);
      const { tables: columns } = closed.length > MOST_REFUSED ? await columnsOf(auth, api.name, closed.slice(0, 40), tables.length <= 150) : { tables: new Map() };
      for (const table of sensitiveFirst(closed, columns).slice(0, MOST_REFUSED)) all.push({ api: api.name, table, action: "r", allowed: false });
      const write = noWrite(tables);
      if (write) all.push({ api: api.name, ...write, allowed: false });
    }
    if (all.length === 0) problems.push(`${caller.name} may not use any table of a database, so there was nothing to try.`);
  }
  if (all.length === 0) throw new Told(problems.join("\n"));
  const isAgent = agent || caller.through.length > 0;
  all.splice(MOST_CALLS);
  const calls: { one?: Try; tried: Tried }[] = await inTurns(all, 4, async (one) => ({ one, tried: await run(auth, key, isAgent, one) }));
  for (const server of checks.length === 0 ? await serversOf(auth, caller.roleId) : []) calls.push({ tried: await tryServer(auth, key, server.name) });
  return [verdict(`"${caller.name}"`, calls, every).text, ...problems].join("\n");
}

/** "search members by phone", "read members where phone = 555 0100": the value is not used. */
function readSearch(text: string): { table: string; actions: ["r"]; column: string } | null | undefined {
  const [, verb, rest, condition] = /^(\S+)\s+(?:(?:up|in|into|from|of|for|the|table|rows|records|a|an)\s+)*(.+?)\s+(?:where|by|with)\s+(.+)$/i.exec(text) ?? [];
  if (!condition) return undefined; // no search
  if (!/^(search|find|look|lookup|filter|read|get|list|select|query|check)$/i.test(verb)) return null;
  const [column, operator] = condition.split(/\s*(!=|<>|>=|<=|==|=|>|<|:|\b(?:is|equals|like|contains|starts|between|in)\b)/i);
  if (operator && !/^(==?|:|is|equals)$/i.test(operator)) return null;
  const name = column.replace(/^(?:(?:the|an?|exact|value|of|its)\s+)+/i, "").replace(/["'`()]/g, "").trim();
  return name ? { table: rest, actions: ["r"], column: name.slice(name.lastIndexOf(".") + 1) } : null;
}

/** "read members", "claims: change", "GET claims.members" */
function readCheck(given: string): { api?: string; table: string; actions: ("r" | "c" | "u" | "d")[]; column?: string } | null {
  const text = given.trim();
  const search = readSearch(text);
  if (search !== undefined) return search;
  const pair = parseTable(text);
  let table = pair.table;
  let actions = pair.actions;
  if (actions.length === 0) {
    const [, verb, rest] = /^(\S+)\s+(?:(?:in|into|from|of|the|table|rows|records)\s+)*(.+)$/i.exec(text) ?? [];
    const known = verb ? parseActions([verb]) : null;
    if (known && known.can && known.unknown.length === 0) {
      table = rest;
      actions = [verb];
    }
  }
  const { can, unknown } = actions.length ? parseActions(actions) : { can: "r", unknown: [] };
  if (!table || unknown.length > 0) return null;
  return { table, actions: [...can] as ("r" | "c" | "u" | "d")[] };
}
