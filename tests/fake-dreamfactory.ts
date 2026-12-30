/**
 * A small DreamFactory for the tests of the access tools: one database with rows, roles with row rules, covered columns,
 * drafts, a change log and MCP servers for agents. It decides like the real one, so that a test can tell whether an
 * answer of a tool is true. Every value of its tables contains VALUE, and every key and link token KEY or TOKEN: none
 * of these may be in an answer.
 */
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

type Row = Record<string, any>;

export interface Options {
  /** A server from before drafts, or one without a package. */
  without?: ("drafts" | "masking" | "limits" | "keep" | "key_link" | "call_log")[];
  /** Answers this check gives in place of its own. */
  check?: Row;
  /** Columns whose values the scan could not look at, such as "loan.amount": a person has to decide about them. */
  unchecked?: string[];
  /** Columns a person said are not personal, without a reason. */
  settled?: string[];
  /** The columns are there, and nobody looked for personal data. */
  unscanned?: boolean;
  /** Columns that come covered besides those that do anyway, such as "loan.borrower_id". */
  cover?: string[];
  /** The account may not see what data masking knows. */
  denied?: boolean;
  /** What the owner of the database wrote about a column, "loan.state" or a table, "loan". */
  comments?: Record<string, string>;
  /** So many rows are found by a list of codes. */
  marked?: number;
  /** One call gives at most so many rows. */
  most?: number;
  /** Tables the database does not answer for. */
  broken?: string[];
  /** The database is paid by the call. */
  charged?: boolean;
  /** Names of stored procedures. */
  procedures?: string[];
}

export interface Seen {
  method: string;
  path: string;
  query: URLSearchParams;
  body: any;
  headers: IncomingMessage["headers"];
}

const COLUMNS: Record<string, Row[]> = {
  branch: [
    { column: "id", type: "int(11)", key: { kind: "primary" } },
    { column: "region", type: "varchar(40)" },
    { column: "state", type: "varchar(20)" },
  ],
  loan: [
    { column: "id", type: "int(11)", key: { kind: "primary" } },
    { column: "branch_id", type: "int(11)", key: { kind: "foreign", ref: "branch.id" } },
    { column: "borrower_id", type: "int(11)", key: { kind: "foreign", ref: "borrower.id" } },
    { column: "amount", type: "decimal(10,2)" },
    { column: "remark", type: "text", verdict: "review", covered: true, tier: "free_text" },
  ],
  borrower: [
    { column: "id", type: "int(11)", key: { kind: "primary" } },
    { column: "name", type: "varchar(80)", verdict: "masked", why: "looks like a name of a person", covered: true, tier: "identity", required: true },
    { column: "tax_id", type: "varchar(20)", verdict: "masked", why: "looks like a tax number", covered: true, tier: "restricted" },
    { column: "risk", type: "tinyint(4)" },
  ],
  payment: [
    { column: "id", type: "int(11)", key: { kind: "primary" } },
    { column: "loan_id", type: "int(11)", key: { kind: "foreign", ref: "loan.id" } },
    { column: "kind", type: "varchar(20)", required: true },
  ],
};

const link = (type: string, field: string, ref_table: string, ref_field: string) => ({ type, field, ref_table, ref_field, name: type === "belongs_to" ? `${ref_table}_by_${field}` : `${ref_table}_by_${ref_field}` });
const LINKS: Record<string, Row[]> = {
  branch: [link("has_many", "id", "loan", "branch_id")],
  loan: [link("belongs_to", "branch_id", "branch", "id"), link("belongs_to", "borrower_id", "borrower", "id"), link("has_many", "id", "payment", "loan_id")],
  borrower: [link("has_many", "id", "loan", "borrower_id")],
  payment: [link("belongs_to", "loan_id", "loan", "id")],
};

