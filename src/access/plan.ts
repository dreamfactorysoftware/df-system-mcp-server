import { dreamFactoryFetch } from "../dreamfactory";
import type { AuthContext } from "../types";
import {
  columns as columnsOf,
  databases,
  heldByServers,
  listed,
  pickApi,
  pickTable,
  procedures,
  sensitiveFirst,
  inTurns,
  sentence,
  serversOf,
  sheet as readSheet,
  Told,
  type Api,
  type Caller,
  type Column,
  type Database,
  type Sheet,
} from "./facts";
import { explain, flags, meanings, plain, testRows, type Flag } from "./meanings";
import { ACTION_WORDS, actionWords, and, fold, match, or, parseActions, parseColumn, parseKind, parseTable, sameName, some, type Kind } from "./names";
import { rowRules, type RuleNow, type TableRule } from "./rules";
import { count, filterWords, type Filter } from "./rows";

/** What a model asked for, as it wrote it. */
export interface Wanted {
  name?: string;
  kind?: string;
  api?: string;
  tables: string[];
  actions: string[];
  only_rows: string[];
  /** For a caller that is there: only_rows in place of the rule it has now, not in addition to it. */
  drop_old_rule?: boolean;
  all_rows: string[];
  as_stored: string[];
  covered: string[];
  held_back: string[];
  take_away: string[];
  calls_per_minute?: number;
  calls_per_hour?: number;
  calls_per_day?: number;
  why?: string;
  /** Fields that mean nothing here. */
  not_understood?: string[];
  /** Fields with a value that is none, such as calls_per_minute "many". */
  not_a_number?: string[];
}

export interface Line {
  service: string;
  component: string;
  can: string;
  filters?: Filter[] | null;
  filter_op?: string;
  requestor_mask?: number;
}

/** The body of system/rule_draft/check, and what a person should know who opens the draft. */
export interface DraftBody {
  name: string;
  roles: {
    ref: string;
    id: number | null;
    name?: string;
    description?: string;
    /** Digest of the rights the draft was made from: the server refuses it when the role has others by then. */
    based_on?: string;
    access: Line[];
    remove?: string[];
  }[];
  keys: { ref: string; id: null; name: string; role: string }[];
  limits: { role: string; calls: number; per: string }[];
  data: { role: string; service: string; table: string; column: string; gets: string; why?: string; ai?: true }[];
  /** Tables whose columns check is to tell, though nothing changes there. */
  look?: { role: string; service: string; table: string }[];
  for?: string[];
}

export interface PlannedTable {
  table: string;
  can: string;
  /** The rule its rows follow, in words. */
  rule?: string;
  /** Rows the rule lets through now, and all of them. */
  rows?: { fit: number; all: number };
  /** The rule it has now and not any more, in words. */
  dropped?: string;
  /** What a caller that is there may do with it now, "" for nothing. */
  had?: string;
  columns: Column[];
  /** Its name for a sentence. */
  plain: string;
  /** Columns that mark rows as delicate and no condition is about, with the number of such rows among those it gets. */
  delicate: (Flag & { rows?: { fit: number; all: number } })[];
  /** The column that marks rows of test accounts, when no condition is about it. `of`: another table has it, and rows of this one belong to rows there. */
  tests?: Flag & { of?: string; rows?: { fit: number; all: number } };
  /** Rows the caller gets, and how many of them one call gives, when that is not all of them. */
  calls?: { all: number; most: number };
}

/** What a caller has in a database and keeps, whatever the draft says. */
export interface Kept {
  tables: { table: string; can: string; rule?: string }[];
  /** What it may do with every table, also with those that are made later; "" when it has them one by one. */
  whole: string;
}

export interface PlannedCaller {
  ref: string;
  /** ref of its new key; null for a caller that is there. */
  key: string | null;
  kind: Kind;
  name: string;
  existing: { appId: number; roleId: number } | null;
  /** It is there and switched off, or its role is. */
  off?: boolean;
  /** `refused`: tables it cannot use then, those it loses first. */
  apis: { api: string; label: string; tables: PlannedTable[]; refused: string[]; away: string[]; kept?: Kept; denied?: boolean }[];
  /** Other APIs a caller that is there can use, by name. */
  elsewhere?: string[];
  limits: { calls: number; per: string }[];
  /** Name of the MCP server make_live makes for it. */
  server: string | null;
}

export interface Plan {
  body: DraftBody;
  callers: PlannedCaller[];
  /** What was asked for and is not in the draft, or not as it was meant; each with what works instead. */
  notes: string[];
  /** Stored procedures by database, null where that cannot be told. */
  programs: Map<string, string[] | null>;
  /** Whether tables that were asked for are not in the draft. */
  partly: boolean;
  /** Those tables. `keeps`: a caller that is there has them now and keeps them as they are. */
  left: { caller: string; table: string; plain: string; keeps: boolean }[];
  /** Names of the callers that are there, by their id. */
  names: Map<string, string>;
  /** What the request says about single columns, by its field: `real` when it asks for the value, else it must not get there. */
  wishes: Wish[];
  /** Tables whose columns the check does not tell, "ref:api.table". */
  untold: Set<string>;
  /** Adds the decisions about data a careful person would make. Without it the draft holds none. */
  decide: () => void;
}

