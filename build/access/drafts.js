"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MINUTES = void 0;
exports.accountOf = accountOf;
exports.ownerOf = ownerOf;
exports.keepDraft = keepDraft;
exports.openDrafts = openDrafts;
exports.findDraft = findDraft;
exports.forgetDrafts = forgetDrafts;
const crypto_1 = require("crypto");
const names_1 = require("./names");
/**
 * Drafts between draft_access and make_live. They are kept here, in the memory of this server and for half an hour, so that
 * the model does not have to send one again, and so that what is made live is what was checked.
 *
 * Of several drafts for the same caller in one session only the last one counts: a corrected draft replaces the one before.
 */
exports.MINUTES = 30;
const MOST = 500;
const drafts = new Map();
/** The id of the account of the sign-in. The token is only read here, DreamFactory itself checks it with every call. */
function accountOf(auth) {
    try {
        const claims = JSON.parse(Buffer.from((auth?.sessionToken ?? "").split(".")[1] ?? "", "base64url").toString("utf8"));
        return typeof claims.user_id === "number" || typeof claims.user_id === "string" ? String(claims.user_id) : undefined;
    }
    catch {
        return undefined; // not such a token
    }
}
/** Whose drafts these are: the account on this server. A client can come with a new session token for the same person. */
function ownerOf(auth) {
    const account = accountOf(auth);
    return (0, crypto_1.createHash)("sha256").update(`${auth?.baseUrl ?? ""}\n${account !== undefined ? `user ${account}` : (auth?.sessionToken ?? "")}`).digest("hex");
}
function sweep(now = Date.now()) {
    for (const [id, draft] of drafts)
        if (draft.until <= now)
            drafts.delete(id);
    while (drafts.size > MOST)
        drafts.delete(drafts.keys().next().value);
}
function keepDraft(auth, draft, now = Date.now()) {
    sweep(now);
    const kept = { ...draft, id: `d-${(0, crypto_1.randomBytes)(6).toString("hex")}`, owner: ownerOf(auth), session: auth?.session ?? "", until: now + exports.MINUTES * 60_000 };
    const names = new Set(kept.callers.map((one) => (0, names_1.fold)(one.name)));
    for (const one of drafts.values()) {
        const same = one.owner === kept.owner && one.session === kept.session && one.callers.some(({ name }) => names.has((0, names_1.fold)(name)));
        if (!same || one.busy)
            continue;
        kept.replaces = one.page ?? one.replaces ?? kept.replaces;
        if (one.answer === undefined)
            one.replacedBy = kept.id;
    }
    drafts.set(kept.id, kept);
    return kept;
}
/** The drafts of this person that can still be made live, the last one first. */
function openDrafts(auth, now = Date.now()) {
    sweep(now);
    const owner = ownerOf(auth);
    return [...drafts.values()].filter((one) => one.owner === owner && one.answer === undefined && !one.replacedBy).reverse();
}
/** The draft with this id. Without an id the last one of this session, whether it was made live or not. */
function findDraft(auth, id, now = Date.now()) {
    sweep(now);
    const owner = ownerOf(auth);
    const mine = [...drafts.values()].filter((one) => one.owner === owner);
    const asked = id?.trim().toLowerCase();
    if (!asked || /^(last|latest|newest)$/.test(asked))
        return mine.filter((one) => one.session === (auth?.session ?? "")).pop();
    return mine.find((one) => one.id === asked || one.id === `d-${asked}`);
}
function forgetDrafts() {
    drafts.clear();
}
//# sourceMappingURL=drafts.js.map