import type { AuthContext } from "../types";
import type { Part } from "./brief";
import type { Column, Structure } from "./facts";
import { flagWords } from "./meanings";
import { actionWords, and, some, words } from "./names";
import type { PlannedCaller, PlannedTable } from "./plan";

/**
 * What a person should know about an access although everything is as asked for: rows that are marked as delicate, writing
 * past the checks of an application, who gets the data of a key, and where an AI runs. `note` is for the details, `page`
 * one plain sentence for whoever opens the draft, `part` for the first part of an answer.
 */
export interface Warning {
  /** The lower, the more it matters. */
  rank: number;
  note: string;
  page: string;
  part?: Part;
}

/** What stands in the first part of an answer, besides who can do what. */
export const MOST_PARTS = 3;
/** Up to this rank a point comes before everything else, and the user is asked about it before something is live. */
export const FIRST = 12;
/** What was asked for and is not in the draft, or not as it was meant, has its place between the warnings. */
const NOT_AS_ASKED = 45;

/** The page takes so many, each of this length (df-system, KeptDraft). */
const MOST_NOTES = 20;
const LONGEST_NOTE = 400;

/** What works instead is in the answer of draft_access. */
export const withoutWays = (note: string): string => note.replace(/ What works:.*$/s, "");

/** At its last sentence that fits. */
function cut(text: string): string {
  if (text.length <= LONGEST_NOTE) return text;
  const at = text.slice(0, LONGEST_NOTE).lastIndexOf(". ");
  return at > 80 ? text.slice(0, at + 1) : `${text.slice(0, LONGEST_NOTE - 4).replace(/\s+\S*$/, "")} ...`;
}

/** All that is to be told, what matters most first: for the answers, and for the page of the draft. */
export function told(known: readonly Warning[], notes: readonly string[]): { first: string[]; notes: string[]; page: string[] } {
  const all = [...known, ...notes.map((note) => ({ rank: NOT_AS_ASKED, note, page: withoutWays(note) }))].sort((a, b) => a.rank - b.rank);
  return { first: [...new Set(all.filter(({ rank }) => rank <= FIRST).map(({ note }) => note))], notes: [...new Set(all.map(({ note }) => note))], page: [...new Set(all.map(({ page }) => cut(page)))].slice(0, MOST_NOTES) };
}