export interface Wish {
  role: string;
  service: string;
  table: string;
  column: string;
  real: boolean;
  field: "as_stored" | "covered" | "held_back";
  /** Which entry of the request it comes from. */
  from: number;
}

const PERIODS = [["calls_per_minute", "minute"], ["calls_per_hour", "hour"], ["calls_per_day", "day"]] as const;
const FROM_ANYWHERE = 3; // by API and by scripts, as the interface writes it
const MOST_DATA = 4800; // the server takes 5000
const MOST_LOOK = 50; // as the server takes it
const EVERYTHING = /^(all|every|everything|\*|any|all tables|every table|whole database)$/i;

const letters = (mask: number) => (mask & 1 ? "r" : "") + (mask & 2 ? "c" : "") + (mask & 12 ? "u" : "") + (mask & 16 ? "d" : "");

/**
 * Turns what was asked for into a draft. Everything that is not understood is told at once.
 *
 * DreamFactory lets AI clients read decisions about personal data and make none. So a draft that can be made live from
 * here holds none: columns come as the server gives them to every new caller, and its answer to the check says how that
 * is. When the request wants it otherwise, or a person makes the draft live anyway, `decide` adds what is to be decided.
 */
export async function plan(auth: AuthContext | undefined, wanted: Wanted[], purpose: string): Promise<Plan> {
  const folded = await readSheet(auth);
  if (!folded) {
    const apis = await databases(auth);
    throw new Told(
      `This DreamFactory server cannot check a draft: its df-system is too old. ${apis.length ? `Its databases: ${some(apis.map((one) => one.name), 12)}. ` : ""}` +
        "What works here: create_role and create_app, one after the other, live at once.",
    );
  }
  const problems: string[] = [];
  const notes: string[] = [];
  const left: Plan["left"] = [];
  const read = new Map<string, Promise<Database>>();
  const open = (api: Api, tables: string[]) => {
    const known = read.get(api.name);
    if (known) return known;
    const promise = (async () => {
      let sheet = await readSheet(auth, { service: api.name });
      const lost = (one: string) => !EVERYTHING.test(one) && !pickTable(parseTable(one).table, sheet!.tables.map((t) => t.table), api.name).table;
      // A table made a minute ago is not in the list yet.
      if (sheet && (sheet.tables.length === 0 || tables.some(lost))) sheet = await readSheet(auth, { service: api.name, refresh: 1 });
      const names = sheet!.tables.map((one) => one.table);
      const [{ looked, denied, tables: columns }, said] = await Promise.all([columnsOf(auth, api.name, names, names.length <= 150), meanings(auth, api, names.length)]);
      explain(columns, said);
      return { api, sheet: sheet!, names, columns, looked, denied, plain: (table: string) => plain(table, said?.get(table)) };
    })();
    read.set(api.name, promise);
    return promise;
  };

  const body: DraftBody = { name: "", roles: [], keys: [], limits: [], data: [] };
  const callers: PlannedCaller[] = [];
  const wishes: Wish[] = [];
  const programs: Plan["programs"] = new Map();
  const alsoLook: NonNullable<DraftBody["look"]> = [];
  const careful: (() => void)[] = [];
  const serverNames = new Set<string>();
  const roleNames = folded.roles.map((one) => one.name);
  const known = folded.callers.filter((one) => one.appId !== null);

  for (const [i, want] of wanted.entries()) {
    const who = want.name?.trim() || "";
    const at = wanted.length > 1 ? `${who || `caller ${i + 1}`}: ` : "";
    const wrong = (text: string) => problems.push(at + text);
    if (!who) {
      wrong('name is missing: what the new key or AI agent is called, such as "Partner portal".');
      continue;
    }
    if (want.not_understood?.length) notes.push(`${at}${quoted(want.not_understood)} is no field of draft_access and has no effect.`);
    for (const one of want.not_a_number ?? []) wrong(`${one} is not understood. It is a whole number, such as 60.`);
    let kind = parseKind(want.kind, who);
    if (!kind) {
      wrong(`kind "${want.kind}" is not understood. Accepted: key (an app, a website, a partner) or ai_agent (Claude, Copilot and the like, through MCP).`);
      continue;
    }
    let api: Api;
    try {
      api = pickApi(want.api, folded.apis);
    } catch (error) {
      if (!(error instanceof Told)) throw error;
      wrong(error.message);
      continue;
    }
    const base = await open(api, want.tables);
    const there = existing(who, known, folded);
    if (there.problem) {
      wrong(there.problem);
      continue;
    }
    const servers = there.caller ? await serversOf(auth, there.caller.roleId) : [];
    if (servers.length > 0) kind = "ai_agent";
    const before = callers.find((one) => fold(one.name) === fold(there.caller?.name ?? who));
    if (before?.apis.some((one) => one.api === api.name)) {
      wrong(`${who} is in the list twice for ${api.name}. Put its tables into one entry.`);
      continue;
    }
    if (!there.caller && !before) {
      const { close } = match(who, known, (one) => one.name);
      const similar = and(close.map((one) => `"${one.name}"`));
      if (want.take_away.length > 0) {
        wrong(`take_away is for a key or AI agent that is there, and none is called "${who}". ${close.length ? `Closest: ${similar}.` : known.length ? `There are: ${some(known.map((one) => one.name), 12)}.` : "There are none yet."}`);
        continue;
      }
      if (close.length > 0) notes.push(`${at}"${who}" is a new key. There is ${close.length > 1 ? "" : "one "}with a similar name already: ${similar}. If that is meant, draft again with that name, and it is changed in place of a new one.`);
    }

    // tables and actions
    const general = parseActions(want.actions);
    if (general.unknown.length) wrong(`actions ${quoted(general.unknown)} not understood. Accepted: ${ACTION_WORDS}, or all.`);
    const asked = new Map<string, string | null>();
    const given = want.tables.some((one) => EVERYTHING.test(one.trim())) ? base.names : want.tables;
    for (const one of given) {
      const { table: name, actions } = parseTable(one);
      const { table, problem } = pickTable(name, base.names, api.name);
      if (!table) {
        wrong(problem ?? "");
        continue;
      }
      const own = parseActions(actions);
      if (own.unknown.length) wrong(`${table}: actions ${quoted(own.unknown)} not understood. Accepted: ${ACTION_WORDS}, or all.`);
      asked.set(table, own.can || general.can || null);
    }
    const away = want.take_away.flatMap((one) => {
      const { table, problem } = pickTable(one, base.names, api.name);
      if (!table) wrong(problem ?? "");
      else if (asked.has(table)) wrong(`${table} is in tables and in take_away. Name it in one of them.`);
      return table ? [table] : [];
    });
    if (asked.size === 0 && away.length === 0 && want.tables.length === 0 && !(there.caller && touches(want))) {
      wrong(`tables is missing. ${api.name} has: ${some(base.names, 30)}.`);
      continue;
    }

    // what the role has now
    const { lines, elsewhere } = there.caller ? await roleNow(auth, there.caller.roleId, api, folded.apis, servers.map((one) => one.id)) : { lines: [], elsewhere: [] };
    const broad = lines.filter((one) => one.can && isBroad(one.component));
    const whole = broad.reduce((can, one) => union(can, one.can), "");
    const had = new Map(base.sheet.tables.map((one) => [one.table, there.caller ? one.can[String(there.caller.roleId)] ?? "" : ""]));
    if (whole && (away.length > 0 || want.only_rows.length > 0 || want.all_rows.length > 0 || [...asked].some(([table, can]) => can && [...(had.get(table) ?? "")].some((one) => !can.includes(one))))) {
      wrong(
        `${there.caller?.name} may use ${api.name} as a whole now, so a single table of it cannot be narrowed here. ` +
          "What works: a new caller with only the tables it needs, or changing its role in the interface.",
      );
      continue;
    }
    const { now, mixed } = rulesNow(base.names, lines);

    // row rules
    const tables = new Map<string, Granted>();
    for (const [table, can] of asked) tables.set(table, { can: can ?? union(had.get(table) ?? "", "r") });
    const lifted = want.all_rows.map((one) => pickTable(one, base.names, api.name).table).filter((one) => one !== undefined);
    for (const table of lifted) if (there.caller && had.get(table) && !tables.has(table)) tables.set(table, { can: had.get(table) as string });
    if (asked.size === 0 && want.only_rows.length > 0) {
      for (const [table, can] of had) if (can.includes("r") && !away.includes(table)) tables.set(table, { can });
    }
    for (const table of tables.keys()) {
      if (mixed.has(table)) wrong(`${table}: ${there.caller?.name} has several lines with different row rules for it, which cannot be changed here. What works: a change of its role in the interface.`);
    }
    const rules = await rowRules(auth, base, want, [...tables.keys()], now);
    rules.problems.forEach(wrong);
    for (const [table, rule] of rules.tables) Object.assign(tables.get(table) ?? {}, { rule });
    for (const [table, { why, instead }] of rules.left) {
      tables.delete(table);
      const keeps = had.get(table);
      left.push({ caller: there.caller?.name ?? who, table, plain: base.plain(table), keeps: !!keeps });
      notes.push(
        at +
          (keeps
            ? `${table} is NOT LIMITED by this. ${there.caller?.name} keeps what it has there now (${actionWords(keeps)}, ${now.has(table) ? "with the row rule it has" : "all rows"}): ${why}. What works: ${table} in take_away, or ${instead}`
            : `${table} is LEFT OUT: ${why}. What works: ${instead}`),
      );
    }
    notes.push(...rules.notes.map((one) => at + one));
    for (const table of away) if (!had.get(table)) notes.push(`${at}${table}: ${there.caller?.name} has no access to it now either, so there is nothing to take away.`);

    if (there.caller && tables.size > 0) {
      const writes = [...tables.values()].some(({ can }) => /[cud]/.test(can));
      notes.push(...(await heldByServers(auth, servers, api.name, writes)).map((one) => at + one));
    }
    if (there.caller && !there.caller.works && !before) notes.push(`${at}${there.caller.name} is switched off now, itself or its role, so every call with its key is refused. The change counts once somebody switches it on in the interface.`);

    // columns
    const readable = new Set(
      [...base.names].filter((table) => (tables.get(table)?.can ?? (away.includes(table) ? "" : had.get(table)) ?? "").includes("r")),
    );
    const fresh = [...tables].filter(([table, { can }]) => can.includes("r") && !(had.get(table) ?? "").includes("r")).map(([table]) => table);
    const decided = columnRules(base, want, fresh, readable, [...asked.keys()]);
    decided.problems.forEach(wrong);
    notes.push(...decided.notes.map((one) => at + one));

    // the draft
    const ref = before?.ref ?? `r${callers.length + 1}`;
    const access = accessLines(api.name, tables, had, kind === "ai_agent", lines, away);
    let role = body.roles.find((one) => one.ref === ref);
    if (!role) {
      const { rights } = folded.roles.find((one) => one.id === there.caller?.roleId) ?? {};
      role = there.caller
        ? { ref, id: there.caller.roleId, ...(rights ? { based_on: rights } : {}), access: [] }
        : { ref, id: null, name: free(who.slice(0, 60), roleNames), description: (purpose || `For ${who}`).slice(0, 250), access: [] };
      body.roles.push(role);
      if (there.caller) body.for = [...(body.for ?? []), `key:${there.caller.appId}`];
      else body.keys.push({ ref: `k${callers.length + 1}`, id: null, name: who.slice(0, 64), role: ref });
    }
    role.access.push(...access);
    if (there.caller && access.length === 0 && lines.length > 0) role.remove = [...(role.remove ?? []), api.name];
    for (const [field, per] of PERIODS) {
      const calls = want[field];
      if (calls === undefined) continue;
      if (!Number.isInteger(calls) || calls < 1) wrong(`${field} is a whole number from 1, not ${calls}.`);
      else body.limits.push({ role: ref, calls, per });
    }
    const why = (want.why || "Named in the request").slice(0, 180);
    for (const wish of decided.wishes) {
      wishes.push({ role: ref, service: api.name, from: i, ...wish });
      if (!body.look?.some((one) => one.role === ref && one.service === api.name && one.table === wish.table)) body.look = [...(body.look ?? []), { role: ref, service: api.name, table: wish.table }];
    }
    // The check tells the columns of tables that are new for a caller. Those of others are asked for.
    for (const table of tables.keys()) if (there.caller && readable.has(table) && !fresh.includes(table)) alsoLook.push({ role: ref, service: api.name, table });
    careful.push(() => {
      for (const { table, column, gets, personal } of decided.data) {
        body.data.push({ role: ref, service: api.name, table, column, gets, ...(gets === "real" && personal ? { why } : {}), ...(kind === "ai_agent" ? { ai: true as const } : {}) });
      }
    });
    const planned: PlannedCaller = before ?? {
      ref,
      key: there.caller ? null : `k${callers.length + 1}`,
      kind,
      name: there.caller?.name ?? who.slice(0, 64),
      existing: there.caller ? { appId: there.caller.appId as number, roleId: there.caller.roleId } : null,
      ...(there.caller ? { off: !there.caller.works, elsewhere } : {}),
      apis: [],
      limits: [],
      server: kind === "ai_agent" && !there.caller ? serverName(who, serverNames) : null,
    };
    planned.limits = body.limits.filter((one) => one.role === ref).map(({ calls, per }) => ({ calls, per }));
    const lost = away.filter((table) => had.get(table));
    const rest = [...had].filter(([table, can]) => can && !tables.has(table) && !away.includes(table));
    const ruleOf = (table: string) => (now.has(table) ? { rule: filterWords(now.get(table)!.filters, now.get(table)!.op) } : {});
    const ruled = [...tables].filter(([, { can }]) => can.includes("r")).map(([table, { rule }]) => ({ table, filters: rule?.filters ?? now.get(table)?.filters ?? [], op: rule?.op ?? now.get(table)?.op ?? "AND" }));
    const marked = await delicateRows(auth, base, ruled);
    const forTests = await rowsForTests(auth, base, ruled);
    const long = await longTables(auth, base, ruled);
    if (!programs.has(api.name) && [...tables.values()].some(({ can }) => /[cud]/.test(can))) programs.set(api.name, await procedures(auth, api.name));
    planned.apis.push({
      api: api.name,
      label: api.label || plain(api.name, undefined),
      tables: [...tables].map(([table, { can, rule }]) => ({
        table,
        plain: base.plain(table),
        delicate: marked.get(table) ?? [],
        ...(forTests.has(table) ? { tests: forTests.get(table) } : {}),
        ...(long.has(table) ? { calls: long.get(table) } : {}),
        can,
        ...(rule ? { rule: rule.rule, rows: rule.rows, dropped: rule.dropped } : {}),
        ...(there.caller ? { had: had.get(table) ?? "" } : {}),
        columns: base.columns.get(table) ?? [],
      })),
      refused: [...away, ...sensitiveFirst(base.names.filter((table) => !tables.has(table) && !away.includes(table) && !had.get(table)), base.columns)],
      away: lost,
      ...(base.denied ? { denied: true } : {}),
      ...(there.caller ? { kept: { tables: rest.map(([table, can]) => ({ table, can, ...ruleOf(table) })), whole } } : {}),
    });
    if (!before) callers.push(planned);
    if (rules.left.size > 0 && tables.size === 0 && away.length === 0 && planned.limits.length === 0 && planned.apis.every((one) => one.tables.length === 0)) {
      wrong(`nothing is left to ${there.caller ? "change" : "give"}: ${[...rules.left].map(([table, { why, instead }]) => `${table}: ${why}. What works: ${instead}`).join(" ")}`);
    }
  }
  if (problems.length > 0) throw new Told([...new Set(problems)].join("\n"));
  body.name = (purpose || `Access for ${and(callers.map((one) => one.name))}`).slice(0, 190);
  const decide = () => {
    careful.splice(0).forEach((one) => one());
    if (body.data.length <= MOST_DATA) return;
    // What a caller gets anyway need not be said again.
    body.data = body.data.filter((one) => one.why || one.gets !== "covered");
    if (body.data.length > MOST_DATA) throw new Told("This is too much for one draft. Make it with fewer tables, and the rest in a second one.");
  };
  if (body.look && body.look.length > MOST_LOOK) throw new Told("This says something about columns of too many tables for one draft. Make it with fewer tables, and the rest in a second one.");
  const place = (one: { role: string; service: string; table: string }) => `${one.role}:${one.service}.${one.table}`;
  const looks = new Set((body.look ?? []).map(place));
  const more = alsoLook.filter((one) => !looks.has(place(one)));
  const room = MOST_LOOK - looks.size;
  if (more.length > 0) body.look = [...(body.look ?? []), ...more.slice(0, room)];
  return { body, callers, notes, programs, partly: left.length > 0, left, wishes, untold: new Set(more.slice(room).map(place)), decide, names: new Map(folded.callers.map((one) => [one.id, one.name])) };
}

