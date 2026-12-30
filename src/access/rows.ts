import { dreamFactoryFetch } from "../dreamfactory";
import type { AuthContext } from "../types";
import { listed, sentence, type Column } from "./facts";
import { and, ruleWords, type RowRule } from "./names";

/**
 * Row rules. A role can hold a condition on columns of the table itself. A rule about another table therefore becomes a
 * condition on the column that points to that table, with the keys that fit today, or it is not possible. Every
 * condition is tried on the database before it gets into a draft. Only numbers of rows come back from there.
 */

export interface Filter {
  name: string;
  operator: string;
  value: string | null;
}

export interface Link {
  /** Column of the table that points to `table`. */
  column: string;
  table: string;
  refColumn: string;
}

/** Keys a condition can list. A longer list is a table that grows, and the condition would be wrong tomorrow. */
const MOST_KEYS = 200;

const NUMERIC = /^(tiny|small|medium|big)?int|^(decimal|numeric|number|float|double|real|money|smallmoney|serial|bigserial|bit|integer)/;
const NO_VALUE = new Set(["IS NULL", "IS NOT NULL"]);

export const linksOf = (columns: readonly Column[]): Link[] =>
  columns.flatMap((one) => (one.ref ? [{ column: one.name, table: one.ref.table, refColumn: one.ref.column }] : []));

