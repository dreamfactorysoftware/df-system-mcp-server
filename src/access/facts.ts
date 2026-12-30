import { dreamFactoryFetch } from "../dreamfactory";
import type { AuthContext, DreamFactoryResult } from "../types";
import { and, match, or, some } from "./names";

/**
 * What the server knows about databases, their columns and who may use them, in the few fields the tools need.
 * Read with the rights of the person who is signed in. Parts a server does not have are left out, never guessed.
 */

/** A sentence for the person instead of a result. */
export class Told extends Error {}

export interface Api {
  id: number;
  name: string;
  label: string;
  type: string;
  active: boolean;
  tables: number | null;
  /** Its owner pays for every look at it. */
  charged?: boolean;
}

export interface Column {
  name: string;
  type: string;
  /** personal, decide, not_personal or nothing_found; null while nobody looked. */
  stands: string | null;
  /** What kind of personal data it is, in words. */
  kind: string | null;
  /** The scan or something beside it says that it may be personal. */
  suspected: boolean;
  /** A person said that it is not personal. */
  settled?: boolean;
  primary: boolean;
  /** Table and column it points to. */
  ref: { table: string; column: string } | null;
  /** A new caller gets it covered without anybody saying so. */
  covered: boolean;
  /** How strictly data masking treats what it holds; an exact search by a covered column works for some of them. */
  tier: string | null;
  /** What the owner of the database or an administrator wrote about it. */
  label?: string;
  comment?: string;
}

/** An exact search by the value finds the row though the value comes covered (df-masking, FilterRewriter). */
const SEARCHABLE = new Set(["identity", "quasi"]);
/** `gets` as the check tells it: only a column that comes with a placeholder. Of one that is held back or never given out nothing can be compared. */
export const isSearchable = (column: Column, gets: string): boolean =>
  SEARCHABLE.has(column.tier ?? "") && /^(covered|format:(?!null$|nothing$))/.test(gets);

export interface Caller {
  appId: number | null;
  id: string;
  name: string;
  roleId: number;
  works: boolean;
  through: string[];
}

export interface Sheet {
  apis: Api[];
  tables: { table: string; can: Record<string, string>; filtered: string[] }[];
  other: { component: string; can: Record<string, string> }[];
  roles: { id: number; name: string; callers: string[]; rights: string }[];
  callers: Caller[];
}

/** One database with what is known about it. */
export interface Database {
  api: Api;
  sheet: Sheet;
  names: string[];
  columns: Map<string, Column[]>;
  /** Whether data masking has looked at it; null without data masking, or where the account may not see it. */
  looked: boolean | null;
  /** The account may not see what data masking knows of it. */
  denied?: boolean;
  /** The name of a table for a sentence. */
  plain: (table: string) => string;
}

const NOT_HERE = new Set([404, 405, 501]);

/** Whether the server does not have what was asked for, as an older one or one without a package. */
export function absent(result: DreamFactoryResult): boolean {
  return !result.ok && NOT_HERE.has(result.status);
}

export function contextOf(result: DreamFactoryResult): Record<string, unknown> {
  const error = result.ok ? undefined : (result.details as { error?: { context?: unknown } } | undefined)?.error;
  return error?.context && typeof error.context === "object" ? (error.context as Record<string, unknown>) : {};
}

/** What went wrong, as one sentence without codes. */
export function sentence(result: DreamFactoryResult): string {
  if (result.ok) return "";
  const said = result.error.replace(/\s+/g, " ").trim().slice(0, 300);
  const text = said.length > 0 && !/^HTTP \d/.test(said) ? (/[.!?]$/.test(said) ? said : `${said}.`) : "";
  if (result.status === 0) return "DreamFactory did not answer. Try again in a moment.";
  if (result.status === 401) return "DreamFactory does not know this sign-in any more. Connect the AI client again and sign in.";
  if (result.status === 403) return text || "Your account may not do this.";
  if (result.status >= 500) return `DreamFactory could not do this. ${text}`.trim();
  return text || `DreamFactory refused this (${result.status}).`;
}

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const rows = (value: unknown): Row[] => (Array.isArray(value) ? value.filter((one) => one && typeof one === "object") : []);
const text = (value: unknown): string => (typeof value === "string" ? value : value == null ? "" : String(value));

export function listed(result: DreamFactoryResult): Row[] {
  return result.ok ? rows((result.data as { resource?: unknown } | null)?.resource) : [];
}