const MOST_COUNTS = 8;

/** Tables with a column that marks rows as delicate and no condition about it. Only numbers of rows are asked for. */
async function delicateRows(auth: AuthContext | undefined, base: Database, tables: { table: string; filters: Filter[]; op: string }[]): Promise<Map<string, PlannedTable["delicate"]>> {
  const marks = flags(base.columns);
  const open = tables.flatMap(({ table, filters, op }) => (marks.get(table) ?? []).filter((one) => !filters.some(({ name }) => name === one.column)).map((flag) => ({ table, filters, op, flag })));
  const counted = await inTurns(open, 4, async ({ table, filters, op, flag }) => {
    const filter = marking(flag);
    if (!filter || open.length > MOST_COUNTS || (op === "OR" && filters.length > 1)) return { table, flag };
    const [fit, all] = await Promise.all([[...filters, filter], filters].map((one) => count(auth, base.api.name, table, flag.column, one)));
    return { table, flag: fit.rows !== undefined && all.rows !== undefined ? { ...flag, rows: { fit: fit.rows, all: all.rows } } : flag };
  });
  const out = new Map<string, PlannedTable["delicate"]>();
  for (const { table, flag } of counted) out.set(table, [...(out.get(table) ?? []), flag]);
  return out;
}

interface Ruled {
  table: string;
  filters: Filter[];
  op: string;
}

