"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isSearchable = exports.Told = void 0;
exports.absent = absent;
exports.contextOf = contextOf;
exports.sentence = sentence;
exports.listed = listed;
exports.sheet = sheet;
exports.databases = databases;
exports.pickApi = pickApi;
exports.columns = columns;
exports.structures = structures;
exports.procedures = procedures;
exports.callsRecorded = callsRecorded;
exports.hasBuilder = hasBuilder;
exports.inTurns = inTurns;
exports.tableNames = tableNames;
exports.pickTable = pickTable;
exports.sensitiveFirst = sensitiveFirst;
exports.serversOf = serversOf;
exports.heldByServers = heldByServers;
const dreamfactory_1 = require("../dreamfactory");
const names_1 = require("./names");
/**
 * What the server knows about databases, their columns and who may use them, in the few fields the tools need.
 * Read with the rights of the person who is signed in. Parts a server does not have are left out, never guessed.
 */
/** A sentence for the person instead of a result. */
class Told extends Error {
}
exports.Told = Told;
/** An exact search by the value finds the row though the value comes covered (df-masking, FilterRewriter). */
const SEARCHABLE = new Set(["identity", "quasi"]);
/** `gets` as the check tells it: only a column that comes with a placeholder. Of one that is held back or never given out nothing can be compared. */
const isSearchable = (column, gets) => SEARCHABLE.has(column.tier ?? "") && /^(covered|format:(?!null$|nothing$))/.test(gets);
exports.isSearchable = isSearchable;
const NOT_HERE = new Set([404, 405, 501]);
/** Whether the server does not have what was asked for, as an older one or one without a package. */
function absent(result) {
    return !result.ok && NOT_HERE.has(result.status);
}
function contextOf(result) {
    const error = result.ok ? undefined : result.details?.error;
    return error?.context && typeof error.context === "object" ? error.context : {};
}
/** What went wrong, as one sentence without codes. */
function sentence(result) {
    if (result.ok)
        return "";
    const said = result.error.replace(/\s+/g, " ").trim().slice(0, 300);
    const text = said.length > 0 && !/^HTTP \d/.test(said) ? (/[.!?]$/.test(said) ? said : `${said}.`) : "";
    if (result.status === 0)
        return "DreamFactory did not answer. Try again in a moment.";
    if (result.status === 401)
        return "DreamFactory does not know this sign-in any more. Connect the AI client again and sign in.";
    if (result.status === 403)
        return text || "Your account may not do this.";
    if (result.status >= 500)
        return `DreamFactory could not do this. ${text}`.trim();
    return text || `DreamFactory refused this (${result.status}).`;
}
const rows = (value) => (Array.isArray(value) ? value.filter((one) => one && typeof one === "object") : []);
const text = (value) => (typeof value === "string" ? value : value == null ? "" : String(value));
function listed(result) {
    return result.ok ? rows(result.data?.resource) : [];
}
/** Databases, callers and roles; with `service` the tables of it and who may do what there. */
async function sheet(auth, query = {}) {
    const result = await (0, dreamfactory_1.dreamFactoryFetch)("GET", "system/rule_sheet", { auth, query: { limit: 1000, ...query } });
    if (absent(result))
        return null;
    if (!result.ok)
        throw new Told(sentence(result));
    const data = (result.data ?? {});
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
const plain = (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : {});
const DATABASES = "Database";
/** The databases of a server that has no rule_sheet. */
async function databases(auth) {
    const [services, types] = await Promise.all([
        (0, dreamfactory_1.dreamFactoryFetch)("GET", "system/service", { auth, query: { fields: "id,name,label,type,is_active", limit: 500 } }),
        (0, dreamfactory_1.dreamFactoryFetch)("GET", "system/service_type", { auth, query: { fields: "name,group" } }),
    ]);
    if (!services.ok)
        throw new Told(sentence(services));
    const kinds = new Set(listed(types).filter((one) => one.group === DATABASES).map((one) => text(one.name)));
    return listed(services)
        .filter((one) => kinds.has(text(one.type)))
        .map((one) => ({ id: Number(one.id), name: text(one.name), label: text(one.label), type: text(one.type), active: one.is_active !== false, tables: null }));
}
/** The database that is meant. Without a name it is the only one there is. */
function pickApi(asked, apis) {
    const names = () => (0, names_1.some)(apis.map((one) => one.name), 12);
    if (apis.length === 0)
        throw new Told("No database is connected to this server yet. create_service connects one.");
    if (!asked?.trim()) {
        // The sample database that comes with every server is not meant when there is another one.
        const real = apis.filter((one) => one.name !== "db");
        if (apis.length === 1)
            return apis[0];
        if (real.length === 1)
            return real[0];
        throw new Told(`Which database? There are: ${names()}.`);
    }
    const byName = (0, names_1.match)(asked, apis, (one) => one.name);
    if (byName.found)
        return byName.found;
    const byLabel = (0, names_1.match)(asked, apis, (one) => one.label);
    if (byLabel.found)
        return byLabel.found;
    const reduced = asked.replace(/\b(database|databases|db|api|service|the|our)\b/gi, " ").trim();
    if (reduced && reduced !== asked.trim()) {
        const again = (0, names_1.match)(reduced, apis, (one) => one.name).found ?? (0, names_1.match)(reduced, apis, (one) => one.label).found;
        if (again)
            return again;
    }
    if (/^db$/i.test(asked.trim())) {
        throw new Told(`"db" is the small sample database that comes with every server, and these tools leave it out. ${apis.length > 1 ? "The databases are" : "The database is"}: ${names()}. To use the sample all the same: create_role and create_app.`);
    }
    const close = [...byName.close, ...byLabel.close].map((one) => one.name);
    throw new Told(`There is no database "${asked.trim()}" here. ${close.length ? `Did you mean ${(0, names_1.or)([...new Set(close)])}? ` : ""}There are: ${names()}.`);
}
const typeWord = (type) => type.toLowerCase().replace(/\s*\(.*\)\s*/, "").replace(/ unsigned$/, "").replace(/ with(out)? time zone$/, "").replace(/^character varying$/, "varchar").replace(/^character$/, "char");
/**
 * The columns by table: with what is known about personal data where data masking has looked, else as the database
 * tells them. `looked` is false for a database data masking never scanned, null without data masking.
 */
async function columns(auth, api, tables, whole) {
    const out = new Map();
    const ask = (query) => (0, dreamfactory_1.dreamFactoryFetch)("GET", "system/data_masking/column", { auth, query: { service: api, ...query } });
    const answers = whole || tables.length > 8 ? [await ask({})] : await Promise.all(tables.map((table) => ask({ table })));
    const here = answers.every((one) => one.ok);
    if (here) {
        for (const one of answers.flatMap(listed)) {
            const table = text(one.table);
            out.set(table, [...(out.get(table) ?? []), column(one)]);
        }
    }
    const missing = tables.filter((one) => !out.has(one)).slice(0, 40);
    const schemas = await inTurns(missing, 6, (table) => (0, dreamfactory_1.dreamFactoryFetch)("GET", `${encodeURIComponent(api)}/_schema/${encodeURIComponent(table)}`, { auth }));
    schemas.forEach((result, i) => {
        const fields = result.ok ? rows(result.data?.field) : [];
        if (fields.length > 0)
            out.set(missing[i], fields.map(field));
    });
    return { looked: here ? out.size > 0 && missing.length < tables.length : null, ...(answers.some((one) => one.status === 403) ? { denied: true } : {}), tables: out };
}
function column(one) {
    const key = one.key;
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
function field(one) {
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
async function structures(auth, api, tables) {
    const out = new Map();
    const answers = await inTurns(tables, 6, (table) => (0, dreamfactory_1.dreamFactoryFetch)("GET", `${encodeURIComponent(api)}/_schema/${encodeURIComponent(table)}`, { auth }));
    answers.forEach((result, i) => {
        const fields = result.ok ? rows(result.data?.field) : [];
        if (fields.length === 0 || fields.some((one) => one.allow_null === undefined))
            return;
        out.set(tables[i], {
            required: fields.filter((one) => one.allow_null === false && one.auto_increment !== true && (one.default === null || one.default === undefined)).map((one) => text(one.name)),
            related: rows(result.data?.related)
                .filter((one) => ["belongs_to", "has_many", "has_one"].includes(text(one.type)) && text(one.name) && text(one.ref_table))
                .map((one) => ({ name: text(one.name), table: text(one.ref_table), column: text(one.field) || null, refColumn: text(one.ref_field) || null })),
        });
    });
    return out;
}
/** Stored procedures of a database, by name; null where that cannot be told. */
async function procedures(auth, api) {
    const result = await (0, dreamfactory_1.dreamFactoryFetch)("GET", `${encodeURIComponent(api)}/_proc`, { auth });
    return result.ok && Array.isArray(result.data?.resource) ? listed(result).map((one) => text(one.name)).filter(Boolean) : null;
}
/** Whether every single call is recorded, refused ones too, and for how many days; null where that is not so. */
async function callsRecorded(auth) {
    const result = await (0, dreamfactory_1.dreamFactoryFetch)("GET", "system/request_log", { auth, query: { limit: 1 } });
    const meta = result.ok ? result.data?.meta : undefined;
    return meta?.recorded_since?.calls && meta.recorded_since.refused ? { days: Number(meta.retention_days) || 0 } : null;
}
/** Whether the server has the API Builder. */
async function hasBuilder(auth) {
    const result = await (0, dreamfactory_1.dreamFactoryFetch)("GET", "system/service", { auth, query: { filter: "type = 'api_builder'", fields: "id,type,is_active", limit: 5 } });
    return listed(result).some((one) => one.type === "api_builder" && one.is_active !== false);
}
/** Runs `do` for each, at most `most` at a time. */
async function inTurns(all, most, run) {
    const out = new Array(all.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(most, all.length) }, async () => {
        while (next < all.length) {
            const i = next++;
            out[i] = await run(all[i]);
        }
    }));
    return out;
}
/** The tables of a database, for a server without rule_sheet. */
async function tableNames(auth, api) {
    const result = await (0, dreamfactory_1.dreamFactoryFetch)("GET", `${encodeURIComponent(api)}/_schema`, { auth });
    if (!result.ok)
        throw new Told(`The tables of ${api} could not be read. ${sentence(result)}`);
    return listed(result).map((one) => text(one.name)).filter(Boolean);
}
/** The table that is meant, or a sentence. */
function pickTable(asked, tables, api) {
    const bare = asked.replace(/^_table\//, "").replace(/\/\*$/, "");
    const inApi = bare.toLowerCase().startsWith(`${api.toLowerCase()}.`) ? bare.slice(api.length + 1) : bare;
    for (const one of new Set([bare, inApi])) {
        const { found, several } = (0, names_1.match)(one, tables, (name) => name);
        if (found)
            return { table: found };
        if (several)
            return { problem: `"${asked}" could be ${(0, names_1.or)(several)}. Write it as it is there.` };
    }
    const { close } = (0, names_1.match)(inApi, tables, (name) => name);
    return {
        problem: `${api} has no table "${asked}". ${close.length ? `Closest: ${(0, names_1.and)([...close])}. ` : ""}Its tables: ${(0, names_1.some)(tables, 30)}.`,
    };
}
/** Tables with the most sensitive columns first: those are what a person wants to see refused. */
function sensitiveFirst(tables, columns) {
    const weight = (table) => {
        const kinds = (columns.get(table) ?? []).filter((one) => one.stands === "personal").map((one) => (/name/i.test(one.kind ?? "") ? 1 : 2));
        return kinds.length ? Math.max(...kinds) : 0;
    };
    return [...tables].map((table, i) => ({ table, i, w: weight(table) })).sort((a, b) => b.w - a.w || a.i - b.i).map((one) => one.table);
}
/** The MCP servers a role may connect to. */
async function serversOf(auth, roleId) {
    const [role, services] = await Promise.all([
        (0, dreamfactory_1.dreamFactoryFetch)("GET", `system/role/${roleId}`, { auth, query: { related: "role_service_access_by_role_id" } }),
        (0, dreamfactory_1.dreamFactoryFetch)("GET", "system/service", { auth, query: { filter: "type = 'mcp'", fields: "id,name,is_active", limit: 200 } }),
    ]);
    const lines = role.ok ? role.data.role_service_access_by_role_id : undefined;
    const ids = new Set((Array.isArray(lines) ? lines : []).map((one) => Number(one.service_id)));
    return listed(services)
        .filter((one) => ids.has(Number(one.id)) && one.is_active !== false)
        .map((one) => ({ id: Number(one.id), name: String(one.name) }))
        .slice(0, 3);
}
/** What the MCP servers of a caller do not pass on of its access, each in a sentence. */
async function heldByServers(auth, all, api, writes) {
    return (await Promise.all(all.map(async ({ id, name }) => {
        const result = await (0, dreamfactory_1.dreamFactoryFetch)("GET", `system/service/${id}`, { auth });
        const config = result.ok ? result.data.config : undefined;
        if (!config)
            return [];
        const shown = Array.isArray(config.exposed_services) && config.exposed_services.length > 0 ? config.exposed_services.map(String) : null;
        const over = "Over the REST API the key can do it.";
        if (shown && !shown.includes(api)) {
            return [`Its MCP server ${name} does not show ${api}, so nothing of this reaches an MCP client. ${over} What works: update_service for ${name} with config exposed_services ${JSON.stringify([...shown, api])}, for everybody who uses that server.`];
        }
        if (writes && config.allow_writes !== true) {
            return [`Its MCP server ${name} is read only, so MCP clients cannot create, change or delete. ${over} What works: update_service for ${name} with config allow_writes true, for everybody who uses that server.`];
        }
        return [];
    }))).flat();
}
//# sourceMappingURL=facts.js.map