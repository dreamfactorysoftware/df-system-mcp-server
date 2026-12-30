"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isDivisible = void 0;
exports.partsOf = partsOf;
const names_1 = require("./names");
const named = (one) => `${one.table}.${one.column}`;
function partsOf(draft) {
    const now = [];
    const rest = [];
    draft.wanted.forEach((want, i) => {
        const mine = draft.against.filter((one) => one.from === i);
        if (mine.length === 0)
            return void now.push(want);
        const caller = draft.callers.find((one) => one.ref === mine[0].role);
        const planned = caller.apis.find((one) => one.api === mine[0].service)?.tables ?? [];
        const closed = new Set(mine.filter((one) => !one.real).map((one) => one.table));
        const settled = draft.wishes.filter((one) => one.from === i && !mine.includes(one) && !closed.has(one.table));
        const of = (field, all) => [...new Set(all.filter((one) => one.field === field).map(named))];
        const isClosed = (given) => [...closed].some((table) => (0, names_1.fold)(table) === (0, names_1.fold)(given) || (0, names_1.fold)(table) === (0, names_1.fold)(given.replace(/^.*\./, "")));
        const given = (isLater) => planned.filter((one) => one.can && closed.has(one.table) === isLater).map((one) => `${one.table}: ${[...one.can].map((letter) => ACTIONS[letter]).join(", ")}`);
        const [tables, later] = [given(false), given(true)];
        if (tables.length === 0 && want.take_away.length === 0)
            return void rest.push(want);
        now.push({
            ...want,
            tables,
            as_stored: of("as_stored", settled),
            covered: of("covered", settled),
            held_back: of("held_back", settled),
            all_rows: want.all_rows.filter((one) => !isClosed((0, names_1.parseTable)(one).table)),
        });
        rest.push({
            name: want.name,
            kind: want.kind,
            api: want.api,
            why: want.why,
            actions: [],
            tables: later,
            only_rows: later.length ? want.only_rows : [],
            drop_old_rule: want.drop_old_rule,
            all_rows: want.all_rows.filter((one) => isClosed((0, names_1.parseTable)(one).table)),
            as_stored: of("as_stored", mine),
            covered: of("covered", draft.wishes.filter((one) => one.from === i && (mine.includes(one) || closed.has(one.table)))),
            held_back: of("held_back", draft.wishes.filter((one) => one.from === i && (mine.includes(one) || closed.has(one.table)))),
            take_away: [],
        });
    });
    return { now, rest };
}
const ACTIONS = { r: "read", c: "create", u: "change", d: "delete" };
/** Whether something of it can be live before a person decides. */
const isDivisible = (draft) => draft.against.length > 0 && partsOf(draft).now.length > 0;
exports.isDivisible = isDivisible;
//# sourceMappingURL=parts.js.map