/** Tables with rows of test accounts and no condition about them, and tables whose rows belong to such rows. */
async function rowsForTests(auth: AuthContext | undefined, base: Database, tables: Ruled[]): Promise<Map<string, NonNullable<PlannedTable["tests"]>>> {
  const marks = testRows(base.columns);
  const out = new Map<string, NonNullable<PlannedTable["tests"]>>();
  for (const { table, filters, op } of marks.size > 0 ? tables : []) {
    const own = marks.get(table);
    const hasRule = (column: string) => filters.some(({ name }) => name === column);
    if (own) {
      if (hasRule(own.column)) continue;
      const filter = marking(own);
      if (!filter || out.size >= MOST_COUNTS || (op === "OR" && filters.length > 1)) out.set(table, own);
      else {
        const [fit, all] = await Promise.all([[...filters, filter], filters].map((one) => count(auth, base.api.name, table, own.column, one)));
        if (fit.rows !== 0) out.set(table, fit.rows !== undefined && all.rows !== undefined ? { ...own, rows: { fit: fit.rows, all: all.rows } } : own);
      }
      continue;
    }
    const link = (base.columns.get(table) ?? []).find((one) => one.ref && marks.has(one.ref.table) && !hasRule(one.name))?.ref;
    if (link) out.set(table, { ...marks.get(link.table)!, of: link.table });
  }
  return out;
}