/** The condition for a role, or a sentence why there is none. */
export function filterFor(rule: RowRule, column: Column): { filter?: Filter; problem?: string } {
  if (NO_VALUE.has(rule.operator)) return { filter: { name: column.name, operator: rule.operator, value: null } };
  const numeric = NUMERIC.test(column.type);
  const written: string[] = [];
  for (const value of rule.values) {
    if ((rule.operator === "CONTAINS" || rule.operator === "STARTS WITH") && /[%_*]/.test(value)) return { problem: `"${rule.operator.toLowerCase()}" does not work with %, _ or * in the value.` };
    if (/['"\\(){}\x00-\x1f]/.test(value)) return { problem: `A row rule cannot hold the value ${JSON.stringify(value)}: quotes, brackets and backslashes are not possible in it.` };
    if (numeric && !/^-?\d+(\.\d+)?$/.test(value)) return { problem: `${column.name} is a number, "${value}" is none.` };
    written.push(numeric ? value : `'${value}'`);
  }
  const list = rule.operator === "IN" || rule.operator === "NOT IN";
  if (list && rule.values.some((value) => value.includes(","))) return { problem: "A value with a comma cannot be in a list of a row rule." };
  if (rule.operator === "CONTAINS") return { filter: { name: column.name, operator: "LIKE", value: `'%${rule.values[0]}%'` } };
  if (rule.operator === "STARTS WITH") return { filter: { name: column.name, operator: "LIKE", value: `'${rule.values[0]}%'` } };
  return { filter: { name: column.name, operator: rule.operator, value: list ? `(${written.join(",")})` : written[0] } };
}

export const filterText = (filters: readonly Filter[]): string =>
  filters.map((one) => `(${one.name} ${one.operator}${one.value === null ? "" : ` ${one.value}`})`).join(" AND ");

const tablePath = (api: string, table: string) => `${encodeURIComponent(api)}/_table/${encodeURIComponent(table)}`;

/** Conditions of a role in words. Their values are not in it: somebody else chose them, and they can be personal data. */
export function filterWords(filters: readonly Filter[], op = "AND"): string {
  const one = ({ name, operator, value }: Filter): string => {
    const how = operator.toUpperCase();
    const many = String(value ?? "").split(",").length;
    if (how === "IS NULL" || how === "IS NOT NULL") return `${name} is ${how === "IS NULL" ? "" : "not "}empty`;
    if (how === "IN" || how === "NOT IN") return `${name} is ${how === "IN" ? "one" : "none"} of ${many === 1 ? "one value" : `${many} values`}`;
    if (how === "LIKE" || how === "CONTAINS" || how === "STARTS WITH") return `${name} fits a set text`;
    return `${name} ${how === "=" ? "is" : how} a set value`;
  };
  return filters.map(one).join(op.toUpperCase() === "OR" ? " or " : " and ");
}

/**
 * How many rows there are, with a condition or without. It is a call of the AI session like any other: a condition on a
 * column that is covered for it is refused. Only whether there is a value
 * at all can be asked of such a column.
 */
export async function count(
  auth: AuthContext | undefined,
  api: string,
  table: string,
  column: string,
  filters: readonly Filter[] = [],
  limit = 1,
): Promise<{ rows?: number; given?: number; problem?: string; instead?: string }> {
  const result = await dreamFactoryFetch("GET", tablePath(api, table), {
    auth,
    query: { fields: column, limit, include_count: true, ...(filters.length ? { filter: filterText(filters) } : {}) },
  });
  if (!result.ok) return { problem: sentence(result) };
  // The number would be 0, whatever is there.
  if (result.rewritten?.length) {
    return {
      problem: `the values of ${and(result.rewritten)} are covered for AI clients, so a rule on them cannot be checked from here.`,
      instead: `a rule on another column; "is null" or "is not null" on this one; an administrator adds the rule to the role in the interface.`,
    };
  }
  const meta = (result.data as { meta?: { count?: unknown } } | null)?.meta?.count;
  return typeof meta === "number" ? { rows: meta, given: listed(result).length } : { problem: "The number of rows did not come back." };
}

/** The keys of the rows that fit, for a condition on a column that points to them. */
export async function keysOf(
  auth: AuthContext | undefined,
  api: string,
  link: Link,
  filters: readonly Filter[],
): Promise<{ keys?: string[]; tooMany?: boolean; problem?: string }> {
  const result = await dreamFactoryFetch("GET", tablePath(api, link.table), {
    auth,
    query: { fields: link.refColumn, limit: MOST_KEYS + 1, filter: filterText(filters) },
  });
  if (!result.ok) return { problem: sentence(result) };
  // A key with a placeholder in its place would make a wrong rule.
  if (result.maskedFields?.includes(link.refColumn)) return { problem: `the keys of ${link.table} are covered for AI clients` };
  const keys = listed(result).map((one) => one[link.refColumn]);
  if (keys.length > MOST_KEYS) return { tooMany: true };
  const written = keys.map((key) => (typeof key === "number" ? String(key) : typeof key === "string" && /^[\w.@ -]+$/.test(key) ? `'${key}'` : null));
  if (written.includes(null)) return { problem: `The keys of ${link.table} cannot be written into a row rule.` };
  return { keys: [...new Set(written as string[])] };
}

/** How one table leads to another over the links between them, in either direction. */
export function pathBetween(from: string, to: string, links: Map<string, Link[]>): { table: string; link: Link; back: boolean }[] | null {
  const seen = new Set([from]);
  let front: { at: string; path: { table: string; link: Link; back: boolean }[] }[] = [{ at: from, path: [] }];
  while (front.length > 0) {
    const next: typeof front = [];
    for (const { at, path } of front) {
      if (at === to) return path;
      if (path.length >= 4) continue;
      const step = (table: string, link: Link, back: boolean) => {
        if (seen.has(table)) return;
        seen.add(table);
        next.push({ at: table, path: [...path, { table, link, back }] });
      };
      for (const link of links.get(at) ?? []) step(link.table, link, false);
      for (const [table, others] of links) for (const link of others) if (link.table === at) step(table, link, true);
    }
    front = next;
  }
  return null;
}

/** An SQL view that holds the rows a role cannot be limited to, with all columns or only with some. */
export function viewFor(type: string, table: string, rule: RowRule, filter: Filter, path: { table: string; link: Link; back: boolean }[], columns: string[] | null = null): { name: string; sql: string } {
  const [open, close] = /mysql|maria|databricks|bigquery|hive/i.test(type) ? ["`", "`"] : /sqlsrv|sqlserver|mssql/i.test(type) ? ["[", "]"] : ['"', '"'];
  const q = (name: string) => (/^[a-z_][a-z0-9_]*$/.test(name) ? name : `${open}${name}${close}`);
  const condition = ({ name, operator, value }: Filter) => `${q(name)} ${operator}${value === null ? "" : ` ${value}`}`;
  const where = (i: number): string => {
    if (i === path.length) return condition(filter);
    const { table: to, link, back } = path[i];
    const [mine, theirs] = back ? [link.refColumn, link.column] : [link.column, link.refColumn];
    return `${q(mine)} IN (SELECT ${q(theirs)} FROM ${q(to)} WHERE ${where(i + 1)})`;
  };
  const suffix = (rule.values[0] ?? "part").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "part";
  const name = `${table.toLowerCase().replace(/[^a-z0-9]+/g, "_")}_${suffix}`.slice(0, 60);
  return { name, sql: `CREATE VIEW ${name} AS SELECT ${columns?.map(q).join(", ") ?? "*"} FROM ${q(table)} WHERE ${where(0)};` };
}

export const rowWords = (rule: RowRule, column: string): string => ruleWords(rule, column);
