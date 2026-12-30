"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.Changed = void 0;
exports.check = check;
exports.refused = refused;
exports.draftAccess = draftAccess;
exports.makeDraft = makeDraft;
exports.plainColumns = plainColumns;
const dreamfactory_1 = require("../dreamfactory");
const brief_1 = require("./brief");
const drafts_1 = require("./drafts");
const facts_1 = require("./facts");
const links_1 = require("./links");
const names_1 = require("./names");
const plan_1 = require("./plan");
const parts_1 = require("./parts");
const meanings_1 = require("./meanings");
const page_1 = require("./page");
const warnings_1 = require("./warnings");
/** Something this draft is about was changed while it was made. */
class Changed extends facts_1.Told {
}
exports.Changed = Changed;
const PARTS = { limits: "limits on the number of calls", data: "deciding about personal data" };
/** Checks a draft on the server. Nothing is changed by it. */
async function check(auth, body) {
    const result = await (0, dreamfactory_1.dreamFactoryFetch)("POST", "system/rule_draft/check", { auth, body });
    if (result.ok)
        return result.data;
    if ((0, facts_1.contextOf)(result).code === "changed")
        throw new Changed("Somebody is changing this access at this moment. Call draft_access again; nothing was changed by you.");
    throw new facts_1.Told(await refused(auth, result, body));
}
/** Why check or apply said no, in one sentence. */
async function refused(auth, result, body) {
    if (!result.ok && [404, 405].includes(result.status) && !(0, facts_1.contextOf)(result).code) {
        return "This DreamFactory server has no drafts of access: its df-system is too old. What works here: create_role and create_app, live at once.";
    }
    const context = (0, facts_1.contextOf)(result);
    switch (context.code) {
        case "name_taken": {
            const ref = String(context.ref ?? "");
            const name = body.keys.find((one) => one.ref === ref)?.name ?? body.roles.find((one) => one.ref === ref)?.name;
            const there = name ? (await (0, facts_1.sheet)(auth).catch(() => null))?.callers.find((one) => one.appId !== null && (0, names_1.fold)(one.name) === (0, names_1.fold)(name)) : undefined;
            if (there)
                return `There is a key "${there.name}" by now, made after this draft was begun. To change that key, call draft_access again with its name; for one more key, with another name.`;
            return `The name ${name ? `"${name}"` : "of the new caller"} is taken by a key that has no access to anything or that your account may not see. Use another name.`;
        }
        case "not_set_up":
            return "Drafts are not set up on this server yet: somebody has to run php artisan migrate on it.";
        case "busy":
            return "Somebody else is changing access at this moment. Try again in a few seconds.";
        case "not_allowed":
            return "Your account may look at access but not change it. Nothing was changed.";
        case "admins_only":
        case "full_admins_only":
            return "Only an administrator can do this. Nothing was changed.";
        default:
            return (0, facts_1.sentence)(result);
    }
}
/** Plans what was asked for on the server as it is now, and has it checked. */
async function prepare(auth, wanted, purpose) {
    const planned = await (0, plan_1.plan)(auth, wanted, purpose);
    if (auth?.draftsOnly)
        planned.decide();
    let answer = await check(auth, planned.body);
    // The server covers much by itself. Only what it would do otherwise needs a decision.
    const against = auth?.draftsOnly ? [] : planned.wishes.filter((one) => givenAsStored(answer, one) !== one.real);
    if (against.length > 0) {
        planned.decide();
        answer = await check(auth, planned.body);
    }
    if (answer.missing?.includes("limits") && planned.body.limits.length > 0) {
        planned.body.limits = [];
        planned.callers.forEach((one) => (one.limits = []));
        planned.notes.push("The number of calls cannot be limited on this server: the package df-limits is not installed. The rest is in the draft.");
        answer = await check(auth, planned.body);
    }
    if (answer.missing?.length)
        throw new facts_1.Told(`This server is missing something for this draft: ${(0, names_1.and)(answer.missing.map((one) => PARTS[one] ?? one))}. No draft was made.`);
    return { planned, answer, against, structure: await structureOf(auth, planned) };
}
const MOST_STRUCTURES = 40;
/** Needed for new rows, and for links between tables. */
async function structureOf(auth, { callers }) {
    const wanted = new Map();
    for (const { api, tables } of callers.flatMap(({ apis }) => apis)) {
        const linked = tables.filter((one) => one.can.includes("r")).length > 1;
        for (const one of tables)
            if (one.can.includes("c") || (linked && one.can.includes("r")))
                wanted.set(api, (wanted.get(api) ?? new Set()).add(one.table));
    }
    const out = new Map();
    for (const [api, tables] of wanted)
        for (const [table, one] of await (0, facts_1.structures)(auth, api, [...tables].slice(0, MOST_STRUCTURES)))
            out.set(`${api}.${table}`, one);
    return out;
}
const COLUMNS = "Which columns come as stored, covered or not at all is changed by a person in DreamFactory, never by an AI client. You can prepare such a change with as_stored or held_back; do not offer to make it yourself.";
/** Plans what was asked for, has it checked, keeps the draft and says what it means. */
async function draftAccess(auth, wanted, purpose) {
    return (await makeDraft(auth, wanted, purpose, true)).text;
}
/** The draft and what it means. There is none when it would change nothing. `isShown`: it gets a page in the interface. */
async function makeDraft(auth, wanted, purpose, isShown = false) {
    const { planned, answer, against, structure } = await prepare(auth, wanted, purpose).catch((error) => {
        if (error instanceof Changed)
            return prepare(auth, wanted, purpose); // from what it is after the change
        throw error;
    });
    const given = givenAgain(auth, planned, answer);
    for (const [name, columns] of given)
        planned.notes.push(`The draft before held back ${(0, names_1.and)(columns)} for ${name}, and this one gives ${columns.length === 1 ? "it" : "them"} as stored. Tell the user, or draft again with held_back when ${columns.length === 1 ? "it is" : "they are"} not to reach it.`);
    const [recorded, builder] = await Promise.all([(0, facts_1.callsRecorded)(auth), planned.callers.some((one) => linkedOf(one, answer, structure).length > 0) ? (0, facts_1.hasBuilder)(auth) : false]);
    const said = planned.callers.map((one) => describe(one, answer, planned, structure)).join("\n\n");
    const known = (0, warnings_1.warnings)(auth, planned.callers, structure, planned.programs, { wish: [purpose, ...wanted.map((one) => one.why ?? "")].join(". "), undecided: undecidedIn(planned, answer) });
    const { first, notes: told, page: forPage } = (0, warnings_1.told)(known, planned.notes);
    const partsOfRank = (isFirst) => known.flatMap(({ part, rank }) => (part && rank <= warnings_1.FIRST === isFirst ? [part] : []));
    const parts = partsOfRank(false);
    const list = (title, all) => (all.length ? [`${title}\n${all.map((one) => `- ${one}`).join("\n")}`] : []);
    const notes = list("Tell the user:", told.filter((one) => !first.includes(one)));
    if (changesNothing(planned.body, answer)) {
        const text = [`This changes nothing: ${(0, names_1.and)(planned.callers.map((one) => `"${one.name}"`))} has it like this already. No draft was made, and there is nothing to make live.`, ...list("Tell the user first:", first), said, ...notes].join("\n\n");
        return { text };
    }
    const person = personNeeded(planned.body, against, answer.needs ?? []);
    const base = shortOf(planned, answer);
    const delicate = partsOfRank(true);
    const waiting = known.filter(({ rank, part }) => rank > 10 && rank <= warnings_1.FIRST && !part).length; // said by `waits`
    const shown = Math.min(parts.length, warnings_1.MOST_PARTS - delicate.length) + delicate.length;
    const short = { ...base, first: delicate, warnings: parts.slice(0, warnings_1.MOST_PARTS - delicate.length), more: base.more + known.length - shown - waiting };
    const draft = (0, drafts_1.keepDraft)(auth, { wanted, purpose, body: planned.body, seen: answer.seen, callers: planned.callers, notes: told, forPage, hidden: hiddenIn(answer), searchable: searchableIn(planned, answer), short, against, wishes: planned.wishes, given, person });
    if (isShown) {
        const kept = await (0, page_1.keepForPerson)(auth, draft);
        // Where only a person makes it live, a draft nobody can open is of no use.
        if (auth?.draftsOnly && !draft.page)
            throw new facts_1.Told((0, page_1.notKept)(kept, page_1.PERSON_ONLY));
    }
    const page = draft.page ? (0, page_1.draftPage)(auth, draft.page) : undefined;
    const next = `make_live with draft_id "${draft.id}"`;
    const { text: touched, ask } = effects(planned, answer, !auth?.draftsOnly);
    const open = isToBeAsked(planned, wanted, base.waitsStored || known.some(({ rank, part }) => rank === 11 && part));
    // What is the same for several callers is said once.
    const linked = new Map();
    for (const one of planned.callers) {
        const calls = linkedOf(one, answer, structure);
        if (calls.length > 0)
            linked.set((0, links_1.linkedWords)(calls), [...(linked.get((0, links_1.linkedWords)(calls)) ?? []), `"${one.name}"`]);
    }
    const agents = planned.callers.filter((one) => one.kind === "ai_agent");
    const about = [
        ...[...linked].map(([line, names]) => (names.length === planned.callers.length ? line : `For ${(0, names_1.and)(names)}: ${line}`)),
        builder ? links_1.BUILDER : "",
        agents.length > 0 ? PER_PERSON : "",
        recorded ? `Every call with a key is recorded one by one, refused ones too, with its time, table and result${recorded.days ? `, for ${recorded.days} days` : ""}. No values are recorded.` : "",
    ].filter(Boolean);
    const text = [
        (0, brief_1.toPassOn)((0, brief_1.gist)(short, "Prepared, not live yet.", [
            person ? [`${against.length ? `A person has to decide about ${plainColumns(planned.callers, against)}` : "A person has to make it live"}.`, "A person has to decide about some columns."] : auth?.draftsOnly ? ["A person has to make it live."] : null,
            ask ? ["It takes something from somebody: please confirm."] : null,
        ]), page),
        auth?.draftsOnly ? "Nothing is live yet." : `Draft ${draft.id}. Nothing is live yet; it is kept for ${drafts_1.MINUTES} minutes.`,
        ...list(open && !auth?.draftsOnly && !person ? "Ask the user about this first:" : "Tell the user first:", first),
        ...(person && !auth?.draftsOnly ? [person] : []),
        said,
        ...(about.length ? [about.map((one) => `- ${one}`).join("\n")] : []),
        ...notes,
        ...(/Columns: /.test(said) ? [COLUMNS] : []),
        touched,
        auth?.draftsOnly
            ? `Next: give the user this address together with the points above. ${page_1.PERSON_ONLY} ${(0, page_1.forPerson)(page ?? "")} To change something, send draft_access again with everything.`
            : person
                ? nextWithPerson(draft, next)
                : ask || open
                    ? `Next: ask the user${open ? " about the first points above" : ""}. After a yes: ${next}. To change something, send draft_access again with everything.`
                    : `Next: ${next}, right away when the user asked for it to be set up.${waits(planned)} To change something, send draft_access again with everything.`,
        (0, brief_1.closing)(page),
    ].join("\n\n");
    return { draft, text };
}
/** "name of borrower and amount of loan", for a sentence. */
function plainColumns(callers, all) {
    const tables = new Map(callers.flatMap(({ apis }) => apis.flatMap((api) => api.tables.map((one) => [one.table, one]))));
    const by = new Map();
    for (const { table, column } of all) {
        const at = tables.get(table);
        const name = (0, meanings_1.plain)(column, { label: at?.columns.find((one) => one.name === column)?.label });
        const place = at?.plain ?? (0, meanings_1.plain)(table, undefined);
        by.set(place, (by.get(place) ?? new Set()).add(name));
    }
    return (0, names_1.and)([...by].map(([table, names]) => `${(0, names_1.and)([...names])} of ${table}`));
}
const columnNames = (all) => (0, names_1.and)([...new Set(all.map((one) => `${one.table}.${one.column}`))]);
/** The two ways on from a draft with something a person decides. Which one is taken is said by an argument, never by chance. */
function nextWithPerson(draft, next) {
    const all = `${next} makes nothing live, it gives the address of the draft, where a person looks at it and makes it live.`;
    if (!(0, parts_1.isDivisible)(draft))
        return `Next: ${all}`;
    const [real, held] = [true, false].map((one) => draft.against.filter((wish) => wish.real === one));
    const isThere = (one) => draft.callers.some(({ ref, apis }) => ref === one.role && apis.some(({ tables }) => tables.some(({ table, had }) => table === one.table && had)));
    const tables = (all) => (0, names_1.and)([...new Set(all.map((one) => one.table))]);
    const [old, fresh] = [held.filter(isThere), held.filter((one) => !isThere(one))];
    const later = [
        fresh.length ? `${tables(fresh)} stays closed for it` : "",
        old.length ? `${tables(old)} stays as it is now` : "",
        real.length ? `${columnNames(real)} does not come as stored` : "",
    ].filter(Boolean);
    return (`Next, one of two:\n- ${all} This is what happens without a word about it.\n` +
        `- ${next} and part_now true makes the rest live at once and gives the address for what is to be decided. Until then ${later.join(" and ")}. Only when the user wants to start before that is decided.\n` +
        "Do not leave a wish of the user out of the draft to get it live.");
}
/** Whether something goes out as stored that the user has to be asked about: undecided columns, and delicate rows not agreed to with all_rows. */
const isToBeAsked = ({ callers }, wanted, isUndecidedStored) => {
    const said = new Set(wanted.flatMap((one) => one.all_rows.map(names_1.fold)));
    const delicate = callers.flatMap(({ apis }) => apis.flatMap(({ tables }) => tables.filter((one) => one.can.includes("r") && one.delicate.some((flag) => flag.rows?.fit !== 0))));
    return isUndecidedStored || delicate.some(({ table }) => !said.has((0, names_1.fold)(table)));
};
/** Columns an earlier draft of this session, not live yet, held back for a caller and this one gives out. */
function givenAgain(auth, { callers }, answer) {
    const out = new Map();
    const before = (0, drafts_1.openDrafts)(auth).filter((one) => one.session === (auth?.session ?? ""));
    for (const { ref, name, apis } of callers) {
        const old = before.find((one) => one.callers.some((caller) => (0, names_1.fold)(caller.name) === (0, names_1.fold)(name)));
        if (!old)
            continue;
        const role = old.callers.find((one) => (0, names_1.fold)(one.name) === (0, names_1.fold)(name))?.ref;
        const held = new Set([...old.against.filter((one) => one.role === role && !one.real).map((one) => `${one.table}.${one.column}`), ...(old.given.get(name) ?? [])]);
        const now = apis.flatMap(({ api, tables }) => tables.filter((one) => one.can.includes("r")).flatMap(({ table, columns }) => columns.filter((one) => held.has(`${table}.${one.name}`) && givenAsStored(answer, { role: ref, service: api, table, column: one.name })).map((one) => `${table}.${one.name}`)));
        if (now.length > 0)
            out.set(name, now);
    }
    return out;
}
/** Whether a draft gives the caller a table to read that it could not read before. Only there its page covers and holds back. */
const isNewIn = (one) => one.can.includes("r") && !(one.had ?? "").includes("r");
/** Whether the request itself gives a column as stored. */
const isAsked = ({ wishes }, role, service, table, column) => wishes.some((one) => one.real && one.role === role && one.service === service && one.table === table && one.column === column);
/** Columns to say something about: those a person still has to decide about, those with personal data that come as stored, and those that only look like it. */
function undecidedIn(planned, answer) {
    const gets = new Map((answer.data?.columns ?? []).map((one) => [`${one.role}:${one.service}.${one.table}.${one.column}`, one.gets]));
    return planned.callers.flatMap(({ ref, apis }) => apis.flatMap(({ api, tables }) => tables.filter((one) => one.can.includes("r")).flatMap((one) => one.columns.filter((column) => !isAsked(planned, ref, api, one.table, column.name)).flatMap((column) => {
        const isStored = (gets.get(`${ref}:${api}.${one.table}.${column.name}`) ?? "real") === "real";
        const isPersonal = column.stands === "personal";
        const why = (0, plan_1.undecided)(column) && (isNewIn(one) || !isStored) ? "waits"
            : isPersonal && isNewIn(one) ? "personal"
                : !isPersonal && column.stands !== "not_personal" && !column.settled && ((column.suspected && !column.primary) || (0, warnings_1.looksLikeIdentifier)(column)) ? "looks" : null;
        return why ? [{ place: `${api}.${one.table}`, table: one.table, column, isStored, why }] : [];
    }))));
}
/** What the first part of an answer is made of. */
function shortOf(planned, answer) {
    const { callers, left, notes } = planned;
    const gets = new Map((answer.data?.columns ?? []).map((one) => [`${one.role}:${one.service}.${one.table}.${one.column}`, one.gets]));
    const [hidden, waits] = [[], []];
    let waitsStored = false;
    for (const { ref, apis } of callers) {
        for (const { api, tables } of apis) {
            for (const one of tables.filter(({ can }) => can.includes("r"))) {
                const { table, columns } = one;
                for (const column of columns) {
                    const as = gets.get(`${ref}:${api}.${table}.${column.name}`) ?? "real";
                    if ((0, plan_1.undecided)(column) && (isNewIn(one) || as !== "real") && !isAsked(planned, ref, api, table, column.name)) {
                        waits.push({ table, column: column.name });
                        if (as === "real")
                            waitsStored = true;
                    }
                    else if (as !== "real")
                        hidden.push({ table, column: column.name });
                }
            }
        }
    }
    return {
        callers: callers.map((one) => {
            const by = new Map();
            for (const { can, plain: table, rule } of one.apis.flatMap(({ tables }) => tables)) {
                if (!can)
                    continue;
                const key = `${can}${rule ? " some" : ""}`;
                const entry = by.get(key) ?? { words: (0, names_1.actionWords)(can), tables: [], some: !!rule };
                entry.tables.push(table);
                by.set(key, entry);
            }
            return { name: one.name, fresh: !one.existing, can: [...by.values()], apis: one.apis.map(({ label }) => label), away: one.apis.flatMap(({ away }) => away.map((table) => (0, meanings_1.plain)(table, undefined))), limits: one.limits.map(({ calls, per }) => `${calls} calls per ${per}`) };
        }),
        left: left.map((one) => ({ ...one, table: one.plain })),
        hidden: hidden.length ? plainColumns(callers, hidden) : "",
        waits: waits.length ? plainColumns(callers, waits) : "",
        waitsStored,
        more: Math.max(0, notes.length - left.length),
    };
}
/** Covered columns whose exact value finds a row, for the real calls after make_live. */
function searchableIn({ callers }, answer) {
    const out = new Map();
    const columns = new Map(callers.flatMap(({ ref, apis }) => apis.flatMap(({ api, tables }) => tables.map((one) => [`${ref}:${api}.${one.table}`, one.columns]))));
    for (const { role, service, table, column: name, gets } of answer.data?.columns ?? []) {
        const place = `${role}:${service}.${table}`;
        const column = columns.get(place)?.find((one) => one.name === name);
        if (column && (0, facts_1.isSearchable)(column, gets))
            out.set(place, [...(out.get(place) ?? []), name]);
    }
    return out;
}
/** Calls that bring linked tables of a caller together. */
function linkedOf(caller, answer, structure) {
    const hidden = new Set((answer.data?.columns ?? []).filter((one) => one.role === caller.ref && one.gets !== "real").map((one) => `${one.service}.${one.table}.${one.column}`));
    return caller.apis.flatMap(({ api, tables }) => {
        const read = tables.filter((one) => one.can.includes("r"));
        const own = new Map(read.flatMap(({ table }) => (structure.has(`${api}.${table}`) ? [[table, structure.get(`${api}.${table}`)]] : [])));
        return (0, links_1.linkedCalls)(api, read.map((one) => one.table), own, (table) => read.find((one) => one.table === table)?.columns.map((one) => one.name) ?? [], (table, column) => !hidden.has(`${api}.${table}.${column}`));
    });
}
/** Whether everything is there already. */
const changesNothing = (body, answer) => body.keys.length === 0 && body.data.length === 0 && answer.changes?.length === 0 && (answer.limits ?? []).every((one) => one.was === one.is) && (answer.limits !== undefined || body.limits.length === 0);
/** Open points are for the answer to the user, where nothing can happen before the user has read it. */
function waits({ callers, notes, partly }) {
    if (notes.length === 0)
        return "";
    const fresh = callers.every((one) => !one.existing);
    return ((fresh ? " The points above are no reason to wait: nobody can use the new access before the user opens the link to its key and passes it on, and undo takes all of it back. Make live what works now and tell the user the points with it." : "") +
        (partly ? " What is left out can follow in a second draft for the same caller." : ""));
}
/** What must not come as stored, for the real calls after make_live. */
function hiddenIn(answer) {
    const out = new Map();
    for (const { role, service, table, column, gets } of answer.data?.columns ?? []) {
        if (gets === "real")
            continue;
        const place = `${role}:${service}.${table}`;
        out.set(place, [...(out.get(place) ?? []), column]);
    }
    return out;
}
/** Whether a column would come as it is stored. */
const givenAsStored = (answer, { role, service, table, column }) => (answer.data?.columns?.find((one) => one.role === role && one.service === service && one.table === table && one.column === column)?.gets ?? "real") === "real";
/** Why a person has to make this live. */
function personNeeded(body, against, needs) {
    const names = (real) => against.filter((one) => one.real === real).map((one) => `${one.table}.${one.column}`);
    const [real, held] = [names(true), names(false)];
    if (against.length > 0) {
        const what = [real.length ? `gives out ${(0, names_1.and)(real)} as stored` : "", held.length ? `holds back ${(0, names_1.and)(held)}, which would come as stored otherwise` : ""].filter(Boolean).join(" and ");
        const fields = (0, names_1.and)([...new Set(against.map((one) => one.field))]);
        return `A person has to make this live, because of ${fields}: it ${what}. That is a decision about data, and DreamFactory lets only a person make those, no AI client.`;
    }
    if (body.data.length > 0)
        return "It holds decisions about data, and only a person may make those.";
    return needs.length > 0 ? `This account may not make all of it live (${needs.map((one) => PARTS[one] ?? one.replace(/_/g, " ")).join(", ")}).` : undefined;
}
/** What a caller will get, from what the server says it will get, and what one that is there keeps. */
function describe(caller, answer, { untold, wishes }, structure) {
    const checked = new Map((answer.data?.columns ?? []).filter((one) => one.role === caller.ref).map((one) => [`${one.service}.${one.table}.${one.column}`, one.gets]));
    const what = caller.kind === "ai_agent" ? "AI agent" : "key";
    const lines = [`${caller.existing ? `Change of the ${what}` : `New ${what}`} "${caller.name}"${caller.off ? ", which is switched off now" : ""}`];
    for (const { api, tables, refused: others, away, kept, denied } of caller.apis) {
        const as = (table, column) => checked.get(`${api}.${table}.${column.name}`) ?? "real";
        const cut = (answer.data?.more_columns ?? 0) > 0;
        /** Why it is not known how the columns of a table come. */
        const unknown = (table) => {
            if (denied)
                return "your account may not see which of them come covered";
            const told = [...checked.keys()].some((one) => one.startsWith(`${api}.${table}.`));
            return untold.has(`${caller.ref}:${api}.${table}`) || (cut && !told) ? "which of them come covered was not looked up, these are too many tables for one draft" : "";
        };
        for (const one of tables) {
            lines.push(`- ${api}.${one.table}: ${tableWords(one)}${one.can.includes("r") && one.columns.length ? `. Columns: ${unknown(one.table) || columnsOf(one, (column) => as(one.table, column), (column) => !isNewIn(one) || isAsked({ wishes }, caller.ref, api, one.table, column.name))}` : ""}`);
        }
        lines.push(...searches(tables, as));
        for (const { table, can, columns } of tables) {
            const covered = columns.filter((one) => as(table, one) !== "real").map((one) => one.name);
            const required = structure.get(`${api}.${table}`)?.required;
            if (can.includes("c") && required?.length)
                lines.push(`- a new row in ${table} needs a value for ${(0, names_1.and)(required)}; every other column may be left out${leftOut(columns, required)}`);
            const isBlocked = (answer.data?.blocks ?? []).some((one) => one.role === caller.ref && one.table === table && (one.service ?? api) === api);
            if (can.includes("c") && can.includes("r") && (covered.length > 0 || isBlocked)) {
                const must = covered.filter((one) => !required || required.includes(one));
                const may = covered.filter((one) => !must.includes(one));
                const real = [must.length ? `send a real value for ${(0, names_1.and)(must)}` : "", may.length ? `send a real value for ${(0, names_1.and)(may)} or leave ${may.length === 1 ? "it" : "them"} out` : ""].filter(Boolean).join("; ");
                lines.push(`- a placeholder it read is refused in a new row of ${table}: ${real || "send real values"}` +
                    (can.includes("u") ? ". In a change of a row a placeholder that is sent back counts as unchanged" : ""));
            }
        }
        lines.push(...unmatched(tables, as));
        for (const table of away)
            lines.push(`- loses all access to ${api}.${table}`);
        if (kept?.whole)
            lines.push(`- keeps: ${api} as a whole, ${(0, names_1.actionWords)(kept.whole)} in every table, also in those that are made later`);
        else if (kept?.tables.length)
            lines.push(`- keeps as it is: ${(0, names_1.some)(kept.tables.map((one) => `${one.table} (${(0, names_1.actionWords)(one.can)}${one.rule ? `, only rows where ${one.rule}` : ""})`), 12)}`);
        const all = [...tables, ...(kept?.tables ?? []), { can: kept?.whole ?? "" }].map(({ can }) => can).join("");
        if (all !== "" && ["r", "c", "u", "d"].some((one) => !all.includes(one)))
            lines.push(`- cannot ${(0, names_1.notAllowed)(all)} anything in ${api}`);
        if (others.length > 0)
            lines.push(`- no access to the other tables of ${api}: ${(0, names_1.some)(others, 12)}`);
    }
    const elsewhere = (caller.elsewhere ?? []).filter((one) => !caller.apis.some(({ api }) => api === one));
    if (elsewhere.length > 0)
        lines.push(`- keeps what it has outside of ${(0, names_1.and)(caller.apis.map(({ api }) => api))}: ${(0, names_1.some)(elsewhere, 8)}`);
    for (const { calls, per } of caller.limits) {
        const was = answer.limits?.find((one) => one.role === caller.ref && one.per === per)?.was;
        lines.push(`- at most ${calls} calls per ${per}${caller.existing && was && was !== calls ? ` (${was} so far)` : ""}`);
    }
    if (caller.server)
        lines.push("- gets an MCP server of its own, for any AI client that has its key and reaches this server");
    return lines.join("\n");
}
const leftOut = (columns, required) => {
    const all = columns.filter((one) => !one.primary && !required.includes(one.name)).map((one) => one.name);
    return all.length ? `, also ${(0, names_1.some)(all, 8)}` : "";
};
/** One shared key, or each person. */
const PER_PERSON = "The key of an AI agent stands for the agent, not for the person who asks: everybody who uses it gets the same. For rights per person, each one signs in to the MCP server with a DreamFactory account instead of the key and gets the role of that account; a person sets that up in the interface, not these tools.";
/** What a search by a covered column finds. */
function searches(tables, as) {
    const read = tables.filter((one) => one.can.includes("r")).flatMap(({ table, columns }) => columns.map((column) => ({ name: `${table}.${column.name}`, column, gets: as(table, column) })));
    const covered = read.filter(({ gets }) => gets !== "real");
    const found = covered.filter(({ column, gets }) => (0, facts_1.isSearchable)(column, gets)).map(({ name }) => name);
    const never = covered.filter(({ column, gets }) => !(0, facts_1.isSearchable)(column, gets) && (gets === "held" || column.tier !== null)).map(({ name }) => name);
    return [
        ...(found.length ? [`- a search by the exact value finds the row though the answer has a placeholder: ${(0, names_1.some)(found, 12)}, with filter=(column = 'value as it is stored'). A part of the value or a range finds nothing`] : []),
        ...(never.length ? [`- no search by ${(0, names_1.some)(never, 12)} finds anything`] : []),
    ];
}
/** "read and create (only read so far), only rows where ..." */
function tableWords({ can, had, rule, rows, dropped }) {
    const so = had === undefined || had === can ? "" : had === "" ? " (new for it)" : ` (${(0, names_1.actionWords)(had)} so far)`;
    const which = rule ? `, only rows where ${rule}${rows ? ` (${rows.fit} of ${rows.all} rows now)` : ""}` : dropped ? ", all rows" : "";
    return `${(0, names_1.actionWords)(can) || "nothing"}${so}${which}${dropped ? `. The rule it has now, only rows where ${dropped}, is gone then` : ""}`;
}
function columnsOf({ columns }, as, isWanted) {
    const of = (...gets) => columns.filter((one) => gets.includes(as(one))).map((one) => one.name);
    const waits = columns.filter((one) => as(one) === "held" || (as(one) === "covered" && (0, plan_1.undecided)(one))).map((one) => one.name);
    const covered = columns.filter((one) => /^(covered|format:(?!null$|nothing$))/.test(as(one)) && !waits.includes(one.name)).map((one) => one.name);
    const open = columns.filter((one) => as(one) === "real" && (0, plan_1.undecided)(one) && !isWanted(one)).map((one) => one.name);
    const nothing = of("format:null", "format:nothing");
    return [
        of("real").length === columns.length && open.length === 0 ? "all columns as stored" : `as stored ${(0, names_1.some)(of("real").filter((one) => !open.includes(one)), 40) || "nothing"}`,
        covered.length ? `covered by a placeholder ${covered.join(", ")}` : "",
        nothing.length ? `never given out ${nothing.join(", ")}` : "",
        waits.length ? `held back until somebody decides ${waits.join(", ")}` : "",
        open.length ? `not decided yet ${(0, names_1.some)(open, 20)}: as stored when made live from here, held back until somebody decides when a person makes it live in the interface` : "",
    ].filter(Boolean).join("; ");
}
/** Links between two tables of a caller where only one end comes as stored. */
function unmatched(tables, as) {
    const read = tables.filter((one) => one.can.includes("r"));
    const out = read.flatMap(({ table, columns }) => columns.flatMap((column) => {
        const other = read.find((one) => one.table === column.ref?.table);
        const key = other?.columns.find((one) => one.name === column.ref?.column);
        if (!other || !key)
            return [];
        const [here, there] = [as(table, column) === "real", as(other.table, key) === "real"];
        if (here === there)
            return [];
        const [covered, stored] = here ? [`${other.table}.${key.name}`, `${table}.${column.name}`] : [`${table}.${column.name}`, `${other.table}.${key.name}`];
        return [`- ${covered} is covered and ${stored} is not, so the two do not match for it: it cannot put rows of ${table} and ${other.table} together`];
    }));
    return out.slice(0, 4);
}
/** Whom it takes something from, and whether the user has to be asked first: not about what was asked for in so many words. */
function effects({ names, body, callers }, { hit = [], others }, isLiveFromHere) {
    const first = isLiveFromHere ? "Ask the user before make_live" : "Tell the user before a person makes it live";
    const name = (id) => names.get(id) ?? id;
    // The server compares two rules as they are written. One that keeps the old conditions can only leave out more rows.
    const narrowed = new Set(callers.flatMap(({ apis }) => apis.flatMap(({ api, tables }) => tables.filter((one) => one.rule && !one.dropped).map((one) => `${api}.${one.table}`))));
    const isAsked = (one) => body.for?.includes(one.caller) &&
        callers.some(({ existing, apis }) => `key:${existing?.appId}` === one.caller &&
            apis.some(({ api, away, tables }) => api === one.service && ((one.table !== null && away.includes(one.table)) || (one.rows === "fewer" && !one.loses && !tables.some(({ table, rows }) => table === one.table && rows?.fit === 0)))));
    const seen = hit.map((one) => (one.rows === "other" && narrowed.has(`${one.service}.${one.table}`) ? { ...one, rows: "fewer" } : one));
    const lines = seen.filter((one) => !isAsked(one)).map((one) => {
        const where = `${one.service}${one.table ? `.${one.table}` : ""}`;
        const rows = one.rows === "other" ? `sees other rows of ${where} than now` : one.rows ? `sees fewer rows of ${where}` : "";
        return `- ${name(one.caller)} ${[one.loses ? `loses ${(0, names_1.actionWords)(one.loses) || one.loses} in ${where}` : "", rows].filter(Boolean).join(" and ") || `gets something different in ${where}`}`;
    });
    const more = [...new Set((others ?? []).map((one) => one.name ?? name(String(one.caller ?? ""))).filter(Boolean))];
    if (lines.length === 0 && more.length === 0)
        return { text: others === null ? "Whether others with the same rights get something different by it cannot be told with your account." : "Nobody else is affected.", ask: false };
    return {
        ask: true,
        text: [
            ...(lines.length ? [`This takes something away. ${first}:\n${lines.slice(0, 12).join("\n")}${lines.length > 12 ? `\n- and ${lines.length - 12} more` : ""}`] : []),
            ...(more.length ? [`Others get something different by it, because they have the same role: ${(0, names_1.some)(more, 8)}. ${first}.`] : []),
        ].join("\n\n"),
    };
}
//# sourceMappingURL=draft.js.map