const ENOUGH = 1_001;

/** Tables with more rows than one call gives. That is measured with one column; its values go nowhere. */
async function longTables(auth: AuthContext | undefined, base: Database, tables: Ruled[]): Promise<Map<string, NonNullable<PlannedTable["calls"]>>> {
  const out = new Map<string, NonNullable<PlannedTable["calls"]>>();
  if (base.api.charged) return out;
  await inTurns(tables.slice(0, MOST_COUNTS), 4, async ({ table, filters, op }) => {
    const columns = base.columns.get(table) ?? [];
    const column = columns.find((one) => one.primary) ?? columns[0];
    if (!column || (op === "OR" && filters.length > 1)) return;
    const { rows, given } = await count(auth, base.api.name, table, column.name, filters, ENOUGH);
    if (rows !== undefined && given && given < rows && given < ENOUGH) out.set(table, { all: rows, most: given });
  });
  return out;
}

/** The condition that finds the rows a column marks; null when that is not certain. */
function marking({ column: name, type, codes }: Flag): Filter | null {
  if (codes.length > 0) return { name, operator: "IN", value: `(${codes.map((one) => `'${one}'`).join(",")})` };
  if (/^(date|time)/.test(type)) return { name, operator: "IS NOT NULL", value: null };
  if (/^bool/.test(type)) return { name, operator: "=", value: "true" };
  return /^(bit|tiny|small|int|num)/.test(type) ? { name, operator: ">", value: "0" } : null;
}

