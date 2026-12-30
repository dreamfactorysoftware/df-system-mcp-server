"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.undecided = void 0;
exports.plan = plan;
exports.freeServer = freeServer;
const dreamfactory_1 = require("../dreamfactory");
const facts_1 = require("./facts");
const meanings_1 = require("./meanings");
const names_1 = require("./names");
const rules_1 = require("./rules");
const rows_1 = require("./rows");
const PERIODS = [["calls_per_minute", "minute"], ["calls_per_hour", "hour"], ["calls_per_day", "day"]];
const FROM_ANYWHERE = 3; // by API and by scripts, as the interface writes it
const MOST_DATA = 4800; // the server takes 5000
const MOST_LOOK = 50; // as the server takes it
const EVERYTHING = /^(all|every|everything|\*|any|all tables|every table|whole database)$/i;
const letters = (mask) => (mask & 1 ? "r" : "") + (mask & 2 ? "c" : "") + (mask & 12 ? "u" : "") + (mask & 16 ? "d" : "");
/**
 * Turns what was asked for into a draft. Everything that is not understood is told at once.
 *
 * DreamFactory lets AI clients read decisions about personal data and make none. So a draft that can be made live from
 * here holds none: columns come as the server gives them to every new caller, and its answer to the check says how that
 * is. When the request wants it otherwise, or a person makes the draft live anyway, `decide` adds what is to be decided.
 */