const REGIONS = ["VALUE Northeast", "VALUE Southeast", "VALUE Midwest", "VALUE Southwest"];
const ROWS: Record<string, Row[]> = {
  branch: REGIONS.map((region, i) => ({ id: i + 1, region, state: i === 0 ? "VALUE inactive" : "VALUE active" })),
  loan: Array.from({ length: 8 }, (_, i) => ({ id: i + 1, branch_id: (i % 4) + 1, borrower_id: i + 1, amount: 100 * i, remark: `VALUE remark ${i}` })),
  borrower: Array.from({ length: 8 }, (_, i) => ({ id: i + 1, name: `VALUE name ${i}`, tax_id: `VALUE ${i}`, risk: 1 })),
  payment: Array.from({ length: 8 }, (_, i) => ({ id: i + 1, loan_id: i + 1, kind: "VALUE card" })),
};

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);
const unquote = (value: string) => value.trim().replace(/^'|'$/g, "");
function fits(row: Row, name: string, operator: string, value: string): boolean {
  const is = row[name];
  switch (operator.toUpperCase()) {
    case "=": return String(is) === unquote(value);
    case ">": return Number(is) > Number(value);
    case "IN": return value.replace(/^\(|\)$/g, "").split(",").map(unquote).includes(String(is));
    case "LIKE": return new RegExp(`^${unquote(value).replace(/%/g, ".*")}$`).test(String(is));
    case "IS NULL": return is === null || is === undefined;
    case "IS NOT NULL": return is !== null && is !== undefined;
    default: throw new Error(`the test server does not know ${operator}`);
  }
}
const conditions = (filter: string | null) =>
  (filter ?? "").split(" AND ").filter(Boolean).map((one) => {
    const [, name, operator, value] = /^\((\w+) (=|>|IN|LIKE|IS NULL|IS NOT NULL)\s*(.*)\)$/i.exec(one) ?? [];
    if (!name) throw new Error(`not a filter: ${one}`);
    return { name, operator, value };
  });