const touches = (want: Wanted) =>
  want.drop_old_rule === true ||
  PERIODS.some(([field]) => want[field] !== undefined) ||
  [want.as_stored, want.covered, want.held_back, want.only_rows, want.all_rows, want.take_away].some((one) => one.length > 0);

const quoted = (all: readonly string[]) => or(all.map((one) => `"${one}"`));
const union = (a: string, b: string) => [..."rcud"].filter((one) => a.includes(one) || b.includes(one)).join("");

function free(name: string, taken: string[]): string {
  let out = name;
  for (let i = 2; taken.some((one) => one.toLowerCase() === out.toLowerCase()); i++) out = `${name} ${i}`;
  taken.push(out);
  return out;
}

function serverName(name: string, taken: Set<string>): string {
  const base = name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "assistant";
  let out = base;
  for (let i = 2; taken.has(out); i++) out = `${base}-${i}`;
  taken.add(out);
  return out;
}

/** A key that is there already under this name. */
function existing(name: string, all: Caller[], sheet: Sheet): { caller?: Caller; problem?: string } {
  const exact = all.filter((one) => fold(one.name) === fold(name) || one.id === name);
  const hits = exact.length ? exact : all.filter((one) => sameName(one.name, name));
  if (hits.length > 1) return { problem: `Several keys are called like "${name}": ${and(hits.map((one) => `${one.name} (${one.id})`))}. Use the id.` };
  const person = sheet.callers.find((one) => one.appId === null && fold(one.name) === fold(name));
  if (hits.length === 0 && person) return { problem: `${person.name} is a person here, and this tool makes and changes keys and AI agents only. Use another name for a new key.` };
  return { caller: hits[0] };
}

/** A line for every table of a database. A line for "" is about the list of them only. */
const isBroad = (component: string) => /^(\*|_table\/?\*)$/.test(component);

const linesFor = (table: string) => new Set([`_table/${table}`, `_table/${table}/`, `_table/${table}/*`].map((one) => one.toLowerCase()));

/** The lines a role has for a database now, and the names of the other APIs it can use. */
async function roleNow(auth: AuthContext | undefined, role: number, api: Api, apis: Api[], servers: number[]): Promise<{ lines: Line[]; elsewhere: string[] }> {
  const result = await dreamFactoryFetch("GET", `system/role/${role}`, { auth, query: { related: "role_service_access_by_role_id" } });
  if (!result.ok) throw new Told(`Its present access could not be read. ${sentence(result)}`);
  const all = (result.data as Record<string, unknown>)?.role_service_access_by_role_id;
  const rows = Array.isArray(all) ? (all as Record<string, unknown>[]) : [];
  const others = [...new Set(rows.filter((one) => Number(one.verb_mask) > 0).map((one) => Number(one.service_id)))].filter((id) => id !== api.id && !servers.includes(id));
  const names = others.map((id) => (id === 0 ? "every API that has no line of its own" : apis.find((one) => one.id === id)?.name)).filter((one) => one !== undefined);
  const unnamed = others.length - names.length;
  return {
    lines: rows
      .filter((one) => Number(one.service_id) === api.id)
      .map((one) => ({
        service: api.name,
        component: String(one.component ?? ""),
        can: letters(Number(one.verb_mask)),
        filters: Array.isArray(one.filters) ? (one.filters as Filter[]) : [],
        ...(one.filter_op ? { filter_op: String(one.filter_op).toUpperCase() } : {}),
        requestor_mask: Number(one.requestor_mask) || 1,
      })),
    elsewhere: [...names, ...(unnamed ? [`${unnamed} other ${unnamed === 1 ? "API" : "APIs"}`] : [])],
  };
}