/** Databases, callers and roles; with `service` the tables of it and who may do what there. */
export async function sheet(auth: AuthContext | undefined, query: Record<string, string | number> = {}): Promise<Sheet | null> {
  const result = await dreamFactoryFetch("GET", "system/rule_sheet", { auth, query: { limit: 1000, ...query } });
  if (absent(result)) return null;
  if (!result.ok) throw new Told(sentence(result));
  const data = (result.data ?? {}) as Row;
  return {
    apis: rows(data.apis)
      .filter((one) => one.kind === "tables")
      .map((one) => ({
        id: Number(one.service_id),
        name: text(one.service),
        label: text(one.label),
        type: text(one.type),
        active: one.is_active !== false,
        tables: typeof one.tables === "number" && one.tables_known !== false ? one.tables : null,
        ...(one.charged === true ? { charged: true } : {}),
      })),
    tables: rows(data.tables).map((one) => ({ table: text(one.table), can: plain(one.can), filtered: (one.filtered ?? []).map(String) })),
    other: rows(data.other).map((one) => ({ component: text(one.component), can: plain(one.can) })),
    roles: rows(data.roles).map((one) => ({ id: Number(one.id), name: text(one.name), callers: (one.callers ?? []).map(String), rights: text(one.rights) })),
    callers: rows(data.callers).map((one) => ({
      id: text(one.id),
      appId: typeof one.app_id === "number" ? one.app_id : null,
      name: text(one.name),
      roleId: Number(one.role_id),
      works: one.works !== false,
      through: (one.through ?? []).map(String),
    })),
  };
}

/** An empty map of PHP is a list. */
const plain = (value: unknown): Record<string, string> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, string>) : {});

const DATABASES = "Database";

/** The databases of a server that has no rule_sheet. */
export async function databases(auth: AuthContext | undefined): Promise<Api[]> {
  const [services, types] = await Promise.all([
    dreamFactoryFetch("GET", "system/service", { auth, query: { fields: "id,name,label,type,is_active", limit: 500 } }),
    dreamFactoryFetch("GET", "system/service_type", { auth, query: { fields: "name,group" } }),
  ]);
  if (!services.ok) throw new Told(sentence(services));
  const kinds = new Set(listed(types).filter((one) => one.group === DATABASES).map((one) => text(one.name)));
  return listed(services)
    .filter((one) => kinds.has(text(one.type)))
    .map((one) => ({ id: Number(one.id), name: text(one.name), label: text(one.label), type: text(one.type), active: one.is_active !== false, tables: null }));
}

/** The database that is meant. Without a name it is the only one there is. */
export function pickApi(asked: string | undefined, apis: Api[]): Api {
  const names = () => some(apis.map((one) => one.name), 12);
  if (apis.length === 0) throw new Told("No database is connected to this server yet. create_service connects one.");
  if (!asked?.trim()) {
    // The sample database that comes with every server is not meant when there is another one.
    const real = apis.filter((one) => one.name !== "db");
    if (apis.length === 1) return apis[0];
    if (real.length === 1) return real[0];
    throw new Told(`Which database? There are: ${names()}.`);
  }
  const byName = match(asked, apis, (one) => one.name);
  if (byName.found) return byName.found;
  const byLabel = match(asked, apis, (one) => one.label);
  if (byLabel.found) return byLabel.found;
  const reduced = asked.replace(/\b(database|databases|db|api|service|the|our)\b/gi, " ").trim();
  if (reduced && reduced !== asked.trim()) {
    const again = match(reduced, apis, (one) => one.name).found ?? match(reduced, apis, (one) => one.label).found;
    if (again) return again;
  }
  if (/^db$/i.test(asked.trim())) {
    throw new Told(`"db" is the small sample database that comes with every server, and these tools leave it out. ${apis.length > 1 ? "The databases are" : "The database is"}: ${names()}. To use the sample all the same: create_role and create_app.`);
  }
  const close = [...byName.close, ...byLabel.close].map((one) => one.name);
  throw new Told(`There is no database "${asked.trim()}" here. ${close.length ? `Did you mean ${or([...new Set(close)])}? ` : ""}There are: ${names()}.`);
}

const typeWord = (type: string) =>
  type.toLowerCase().replace(/\s*\(.*\)\s*/, "").replace(/ unsigned$/, "").replace(/ with(out)? time zone$/, "").replace(/^character varying$/, "varchar").replace(/^character$/, "char");

/**
 * The columns by table: with what is known about personal data where data masking has looked, else as the database
 * tells them. `looked` is false for a database data masking never scanned, null without data masking.
 */