/** From where the address of this server can be reached, as far as the address tells. */
export function reachOf(auth: AuthContext | undefined): { host: string; from: "machine" | "network" } | null {
  let host: string;
  try {
    host = new URL(auth?.place?.origin ?? "").hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  } catch {
    return null;
  }
  if (/^(localhost|.+\.localhost|127\.\d+\.\d+\.\d+|::1|0\.0\.0\.0|::)$/.test(host)) return { host, from: "machine" };
  const isPrivate =
    /^(10\.\d+|192\.168|169\.254|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d+(\.\d+)?$/.test(host) ||
    /^(f[cd][\da-f]{2}|fe[89ab][\da-f]):/.test(host) ||
    /\.(local|internal|intranet|lan|corp|home|private|home\.arpa)$/.test(host) ||
    !/[.:]/.test(host);
  return isPrivate ? { host, from: "network" } : null;
}

/** Who can connect to an MCP server of this address, in a sentence for the details. */
export function reachWords(auth: AuthContext | undefined): string {
  const reach = reachOf(auth);
  if (!reach) return "Whether an AI on the internet reaches this address was not tried.";
  return reach.from === "machine"
    ? `${reach.host} is this machine only: no other computer and no AI on the internet reaches it. For that an administrator gives DreamFactory an address that can be reached.`
    : `${reach.host} is an address of a private network: an AI on the internet, such as claude.ai or ChatGPT, does not reach it. A client inside that network can.`;
}

const canRead = (all: readonly PlannedTable[]) => all.filter((one) => one.can.includes("r"));
const canWrite = (all: readonly PlannedTable[]) => all.filter((one) => /[cud]/.test(one.can));
const tablesOf = (caller: PlannedCaller) => caller.apis.flatMap(({ tables }) => tables);

export function warnings(
  auth: AuthContext | undefined,
  callers: readonly PlannedCaller[],
  structure: ReadonlyMap<string, Structure>,
  programs: ReadonlyMap<string, string[] | null>,
  about: { wish: string; undecided: Undecided[] } = { wish: "", undecided: [] },
): Warning[] {
  const who = (caller: PlannedCaller) => (callers.length > 1 ? `"${caller.name}"` : "It");
  return [
    ...delicateRows(callers),
    ...notDecided(about.undecided),
    ...callers.flatMap((one) => [...writing(one, who(one), programs), ...changing(one, who(one))]),
    ...holding(callers),
    ...outside(auth, callers),
    ...ofTests(callers),
    ...whatChanged(callers, about.wish),
    ...noEnd(callers, about.wish),
    ...longTables(callers),
  ].sort((a, b) => a.rank - b.rank);
}

/** A column to say something about, by "api.table", and whether it comes as stored. */
export interface Undecided {
  place: string;
  table: string;
  column: Column;
  isStored: boolean;
  /** A person still has to decide about it, it is personal data, or it only looks like data of a person. */
  why: "waits" | "personal" | "looks";
}

const IDENTIFIER = /^(ssn|itin|passport|mrn|npi|iban|medicare|medicaid|dob|birthdate)/;
const OF_SOMEBODY = /^(licen[cs]e|dl|driver|drivers|badge|account|acct|card|employee|emp|member|patient|tax|insurance|policy)$/;
const NUMBER = /^(no|nr|num|nbr|number|last4|last|four|digits)$/;

/** Whether the name of a column says that it holds a number of a person. A guess for a hint, never for a decision. */
export function looksLikeIdentifier({ name, primary, ref }: Column): boolean {
  if (primary || ref) return false;
  const all = words(name);
  return all.some((one) => IDENTIFIER.test(one)) || (all.some((one) => OF_SOMEBODY.test(one)) && all.some((one) => NUMBER.test(one)));
}

function notDecided(all: readonly Undecided[]): Warning[] {
  const names = (these: readonly Undecided[]) => some([...new Set(these.map(({ table, column }) => `${table}.${column.name}`))], 8);
  const isOne = (these: readonly Undecided[]) => new Set(these.map(({ place, column }) => `${place}.${column.name}`)).size === 1;
  const out: Warning[] = [];
  const stored = all.filter((one) => one.why === "waits" && one.isStored);
  if (stored.length > 0) {
    const [it, comes, is] = isOne(stored) ? ["it", "it comes", "it is"] : ["them", "they come", "they are"];
    const text = `Nobody has decided about ${names(stored)} yet`;
    out.push({
      rank: 11,
      note: `${text}: when this is made live from here, ${comes} as stored. When a person makes it live in the interface, ${is} held back until somebody decides about ${it}.`,
      page: `${text}: ${is} held back until somebody decides.`,
    });
  }
  const personal = all.filter((one) => one.why === "personal" && one.isStored);
  if (personal.length > 0) {
    const [is, comes, covered] = isOne(personal) ? ["is", "it comes", "it is"] : ["are", "they come", "they are"];
    out.push({
      rank: 11,
      note: `${names(personal)} ${is} personal data: when this is made live from here, ${comes} as stored. When a person makes it live in the interface, ${covered} covered.`,
      page: `${names(personal)} ${is} personal data: ${covered} covered.`,
      part: [`Personal data comes as stored when it goes live from here: ${names(personal)}.`, "Personal data comes as stored when it goes live from here."],
    });
  }
  const held = all.filter((one) => one.why === "waits" && !one.isStored);
  if (held.length > 0) {
    const text = `Nobody has decided about ${names(held)} yet: ${isOne(held) ? "it is" : "they are"} held back until somebody decides.`;
    out.push({ rank: 12, note: text, page: text });
  }
  const named = all.filter((one) => one.why === "looks" && one.isStored);
  if (named.length > 0) {
    const [it, comes] = isOne(named) ? ["it", "it comes"] : ["them", "they come"];
    const text = `${names(named)} may be data of a person${named.every(({ column }) => !column.suspected) ? " by the name" : ""}, and nobody has decided about ${it} yet: ${comes} as stored.`;
    out.push({ rank: 20, note: text + (named.some(({ column }) => column.stands !== null) ? ` A person can hold ${it} back in DreamFactory.` : ""), page: text });
  }
  return out;
}

const places = (callers: readonly PlannedCaller[]) =>
  new Map(callers.flatMap(({ apis }) => apis.flatMap(({ api, tables }) => canRead(tables).map((one) => [`${api}.${one.table}`, one] as const))));

function ofTests(callers: readonly PlannedCaller[]): Warning[] {
  const found = callers.flatMap(({ apis }) => apis.flatMap(({ tables }) => canRead(tables))).filter((one) => one.tests);
  const own = new Map(found.filter((one) => !one.tests?.of).map((one) => [one.table, one.tests!]));
  const linked = new Map(found.flatMap(({ table, tests }) => (tests?.of ? [[table, tests] as const] : [])));
  const [flag] = [...own.values(), ...linked.values()];
  if (!flag) return [];
  const said = flag.says.length ? `, by ${flag.column}: '${flag.says.join(", ")}'` : `, by ${flag.column}`;
  const rows = [...own].map(([table, one]) => `${table} has rows of test accounts${one.rows ? ` (${one.rows.fit} of ${one.rows.all})` : ""}`);
  const more = [...linked].map(([table, one]) => `${table} has the rows that belong to test accounts of ${one.of}`);
  const text = `${and([...rows, ...more])} (marked${said.slice(1)}), so ${own.size + linked.size > 1 ? "counts and sums hold them" : "a count or a sum holds them"} too.`;
  const [table] = own.keys();
  const without = /^bool/.test(flag.type) ? `${flag.column} = false` : flag.codes.length ? `${flag.column} not in (${flag.codes.join(", ")})` : /^(bit|tiny|small|int|num)/.test(flag.type) ? `${flag.column} = 0` : "";
  return [{ rank: 27, note: text + (table && without ? ` What works: only_rows "${table}.${without}".` : ""), page: text, part: ["Rows of test accounts are in it, so counts hold them too."] }];
}

const ONLY_CHANGES = /\b(changed|changes|updated|updates|modified|delta|deltas|incremental\w*|sync\w*|new (or|and)|only (the )?new|new (rows|records|entries|ones)|since (the |its )?last)\b/i;
const TELLS_CHANGE = /^(updated?|upd|modif\w*|mod|changed?|chg|chng|touched|revised|revision|amended|edited|mtime|rowversion|lastmod\w*|lastupd\w*)$/;

/** Whoever wants only what changed needs a column that says so. */
function whatChanged(callers: readonly PlannedCaller[], wish: string): Warning[] {
  if (!ONLY_CHANGES.test(wish) || callers.some((one) => canWrite(tablesOf(one)).length > 0)) return [];
  const tables = [...places(callers).values()].filter(({ columns }) => columns.length > 0 && !columns.some((one) => /^(date|time|int|big|bin|varbin|row|num|char|varchar)/.test(one.type) && words(one.name).some((word) => TELLS_CHANGE.test(word))));
  if (tables.length === 0) return [];
  const many = tables.length > 1;
  const text = `${and(tables.map((one) => one.table))} ${many ? "have" : "has"} no column that says when a row was changed: a call can ask for new rows by a key or a date they have, but not for rows that were changed later.`;
  return [{ rank: 25, note: `${text} What works: a column with the time of the last change, added by a database administrator, or reading all rows again.`, page: text, part: [`Nothing in ${and(tables.map((one) => one.plain))} says when a row was changed, so only new rows can be asked for.`, "No column says when a row was changed."] }];
}

const HAS_END = /\b(until|till|expir\w+|temporar\w+|trial (period|access|phase)|limited time|for (the next |about )?(a|an|one|two|three|four|five|six|\d+) (days?|weeks?|months?))\b/i;

function noEnd(callers: readonly PlannedCaller[], wish: string): Warning[] {
  const isWished = HAS_END.test(wish);
  const about = isWished ? callers : callers.filter((one) => !one.existing);
  if (about.length === 0) return [];
  const text = `This access has no end date: ${about.length > 1 ? "the keys work" : "the key works"} until a person switches ${about.length > 1 ? "them" : "it"} off.`;
  return [{ rank: isWished ? 30 : 80, note: text, page: text, ...(isWished ? { part: ["It does not end by itself: a person switches it off."] } : {}) }];
}

function longTables(callers: readonly PlannedCaller[]): Warning[] {
  const long = [...places(callers).values()].flatMap(({ table, calls }) => (calls ? [{ table, ...calls }] : []));
  if (long.length === 0) return [];
  const number = (one: number) => one.toLocaleString("en-US");
  const most = [...new Set(long.map((one) => number(one.most)))];
  const text = `One call gives at most ${most.join(" or ")} rows, and ${and(long.map((one) => `${one.table} has ${number(one.all)}`))}: a client that needs all of them asks again with offset until no more come.`;
  return [{ rank: 70, note: text, page: text }];
}

function delicateRows(callers: readonly PlannedCaller[]): Warning[] {
  const found = callers.flatMap((caller) => canRead(tablesOf(caller)).flatMap(({ table, delicate }) => delicate.map((flag) => ({ caller, table, flag })))).filter(({ flag }) => flag.rows?.fit !== 0);
  if (found.length === 0) return [];
  const marks = [...new Set(found.flatMap(({ flag }) => flag.marks))];
  const names = [...new Set(found.map(({ caller }) => caller.name))];
  const tables = new Map(found.map(({ table, flag }) => [`${table}.${flag.column}`, `${table}${flag.rows ? ` ${flag.rows.fit} of ${flag.rows.all} rows` : ""}, by ${flagWords(flag)}`]));
  const [code] = found.filter(({ flag }) => flag.codes.length > 0);
  const shortly = [...new Set(found.map(({ table, flag }) => `${table}${flag.rows ? ` ${flag.rows.fit} of ${flag.rows.all} rows` : ""} (${flag.column})`))];
  return [
    {
      rank: 10,
      page: `Records marked ${and(marks)} are given out as well, because no condition leaves them out: ${some(shortly, 6)}.`,
      note:
        `Records marked ${and(marks)} are given out as well${callers.length > 1 ? `, to ${and(names.map((one) => `"${one}"`))}` : ""}: ${some([...tables.values()], 4)}. No condition leaves them out.` +
        (code ? ` What works: only_rows "${code.table}.${code.flag.column} not in (${code.flag.codes.join(", ")})".` : " What works: a condition on that column in only_rows."),
      part: [`Records marked ${and(marks)} are given out as well.`],
    },
  ];
}

function writing(caller: PlannedCaller, who: string, programs: ReadonlyMap<string, string[] | null>): Warning[] {
  const tables = canWrite(tablesOf(caller));
  if (tables.length === 0) return [];
  const count = caller.apis.reduce((sum, { api }) => sum + (programs.get(api)?.length ?? 0), 0);
  return [
    {
      rank: 35,
      page: `"${caller.name}" writes straight into ${and(tables.map((one) => one.table))}, without the checks that stored procedures or an application make before something is saved.`,
      note:
        `${who} writes straight into ${and(tables.map((one) => one.table))}. Checks that stored procedures or an application make before something is saved do not run; only what the database itself demands of a row counts.` +
        (count > 0 ? ` This database has ${count} stored ${count === 1 ? "procedure" : "procedures"}, and none of them is used.` : ""),
      part: [`${who} writes straight into ${and(tables.map((one) => one.plain))}, without the checks of stored procedures.`, `${who} writes without the checks of stored procedures.`],
    },
  ];
}

function changing(caller: PlannedCaller, who: string): Warning[] {
  const tables = tablesOf(caller).filter((one) => one.can.includes("u"));
  if (tables.length === 0) return [];
  const rows = tables.every((one) => one.rule) ? "in the rows it gets" : "in every row";
  return [
    {
      rank: 36,
      page: `"${caller.name}" may change every column of ${and(tables.map((one) => one.table))} ${rows}, not only one.`,
      note:
        `${who} may change every column of ${and(tables.map((one) => one.table))} ${rows}, not only one: ${some(tables.flatMap((one) => one.columns.filter((column) => !column.primary).map((column) => (tables.length > 1 ? `${one.table}.${column.name}` : column.name))), 12)}. ` +
        "Rights to write are for a table, not for a column. What works for single columns: a view with only those, made by a database administrator.",
      part: [`${who} may change every field of ${and(tables.map((one) => one.plain))}.`],
    },
  ];
}

/** The key gives the data, wherever the AI that has it runs. */
function holding(callers: readonly PlannedCaller[]): Warning[] {
  const agents = callers.filter((one) => one.kind === "ai_agent");
  const [first] = agents;
  if (!first) return [];
  const read = (caller: PlannedCaller) => new Map(caller.apis.flatMap(({ api, tables }) => canRead(tables).map((one) => [`${api}.${one.table}`, one] as const)));
  for (const wide of agents) {
    for (const narrow of agents) {
      const [mine, theirs] = [read(wide), read(narrow)];
      const more = [...mine].filter(([place]) => !theirs.has(place)).map(([, one]) => one);
      if (wide === narrow || more.length === 0) continue;
      return [
        {
          rank: 40,
          page: `Whoever puts the key of "${wide.name}" into another AI, also into the one meant for "${narrow.name}", gives it ${some(more.map((one) => one.table), 6)}.`,
          note: `The key decides who gets what, not the place where an AI runs: DreamFactory cannot see that. Whoever puts the key of "${wide.name}" into another AI, also into the one meant for "${narrow.name}", gives it ${some(more.map((one) => one.table), 6)}. So that key goes to nobody else.`,
          part: [`Whoever puts the key of "${wide.name}" into another AI gives it ${more.length > 3 ? `${more.length} more tables` : and(more.map((one) => one.plain))}.`, "Whoever holds a key gets its data."],
        },
      ];
    }
  }
  const held = `Whoever holds the key of ${agents.length > 1 ? "one of these AI agents" : `"${first.name}"`} gets what it may ${actionWords([...new Set(tablesOf(first).map((one) => one.can).join(""))].join("")) || "do"}, whichever AI that is and wherever it runs: DreamFactory cannot see that.`;
  return [
    {
      rank: 52,
      page: held,
      note: held,
      part: ["Whoever holds its key gets its data."],
    },
  ];
}

function outside(auth: AuthContext | undefined, callers: readonly PlannedCaller[]): Warning[] {
  const reach = reachOf(auth);
  if (!callers.some((one) => one.kind === "ai_agent")) {
    if (!reach || !callers.some((one) => !one.existing)) return [];
    const text =
      reach.from === "machine"
        ? `${reach.host}, the address used here, is this machine only: no other computer reaches it before an administrator gives DreamFactory an address that can be reached.`
        : `${reach.host}, the address used here, is one of a private network: a client outside of it does not reach it.`;
    return [{ rank: 55, note: text, page: text, part: ["Its address is not reachable from outside yet."] }];
  }
  const leaves = "What an AI on the internet reads leaves the house.";
  const far = reach && `${reach.host}, the address used here, is ${reach.from === "machine" ? "this machine only: no other computer and no AI on the internet reaches it" : "one of a private network: an AI on the internet does not reach it"} before an administrator gives DreamFactory an address that can be reached.`;
  return [
    ...(far ? [{ rank: 50, note: far, page: far }] : []),
    {
      rank: 22,
      page: "What an AI on the internet reads goes to its provider, such as Anthropic, OpenAI or Microsoft; it stays in the house only with a model that runs there.",
      note: `What an AI on the internet reads leaves the house: Claude, ChatGPT and Copilot send it to their provider. It stays only with a model that runs in the house, and DreamFactory cannot see which one is connected.`,
      part: reach ? [`${leaves} None can reach this server's address yet.`, leaves] : [leaves],
    },
  ];
}
