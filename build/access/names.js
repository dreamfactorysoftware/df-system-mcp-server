"use strict";
/**
 * Names as people and models write them: any case, singular or plural, with or
 * without separators, "read" or GET. Whatever is not understood is handed back,
 * so that an answer can say what it was and what would be accepted.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.or = exports.and = exports.ACTION_WORDS = exports.LETTERS = void 0;
exports.words = words;
exports.fold = fold;
exports.sameName = sameName;
exports.match = match;
exports.parseActions = parseActions;
exports.actionWords = actionWords;
exports.notAllowed = notAllowed;
exports.some = some;
exports.parseTable = parseTable;
exports.parseColumn = parseColumn;
exports.parseRule = parseRule;
exports.ruleWords = ruleWords;
exports.parseKind = parseKind;
/** Words of a name: "LoanPayments", "loan_payments" and "Loan payments" are the same two. */
function words(name) {
    return name
        .normalize("NFKC")
        .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter(Boolean);
}
/** One word and the forms a singular or plural of it can have. */
function forms(word) {
    const out = [word];
    if (word.length > 3 && word.endsWith("ies"))
        out.push(`${word.slice(0, -3)}y`);
    if (word.length > 3 && /(s|x|z|ch|sh)es$/.test(word))
        out.push(word.slice(0, -2));
    if (word.length > 2 && word.endsWith("s") && !word.endsWith("ss"))
        out.push(word.slice(0, -1));
    return out;
}
function fold(name) {
    return words(name).join("");
}
/** Whether two names are the same but for case, separators and singular or plural. */
function sameName(a, b) {
    const [x, y] = [words(a), words(b)];
    if (x.length === 0 || y.length === 0)
        return false;
    const all = (parts) => {
        const head = parts.slice(0, -1).join("");
        return forms(parts[parts.length - 1]).map((last) => head + last);
    };
    const right = new Set(all(y));
    return all(x).some((one) => right.has(one));
}
function distance(a, b) {
    let row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
        const next = [i];
        for (let j = 1; j <= b.length; j++) {
            next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        }
        row = next;
    }
    return row[b.length];
}
/** The one of `all` that is meant by `asked`: as written, then in any case, then in any form. */
function match(asked, all, nameOf) {
    const wanted = asked.trim();
    const tests = [
        (name) => name === wanted,
        (name) => name.toLowerCase() === wanted.toLowerCase(),
        (name) => fold(name) !== "" && fold(name) === fold(wanted),
        (name) => sameName(name, wanted),
    ];
    for (const test of tests) {
        const hits = all.filter((one) => test(nameOf(one)));
        if (hits.length === 1)
            return { found: hits[0], close: [] };
        if (hits.length > 1)
            return { several: hits, close: hits };
    }
    const folded = fold(wanted);
    const close = all
        .map((one) => {
        const name = fold(nameOf(one));
        const far = distance(folded, name);
        const inside = folded.length > 2 && name.length > 2 && (name.includes(folded) || folded.includes(name));
        return { one, far: inside ? Math.min(far, 1) : far, near: inside || far <= Math.max(1, Math.floor(name.length / 3)) };
    })
        .filter(({ near }) => near)
        .sort((a, b) => a.far - b.far)
        .slice(0, 3)
        .map(({ one }) => one);
    return { close };
}
/** Letters of the draft: r read, c create, u change, d delete. */
exports.LETTERS = "rcud";
const ACTIONS = {
    read: "r", get: "r", view: "r", see: "r", list: "r", select: "r", query: "r", search: "r", lookup: "r", readonly: "r",
    create: "c", insert: "c", add: "c", post: "c", new: "c", append: "c",
    update: "u", change: "u", edit: "u", modify: "u", patch: "u", put: "u",
    delete: "d", remove: "d",
    write: "cu", readwrite: "rcu",
    all: "rcud", everything: "rcud", full: "rcud", crud: "rcud", any: "rcud",
};
const FILLERS = new Set(["only", "and", "access", "records", "rows", "or"]);
exports.ACTION_WORDS = "read, create, change, delete";
const sorted = (letters) => [...exports.LETTERS].filter((one) => letters.includes(one)).join("");
/** `can` in the letters of the draft, and the words that mean nothing here. */
function parseActions(given) {
    let can = "";
    const unknown = [];
    for (const one of given) {
        const whole = ACTIONS[fold(one)];
        if (whole) {
            can += whole;
            continue;
        }
        const parts = words(one).filter((word) => !FILLERS.has(word));
        const known = parts.map((word) => ACTIONS[word] ?? forms(word).map((form) => ACTIONS[form]).find(Boolean));
        if (parts.length === 0 || known.some((letters) => !letters))
            unknown.push(one);
        else
            can += known.join("");
    }
    return { can: sorted(can), unknown };
}
const VERBS = { r: "read", c: "create", u: "change", d: "delete" };
/** "read and change" */
function actionWords(can) {
    return (0, exports.and)([...sorted(can)].map((one) => VERBS[one]));
}
/** The actions `can` does not have. */
function notAllowed(can) {
    return (0, exports.or)([...exports.LETTERS].filter((one) => !can.includes(one)).map((one) => VERBS[one]));
}
function joined(all, word) {
    return all.length < 2 ? (all[0] ?? "") : `${all.slice(0, -1).join(", ")} ${word} ${all[all.length - 1]}`;
}
const and = (all) => joined(all, "and");
exports.and = and;
const or = (all) => joined(all, "or");
exports.or = or;
/** The first `most` of a list and how many more there are. */
function some(all, most) {
    return all.length <= most ? all.join(", ") : `${all.slice(0, most).join(", ")} and ${all.length - most} more`;
}
/** "notes: read, create" is the table notes with actions of its own. */
function parseTable(given) {
    const at = given.search(/\s*[:=]\s*/);
    if (at > 0) {
        const rest = given.slice(at).replace(/^\s*[:=]\s*/, "");
        const actions = rest.split(/[,;/+]|\band\b/i).map((one) => one.trim()).filter(Boolean);
        if (actions.length > 0)
            return { table: given.slice(0, at).trim(), actions };
    }
    return { table: given.trim(), actions: [] };
}
/** "borrower.tax_id", or the column alone. A leading name of the database is dropped. */
function parseColumn(given, api) {
    const parts = given
        .split(".")
        .map((one) => one.trim().replace(/^["'`[]|["'`\]]$/g, ""))
        .filter(Boolean);
    if (parts.length > 2 && api && sameName(parts[0], api))
        parts.shift();
    if (parts.length < 2)
        return { column: parts[0] ?? "" };
    return { table: parts.slice(0, -1).join("."), column: parts[parts.length - 1] };
}
const OPERATORS = [
    [/^(.+?)\s+is\s+not\s+null$/i, "IS NOT NULL"],
    [/^(.+?)\s+is\s+null$/i, "IS NULL"],
    [/^(.+?)\s+not\s+in\s*(.+)$/i, "NOT IN"],
    [/^(.+?)\s+in\s*(\(.+\)|\[.+\]|.+)$/i, "IN"],
    [/^(.+?)\s*(?:<>|!=|\s+is\s+not\s+)\s*(.+)$/i, "!="],
    [/^(.+?)\s*>=\s*(.+)$/, ">="],
    [/^(.+?)\s*<=\s*(.+)$/, "<="],
    [/^(.+?)\s*>\s*(.+)$/, ">"],
    [/^(.+?)\s*<\s*(.+)$/, "<"],
    [/^(.+?)\s*==?\s*(.+)$/, "="],
    [/^(.+?)\s+starts\s+with\s+(.+)$/i, "STARTS WITH"],
    [/^(.+?)\s+contains\s+(.+)$/i, "CONTAINS"],
    [/^(.+?)\s+(?:is|equals|eq)\s+(.+)$/i, "="],
    [/^([\p{L}\p{N}_.]+)\s*:\s*(.+)$/u, "="],
    [/^([\p{L}\p{N}_.]+)\s+([\p{L}\p{N}_.-]+)$/u, "="],
];
const unquoted = (value) => value.trim().replace(/^(["'])(.*)\1$/s, "$2").trim();
/** "branch.region = 'East'", "region is East", "region in (East, West)". Null when it is no such rule. */
function parseRule(given, api) {
    const raw = given.trim();
    if (/\)\s*(and|or)\s*\(|['"\w]\s+(and|or)\s+[\w.]+\s*(=|<|>|!|in\b|is\b)/i.test(raw))
        return null; // several in one
    const text = raw.replace(/^\((.*)\)$/s, "$1");
    for (const [pattern, operator] of OPERATORS) {
        const found = pattern.exec(text);
        if (!found)
            continue;
        const { table, column } = parseColumn(found[1], api);
        if (!column || /\s/.test(column))
            return null;
        let values = [];
        if (found[2] !== undefined) {
            const list = operator === "IN" || operator === "NOT IN";
            values = list
                ? found[2].replace(/^[([]|[)\]]$/g, "").split(",").map(unquoted).filter(Boolean)
                : [unquoted(found[2])];
            if (values.length === 0 || values[0] === "")
                return null;
        }
        // One value in a list is that value.
        const single = values.length === 1 && (operator === "IN" || operator === "NOT IN");
        return { raw, table, column, operator: single ? (operator === "IN" ? "=" : "!=") : operator, values };
    }
    return null;
}
/** The rule in the words of an answer; its values come from the request. */
function ruleWords(rule, column = rule.column) {
    const values = rule.values.join(", ");
    switch (rule.operator) {
        case "IS NULL":
            return `${column} is empty`;
        case "IS NOT NULL":
            return `${column} is not empty`;
        case "IN":
            return `${column} is one of ${values}`;
        case "NOT IN":
            return `${column} is none of ${values}`;
        default:
            return `${column} ${rule.operator.toLowerCase()} ${values}`;
    }
}
function parseKind(given, name) {
    const said = fold(given ?? "");
    if (said === "")
        return /\b(ai|agents?|assistants?|copilots?|claude|chatgpt|gpt|llm|bots?|chatbots?)\b/i.test(words(name).join(" ")) ? "ai_agent" : "key";
    if (/^(ai|agent|aiagent|aiassistant|assistant|mcp|mcpserver|mcpclient|mcpendpoint|llm|bot|chatbot|copilot|claude|chatgpt)$/.test(said))
        return "ai_agent";
    if (/^(key|apikey|app|application|client|partner|service|website|portal|integration|script|user|api)$/.test(said))
        return "key";
    return null;
}
//# sourceMappingURL=names.js.map