async function plan(auth, wanted, purpose) {
    const folded = await (0, facts_1.sheet)(auth);
    if (!folded) {
        const apis = await (0, facts_1.databases)(auth);
        throw new facts_1.Told(`This DreamFactory server cannot check a draft: its df-system is too old. ${apis.length ? `Its databases: ${(0, names_1.some)(apis.map((one) => one.name), 12)}. ` : ""}` +
            "What works here: create_role and create_app, one after the other, live at once.");
    }
    const problems = [];
    const notes = [];
    const left = [];
    const read = new Map();
    const open = (api, tables) => {
        const known = read.get(api.name);
        if (known)
            return known;
        const promise = (async () => {
            let sheet = await (0, facts_1.sheet)(auth, { service: api.name });
            const lost = (one) => !EVERYTHING.test(one) && !(0, facts_1.pickTable)((0, names_1.parseTable)(one).table, sheet.tables.map((t) => t.table), api.name).table;
            // A table made a minute ago is not in the list yet.
            if (sheet && (sheet.tables.length === 0 || tables.some(lost)))
                sheet = await (0, facts_1.sheet)(auth, { service: api.name, refresh: 1 });
            const names = sheet.tables.map((one) => one.table);
            const [{ looked, denied, tables: columns }, said] = await Promise.all([(0, facts_1.columns)(auth, api.name, names, names.length <= 150), (0, meanings_1.meanings)(auth, api, names.length)]);
            (0, meanings_1.explain)(columns, said);
            return { api, sheet: sheet, names, columns, looked, denied, plain: (table) => (0, meanings_1.plain)(table, said?.get(table)) };
        })();
        read.set(api.name, promise);
        return promise;
    };
    const body = { name: "", roles: [], keys: [], limits: [], data: [] };
    const callers = [];
    const wishes = [];
    const programs = new Map();
    const alsoLook = [];
    const careful = [];
    const serverNames = new Set();
    const roleNames = folded.roles.map((one) => one.name);
    const known = folded.callers.filter((one) => one.appId !== null);
    for (const [i, want] of wanted.entries()) {
        const who = want.name?.trim() || "";
        const at = wanted.length > 1 ? `${who || `caller ${i + 1}`}: ` : "";
        const wrong = (text) => problems.push(at + text);
        if (!who) {
            wrong('name is missing: what the new key or AI agent is called, such as "Partner portal".');
            continue;
        }
        if (want.not_understood?.length)
            notes.push(`${at}${quoted(want.not_understood)} is no field of draft_access and has no effect.`);
        for (const one of want.not_a_number ?? [])
            wrong(`${one} is not understood. It is a whole number, such as 60.`);
        let kind = (0, names_1.parseKind)(want.kind, who);
        if (!kind) {
            wrong(`kind "${want.kind}" is not understood. Accepted: key (an app, a website, a partner) or ai_agent (Claude, Copilot and the like, through MCP).`);
            continue;
        }
        let api;
        try {
            api = (0, facts_1.pickApi)(want.api, folded.apis);
        }
        catch (error) {
            if (!(error instanceof facts_1.Told))
                throw error;
            wrong(error.message);
            continue;
        }
        const base = await open(api, want.tables);
        const there = existing(who, known, folded);
        if (there.problem) {
            wrong(there.problem);
            continue;
        }
        const servers = there.caller ? await (0, facts_1.serversOf)(auth, there.caller.roleId) : [];
        if (servers.length > 0)
            kind = "ai_agent";
        const before = callers.find((one) => (0, names_1.fold)(one.name) === (0, names_1.fold)(there.caller?.name ?? who));
        if (before?.apis.some((one) => one.api === api.name)) {
            wrong(`${who} is in the list twice for ${api.name}. Put its tables into one entry.`);
            continue;
        }
        if (!there.caller && !before) {
            const { close } = (0, names_1.match)(who, known, (one) => one.name);
            const similar = (0, names_1.and)(close.map((one) => `"${one.name}"`));
            if (want.take_away.length > 0) {
                wrong(`take_away is for a key or AI agent that is there, and none is called "${who}". ${close.length ? `Closest: ${similar}.` : known.length ? `There are: ${(0, names_1.some)(known.map((one) => one.name), 12)}.` : "There are none yet."}`);
                continue;
            }
            if (close.length > 0)
                notes.push(`${at}"${who}" is a new key. There is ${close.length > 1 ? "" : "one "}with a similar name already: ${similar}. If that is meant, draft again with that name, and it is changed in place of a new one.`);
        }
        // tables and actions
        const general = (0, names_1.parseActions)(want.actions);
        if (general.unknown.length)
            wrong(`actions ${quoted(general.unknown)} not understood. Accepted: ${names_1.ACTION_WORDS}, or all.`);
        const asked = new Map();
        const given = want.tables.some((one) => EVERYTHING.test(one.trim())) ? base.names : want.tables;
        for (const one of given) {
            const { table: name, actions } = (0, names_1.parseTable)(one);
            const { table, problem } = (0, facts_1.pickTable)(name, base.names, api.name);
            if (!table) {
                wrong(problem ?? "");
                continue;
            }
            const own = (0, names_1.parseActions)(actions);
            if (own.unknown.length)
                wrong(`${table}: actions ${quoted(own.unknown)} not understood. Accepted: ${names_1.ACTION_WORDS}, or all.`);
            asked.set(table, own.can || general.can || null);
        }
        const away = want.take_away.flatMap((one) => {
            const { table, problem } = (0, facts_1.pickTable)(one, base.names, api.name);
            if (!table)
                wrong(problem ?? "");
            else if (asked.has(table))
                wrong(`${table} is in tables and in take_away. Name it in one of them.`);
            return table ? [table] : [];
        });
        if (asked.size === 0 && away.length === 0 && want.tables.length === 0 && !(there.caller && touches(want))) {
            wrong(`tables is missing. ${api.name} has: ${(0, names_1.some)(base.names, 30)}.`);
            continue;
        }
        // what the role has now
        const { lines, elsewhere } = there.caller ? await roleNow(auth, there.caller.roleId, api, folded.apis, servers.map((one) => one.id)) : { lines: [], elsewhere: [] };
        const broad = lines.filter((one) => one.can && isBroad(one.component));
        const whole = broad.reduce((can, one) => union(can, one.can), "");
        const had = new Map(base.sheet.tables.map((one) => [one.table, there.caller ? one.can[String(there.caller.roleId)] ?? "" : ""]));
        if (whole && (away.length > 0 || want.only_rows.length > 0 || want.all_rows.length > 0 || [...asked].some(([table, can]) => can && [...(had.get(table) ?? "")].some((one) => !can.includes(one))))) {
            wrong(`${there.caller?.name} may use ${api.name} as a whole now, so a single table of it cannot be narrowed here. ` +
                "What works: a new caller with only the tables it needs, or changing its role in the interface.");
            continue;
        }
        const { now, mixed } = rulesNow(base.names, lines);
        // row rules
        const tables = new Map();
        for (const [table, can] of asked)
            tables.set(table, { can: can ?? union(had.get(table) ?? "", "r") });
        const lifted = want.all_rows.map((one) => (0, facts_1.pickTable)(one, base.names, api.name).table).filter((one) => one !== undefined);
        for (const table of lifted)
            if (there.caller && had.get(table) && !tables.has(table))
                tables.set(table, { can: had.get(table) });
        if (asked.size === 0 && want.only_rows.length > 0) {
            for (const [table, can] of had)
                if (can.includes("r") && !away.includes(table))
                    tables.set(table, { can });
        }
        for (const table of tables.keys()) {
            if (mixed.has(table))
                wrong(`${table}: ${there.caller?.name} has several lines with different row rules for it, which cannot be changed here. What works: a change of its role in the interface.`);
        }
        const rules = await (0, rules_1.rowRules)(auth, base, want, [...tables.keys()], now);
        rules.problems.forEach(wrong);
        for (const [table, rule] of rules.tables)
            Object.assign(tables.get(table) ?? {}, { rule });
        for (const [table, { why, instead }] of rules.left) {
            tables.delete(table);
            const keeps = had.get(table);
            left.push({ caller: there.caller?.name ?? who, table, plain: base.plain(table), keeps: !!keeps });
            notes.push(at +
                (keeps
                    ? `${table} is NOT LIMITED by this. ${there.caller?.name} keeps what it has there now (${(0, names_1.actionWords)(keeps)}, ${now.has(table) ? "with the row rule it has" : "all rows"}): ${why}. What works: ${table} in take_away, or ${instead}`
                    : `${table} is LEFT OUT: ${why}. What works: ${instead}`));
        }
        notes.push(...rules.notes.map((one) => at + one));
        for (const table of away)
            if (!had.get(table))
                notes.push(`${at}${table}: ${there.caller?.name} has no access to it now either, so there is nothing to take away.`);
        if (there.caller && tables.size > 0) {
            const writes = [...tables.values()].some(({ can }) => /[cud]/.test(can));
            notes.push(...(await (0, facts_1.heldByServers)(auth, servers, api.name, writes)).map((one) => at + one));
        }
        if (there.caller && !there.caller.works && !before)
            notes.push(`${at}${there.caller.name} is switched off now, itself or its role, so every call with its key is refused. The change counts once somebody switches it on in the interface.`);
        // columns
        const readable = new Set([...base.names].filter((table) => (tables.get(table)?.can ?? (away.includes(table) ? "" : had.get(table)) ?? "").includes("r")));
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
            if (there.caller)
                body.for = [...(body.for ?? []), `key:${there.caller.appId}`];
            else
                body.keys.push({ ref: `k${callers.length + 1}`, id: null, name: who.slice(0, 64), role: ref });
        }
        role.access.push(...access);
        if (there.caller && access.length === 0 && lines.length > 0)
            role.remove = [...(role.remove ?? []), api.name];
        for (const [field, per] of PERIODS) {
            const calls = want[field];
            if (calls === undefined)
                continue;
            if (!Number.isInteger(calls) || calls < 1)
                wrong(`${field} is a whole number from 1, not ${calls}.`);
            else
                body.limits.push({ role: ref, calls, per });
        }
        const why = (want.why || "Named in the request").slice(0, 180);
        for (const wish of decided.wishes) {
            wishes.push({ role: ref, service: api.name, from: i, ...wish });
            if (!body.look?.some((one) => one.role === ref && one.service === api.name && one.table === wish.table))
                body.look = [...(body.look ?? []), { role: ref, service: api.name, table: wish.table }];
        }
        // The check tells the columns of tables that are new for a caller. Those of others are asked for.
        for (const table of tables.keys())
            if (there.caller && readable.has(table) && !fresh.includes(table))
                alsoLook.push({ role: ref, service: api.name, table });
        careful.push(() => {
            for (const { table, column, gets, personal } of decided.data) {
                body.data.push({ role: ref, service: api.name, table, column, gets, ...(gets === "real" && personal ? { why } : {}), ...(kind === "ai_agent" ? { ai: true } : {}) });
            }
        });
        const planned = before ?? {
            ref,
            key: there.caller ? null : `k${callers.length + 1}`,
            kind,
            name: there.caller?.name ?? who.slice(0, 64),
            existing: there.caller ? { appId: there.caller.appId, roleId: there.caller.roleId } : null,
            ...(there.caller ? { off: !there.caller.works, elsewhere } : {}),
            apis: [],
            limits: [],
            server: kind === "ai_agent" && !there.caller ? serverName(who, serverNames) : null,
        };
        planned.limits = body.limits.filter((one) => one.role === ref).map(({ calls, per }) => ({ calls, per }));
        const lost = away.filter((table) => had.get(table));
        const rest = [...had].filter(([table, can]) => can && !tables.has(table) && !away.includes(table));
        const ruleOf = (table) => (now.has(table) ? { rule: (0, rows_1.filterWords)(now.get(table).filters, now.get(table).op) } : {});
        const ruled = [...tables].filter(([, { can }]) => can.includes("r")).map(([table, { rule }]) => ({ table, filters: rule?.filters ?? now.get(table)?.filters ?? [], op: rule?.op ?? now.get(table)?.op ?? "AND" }));
        const marked = await delicateRows(auth, base, ruled);
        const forTests = await rowsForTests(auth, base, ruled);
        const long = await longTables(auth, base, ruled);
        if (!programs.has(api.name) && [...tables.values()].some(({ can }) => /[cud]/.test(can)))
            programs.set(api.name, await (0, facts_1.procedures)(auth, api.name));
        planned.apis.push({
            api: api.name,
            label: api.label || (0, meanings_1.plain)(api.name, undefined),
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
            refused: [...away, ...(0, facts_1.sensitiveFirst)(base.names.filter((table) => !tables.has(table) && !away.includes(table) && !had.get(table)), base.columns)],
            away: lost,
            ...(base.denied ? { denied: true } : {}),
            ...(there.caller ? { kept: { tables: rest.map(([table, can]) => ({ table, can, ...ruleOf(table) })), whole } } : {}),
        });
        if (!before)
            callers.push(planned);
        if (rules.left.size > 0 && tables.size === 0 && away.length === 0 && planned.limits.length === 0 && planned.apis.every((one) => one.tables.length === 0)) {
            wrong(`nothing is left to ${there.caller ? "change" : "give"}: ${[...rules.left].map(([table, { why, instead }]) => `${table}: ${why}. What works: ${instead}`).join(" ")}`);
        }
    }
    if (problems.length > 0)
        throw new facts_1.Told([...new Set(problems)].join("\n"));
    body.name = (purpose || `Access for ${(0, names_1.and)(callers.map((one) => one.name))}`).slice(0, 190);
    const decide = () => {
        careful.splice(0).forEach((one) => one());
        if (body.data.length <= MOST_DATA)
            return;
        // What a caller gets anyway need not be said again.
        body.data = body.data.filter((one) => one.why || one.gets !== "covered");
        if (body.data.length > MOST_DATA)
            throw new facts_1.Told("This is too much for one draft. Make it with fewer tables, and the rest in a second one.");
    };
    if (body.look && body.look.length > MOST_LOOK)
        throw new facts_1.Told("This says something about columns of too many tables for one draft. Make it with fewer tables, and the rest in a second one.");
    const place = (one) => `${one.role}:${one.service}.${one.table}`;
    const looks = new Set((body.look ?? []).map(place));
    const more = alsoLook.filter((one) => !looks.has(place(one)));
    const room = MOST_LOOK - looks.size;
    if (more.length > 0)
        body.look = [...(body.look ?? []), ...more.slice(0, room)];
    return { body, callers, notes, programs, partly: left.length > 0, left, wishes, untold: new Set(more.slice(room).map(place)), decide, names: new Map(folded.callers.map((one) => [one.id, one.name])) };
}
const MOST_COUNTS = 8;
/** Tables with a column that marks rows as delicate and no condition about it. Only numbers of rows are asked for. */
async function delicateRows(auth, base, tables) {
    const marks = (0, meanings_1.flags)(base.columns);
    const open = tables.flatMap(({ table, filters, op }) => (marks.get(table) ?? []).filter((one) => !filters.some(({ name }) => name === one.column)).map((flag) => ({ table, filters, op, flag })));
    const counted = await (0, facts_1.inTurns)(open, 4, async ({ table, filters, op, flag }) => {
        const filter = marking(flag);
        if (!filter || open.length > MOST_COUNTS || (op === "OR" && filters.length > 1))
            return { table, flag };
        const [fit, all] = await Promise.all([[...filters, filter], filters].map((one) => (0, rows_1.count)(auth, base.api.name, table, flag.column, one)));
        return { table, flag: fit.rows !== undefined && all.rows !== undefined ? { ...flag, rows: { fit: fit.rows, all: all.rows } } : flag };
    });
    const out = new Map();
    for (const { table, flag } of counted)
        out.set(table, [...(out.get(table) ?? []), flag]);
    return out;
}
/** Tables with rows of test accounts and no condition about them, and tables whose rows belong to such rows. */
async function rowsForTests(auth, base, tables) {
    const marks = (0, meanings_1.testRows)(base.columns);
    const out = new Map();
    for (const { table, filters, op } of marks.size > 0 ? tables : []) {
        const own = marks.get(table);
        const hasRule = (column) => filters.some(({ name }) => name === column);
        if (own) {
            if (hasRule(own.column))
                continue;
            const filter = marking(own);
            if (!filter || out.size >= MOST_COUNTS || (op === "OR" && filters.length > 1))
                out.set(table, own);
            else {
                const [fit, all] = await Promise.all([[...filters, filter], filters].map((one) => (0, rows_1.count)(auth, base.api.name, table, own.column, one)));
                if (fit.rows !== 0)
                    out.set(table, fit.rows !== undefined && all.rows !== undefined ? { ...own, rows: { fit: fit.rows, all: all.rows } } : own);
            }
            continue;
        }
        const link = (base.columns.get(table) ?? []).find((one) => one.ref && marks.has(one.ref.table) && !hasRule(one.name))?.ref;
        if (link)
            out.set(table, { ...marks.get(link.table), of: link.table });
    }
    return out;
}
const ENOUGH = 1_001;
/** Tables with more rows than one call gives. That is measured with one column; its values go nowhere. */
async function longTables(auth, base, tables) {
    const out = new Map();
    if (base.api.charged)
        return out;
    await (0, facts_1.inTurns)(tables.slice(0, MOST_COUNTS), 4, async ({ table, filters, op }) => {
        const columns = base.columns.get(table) ?? [];
        const column = columns.find((one) => one.primary) ?? columns[0];
        if (!column || (op === "OR" && filters.length > 1))
            return;
        const { rows, given } = await (0, rows_1.count)(auth, base.api.name, table, column.name, filters, ENOUGH);
        if (rows !== undefined && given && given < rows && given < ENOUGH)
            out.set(table, { all: rows, most: given });
    });
    return out;
}
/** The condition that finds the rows a column marks; null when that is not certain. */
function marking({ column: name, type, codes }) {
    if (codes.length > 0)
        return { name, operator: "IN", value: `(${codes.map((one) => `'${one}'`).join(",")})` };
    if (/^(date|time)/.test(type))
        return { name, operator: "IS NOT NULL", value: null };
    if (/^bool/.test(type))
        return { name, operator: "=", value: "true" };
    return /^(bit|tiny|small|int|num)/.test(type) ? { name, operator: ">", value: "0" } : null;
}
const touches = (want) => want.drop_old_rule === true ||
    PERIODS.some(([field]) => want[field] !== undefined) ||
    [want.as_stored, want.covered, want.held_back, want.only_rows, want.all_rows, want.take_away].some((one) => one.length > 0);