export async function columns(
  auth: AuthContext | undefined,
  api: string,
  tables: string[],
  whole: boolean,
): Promise<{ looked: boolean | null; denied?: boolean; tables: Map<string, Column[]> }> {
  const out = new Map<string, Column[]>();
  const ask = (query: Record<string, string>) => dreamFactoryFetch("GET", "system/data_masking/column", { auth, query: { service: api, ...query } });
  const answers = whole || tables.length > 8 ? [await ask({})] : await Promise.all(tables.map((table) => ask({ table })));
  const here = answers.every((one) => one.ok);
  if (here) {
    for (const one of answers.flatMap(listed)) {
      const table = text(one.table);
      out.set(table, [...(out.get(table) ?? []), column(one)]);
    }
  }
  const missing = tables.filter((one) => !out.has(one)).slice(0, 40);
  const schemas = await inTurns(missing, 6, (table) =>
    dreamFactoryFetch("GET", `${encodeURIComponent(api)}/_schema/${encodeURIComponent(table)}`, { auth }),
  );
  schemas.forEach((result, i) => {
    const fields = result.ok ? rows((result.data as Row | null)?.field) : [];
    if (fields.length > 0) out.set(missing[i], fields.map(field));
  });
  return { looked: here ? out.size > 0 && missing.length < tables.length : null, ...(answers.some((one) => one.status === 403) ? { denied: true } : {}), tables: out };
}

function column(one: Row): Column {
  const key = one.key as { kind?: string; ref?: string } | null;
  const at = key?.kind === "foreign" ? text(key.ref).lastIndexOf(".") : -1;
  const why = text(one.why?.text);
  return {
    name: text(one.column),
    type: typeWord(text(one.type)),
    stands: text(one.stands) || null,
    kind: one.verdict === "masked" ? why.replace(/^looks like (an? |the )?/, "") || text(one.class).replace(/_/g, " ") || "personal" : null,
    suspected: one.verdict === "review" || rows(one.suggestions).length > 0,
    settled: one.verdict === "clear" && one.source === "admin",
    primary: key?.kind === "primary",
    ref: at > 0 ? { table: text(key?.ref).slice(0, at), column: text(key?.ref).slice(at + 1) } : null,
    covered: one.gets?.new_keys !== undefined && one.gets.new_keys !== "real",
    tier: text(one.tier) || null,
  };
}

function field(one: Row): Column {
  return {
    name: text(one.name),
    type: typeWord(text(one.db_type) || text(one.type)),
    stands: null,
    kind: null,
    suspected: false,
    primary: one.is_primary_key === true,
    ref: text(one.ref_table) ? { table: text(one.ref_table), column: text(one.ref_field) } : null,
    covered: false,
    tier: null,
  };
}

/** What the database itself says about a table. */
export interface Structure {
  /** Columns a new row cannot do without: not empty, no value of their own. */
  required: string[];
  /** Linked records that can come along in a call, by the name the call uses. `column` is the one of this table, null when the link is on the other side. */
  related: { name: string; table: string; column: string | null; refColumn: string | null }[];
}

export async function structures(auth: AuthContext | undefined, api: string, tables: readonly string[]): Promise<Map<string, Structure>> {
  const out = new Map<string, Structure>();
  const answers = await inTurns(tables, 6, (table) => dreamFactoryFetch("GET", `${encodeURIComponent(api)}/_schema/${encodeURIComponent(table)}`, { auth }));
  answers.forEach((result, i) => {
    const fields = result.ok ? rows((result.data as Row | null)?.field) : [];
    if (fields.length === 0 || fields.some((one) => one.allow_null === undefined)) return;
    out.set(tables[i], {
      required: fields.filter((one) => one.allow_null === false && one.auto_increment !== true && (one.default === null || one.default === undefined)).map((one) => text(one.name)),
      related: rows((result as { data?: Row }).data?.related)
        .filter((one) => ["belongs_to", "has_many", "has_one"].includes(text(one.type)) && text(one.name) && text(one.ref_table))
        .map((one) => ({ name: text(one.name), table: text(one.ref_table), column: text(one.field) || null, refColumn: text(one.ref_field) || null })),
    });
  });
  return out;
}

/** Stored procedures of a database, by name; null where that cannot be told. */
export async function procedures(auth: AuthContext | undefined, api: string): Promise<string[] | null> {
  const result = await dreamFactoryFetch("GET", `${encodeURIComponent(api)}/_proc`, { auth });
  return result.ok && Array.isArray((result.data as Row | null)?.resource) ? listed(result).map((one) => text(one.name)).filter(Boolean) : null;
}

/** Whether every single call is recorded, refused ones too, and for how many days; null where that is not so. */
export async function callsRecorded(auth: AuthContext | undefined): Promise<{ days: number } | null> {
  const result = await dreamFactoryFetch("GET", "system/request_log", { auth, query: { limit: 1 } });
  const meta = result.ok ? ((result.data as Row | null)?.meta as Row | undefined) : undefined;
  return meta?.recorded_since?.calls && meta.recorded_since.refused ? { days: Number(meta.retention_days) || 0 } : null;
}

