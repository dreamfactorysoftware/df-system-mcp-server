import { dreamFactoryFetch } from "../dreamfactory";
import type { AuthContext } from "../types";
import { ownerOf } from "./drafts";
import type { Api, Column } from "./facts";
import { and, words } from "./names";

/**
 * What the owner of a database wrote about it: comments of tables and columns, and labels an administrator gave them.
 * They explain what a name or a code means. They are no values of a row, and what could be one is left out.
 */
export interface Meaning {
  label?: string;
  comment?: string;
}
export interface TableMeaning extends Meaning {
  columns: Map<string, Meaning>;
}
export type Meanings = ReadonlyMap<string, TableMeaning>;

/** Databases that tell comments and are not paid by the call. */
const TELLS = /^(mysql|mariadb|memsql|pgsql|alloydb|sqlsrv|oracle)$/;
/** The answer is made with a look at every table, so a large database is not asked. */
const MOST_TABLES = 40;
const LONGEST = 110;
const WAIT = 4_000;
const FRESH = 5 * 60_000;

const known = new Map<string, { until: number; answer: Promise<Meanings | null> }>();

/** Null where it was not or could not be read. */
export function meanings(auth: AuthContext | undefined, api: Api, tables: number): Promise<Meanings | null> {
  if (!TELLS.test(api.type) || api.charged || tables === 0 || tables > MOST_TABLES) return Promise.resolve(null);
  const now = Date.now();
  for (const [key, one] of known) if (one.until <= now) known.delete(key);
  const place = `${ownerOf(auth)} ${api.name}`;
  const before = known.get(place);
  if (before) return before.answer;
  const answer = read(auth, api.name);
  known.set(place, { until: now + FRESH, answer });
  void answer.then((all) => all ?? known.delete(place));
  return answer;
}

async function read(auth: AuthContext | undefined, api: string): Promise<Meanings | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((done) => (timer = setTimeout(() => done(null), WAIT)));
  const asked = dreamFactoryFetch("GET", `${encodeURIComponent(api)}/_spec`, { auth, query: { model: true, enrich: true } });
  const result = await Promise.race([asked, late]).finally(() => clearTimeout(timer));
  const tables = result?.ok ? (result.data as { tables?: unknown } | null)?.tables : undefined;
  if (!tables || typeof tables !== "object") return null;
  // The answer has rows as examples as well. Only what is written about a table and its columns is taken from it.
  return new Map(
    Object.entries(tables as Record<string, { columns?: unknown }>).map(([table, one]) => [
      table,
      { ...meaning(one), columns: new Map((Array.isArray(one?.columns) ? one.columns : []).map((column) => [String(column?.name ?? ""), meaning(column)])) },
    ]),
  );
}

function meaning(one: unknown): Meaning {
  const { label, description } = (one && typeof one === "object" ? one : {}) as { label?: unknown; description?: unknown };
  const [name, comment] = [harmless(label), harmless(description)];
  return { ...(name ? { label: name } : {}), ...(comment ? { comment } : {}) };
}

const SECRET = /passw|passphrase|passcode|\bpass\b|\bpwd\b|secret|token|credential|\bapi.?key|private.?key|connection.?string|\blog.?in\b|-----BEGIN/i;
const ADDRESS = /@|:\/\/|\\\\|\bwww\.|\blocalhost\b|\b\d{1,3}(\.\d{1,3}){3}\b|\b[\da-f]{1,4}(:[\da-f]{0,4}){3,}|\b[a-z\d-]+(\.[a-z\d-]+)*\.(com|net|org|io|gov|edu|local|internal|lan|corp|intra)\b|\b\d+\s+(\w+\s+){1,3}(street|st|avenue|ave|road|rd|lane|ln|drive|dr|blvd|suite)\b/i;
const EXAMPLE = /\b(e\.?g\b|for example|example|sample|ex:)/i;
/** A long word of letters and digits, or many digits: a key, a number of a person, a telephone. */
const isValue = (text: string) => /\b(?=\w*\d)(?=\w*[a-z])\w{16,}\b/i.test(text) || (text.replace(/\b\d{4}-\d\d-\d\d\b/g, "").match(/\d[\d ().-]{5,}\d/g) ?? []).some((one) => one.replace(/\D/g, "").length >= 7);