const quoted = (all) => (0, names_1.or)(all.map((one) => `"${one}"`));
const union = (a, b) => [..."rcud"].filter((one) => a.includes(one) || b.includes(one)).join("");
function free(name, taken) {
    let out = name;
    for (let i = 2; taken.some((one) => one.toLowerCase() === out.toLowerCase()); i++)
        out = `${name} ${i}`;
    taken.push(out);
    return out;
}
function serverName(name, taken) {
    const base = name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "assistant";
    let out = base;
    for (let i = 2; taken.has(out); i++)
        out = `${base}-${i}`;
    taken.add(out);
    return out;
}
/** A key that is there already under this name. */
function existing(name, all, sheet) {
    const exact = all.filter((one) => (0, names_1.fold)(one.name) === (0, names_1.fold)(name) || one.id === name);
    const hits = exact.length ? exact : all.filter((one) => (0, names_1.sameName)(one.name, name));
    if (hits.length > 1)
        return { problem: `Several keys are called like "${name}": ${(0, names_1.and)(hits.map((one) => `${one.name} (${one.id})`))}. Use the id.` };
    const person = sheet.callers.find((one) => one.appId === null && (0, names_1.fold)(one.name) === (0, names_1.fold)(name));
    if (hits.length === 0 && person)
        return { problem: `${person.name} is a person here, and this tool makes and changes keys and AI agents only. Use another name for a new key.` };
    return { caller: hits[0] };
}
/** A line for every table of a database. A line for "" is about the list of them only. */
const isBroad = (component) => /^(\*|_table\/?\*)$/.test(component);
const linesFor = (table) => new Set([`_table/${table}`, `_table/${table}/`, `_table/${table}/*`].map((one) => one.toLowerCase()));
/** The lines a role has for a database now, and the names of the other APIs it can use. */
async function roleNow(auth, role, api, apis, servers) {
    const result = await (0, dreamfactory_1.dreamFactoryFetch)("GET", `system/role/${role}`, { auth, query: { related: "role_service_access_by_role_id" } });
    if (!result.ok)
        throw new facts_1.Told(`Its present access could not be read. ${(0, facts_1.sentence)(result)}`);
    const all = result.data?.role_service_access_by_role_id;
    const rows = Array.isArray(all) ? all : [];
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
            filters: Array.isArray(one.filters) ? one.filters : [],
            ...(one.filter_op ? { filter_op: String(one.filter_op).toUpperCase() } : {}),
            requestor_mask: Number(one.requestor_mask) || 1,
        })),
        elsewhere: [...names, ...(unnamed ? [`${unnamed} other ${unnamed === 1 ? "API" : "APIs"}`] : [])],
    };
}
/** The row rules a role has now by table. `mixed`: tables with several lines whose rules differ. */
function rulesNow(tables, lines) {
    const now = new Map();
    const mixed = new Set();
    const all = lines.filter((one) => one.can);
    for (const table of tables) {
        const own = all.filter((one) => linesFor(table).has(one.component.toLowerCase()));
        const from = own.length > 0 ? own : all.filter((one) => isBroad(one.component));
        const rules = new Map(from.map(({ filters, filter_op: op }) => {
            const rule = { filters: filters ?? [], op: (filters?.length ?? 0) > 1 && op === "OR" ? "OR" : "AND" };
            return [JSON.stringify(rule), rule];
        }));
        if (rules.size > 1)
            mixed.add(table);
        const [rule] = rules.values();
        if (rule?.filters.length)
            now.set(table, rule);
    }
    return { now, mixed };
}
/** The lines the role gets for this database: those it has for other things, and for tables that stay as they are, are not touched. */
function accessLines(api, tables, had, agent, lines, away) {
    const line = (component, can, more = {}) => ({ service: api, component, can, filters: [], requestor_mask: FROM_ANYWHERE, ...more });
    const has = (table) => lines.filter((one) => one.can && linesFor(table).has(one.component.toLowerCase()));
    const { now } = rulesNow([...tables.keys()], lines);
    const isSame = (table, { can, rule }) => can === had.get(table) && JSON.stringify(rule?.filters ?? []) === JSON.stringify(now.get(table)?.filters ?? []);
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
    if (out.some((one) => one.can && isBroad(one.component)))
        return out;
    const there = (component) => out.some((one) => one.component.toLowerCase() === component.toLowerCase());
    if (agent)
        for (const table of tables.keys())
            if (!there(`_schema/${table}/*`) && !there("_schema/*"))
                out.push(line(`_schema/${table}/*`, "r"));
    const usesTables = out.some((one) => one.component.startsWith("_table/") && one.component !== "_table/" && one.can);
    if (!usesTables)
        return out.filter((one) => one.component !== "_table/" && one.component !== "_spec");
    if (!there("_table/"))
        out.push(line("_table/", "r"));
    if (agent && !there("_spec"))
        out.push(line("_spec", "r"));
    return out;
}
/**
 * What the caller gets in which column. Personal data is covered, and what nobody has decided about is held back until
 * somebody does, unless the request says otherwise.
 */
