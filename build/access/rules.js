"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.rowRules = rowRules;
const facts_1 = require("./facts");
const names_1 = require("./names");
const rows_1 = require("./rows");
const ACCEPTED = 'Accepted: one condition each, such as "status = open", "branch.region = East", "amount > 100", "region in (East, West)" or "closed_on is null".';
const sameFilter = (a, b) => a.name.toLowerCase() === b.name.toLowerCase() && a.operator.toUpperCase() === b.operator.toUpperCase() && String(a.value ?? "") === String(b.value ?? "");
/**
 * Each condition is tried on the database. One that is asked for is added to those a caller has now, so that nobody sees
 * rows by it that were closed before; `drop_old_rule` puts it in their place, and `all_rows` lifts the rule.
 */
async function rowRules(auth, base, want, tables, now) {
    const out = { tables: new Map(), left: new Map(), notes: [], problems: [] };
    const { api, names, columns } = base;
    const links = new Map([...columns].map(([table, all]) => [table, (0, rows_1.linksOf)(all)]));
    const free = new Set();
    for (const one of want.all_rows) {
        const { table, problem } = (0, facts_1.pickTable)(one, names, api.name);
        if (table)
            free.add(table);
        else
            out.problems.push(`all_rows: ${problem}`);
    }
    const wordsNow = (table) => {
        const has = now.get(table);
        return has?.filters.length ? (0, rows_1.filterWords)(has.filters, has.op) : undefined;
    };
    const parts = new Map();
    const lists = [];
    const add = (table, filter, words) => parts.set(table, [...(parts.get(table) ?? []), { filter, words }]);
    for (const raw of want.only_rows) {
        const parsed = (0, names_1.parseRule)(raw, api.name);
        if (!parsed) {
            out.problems.push(`only_rows ${JSON.stringify(raw)} is not understood. ${ACCEPTED}`);
            continue;
        }
        let rule = parsed;
        // where the column is
        let homes = names;
        if (rule.table) {
            const { table, problem } = (0, facts_1.pickTable)(rule.table, names, api.name);
            if (!table) {
                out.problems.push(problem ?? "");
                continue;
            }
            homes = [table];
        }
        const found = homes.flatMap((table) => {
            const hit = (0, names_1.match)(rule.column, columns.get(table) ?? [], (one) => one.name).found;
            return hit ? [{ table, column: hit }] : [];
        });
        if (found.length === 0) {
            const all = [...new Set(homes.flatMap((table) => (columns.get(table) ?? []).map((one) => one.name)))];
            const { close } = (0, names_1.match)(rule.column, all, (one) => one);
            out.problems.push(`only_rows: ${rule.table ? homes[0] : api.name} has no column "${rule.column}". ` +
                (close.length ? `Closest: ${(0, names_1.and)(close)}.` : homes.length === 1 ? `Its columns: ${(0, names_1.some)(all, 30)}.` : `look_at_data lists the columns.`));
            continue;
        }
        const own = rule.table ? [] : found.filter((one) => tables.includes(one.table));
        const target = own[0] ?? found[0];
        if (own.length === 0 && found.length > 1) {
            out.problems.push(`only_rows: ${rule.column} is a column of ${(0, names_1.and)(found.map((one) => one.table))}. Say which, such as "${found[0].table}.${found[0].column.name} = ...".`);
            continue;
        }
        const first = (0, rows_1.filterFor)(rule, target.column);
        if (!first.filter) {
            out.problems.push(`only_rows ${JSON.stringify(raw)}: ${first.problem}`);
            continue;
        }
        let filter = first.filter;
        // tried on the table that has the column
        const fits = await (0, rows_1.count)(auth, api.name, target.table, target.column.name, [filter]);
        if (fits.rows === undefined) {
            out.problems.push(`only_rows ${JSON.stringify(raw)} was tried on ${target.table} and does not work: ${fits.problem}${fits.instead ? ` What works: ${fits.instead}` : ""}`);
            continue;
        }
        if (fits.rows === 0 && ["=", "IN", "CONTAINS", "STARTS WITH"].includes(rule.operator) && filter.value?.includes("'")) {
            const meant = await likelyRule(auth, api.name, target, rule);
            if ("problem" in meant) {
                out.problems.push(meant.problem);
                continue;
            }
            ({ rule, filter } = meant);
            out.notes.push(meant.note);
        }
        const words = (0, rows_1.rowWords)(rule, target.column.name);
        for (const table of tables) {
            if (free.has(table))
                continue;
            const hit = parsed.table ? (table === target.table ? target.column : undefined) : own.find((one) => one.table === table)?.column;
            if (hit) {
                const mine = (0, rows_1.filterFor)(rule, hit);
                if (mine.filter)
                    add(table, mine.filter, words);
                else
                    out.problems.push(`${table}: ${mine.problem}`);
                continue;
            }
            const link = links.get(table)?.find((one) => one.table === target.table);
            const path = (0, rows_1.pathBetween)(table, target.table, links);
            if (link) {
                const { keys, tooMany, problem: failed } = await (0, rows_1.keysOf)(auth, api.name, link, [filter]);
                if (keys?.length) {
                    add(table, keys.length === 1 ? { name: link.column, operator: "=", value: keys[0] } : { name: link.column, operator: "IN", value: `(${keys.join(",")})` }, `${link.column} points to a ${target.table} where ${words}`);
                    lists.push({ table, note: `${table}: the rule lists the ${target.table} rows where ${words} as of today (${keys.length}), because a row rule can only use columns of the table itself. A ${target.table} that is added later is not in it: draft again then.` });
                    continue;
                }
                const why = tooMany ? `more rows of ${target.table} fit than a row rule can list` : (failed ?? `no row of ${target.table} fits`);
                out.left.set(table, leftOut(base, want, table, rule, filter, target.table, target.column.name, path, why));
                continue;
            }
            out.left.set(table, leftOut(base, want, table, rule, filter, target.table, target.column.name, path));
        }
    }
    if (out.problems.length > 0)
        return out;
    const instead = want.drop_old_rule === true;
    if (instead && want.only_rows.length === 0) {
        out.problems.push("drop_old_rule puts only_rows in place of the rule a caller has now, and only_rows is missing. To give all rows of a table: all_rows with its name.");
        return out;
    }
    await Promise.all(tables.filter((table) => !out.left.has(table)).map(async (table) => {
        const has = now.get(table);
        const before = wordsNow(table);
        if (free.has(table)) {
            out.tables.set(table, { filters: [], op: "AND", ...(before ? { dropped: before } : {}) });
            return;
        }
        const asked = parts.get(table) ?? [];
        const old = has && !instead ? has.filters : [];
        const fresh = asked.filter((one) => !old.some((other) => sameFilter(one.filter, other)));
        if (fresh.length === 0) {
            if (before)
                out.tables.set(table, { filters: has.filters, op: has.op, rule: `${before} (the rule it has now)` });
            return;
        }
        if (old.length > 1 && has?.op === "OR") {
            out.problems.push(`${table}: the rule it has now joins its conditions with OR (${before}), and nothing can be added to that here. What works: drop_old_rule true, if only_rows is to be the whole rule, or a change of its role in the interface.`);
            return;
        }
        const filters = [...old, ...fresh.map((one) => one.filter)];
        const rule = [...(old.length ? [`${before} (the rule it has now, which stays)`] : []), ...fresh.map((one) => one.words)].join(" and ");
        const result = { filters, op: "AND", rule, ...(instead && before ? { dropped: before } : {}) };
        // A value that stands for something of the caller cannot be tried by somebody else.
        if (old.some((one) => /\{.+\}/.test(one.value ?? ""))) {
            out.tables.set(table, result);
            return;
        }
        const [fit, whole] = await Promise.all([(0, rows_1.count)(auth, api.name, table, filters[0].name, filters), (0, rows_1.count)(auth, api.name, table, filters[0].name)]);
        if (fit.rows === undefined && old.length > 0 && (await (0, rows_1.count)(auth, api.name, table, fresh[0].filter.name, fresh.map((one) => one.filter))).rows !== undefined) {
            out.tables.set(table, result);
            out.notes.push(`${table}: how many rows that leaves cannot be counted from here, because the rule it has now is about a column whose values are covered for AI clients.`);
            return;
        }
        if (fit.rows === undefined) {
            out.left.set(table, { why: `the rule was tried on it and does not work: ${fit.problem}`.replace(/\.$/, ""), instead: `${fit.instead ? fit.instead.replace(/\.$/, "") + "; " : ""}${table} in all_rows, if this caller may read all of it.` });
            return;
        }
        result.rows = { fit: fit.rows, all: whole.rows ?? fit.rows };
        out.tables.set(table, result);
        if (fit.rows === 0)
            out.notes.push(`${table}: no row fits now${old.length ? ", the rule it has now and the new one together. If the new one is meant in its place: drop_old_rule true" : ""}.`);
        else if (fit.rows === whole.rows)
            out.notes.push(`${table}: the rule fits all ${fit.rows} rows, so it holds nothing back today. Either no row is meant to be held back, or the value is written differently there, or another column says it.`);
    }));
    out.notes.push(...lists.filter((one) => out.tables.get(one.table)?.rule).map((one) => one.note));
    if (want.only_rows.length > 0)
        for (const table of free)
            if (tables.includes(table))
                out.notes.push(`${table}: all rows, without the row rule, as asked for with all_rows.`);
    return out;
}
/**
 * What a rule may mean whose value no row has: people say East where the table has a longer name. Nothing is live yet, so
 * the draft takes the likely reading and says so. Where the value stands in its own opposite as well (active in
 * inactive), the user is asked.
 */