/** On one line and not too long; undefined for one that looks as if it holds a secret, an address or a value. */
export function harmless(given: unknown): string | undefined {
  if (typeof given !== "string") return undefined;
  const text = given.normalize("NFKC").replace(/[\p{C}\s]+/gu, " ").replace(/["\[\]<>{}`]/g, "'").trim();
  if (!text || SECRET.test(text) || ADDRESS.test(text) || EXAMPLE.test(text) || isValue(text)) return undefined;
  return text.length <= LONGEST ? text.replace(/[.\s]+$/, "") : `${text.slice(0, LONGEST).replace(/\s+\S*$/, "")} ...`;
}

/** Puts what is known about them on the columns. */
export function explain(tables: ReadonlyMap<string, Column[]>, all: Meanings | null): void {
  for (const [table, columns] of tables) for (const one of columns) Object.assign(one, all?.get(table)?.columns.get(one.name) ?? {});
}

// ---------------------------------------------------------------- names a person can read

/** "mtr_rdg" and "Meter readings": every part of the name is a short form of the word at its place. */
function spelled(name: string, comment: string | undefined): string | undefined {
  const [parts, said] = [words(name), (comment ?? "").split(/[,;:.(]/)[0].trim()];
  const long = words(said);
  const isShort = (part: string, word: string) => {
    let at = 0;
    for (const letter of word) if (letter === part[at]) at++;
    return part[0] === word[0] && at === part.length;
  };
  return parts.length > 0 && parts.length === long.length && parts.every((part, i) => isShort(part, long[i])) ? said.toLowerCase() : undefined;
}

/** A name for a sentence: the label, or the name spelled out by its comment, or the name without its underscores. */
export const plain = (name: string, about: Meaning | undefined): string => about?.label ?? spelled(name, about?.comment) ?? (name.replace(/_+/g, " ").trim() || name);

// ---------------------------------------------------------------- rows that look delicate

const DELICATE = /\b(sealed|juveniles?|minors|underage|confidential|restricted|deleted|expunged)\b/i;
const isFlag = ({ type }: Column) => /^(bool|bit|tiny|small|int|char|varchar|nvarchar|nchar|enum|date|time|number|num)/.test(type);

/** A column that says of a row that it is not for everybody. */
export interface Flag {
  column: string;
  type: string;
  /** What it says, such as "S sealed": from the comment, or from the name of the column. */
  says: string[];
  /** The words among them: "sealed". */
  marks: string[];
  /** Codes of the comment that mean it, when each of them has one. */
  codes: string[];
  /** The table whose comment says so, when it is another one with the same column. */
  like?: string;
}

function flagIn(column: Column): Flag | null {
  if (!isFlag(column) || column.primary || column.ref) return null;
  const { name, type } = column;
  const marksOf = (all: string[]) => [...new Set(all.flatMap((one) => one.toLowerCase().match(new RegExp(DELICATE, "gi")) ?? []))];
  const said = (column.comment ?? "").split(/[,;]/).map((one) => one.trim()).filter((one) => DELICATE.test(one));
  if (said.length > 0) {
    const codes = said.flatMap((one) => /^([\w-]{1,8})\s*[-=:]?\s+\S/.exec(one)?.[1] ?? []).filter((one) => !DELICATE.test(one));
    return { column: name, type, says: said, marks: marksOf(said), codes: codes.length === said.length ? codes : [] };
  }
  const named = words(name).filter((one) => DELICATE.test(one));
  return named.length > 0 ? { column: name, type, says: named, marks: marksOf(named), codes: [] } : null;
}

/** By table. A column of the same name in another table means the same there, when nothing else is said about it. */
export function flags(tables: ReadonlyMap<string, readonly Column[]>): Map<string, Flag[]> {
  const own = [...tables].map(([table, columns]) => [table, columns.flatMap((one) => flagIn(one) ?? [])] as const);
  const out = new Map<string, Flag[]>();
  for (const [table, mine] of own) {
    const like = (tables.get(table) ?? []).flatMap((column) => {
      if (mine.some((one) => one.column === column.name) || column.primary || column.ref) return [];
      for (const [other, all] of own) {
        const same = all.find((one) => one.column === column.name && one.type === column.type && one.codes.length > 0);
        if (same) return [{ ...same, like: other }];
      }
      return [];
    });
    if (mine.length + like.length > 0) out.set(table, [...mine, ...like]);
  }
  return out;
}

const TESTS = /\b(test|tests|testing|qa|dummy|demo|seed|seeded|fake)\b/i;
const WHOSE = /\b(account|record|row|user|customer|member|patient|client|person|people|entr|data)/i;
const TEST_NAME = /^(is )?(test|dummy|demo|qa)( (account|record|row|user|customer|member|patient|data))?( flag)?$/;

/** By table: a column that says which rows are there for tests only, by the comment of the owner or by a plain name. */
export function testRows(tables: ReadonlyMap<string, readonly Column[]>): Map<string, Flag> {
  const out = new Map<string, Flag>();
  for (const [table, columns] of tables) {
    for (const column of columns) {
      if (!isFlag(column) || column.primary || column.ref || out.has(table)) continue;
      const said = (column.comment ?? "").split(/[,;]/).map((one) => one.trim()).filter((one) => TESTS.test(one) && WHOSE.test(one));
      if (said.length === 0 && !(TEST_NAME.test(words(column.name).join(" ")) && /^(bool|bit|tiny)/.test(column.type))) continue;
      const code = /char|enum/.test(column.type) && said.length === 1 ? /^([\w-]{1,3})\s*[-=:]?\s+\S/.exec(said[0])?.[1] : undefined;
      out.set(table, { column: column.name, type: column.type, says: said, marks: [], codes: code ? [code] : [] });
    }
  }
  return out;
}

export const flagWords = (flag: Flag): string => `${flag.column} (${flag.like ? `as in ${flag.like}: ` : ""}${flag.says.join(", ")})`;

/** For look_at_data: which tables have such rows, no number and no value of one. */
export function delicate(tables: ReadonlyMap<string, readonly Column[]>): string {
  const all = [...flags(tables)].map(([table, mine]) => `${table} by ${and(mine.map(flagWords))}`);
  if (all.length === 0) return "";
  return `Rows that look delicate, by a column that marks them: ${all.join("; ")}. Whoever may read the table gets them too, unless only_rows leaves them out. Tell the user when such a table is given to somebody.`;
}