function columnRules(base, want, fresh, readable, asked) {
    const out = { data: [], wishes: [], notes: [], problems: [] };
    const { api, names, columns, looked } = base;
    const said = new Map();
    const lists = [["as_stored", "stored"], ["covered", "covered"], ["held_back", "held"]]; // the last one wins
    for (const [field, gets] of lists) {
        for (const given of want[field]) {
            const { table: tableName, column: name } = (0, names_1.parseColumn)(given, api.name);
            let homes = names;
            if (tableName) {
                const { table, problem } = (0, facts_1.pickTable)(tableName, names, api.name);
                if (!table) {
                    out.problems.push(`${field}: ${problem}`);
                    continue;
                }
                homes = [table];
            }
            const hits = homes.flatMap((table) => {
                const all = columns.get(table) ?? [];
                if (name === "*")
                    return all.map((column) => ({ table, column }));
                const { found } = (0, names_1.match)(name, all, (one) => one.name);
                if (found)
                    return [{ table, column: found }];
                const kind = (0, names_1.fold)(name).length > 4 ? (0, names_1.fold)(name).replace(/s$/, "") : null;
                return all.filter((one) => kind && one.kind && (0, names_1.fold)(one.kind).includes(kind)).map((column) => ({ table, column }));
            });
            if (hits.length === 0) {
                const all = [...new Set((tableName ? homes : [...readable]).flatMap((table) => (columns.get(table) ?? []).map((one) => one.name)))];
                const { close } = (0, names_1.match)(name, all, (one) => one);
                out.problems.push(`${field}: ${tableName ? homes[0] : api.name} has no column "${name}". ${close.length ? `Closest: ${(0, names_1.and)(close)}.` : tableName ? `Its columns: ${(0, names_1.some)(all, 30)}.` : "Write it as table.column."}`);
            }
            const mine = hits.filter((one) => readable.has(one.table));
            if (hits.length > 0 && mine.length === 0 && gets === "stored" && !hits.some((one) => asked.includes(one.table))) {
                out.notes.push(`${given}: ${(0, names_1.and)([...new Set(hits.map((one) => one.table))])} is not among the tables of this caller, so it gets nothing of it.`);
            }
            for (const one of mine)
                said.set(`${one.table}.${one.column.name}`, { ...one, field, gets });
        }
    }
    const wanted = [...said.values()].filter((one) => one.gets !== "stored");
    if (looked === null) {
        if (wanted.length > 0) {
            out.problems.push(`${(0, names_1.and)(wanted.map((one) => `${one.table}.${one.column.name}`))} cannot be covered or held back: ${base.denied ? "your account may not see or decide that" : "this server has no data masking"}. ` +
                "What works: a view of the table without that column, made by a database administrator and drafted in place of the table.");
        }
        return out;
    }
    const unseen = fresh.filter((table) => (columns.get(table) ?? []).every((one) => one.stands === null));
    if (unseen.length > 0) {
        const scan = `call_system_api with method POST, path system/data_masking/scan and body {"service":"${api.name}"}`;
        const lost = wanted.filter((one) => unseen.includes(one.table));
        if (lost.length > 0) {
            out.problems.push(`${(0, names_1.and)(lost.map((one) => `${one.table}.${one.column.name}`))} cannot be covered or held back before the server has looked at ${(0, names_1.and)([...new Set(lost.map((one) => one.table))])}. Start that with ${scan}, then draft again.`);
        }
        else {
            out.notes.push(`Nobody has looked for personal data in ${(0, names_1.and)(unseen)} yet, so nothing of it is covered: every column comes as stored. To look first: ${scan}.`);
        }
    }
    const add = (table, column, gets) => out.data.push({ table, column: column.name, gets, personal: column.stands === "personal" });
    const plain = [];
    for (const { table, column, field, gets } of said.values()) {
        if (column.stands === null)
            continue;
        const personal = column.stands === "personal";
        out.wishes.push({ table, column: column.name, real: gets === "stored", field });
        if (gets === "covered" && !personal && !column.covered)
            plain.push(`${table}.${column.name}`);
        if (gets === "stored")
            add(table, column, "real");
        else if (gets === "covered" && !personal && column.covered)
            add(table, column, "held"); // comes covered already, until somebody decides
        else
            add(table, column, personal ? (gets === "covered" ? "covered" : "format:null") : "format:nothing");
    }
    if (plain.length > 0)
        out.notes.push(`${(0, names_1.and)(plain)}: nobody marked ${plain.length === 1 ? "it" : "them"} as personal data, and only that has a placeholder. So covered means here that nothing of ${plain.length === 1 ? "it" : "them"} comes.`);
    for (const table of fresh) {
        for (const column of columns.get(table) ?? []) {
            if (said.has(`${table}.${column.name}`))
                continue;
            if (column.stands === "personal")
                add(table, column, "covered");
            else if ((0, exports.undecided)(column))
                add(table, column, "held");
        }
    }
    return out;
}
/**
 * Whether a person still has to decide about a column: the scan is not sure of it or could not look at its values. The
 * page of a draft holds back the same ones for a new reader of the table.
 */
const undecided = (column) => column.stands === "decide" && !column.settled;
exports.undecided = undecided;
/** Whether an MCP server of this name is there, for the name of a new one. */
async function freeServer(auth, name) {
    const result = await (0, dreamfactory_1.dreamFactoryFetch)("GET", "system/service", { auth, query: { fields: "name", limit: 1000 } });
    const taken = new Set((0, facts_1.listed)(result).map((one) => String(one.name).toLowerCase()));
    let out = name;
    for (let i = 2; taken.has(out); i++)
        out = `${name}-${i}`;
    return out;
}
//# sourceMappingURL=plan.js.map