export class FakeDreamFactory {
  readonly seen: Seen[] = [];
  readonly roles = new Map<number, Row>();
  readonly apps = new Map<number, Row>();
  readonly limits: Row[] = [];
  readonly services = new Map<number, Row>([[7, { id: 7, name: "lending", label: "Commercial lending", type: "mysql", is_active: true, config: {} }]]);
  readonly kept: Row[] = [];
  readonly log: Row[] = [];
  options: Options = {};
  private next = 100;
  private server: Server = createServer((req, res) => void this.answer(req).then(([status, body, headers = {}]) => {
    res.writeHead(status, { "Content-Type": "application/json", ...headers });
    res.end(body === undefined ? "" : JSON.stringify(body));
  }, (error) => {
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { code: 500, message: String(error) } }));
  }));

  async start(): Promise<string> {
    await new Promise<void>((done) => this.server.listen(0, "127.0.0.1", done));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/api/v2`;
  }

  stop(): void {
    this.server.closeAllConnections();
    this.server.close();
  }

  /** Requests that change something on the server. A draft that is kept for a person changes nothing. */
  writes(): string[] {
    return this.seen.filter((one) => one.method !== "GET" && !/rule_draft\/(check|keep)$/.test(one.path) && !one.headers["x-dreamfactory-api-key"]).map((one) => `${one.method} ${one.path}`);
  }

  addCaller(name: string, access: Row[], description = ""): number {
    const role = this.next++;
    const app = this.next++;
    this.roles.set(role, { id: role, name, access });
    this.apps.set(app, { id: app, name, role_id: role, api_key: `KEY-${app}`, description, is_active: true });
    return app;
  }

  /** What somebody changes in the interface: another entry of the change log, that can be taken back. */
  personChanges(app: number, access: Row[]): void {
    const role = this.apps.get(app)?.role_id;
    const was = { ...this.roles.get(role) };
    this.roles.set(role, { ...was, access });
    this.log.push({
      id: this.log.length + 1, at: "2030-01-01T11:00:00Z", action_id: `by-hand-${this.log.length + 1}`, actor: "Dana Reyes", actor_id: 2, client: null, origin: "interface", note: null, undone: null, undoes: null,
      before: new Map([[role, was]]), entries: [{ type: "role", name: was.name, action: "changed" }], undo: { possible: true, reason: null, removes: [] },
    });
  }

  private line(access: Row[] | undefined, table: string): Row | undefined {
    const all = (access ?? []).filter((one) => one.service === "lending");
    return all.find((one) => one.component === `_table/${table}/*`) ?? all.find((one) => one.component === "*");
  }

  private letters(role: number, table: string): string {
    return this.line(this.roles.get(role)?.access, table)?.can ?? "";
  }

  private rule(role: number, table: string): Row[] {
    return this.line(this.roles.get(role)?.access, table)?.filters ?? [];
  }

  private async answer(req: IncomingMessage): Promise<[number, unknown, Record<string, string>?]> {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const url = new URL(req.url ?? "/", "http://fake");
    const path = decodeURIComponent(url.pathname).replace(/^\/api\/v2\//, "").replace(/^\//, "");
    const seen: Seen = { method: req.method ?? "GET", path, query: url.searchParams, body: raw ? JSON.parse(raw) : undefined, headers: req.headers };
    this.seen.push(seen);
    const without = (part: NonNullable<Options["without"]>[number]) => this.options.without?.includes(part) === true;
    const missing: [number, unknown] = [404, { error: { code: 404, message: `Resource '${path}' not found.` } }];
    const { method, query, body } = seen;

    if (path.startsWith("mcp/")) return this.agentServer(path.slice(4), seen);
    const table = /^lending\/_table\/(\w+)$/.exec(path)?.[1];
    if (table) return this.table(table, seen);
    const schema = /^lending\/_schema(?:\/(\w+))?$/.exec(path);
    if (schema) {
      if (!schema[1]) return [200, { resource: Object.keys(COLUMNS).map((name) => ({ name })) }];
      return [200, { name: schema[1], field: COLUMNS[schema[1]].map((one) => ({ name: one.column, type: one.type, db_type: one.type, is_primary_key: one.key?.kind === "primary", allow_null: one.required !== true && one.key?.kind !== "primary", auto_increment: one.key?.kind === "primary", default: null })), related: LINKS[schema[1]] ?? [] }];
    }
    if (path === "lending/_spec") {
      const said = (place: string) => (this.options.comments?.[place] ? { description: this.options.comments[place] } : {});
      return [200, { service: "lending", tables: Object.fromEntries(Object.entries(COLUMNS).map(([name, all]) => [name, { ...said(name), columns: all.map((one) => ({ name: one.column, type: one.type, ...said(`${name}.${one.column}`) })), sample_data: ROWS[name].slice(0, 3) }])) }];
    }
    if (path === "system/rule_sheet") return without("drafts") ? missing : [200, this.sheet(query)];
    if (path === "system/data_masking/column") {
      if (without("masking")) return missing;
      if (this.options.denied) return [403, { error: { code: 403, message: "Access forbidden." } }];
      if (this.options.unscanned) return [200, { resource: [] }];
      const only = query.get("table");
      return [200, { resource: Object.entries(COLUMNS).filter(([name]) => !only || name === only).flatMap(([name, all]) => all.map((one) => this.column(name, one))) }];
    }
    if (path === "system/rule_draft/check") return without("drafts") ? missing : (this.refusal(body) ?? [200, this.check(body)]);
    if (path === "system/rule_draft/apply") return this.apply(seen);
    if (path === "system/rule_draft/keep") {
      if (without("keep")) return missing;
      this.kept.push(body);
      return [200, { id: this.kept.length > 1 ? `keptdraft${this.kept.length}` : "keptdraft", expires_at: "2030-01-01T00:00:00Z" }];
    }
    if (path === "system/key_link") return without("key_link") ? missing : [201, { token: "TOKEN-1", app_id: body.app_id }];
    if (path === "system/change_log") return without("drafts") ? missing : [200, { resource: [...this.log].reverse() }];
    const undo = /^system\/change_log\/(\d+)\/undo$/.exec(path);
    if (undo) return this.takeBack(Number(undo[1]));
    if (path === "lending/_proc") return [200, { resource: (this.options.procedures ?? []).map((name) => ({ name })) }];
    if (path === "system/request_log") return without("call_log") ? missing : [200, { resource: [], meta: { retention_days: 90, recorded_since: { calls: "2030-01-01", refused: "2030-01-01" } } }];
    if (path === "system/access_usage") return [200, { resource: [], meta: {} }];
    if (path === "system/service_type") return [200, { resource: [{ name: "mysql", group: "Database" }] }];
    if (path === "system/service" && method === "POST") {
      const id = this.next++;
      this.services.set(id, { ...body.resource[0], id });
      return [201, { resource: [{ id }] }];
    }
    if (path === "system/service") return [200, { resource: [...this.services.values()].filter((one) => !query.get("filter") || one.type === (query.get("filter")?.includes("'api_builder'") ? "api_builder" : "mcp")) }];
    const record = /^system\/(service|role|app)\/(\d+)$/.exec(path);
    if (record) {
      const one = ({ service: this.services, role: this.roles, app: this.apps } as Record<string, Map<number, Row>>)[record[1]].get(Number(record[2]));
      if (!one) return missing;
      if (method === "PATCH") {
        if (body.role_service_access_by_role_id) one.servers = body.role_service_access_by_role_id.map((line: Row) => line.service_id);
        else Object.assign(one, body);
      }
      if (record[1] !== "role") return [200, one];
      const mask = (can: string) => (can.includes("r") ? 1 : 0) + (can.includes("c") ? 2 : 0) + (can.includes("u") ? 12 : 0) + (can.includes("d") ? 16 : 0);
      return [200, { id: one.id, name: one.name, role_service_access_by_role_id: [
        ...one.access.map((line: Row) => ({ service_id: 7, component: line.component, verb_mask: mask(line.can), requestor_mask: 3, filters: line.filters ?? [], filter_op: line.filter_op ?? "AND" })),
        ...(one.servers ?? []).map((id: number) => ({ service_id: id, component: "*", verb_mask: 1, requestor_mask: 3, filters: [] })),
      ] }];
    }
    if (path === "system/app") return [200, { resource: [...this.apps.values()].map(({ id }) => ({ id })) }];
    return missing;
  }

  private isCovered(table: string, one: Row): boolean {
    return !this.options.without?.includes("masking") && (one.covered === true || this.options.cover?.includes(`${table}.${one.column}`) === true);
  }

  private column(table: string, one: Row): Row {
    const verdict = one.verdict ?? "clear";
    const place = `${table}.${one.column}`;
    const waits = verdict === "review" || this.options.unchecked?.includes(place) || this.options.settled?.includes(place);
    return {
      source: this.options.settled?.includes(place) ? "admin" : "scan",
      service: "lending", table, column: one.column, type: one.type, verdict, class: null, tier: one.tier ?? null, key: one.key ? { ref: null, ...one.key } : null, suggestions: [],
      why: one.why ? { text: one.why } : null, stands: verdict === "masked" ? "personal" : waits ? "decide" : "nothing_found", gets: { new_keys: this.isCovered(table, one) ? "covered" : "real" },
    };
  }

  private sheet(query: URLSearchParams): Row {
    const all = [...this.roles.keys()];
    const tables = query.get("service") ? Object.keys(COLUMNS).map((table) => ({
      service: "lending", table,
      can: Object.fromEntries(all.filter((role) => this.letters(role, table)).map((role) => [String(role), this.letters(role, table)])),
      filtered: all.filter((role) => this.rule(role, table).length > 0).map(String),
    })) : [];
    return {
      apis: [{ service_id: 7, service: "lending", label: "Commercial lending", type: "mysql", kind: "tables", is_active: true, charged: this.options.charged === true, tables: 4, tables_known: true }],
      tables, other: [],
      roles: [...this.roles.values()].map((one) => ({ id: one.id, name: one.name, rights: digest(one.access), callers: [...this.apps.values()].filter((app) => app.role_id === one.id).map((app) => `key:${app.id}`) })),
      callers: [...this.apps.values()].map((one) => ({ id: `key:${one.id}`, app_id: one.id, name: one.name, role_id: one.role_id, works: one.is_active, through: [] })),
    };
  }

  /** Why check and apply do not take a draft at all. */
  private refusal(body: Row): [number, unknown] | null {
    const changed = body.roles.some((one: Row) => one.id && one.based_on && one.based_on !== digest(this.roles.get(one.id)?.access));
    if (changed) return [409, { error: { code: 409, message: "The role was changed.", context: { code: "changed" } } }];
    const taken = body.keys.find((key: Row) => [...this.apps.values()].some((app) => app.name === key.name));
    return taken ? [409, { error: { code: 409, message: "The name is taken.", context: { code: "name_taken", ref: taken.ref } } }] : null;
  }

  private seenOf(body: Row): string {
    return `seen-${digest(body.roles.map((one: Row) => this.roles.get(one.id)?.access ?? null))}`;
  }

  private check(body: Row): Row {
    const columns: Row[] = [], changes: Row[] = [], hit: Row[] = [], blocks: Row[] = [];
    for (const role of body.roles) {
      const was = role.id ? this.roles.get(role.id)?.access : [];
      for (const table of Object.keys(COLUMNS)) {
        const [old, now] = [this.line(was, table), this.line(role.access, table)];
        const [had, can] = [old?.can ?? "", now?.can ?? ""];
        const loses = [...had].filter((one) => !can.includes(one)).join("");
        const rows = had && can && JSON.stringify(old?.filters ?? []) !== JSON.stringify(now?.filters ?? []) ? (!now?.filters?.length ? "more" : !old?.filters?.length ? "fewer" : "other") : undefined;
        if (had !== can || rows) changes.push({ role: role.ref, service: "lending", table, was: had, is: can, ...(rows ? { rows } : {}) });
        for (const app of this.apps.values()) if (role.id && app.role_id === role.id && (loses || (rows && rows !== "more"))) hit.push({ caller: `key:${app.id}`, service: "lending", table, loses, ...(rows ? { rows } : {}) });
        // Only tables that are new for a role, that are decided about or that are asked for.
        const asked = !had.includes("r") || [...body.data, ...(body.look ?? [])].some((one: Row) => one.role === role.ref && one.table === table);
        const gets = COLUMNS[table].map((one) => body.data.find((data: Row) => data.role === role.ref && data.table === table && data.column === one.column)?.gets ?? (this.isCovered(table, one) ? "covered" : "real"));
        const covered = gets.filter((one) => one !== "real").length;
        if (can.includes("c") && covered > 0 && !had.includes("c")) blocks.push({ role: role.ref, service: "lending", table, code: "create_while_covered", columns: covered });
        if (can.includes("r") && asked) COLUMNS[table].forEach((one, i) => columns.push({ role: role.ref, service: "lending", table, column: one.column, gets: gets[i] }));
      }
    }
    const missing = body.limits.length > 0 && this.options.without?.includes("limits") ? ["limits"] : [];
    const limits = body.limits.map(({ role: ref, per, calls }: Row) => ({ role: ref, per, is: calls, was: this.limits.find((one) => one.per === per && one.role_id === body.roles.find((role: Row) => role.ref === ref)?.id)?.calls ?? null }));
    return { seen: this.seenOf(body), changes, hit, others: [], limits, data: { columns, blocks, more_columns: 0 }, missing, needs: body.data.length ? ["super_admin"] : [], ...this.options.check };
  }

  private apply({ body, headers }: Seen): [number, unknown] {
    if (body.data.length > 0 && headers["x-dreamfactory-trace-id"]) return [403, { error: { code: 403, message: "AI and MCP sessions cannot decide who gets which values." } }];
    const refusal = this.refusal(body);
    if (refusal) return refusal;
    if (body.seen !== this.seenOf(body)) return [409, { error: { code: 409, message: "Something changed.", context: { code: "changed" } } }];
    const made: Record<string, Row> = {};
    const before = new Map<number, Row>();
    for (const role of body.roles) {
      const id = role.id ?? this.next++;
      if (role.id) before.set(id, { ...this.roles.get(id) });
      this.roles.set(id, { ...this.roles.get(id), id, name: role.name ?? this.roles.get(id)?.name, access: role.access });
      made[role.ref] = { role_id: id };
    }
    for (const key of body.keys) {
      const id = this.next++;
      this.apps.set(id, { id, name: key.name, role_id: made[key.role].role_id, api_key: `KEY-${id}`, description: "", is_active: true });
      made[key.ref] = { app_id: id };
    }
    for (const { role, ...limit } of body.limits) {
      const id = made[role].role_id;
      const old = this.limits.find((one) => one.role_id === id && one.per === limit.per);
      if (old) old.calls = limit.calls;
      else this.limits.push({ ...limit, role_id: id });
    }
    const change = `draft-${this.log.length + 1}`;
    this.log.push({
      id: this.log.length + 1, at: "2030-01-01T10:00:00Z", action_id: change, actor: "Administrator", actor_id: 1, client: "Claude", origin: "ai_client", note: body.name, undone: null, undoes: null, before,
      entries: body.roles.filter((one: Row) => one.id).map((one: Row) => ({ type: "role", name: this.roles.get(one.id)?.name, action: "changed" })), undo: { possible: true, reason: null, removes: [
        ...body.roles.filter((one: Row) => !one.id).map((one: Row) => ({ type: "role", name: one.name, id: made[one.ref].role_id })),
        ...body.keys.map((one: Row) => ({ type: "key", name: one.name, id: made[one.ref].app_id })),
      ] },
    });
    return [200, { change_id: change, made }];
  }

  private takeBack(id: number): [number, unknown] {
    const change = this.log[id - 1];
    if (!change) return [404, { error: { code: 404, message: "There is no such change." } }];
    for (const one of change.undo.removes) (one.type === "key" ? this.apps : this.roles).delete(one.id);
    for (const [role, was] of change.before) this.roles.set(role, was);
    change.undone = { by: "Administrator" };
    change.undo = { possible: false, reason: "taken_back", removes: [] };
    this.log.push({ id: this.log.length + 1, at: "2030-01-01T12:00:00Z", action_id: null, actor: "Administrator", actor_id: 1, client: "Claude", origin: "ai_client", note: null, undone: null, undoes: id, entries: [], undo: { possible: false, reason: "not_kept", removes: [] } });
    return [200, { success: true }];
  }

  /** A person who is signed in may read everything; an AI session finds nothing by a covered column. A key gets what its role says. */
  private table(table: string, { method, query, headers }: Seen): [number, unknown, Record<string, string>?] {
    if (!ROWS[table]) return [404, { error: { code: 404, message: `Table '${table}' does not exist in the database.` } }];
    if (this.options.broken?.includes(table)) return [500, { error: { code: 500, message: "The database did not answer." } }];
    if (this.options.marked !== undefined && / IN \('/.test(query.get("filter") ?? "")) return [200, { resource: [], meta: { count: this.options.marked } }];
    const key = headers["x-dreamfactory-api-key"];
    const app = [...this.apps.values()].find((one) => one.api_key === key);
    const role = headers["x-dreamfactory-session-token"] ? null : (app?.role_id ?? 0);
    const letter = { GET: "r", POST: "c", PATCH: "u", DELETE: "d" }[method] ?? "?";
    if (role !== null && !this.letters(role, table).includes(letter)) return [401, { error: { code: 401, message: "Access forbidden." } }];
    if (method !== "GET") return [400, { error: { code: 400, message: "No records given." } }];
    const covered = COLUMNS[table].filter((one) => this.isCovered(table, one)).map((one) => one.column);
    const asked = conditions(query.get("filter"));
    const exact = (name: string) => ["identity", "quasi"].includes(COLUMNS[table].find((one) => one.column === name)?.tier);
    const blind = asked.filter((one) => covered.includes(one.name) && !/^IS /i.test(one.operator) && (role === null || one.operator !== "=" || !exact(one.name))).map((one) => one.name);
    let rows = blind.length ? [] : ROWS[table].filter((row) => asked.every((one) => fits(row, one.name, one.operator, one.value)));
    if (role !== null) rows = rows.filter((row) => this.rule(role, table).every((one) => fits(row, one.name, one.operator, one.value ?? "")));
    const count = rows.length;
    const fields = query.get("fields")?.split(",") ?? COLUMNS[table].map((one) => one.column);
    const out = rows.slice(0, Math.min(Number(query.get("limit") ?? 1000), this.options.most ?? 1000)).map((row) => Object.fromEntries(fields.map((name) => [name, covered.includes(name) ? "VALUE placeholder" : row[name]])));
    const masked = out.length ? fields.filter((name) => covered.includes(name)) : [];
    return [200, { resource: out, ...(query.get("include_count") ? { meta: { count } } : {}) }, {
      ...(masked.length ? { "X-DreamFactory-Masked-Fields": masked.join(",") } : {}),
      ...(blind.length ? { "X-DreamFactory-Masking-Rewrites": blind.map((one) => `filter:${one}`).join(",") } : {}),
    }];
  }

  private agentServer(name: string, { headers, body }: Seen): [number, unknown] {
    const service = [...this.services.values()].find((one) => one.name === name);
    const app = [...this.apps.values()].find((one) => one.api_key === headers["x-dreamfactory-api-key"]);
    if (!service || !app || !this.roles.get(app.role_id)?.servers?.includes(service.id)) return [401, { error: { code: 401, message: "Unauthorized" } }];
    if (body?.method === "tools/list") return [200, { jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "a" }, { name: "b" }] } }];
    return [200, { jsonrpc: "2.0", id: body?.id, result: { protocolVersion: "2025-03-26" } }];
  }
}
