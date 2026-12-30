"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PERSON_ONLY = exports.forPerson = exports.draftPage = void 0;
exports.address = address;
exports.livePage = livePage;
exports.keepForPerson = keepForPerson;
exports.notKept = notKept;
const dreamfactory_1 = require("../dreamfactory");
const facts_1 = require("./facts");
/** Pages of the interface that show what an answer is about. Without a known address of the server it names the page only. */
function address(auth, page) {
    const { interface: at } = auth?.place ?? {};
    return at ? `${at.replace(/\/+$/, "")}/${page}` : `#/${page} in the DreamFactory interface`;
}
const draftPage = (auth, id) => address(auth, `draft?id=${encodeURIComponent(id)}`);
exports.draftPage = draftPage;
/** The page of the callers that were made or changed, with the change that did it. */
function livePage(auth, apps, change) {
    const [first, ...also] = apps;
    if (first === undefined)
        return address(auth, "activity");
    return address(auth, `home/live/${first}?change=${encodeURIComponent(change)}${also.length ? `&also=${also.join(".")}` : ""}`);
}
/**
 * Has DreamFactory keep the draft for a day, so that a person can look at it. Nothing of the access is changed by it. A
 * draft it takes the place of does not open any more.
 */
async function keepForPerson(auth, draft) {
    if (draft.page)
        return { ok: true, status: 200, data: { id: draft.page } };
    const client = auth?.clientName ? `Prepared by ${auth.clientName}: ` : "Prepared by an AI client: ";
    const result = await (0, dreamfactory_1.dreamFactoryFetch)("POST", "system/rule_draft/keep", {
        auth,
        body: {
            ...draft.body,
            // What nobody has decided about is held back by the page itself, which then offers to decide it.
            data: draft.body.data.filter((one) => one.gets !== "held" || draft.wishes.some((wish) => wish.role === one.role && wish.service === one.service && wish.table === one.table && wish.column === one.column)),
            name: (client + draft.body.name).slice(0, 190),
            callers: draft.callers.map((one) => ({ role: one.ref, key: one.key, kind: one.kind === "ai_agent" ? "agent" : "key", name: one.name })),
            notes: draft.forPage,
            ...(draft.replaces ? { replaces: draft.replaces } : {}),
        },
    });
    const id = result.ok ? result.data?.id : undefined;
    if (typeof id === "string" && id)
        draft.page = id;
    return result;
}
/** Why DreamFactory did not keep a draft for a person, for the answer. */
function notKept(result, why) {
    return (0, facts_1.absent)(result)
        ? `Nothing was made live. ${why} This server cannot keep a draft for a person yet (its df-system is too old), so an administrator makes this access by hand in the interface.`
        : `Nothing was made live, and the draft could not be handed over. ${(0, facts_1.sentence)(result)}`;
}
/** What a person does with the page of a draft. */
const forPerson = (page) => `The draft is ready at\n${page}\nAn administrator opens it, looks at it and presses Make live. It is kept for 24 hours. The key and, for an AI agent, the MCP address are shown there afterwards. Nothing was tried with real calls.`;
exports.forPerson = forPerson;
exports.PERSON_ONLY = "On this connection an AI client prepares access and a person makes it live.";
//# sourceMappingURL=page.js.map