/** The row rules a role has now by table. `mixed`: tables with several lines whose rules differ. */
function rulesNow(tables: string[], lines: Line[]): { now: Map<string, RuleNow>; mixed: Set<string> } {
  const now = new Map<string, RuleNow>();
  const mixed = new Set<string>();
  const all = lines.filter((one) => one.can);
  for (const table of tables) {
    const own = all.filter((one) => linesFor(table).has(one.component.toLowerCase()));
    const from = own.length > 0 ? own : all.filter((one) => isBroad(one.component));
    const rules = new Map(
      from.map(({ filters, filter_op: op }) => {
        const rule = { filters: filters ?? [], op: (filters?.length ?? 0) > 1 && op === "OR" ? "OR" : "AND" };
        return [JSON.stringify(rule), rule];
      }),
    );
    if (rules.size > 1) mixed.add(table);
    const [rule] = rules.values();
    if (rule?.filters.length) now.set(table, rule);
  }
  return { now, mixed };
}

interface Granted {
  can: string;
  rule?: TableRule;
}

/** The lines the role gets for this database: those it has for other things, and for tables that stay as they are, are not touched. */
function accessLines(api: string, tables: Map<string, Granted>, had: Map<string, string>, agent: boolean, lines: Line[], away: string[]): Line[] {
  const line = (component: string, can: string, more: Partial<Line> = {}): Line => ({ service: api, component, can, filters: [], requestor_mask: FROM_ANYWHERE, ...more });
  const has = (table: string) => lines.filter((one) => one.can && linesFor(table).has(one.component.toLowerCase()));
  const { now } = rulesNow([...tables.keys()], lines);
  const isSame = (table: string, { can, rule }: Granted) => can === had.get(table) && JSON.stringify(rule?.filters ?? []) === JSON.stringify(now.get(table)?.filters ?? []);
  const changed = [...tables].filter(([table, one]) => !isSame(table, one));
  const gone = new Set([
    ...[...changed.map(([table]) => table), ...away].flatMap((table) => [...linesFor(table)]),
    ...away.flatMap((table) => [`_schema/${table}`, `_schema/${table}/*`].map((one) => one.toLowerCase())),
  ]);
  const out = lines.filter((one) => !gone.has(one.component.toLowerCase()));
  for (const [table, { can, rule }] of changed) {
    const [old] = has(table);
    const filters = rule?.filters ?? [];
    out.push(line(`_table/${table}/*`, can, { filters, ...(filters.length ? { filter_op: rule?.op ?? "AND" } : {}), ...(old ? { requestor_mask: (old.requestor_mask ?? 1) | FROM_ANYWHERE } : {}) }));
  }
  if (out.some((one) => one.can && isBroad(one.component))) return out;
  const there = (component: string) => out.some((one) => one.component.toLowerCase() === component.toLowerCase());
  if (agent) for (const table of tables.keys()) if (!there(`_schema/${table}/*`) && !there("_schema/*")) out.push(line(`_schema/${table}/*`, "r"));
  const usesTables = out.some((one) => one.component.startsWith("_table/") && one.component !== "_table/" && one.can);
  if (!usesTables) return out.filter((one) => one.component !== "_table/" && one.component !== "_spec");
  if (!there("_table/")) out.push(line("_table/", "r"));
  if (agent && !there("_spec")) out.push(line("_spec", "r"));
  return out;
}

interface Decided {
  data: { table: string; column: string; gets: string; personal: boolean }[];
  wishes: Pick<Wish, "table" | "column" | "real" | "field">[];
  notes: string[];
  problems: string[];
}

/**
 * What the caller gets in which column. Personal data is covered, and what nobody has decided about is held back until
 * somebody does, unless the request says otherwise.
 */
