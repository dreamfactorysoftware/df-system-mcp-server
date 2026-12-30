"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.closing = exports.toPassOn = exports.wordsIn = exports.MOST_WORDS = void 0;
exports.brief = brief;
exports.gist = gist;
const names_1 = require("./names");
/**
 * The first part of an answer: at most sixty words that can be said as they are. Every part has shorter forms, and the
 * last parts are shortened first, so the most important stand at the beginning. What is not said there is counted.
 */
exports.MOST_WORDS = 60;
const wordsIn = (text) => text.split(/\s+/).filter(Boolean).length;
exports.wordsIn = wordsIn;
function brief(parts, most = exports.MOST_WORDS) {
    const all = parts.filter((one) => !!one && one.length > 0).map((forms) => ({ forms, at: 0 }));
    const text = () => all.map(({ forms, at }) => forms[at]).filter(Boolean).join(" ");
    while ((0, exports.wordsIn)(text()) > most) {
        const next = [...all].reverse().find(({ forms, at }) => at < forms.length - 1);
        if (!next)
            break;
        next.at++;
    }
    if ((0, exports.wordsIn)(text()) <= most)
        return text();
    while (all.length > 1 && (0, exports.wordsIn)(text()) > most - 5)
        all.pop();
    return `${text()} There is more to know in the details.`;
}
const names = (all) => (0, names_1.and)(all.map((one) => `"${one}"`));
function whoCanWhat({ callers }) {
    const doing = (one, long) => one.can.map(({ words, tables, some }) => `${words} ${long || tables.length === 1 ? (0, names_1.and)(tables) : `${tables.length} tables`}${some ? " (only its rows)" : ""}`).join(", ") || "do nothing new";
    const say = (long) => callers.map((one) => `${names([one.name])} can ${doing(one, long)}${one.away.length ? ` and loses ${long ? (0, names_1.and)(one.away) : `${one.away.length} tables`}` : ""}${long && one.limits.length ? `, at most ${(0, names_1.and)(one.limits)}` : ""}.`).join(" ");
    return [say(true), say(false), `For ${callers.length === 1 ? "one caller" : `${callers.length} callers`}: ${names(callers.map((one) => one.name.split(/\s+/).slice(0, 4).join(" ")))}.`, ...(callers.length > 1 ? [`For ${callers.length} callers, named below.`] : [])];
}
function waiting(columns, isStored, isLive) {
    if (!isStored)
        return [`Held back until somebody decides: ${columns}.`, "Some columns are held back until somebody decides."];
    return isLive
        ? [`Not decided yet, and comes as stored: ${columns}.`, "Some columns nobody has decided about come as stored."]
        : [`Not decided yet: ${columns}. Held back when a person makes it live, as stored when it goes live from here.`, "Nobody has decided about some columns yet."];
}
/** The parts every first part has: who can do what, what is missing, what stays closed or covered. */
function gist(short, first, urgent = [], proof = null, isLive = false) {
    const { left, hidden, waits, callers, more } = short;
    const not = left.filter((one) => !one.keeps);
    const kept = left.filter((one) => one.keeps);
    const list = (all) => (0, names_1.and)([...new Set(all.map((one) => (callers.length > 1 ? `${one.table} for ${one.caller}` : one.table)))]);
    const [long, ...shorter] = whoCanWhat(short);
    const fresh = callers.filter((one) => one.fresh);
    const apis = [...new Set(fresh.flatMap((one) => one.apis))];
    return brief([
        [first],
        ...urgent,
        ...short.first,
        waits ? waiting(waits, short.waitsStored, isLive) : null,
        kept.length ? [`Not limited as asked: ${list(kept)}.`, `${kept.length} tables are not limited as asked.`] : null,
        not.length ? [`Not possible this way, so left out: ${list(not)}.`, `Left out: ${not.length} ${not.length === 1 ? "table" : "tables"}.`] : null,
        [long, ...shorter],
        ...short.warnings,
        proof,
        hidden ? [`Covered or held back: ${hidden}.`, "Some columns come covered."] : null,
        apis.length ? [`${fresh.length === callers.length ? "All else" : "For the new ones all else"} in ${(0, names_1.and)(apis)} stays closed.`, "All else stays closed."] : null,
        more > 0 ? [`${more} more ${more === 1 ? "point is" : "points are"} in the details.`, ""] : null,
    ]);
}
/** The first part and the address of the page that has all of it. */
const toPassOn = (text, page) => `To pass on as it is:\n${text}\n\n${page ? `The page that shows it: ${page}\n\n` : ""}Details:`;
exports.toPassOn = toPassOn;
/** The last line of an answer: the facts are on the page, and a model that repeats them can only get them wrong. */
const closing = (page) => `Your answer to the user: one or two sentences, what this is and for whom, and the one point of the first part that matters most for the wish. ${page ? "Then the address of the page, which shows the rest" : "Leave the rest to the details"}: do not repeat facts. ` +
    "Say tried, tested or proven only of what a line \"Tried\" names, never of what it calls not tried.";
exports.closing = closing;
//# sourceMappingURL=brief.js.map