/** Whether the server has the API Builder. */
export async function hasBuilder(auth: AuthContext | undefined): Promise<boolean> {
  const result = await dreamFactoryFetch("GET", "system/service", { auth, query: { filter: "type = 'api_builder'", fields: "id,type,is_active", limit: 5 } });
  return listed(result).some((one) => one.type === "api_builder" && one.is_active !== false);
}

/** Runs `do` for each, at most `most` at a time. */
export async function inTurns<T, R>(all: readonly T[], most: number, run: (one: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(all.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(most, all.length) }, async () => {
      while (next < all.length) {
        const i = next++;
        out[i] = await run(all[i]);
      }
    }),
  );
  return out;
}

/** The tables of a database, for a server without rule_sheet. */
export async function tableNames(auth: AuthContext | undefined, api: string): Promise<string[]> {
  const result = await dreamFactoryFetch("GET", `${encodeURIComponent(api)}/_schema`, { auth });
  if (!result.ok) throw new Told(`The tables of ${api} could not be read. ${sentence(result)}`);
  return listed(result).map((one) => text(one.name)).filter(Boolean);
}

/** The table that is meant, or a sentence. */
export function pickTable(asked: string, tables: readonly string[], api: string): { table?: string; problem?: string } {
  const bare = asked.replace(/^_table\//, "").replace(/\/\*$/, "");
  const inApi = bare.toLowerCase().startsWith(`${api.toLowerCase()}.`) ? bare.slice(api.length + 1) : bare;
  for (const one of new Set([bare, inApi])) {
    const { found, several } = match(one, tables, (name) => name);
    if (found) return { table: found };
    if (several) return { problem: `"${asked}" could be ${or(several)}. Write it as it is there.` };
  }
  const { close } = match(inApi, tables, (name) => name);
  return {
    problem: `${api} has no table "${asked}". ${close.length ? `Closest: ${and([...close])}. ` : ""}Its tables: ${some(tables, 30)}.`,
  };
}

/** Tables with the most sensitive columns first: those are what a person wants to see refused. */
export function sensitiveFirst(tables: readonly string[], columns: ReadonlyMap<string, readonly Column[]>): string[] {
  const weight = (table: string) => {
    const kinds = (columns.get(table) ?? []).filter((one) => one.stands === "personal").map((one) => (/name/i.test(one.kind ?? "") ? 1 : 2));
    return kinds.length ? Math.max(...kinds) : 0;
  };
  return [...tables].map((table, i) => ({ table, i, w: weight(table) })).sort((a, b) => b.w - a.w || a.i - b.i).map((one) => one.table);
}

export interface AgentServer {
  id: number;
  name: string;
}

/** The MCP servers a role may connect to. */
export async function serversOf(auth: AuthContext | undefined, roleId: number): Promise<AgentServer[]> {
  const [role, services] = await Promise.all([
    dreamFactoryFetch("GET", `system/role/${roleId}`, { auth, query: { related: "role_service_access_by_role_id" } }),
    dreamFactoryFetch("GET", "system/service", { auth, query: { filter: "type = 'mcp'", fields: "id,name,is_active", limit: 200 } }),
  ]);
  const lines = role.ok ? (role.data as { role_service_access_by_role_id?: { service_id?: unknown }[] }).role_service_access_by_role_id : undefined;
  const ids = new Set((Array.isArray(lines) ? lines : []).map((one) => Number(one.service_id)));
  return listed(services)
    .filter((one) => ids.has(Number(one.id)) && one.is_active !== false)
    .map((one) => ({ id: Number(one.id), name: String(one.name) }))
    .slice(0, 3);
}

/** What the MCP servers of a caller do not pass on of its access, each in a sentence. */
export async function heldByServers(auth: AuthContext | undefined, all: AgentServer[], api: string, writes: boolean): Promise<string[]> {
  return (
    await Promise.all(
      all.map(async ({ id, name }) => {
        const result = await dreamFactoryFetch("GET", `system/service/${id}`, { auth });
        const config = result.ok ? (result.data as { config?: { exposed_services?: unknown; allow_writes?: unknown } }).config : undefined;
        if (!config) return [];
        const shown = Array.isArray(config.exposed_services) && config.exposed_services.length > 0 ? config.exposed_services.map(String) : null;
        const over = "Over the REST API the key can do it.";
        if (shown && !shown.includes(api)) {
          return [`Its MCP server ${name} does not show ${api}, so nothing of this reaches an MCP client. ${over} What works: update_service for ${name} with config exposed_services ${JSON.stringify([...shown, api])}, for everybody who uses that server.`];
        }
        if (writes && config.allow_writes !== true) {
          return [`Its MCP server ${name} is read only, so MCP clients cannot create, change or delete. ${over} What works: update_service for ${name} with config allow_writes true, for everybody who uses that server.`];
        }
        return [];
      }),
    )
  ).flat();
}