async function likelyRule(auth, api, { table, column }, rule) {
    const [value] = rule.values;
    const whole = rule.operator === "=";
    const none = `No row of ${table} has ${rule.values.length > 1 ? "one of these values" : `${whole ? "exactly " : ""}"${value}"`} in ${column.name}.`;
    const ask = { problem: `${none} Ask the user how it is written there.` };
    if (rule.values.length > 1)
        return ask;
    const rows = async (text, operator) => {
        const one = { ...rule, operator, values: [text] };
        const { filter } = (0, rows_1.filterFor)(one, column);
        return { rule: one, filter, rows: filter ? ((await (0, rows_1.count)(auth, api, table, column.name, [filter])).rows ?? 0) : 0 };
    };
    const lower = value.toLowerCase();
    const spellings = [...new Set([lower, value.toUpperCase(), lower.charAt(0).toUpperCase() + lower.slice(1)])].filter((one) => one !== value);
    const tried = await Promise.all([...spellings.map((one) => rows(one, rule.operator)), ...(whole ? [value, ...spellings].map((one) => rows(one, "CONTAINS")) : [])]);
    const hit = tried.find((one) => one.rows > 0);
    if (!hit?.filter)
        return ask;
    const written = hit.rule.values[0];
    if (hit.rule.operator === rule.operator)
        return { rule: hit.rule, filter: hit.filter, note: `${table}.${column.name} is written "${written}" there, and the rule uses that.` };
    const opposites = await Promise.all(["n", "not ", "no ", "non-", "dis"].map((one) => rows(one + written, "CONTAINS")));
    if (opposites.some((one) => one.rows > 0)) {
        return { problem: `${none} Longer values contain it, but some of them may mean the opposite, as inactive contains active. Ask the user how it is written there.` };
    }
    const { rows: all = 0 } = await (0, rows_1.count)(auth, api, table, column.name);
    return {
        rule: hit.rule,
        filter: hit.filter,
        note: `${none} ${hit.rows} of its ${all} rows have it inside a longer value, so the rule reads "${table}.${column.name} contains ${written}". Say this first; if only one of them is meant, its full value makes the rule narrower.`,
    };
}
/** Why a table cannot have a rule about another table, with the statement for a view that can. */
function leftOut(base, want, table, rule, filter, target, column, path, why) {
    const words = (0, rows_1.rowWords)(rule, `${target}.${column}`);
    const open = `${table} in all_rows, if this caller may read all of it.`;
    if (!path || path.length === 0)
        return { why: `nothing links it to ${target}, so "${words}" cannot be a rule for it`, instead: open };
    const over = path.slice(0, -1).map((one) => one.table);
    const reason = why ?? (over.length ? `it leads to ${target} only through ${(0, names_1.and)(over)}` : `${target} points to it and not the other way round`);
    // Nobody has decided about the columns of a view yet, so what must not get there, or only covered, is not in it.
    const all = base.columns.get(table) ?? [];
    const named = (list) => new Set(list.flatMap((given) => {
        const { table: of, column: name } = (0, names_1.parseColumn)(given, base.api.name);
        if (of && (0, facts_1.pickTable)(of, base.names, base.api.name).table !== table)
            return [];
        return [(0, names_1.match)(name, all, (one) => one.name).found?.name ?? ""];
    }));
    const [held, covered, stored] = [named(want.held_back), named(want.covered), named(want.as_stored)];
    const kept = all.filter(({ name, covered: comesCovered }) => !held.has(name) && !covered.has(name) && (!comesCovered || stored.has(name))).map((one) => one.name);
    const without = all.map((one) => one.name).filter((name) => !kept.includes(name));
    const { name, sql } = (0, rows_1.viewFor)(base.api.type, table, rule, filter, path, without.length > 0 ? kept : null);
    const there = base.names.find((one) => one.toLowerCase() === name);
    return {
        why: `a row rule can only use columns of the table itself, and ${reason}`,
        instead: (there
            ? `the view ${there}, which is there already; draft that in place of ${table}. `
            : `a view that a database administrator makes, to draft in place of ${table}${without.length > 0 ? ` (without ${(0, names_1.some)(without, 8)}, which must not come as stored)` : ""}: ${sql} `) + `Or ${open}`,
    };
}
//# sourceMappingURL=rules.js.map