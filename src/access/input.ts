import type { Wanted } from "./plan";

/**
 * What a model sends, brought into one form before it is looked at: a list may come as text or as a single thing, a rule
 * or a table as an object, a field under another common name. What fits nowhere is kept and named in the answer.
 */

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === "string" ? value.trim() : value === null || value === undefined ? "" : isRow(value) ? JSON.stringify(value) : String(value));

function fromJson(value: unknown): unknown {
  if (typeof value !== "string" || !/^\s*[[{]/.test(value)) return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

const first = (row: Row, names: string[]) => names.map((name) => row[name]).find((one) => one !== undefined && one !== null);

/** A list of names. "claims, providers and members" are three. */
export function names(value: unknown): string[] {
  const given = fromJson(value);
  if (typeof given === "string") return given.split(/,|;|\n|\s+and\s+/i).map((one) => one.trim()).filter(Boolean);
  return list(given, (one) => text(first(one, ["name", "table", "column"]) ?? one));
}

function list(given: unknown, ofRow: (one: Row) => string): string[] {
  if (given === undefined || given === null) return [];
  return (Array.isArray(given) ? given : [given]).map((one) => (isRow(one) ? ofRow(one) : text(one))).filter(Boolean);
}

/** Tables, each with or without actions of its own: "notes: read, create". */
export function tables(value: unknown): string[] {
  const given = fromJson(value);
  if (typeof given === "string") return given.includes(":") ? given.split(/;|\n/).map((one) => one.trim()).filter(Boolean) : names(given);
  if (isRow(given) && first(given, ["name", "table"]) === undefined) {
    return Object.entries(given).map(([table, actions]) => (names(actions).length ? `${table}: ${names(actions).join(", ")}` : table));
  }
  return list(given, (one) => {
    const actions = names(first(one, ["actions", "can", "access", "verbs", "methods", "permissions"]));
    return `${text(first(one, ["table", "name"]))}${actions.length ? `: ${actions.join(", ")}` : ""}`;
  });
}

/** Conditions for rows as text. A comma does not divide them, it belongs to a list of values. */
export function rules(value: unknown): string[] {
  const given = fromJson(value);
  if (isRow(given) && first(given, ["column", "field", "name"]) === undefined) {
    return Object.entries(given).map(([column, wanted]) => `${column} ${Array.isArray(wanted) ? `in (${wanted.map(text).join(", ")})` : `= ${text(wanted)}`}`);
  }
  return list(given, (one) => {
    const wanted = first(one, ["value", "values", "equals", "is"]);
    const operator = text(first(one, ["operator", "op"])) || (Array.isArray(wanted) ? "in" : "=");
    const table = text(one.table);
    return `${table ? `${table}.` : ""}${text(first(one, ["column", "field", "name"]))} ${operator} ${Array.isArray(wanted) ? `(${wanted.map(text).join(", ")})` : text(wanted)}`.trim();
  });
}

const ALIASES: Record<string, string> = {
  caller: "name", title: "name", key_name: "name", agent_name: "name", label: "name",
  type: "kind", caller_type: "kind",
  database: "api", db: "api", service: "api", api_name: "api", service_name: "api",
  table: "tables",
  action: "actions", permissions: "actions", permission: "actions", access: "actions", verbs: "actions", methods: "actions", can: "actions", mode: "actions",
  rows: "only_rows", row_filter: "only_rows", row_filters: "only_rows", filter: "only_rows", filters: "only_rows", where: "only_rows", row_rules: "only_rows",
  unfiltered: "all_rows",
  replace_rule: "drop_old_rule", replace_old_rule: "drop_old_rule", replace_rows: "drop_old_rule", drop_rule: "drop_old_rule",
  rate_limit: "limit", limits: "limit", calls: "limit", max_calls_per_minute: "calls_per_minute", requests_per_minute: "calls_per_minute",
  real: "as_stored", stored: "as_stored", show: "as_stored", plain: "as_stored", clear: "as_stored", visible: "as_stored",
  cover: "covered", mask: "covered", masked: "covered", masked_columns: "covered",
  hide: "held_back", hidden: "held_back", hold_back: "held_back", never: "held_back", exclude: "held_back", excluded_columns: "held_back", blocked_columns: "held_back",
  remove: "take_away", remove_tables: "take_away", revoke: "take_away",
  reason: "why", description: "why", purpose: "why", note: "why",
};
const LISTS: Record<string, (value: unknown) => string[]> = {
  tables, actions: names, only_rows: rules, all_rows: names, as_stored: names, covered: names, held_back: names, take_away: names,
};
const NUMBERS = ["calls_per_minute", "calls_per_hour", "calls_per_day"];
const TEXTS = ["name", "kind", "api", "why"];

/** Text for an argument that is one. A model sends a number or a list of one now and then. */
export function words(value: unknown): string | undefined {
  const one = Array.isArray(value) ? value[0] : value;
  return one === undefined || one === null ? undefined : text(one);
}

export const isYes = (value: unknown): boolean => value === true || /^(true|yes|1)$/i.test(text(value));

/** One caller in the form of the schema; `not_understood` has the names of fields that fit nowhere. */
export function caller(value: unknown): unknown {
  const given = fromJson(value);
  if (!isRow(given)) return { ...(caller({}) as Row), ...(typeof given === "string" ? { name: given } : {}) };
  const out: Row = {};
  const unknown: string[] = [];
  const wrong: string[] = [];
  for (const [field, content] of Object.entries(given)) {
    const plain = field.trim().toLowerCase().replace(/[\s-]+/g, "_");
    const name = ALIASES[plain] ?? plain;
    if (LISTS[name]) out[name] = [...((out[name] as string[] | undefined) ?? []), ...LISTS[name](content)];
    else if (name === "drop_old_rule") out[name] = isYes(content);
    else if (NUMBERS.includes(name)) {
      if (content === undefined || content === null || content === "") continue;
      const { field: per, calls } = limit(content, name);
      if (per) out[per] ??= calls;
      else wrong.push(`${name} "${text(content).slice(0, 40)}"`);
    }
    else if (TEXTS.includes(name)) out[name] ??= text(content) || undefined;
    else if (name === "limit") {
      const { field: per, calls } = limit(content);
      if (per) out[per] ??= calls;
      else if (content !== undefined && content !== null && content !== "") wrong.push(`${field} "${text(content).slice(0, 40)}"`);
    } else if (name === "not_understood") unknown.push(...names(content)); // read before
    else if (name === "not_a_number") wrong.push(...list(content, text));
    else if (content !== undefined && content !== null) unknown.push(field);
  }
  for (const name of Object.keys(LISTS)) out[name] ??= [];
  if (unknown.length) out.not_understood = unknown;
  if (wrong.length) out.not_a_number = wrong;
  return out;
}

/** 60, "60 per minute", {"calls": 60, "per": "minute"}. A period in the value counts more than the one of the field. */
function limit(value: unknown, field = "calls_per_minute"): { field?: string; calls?: number } {
  const row = isRow(value) ? value : {};
  const said = isRow(value) ? `${text(first(row, ["calls", "rate", "limit", "requests"]))} per ${text(first(row, ["per", "period"])) || field.replace("calls_per_", "")}` : text(Array.isArray(value) ? value[0] : value);
  const [, calls, per] = /^(-?\d[\d,_ ]*(?:\.\d+)?)\s*(?:calls|requests)?\s*(?:(?:per|a|an|\/)\s*(minute|min|hour|day|h|m|d))?$/i.exec(said) ?? [];
  if (!calls) return {};
  const period = !per ? field : /^h/i.test(per) ? "calls_per_hour" : /^d/i.test(per) ? "calls_per_day" : "calls_per_minute";
  return { field: period, calls: Number(calls.replace(/[,_ ]/g, "")) };
}

/** The callers of a request. One alone, or its fields beside `callers`, are one caller. */
export function callers(value: unknown, beside: Row = {}): Wanted[] {
  const given = fromJson(value);
  const all = Array.isArray(given) ? given : given === undefined || given === null ? [] : [given];
  const { callers: _callers, purpose: _purpose, ...rest } = beside;
  if (all.length === 0 && Object.keys(rest).length > 0) return [caller(rest) as Wanted];
  return all.map((one) => caller(one) as Wanted);
}