function columnRules(base: Database, want: Wanted, fresh: string[], readable: Set<string>, asked: string[]): Decided {
  const out: Decided = { data: [], wishes: [], notes: [], problems: [] };
  const { api, names, columns, looked } = base;
  const said = new Map<string, { table: string; column: Column; field: Wish["field"]; gets: "stored" | "covered" | "held" }>();
  const lists = [["as_stored", "stored"], ["covered", "covered"], ["held_back", "held"]] as const; // the last one wins
  for (const [field, gets] of lists) {
    for (const given of want[field]) {
      const { table: tableName, column: name } = parseColumn(given, api.name);
      let homes = names;
      if (tableName) {
        const { table, problem } = pickTable(tableName, names, api.name);
        if (!table) {
          out.problems.push(`${field}: ${problem}`);
          continue;
        }
        homes = [table];
      }
      const hits = homes.flatMap((table) => {
        const all = columns.get(table) ?? [];
        if (name === "*") return all.map((column) => ({ table, column }));
        const { found } = match(name, all, (one) => one.name);
        if (found) return [{ table, column: found }];
        const kind = fold(name).length > 4 ? fold(name).replace(/s$/, "") : null;
        return all.filter((one) => kind && one.kind && fold(one.kind).includes(kind)).map((column) => ({ table, column }));
      });
      if (hits.length === 0) {
        const all = [...new Set((tableName ? homes : [...readable]).flatMap((table) => (columns.get(table) ?? []).map((one) => one.name)))];
        const { close } = match(name, all, (one) => one);
        out.problems.push(
          `${field}: ${tableName ? homes[0] : api.name} has no column "${name}". ${close.length ? `Closest: ${and(close)}.` : tableName ? `Its columns: ${some(all, 30)}.` : "Write it as table.column."}`,
        );
      }
      const mine = hits.filter((one) => readable.has(one.table));
      if (hits.length > 0 && mine.length === 0 && gets === "stored" && !hits.some((one) => asked.includes(one.table))) {
        out.notes.push(`${given}: ${and([...new Set(hits.map((one) => one.table))])} is not among the tables of this caller, so it gets nothing of it.`);
      }
      for (const one of mine) said.set(`${one.table}.${one.column.name}`, { ...one, field, gets });
    }
  }
  const wanted = [...said.values()].filter((one) => one.gets !== "stored");
  if (looked === null) {
    if (wanted.length > 0) {
      out.problems.push(
        `${and(wanted.map((one) => `${one.table}.${one.column.name}`))} cannot be covered or held back: ${base.denied ? "your account may not see or decide that" : "this server has no data masking"}. ` +
          "What works: a view of the table without that column, made by a database administrator and drafted in place of the table.",
      );
    }
    return out;
  }
  const unseen = fresh.filter((table) => (columns.get(table) ?? []).every((one) => one.stands === null));
  if (unseen.length > 0) {
    const scan = `call_system_api with method POST, path system/data_masking/scan and body {"service":"${api.name}"}`;
    const lost = wanted.filter((one) => unseen.includes(one.table));
    if (lost.length > 0) {
      out.problems.push(`${and(lost.map((one) => `${one.table}.${one.column.name}`))} cannot be covered or held back before the server has looked at ${and([...new Set(lost.map((one) => one.table))])}. Start that with ${scan}, then draft again.`);
    } else {
      out.notes.push(`Nobody has looked for personal data in ${and(unseen)} yet, so nothing of it is covered: every column comes as stored. To look first: ${scan}.`);
    }
  }
  const add = (table: string, column: Column, gets: string) => out.data.push({ table, column: column.name, gets, personal: column.stands === "personal" });
  const plain: string[] = [];
  for (const { table, column, field, gets } of said.values()) {
    if (column.stands === null) continue;
    const personal = column.stands === "personal";
    out.wishes.push({ table, column: column.name, real: gets === "stored", field });
    if (gets === "covered" && !personal && !column.covered) plain.push(`${table}.${column.name}`);
    if (gets === "stored") add(table, column, "real");
    else if (gets === "covered" && !personal && column.covered) add(table, column, "held"); // comes covered already, until somebody decides
    else add(table, column, personal ? (gets === "covered" ? "covered" : "format:null") : "format:nothing");
  }
  if (plain.length > 0) out.notes.push(`${and(plain)}: nobody marked ${plain.length === 1 ? "it" : "them"} as personal data, and only that has a placeholder. So covered means here that nothing of ${plain.length === 1 ? "it" : "them"} comes.`);
  for (const table of fresh) {
    for (const column of columns.get(table) ?? []) {
      if (said.has(`${table}.${column.name}`)) continue;
      if (column.stands === "personal") add(table, column, "covered");
      else if (undecided(column)) add(table, column, "held");
    }
  }
  return out;
}

/**
 * Whether a person still has to decide about a column: the scan is not sure of it or could not look at its values. The
 * page of a draft holds back the same ones for a new reader of the table.
 */
export const undecided = (column: Column): boolean => column.stands === "decide" && !column.settled;

/** Whether an MCP server of this name is there, for the name of a new one. */
export async function freeServer(auth: AuthContext | undefined, name: string): Promise<string> {
  const result = await dreamFactoryFetch("GET", "system/service", { auth, query: { fields: "name", limit: 1000 } });
  const taken = new Set(listed(result).map((one) => String(one.name).toLowerCase()));
  let out = name;
  for (let i = 2; taken.has(out); i++) out = `${name}-${i}`;
  return out;
}
