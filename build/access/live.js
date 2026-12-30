"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.makeLive = makeLive;
const dreamfactory_1 = require("../dreamfactory");
const brief_1 = require("./brief");
const draft_1 = require("./draft");
const drafts_1 = require("./drafts");
const facts_1 = require("./facts");
const names_1 = require("./names");
const plan_1 = require("./plan");
const page_1 = require("./page");
const parts_1 = require("./parts");
const tries_1 = require("./tries");
const warnings_1 = require("./warnings");
const LINK_HOURS = "24h";
const serverAddress = (auth, name) => (auth?.place?.origin ? `${auth.place.origin.replace(/\/+$/, "")}/mcp/${name}` : `/mcp/${name} on this DreamFactory server`);
const errorText = (result) => ("error" in result ? (0, facts_1.sentence)(result) : "");
const named = (draft) => (0, names_1.and)(draft.callers.map((one) => `"${one.name}"`));
/** The drafts that wait besides this one, for a call that did not say which one it means. */
function waiting(auth, not) {
    const others = (0, drafts_1.openDrafts)(auth).filter((one) => one !== not);
    if (others.length === 0)
        return "";
    const line = (one) => `- ${one.id} for ${named(one)}${one.session === (auth?.session ?? "") ? "" : ", made in another session"}`;
    return `Not live yet:\n${others.slice(0, 5).map(line).join("\n")}\nTo make one of them live, call make_live with its id, if the user wants that.`;
}
/** `partNow`: of a draft with something a person decides, the rest is made live at once. Without it none of it is. */
async function makeLive(auth, id, partNow = false) {
    const draft = (0, drafts_1.findDraft)(auth, id);
    if (!draft) {
        const others = waiting(auth);
        const none = id?.trim() ? `There is no draft "${id}" of yours here.` : "No draft was made in this session.";
        throw new facts_1.Told(`${none} Drafts are kept for ${drafts_1.MINUTES} minutes and are gone when the server restarts. Nothing was changed. ${others || "Call draft_access again."}`);
    }
    if (draft.answer !== undefined) {
        // The sign-in is looked at by DreamFactory before an answer is given a second time.
        const still = await (0, dreamfactory_1.dreamFactoryFetch)("GET", "system/app", { auth, query: { fields: "id", limit: 1 } });
        if (!still.ok)
            throw new facts_1.Told((0, facts_1.sentence)(still));
        return [`Draft ${draft.id} is done already; nothing was done a second time.`, waiting(auth, draft), draft.answer].filter(Boolean).join("\n\n");
    }
    if (draft.replacedBy) {
        throw new facts_1.Told(`Draft ${draft.id} does not count any more: a later one for the same caller, ${draft.replacedBy}, took its place. Nothing was changed by this call. Use make_live with "${draft.replacedBy}", or draft_access for something else.`);
    }
    if (draft.busy)
        throw new facts_1.Told("This draft is being made live at this moment. Ask again in a few seconds.");
    draft.busy = true;
    try {
        if (auth?.draftsOnly || draft.person)
            return await (partNow && !auth?.draftsOnly && (0, parts_1.isDivisible)(draft) ? inParts(auth, draft) : handOver(auth, draft));
        const live = await apply(auth, draft);
        draft.answer = `${firstPart(draft, live)}\n\n${live.text}\n\n${(0, brief_1.closing)(live.page)}`;
        return draft.answer;
    }
    finally {
        draft.busy = false;
    }
}
/**
 * The server is another one than when the draft was made. The lines of a role in it are from then and would put back what
 * somebody changed since, so it is made anew from what was asked for, and the answer to that is what has to be agreed to.
 */
async function anew(auth, draft) {
    draft.busy = false; // so that the new one takes its place
    const before = "Nothing was made live: somebody changed something this draft is about after it was made.";
    const again = await (0, draft_1.draftAccess)(auth, draft.wanted, draft.purpose).catch((error) => {
        if (error instanceof facts_1.Told)
            throw new facts_1.Told(`${before} What was asked for does not fit any more: ${error.message}`);
        throw error;
    });
    throw new facts_1.Told(`${before} Here is the same request again, from how it is now. Compare it with what the user agreed to, and ask when it is something else.\n\n${again}`);
}
/** With drafts_only, or when only a person may decide what is in it, it is made live in the interface. */
async function handOver(auth, draft) {
    const why = auth?.draftsOnly || !draft.person ? page_1.PERSON_ONLY : draft.person.replace(/ \(.*\)$/, "");
    const result = await (0, page_1.keepForPerson)(auth, draft);
    if (!result.ok || !draft.page)
        throw new facts_1.Told((0, page_1.notKept)(result, why));
    const page = (0, page_1.draftPage)(auth, draft.page);
    const asked = draft.against.length ? [`A person decides about ${(0, draft_1.plainColumns)(draft.callers, draft.against)}.`, "A person decides about some columns."] : null;
    draft.answer =
        `${(0, brief_1.toPassOn)((0, brief_1.gist)(draft.short, "Nothing is live yet: a person makes it live. As drafted:", [asked]), page)}\n\n` +
            `Nothing is live yet. ${why} ${(0, page_1.forPerson)(page)}` +
            (draft.notes.length ? `\n\nTell the user:\n${draft.notes.map(shortNote).join("\n")}` : "") +
            `\n\n${(0, brief_1.closing)(page)}`;
    return draft.answer;
}
const shortNote = (one) => `- ${(0, warnings_1.withoutWays)(one)}`;
const firstPart = (draft, live, pending) => (0, brief_1.toPassOn)((0, brief_1.gist)(draft.short, "It is live.", [live.isWrong ? ["Real calls gave something that is NOT as set up."] : null, pending ?? null], proven(draft, live), true), live.page);
/** What the real calls showed and what nobody tried, in one sentence. */
function proven({ callers }, { proofs, isWrong }) {
    if (isWrong)
        return null;
    if (proofs.length < callers.length)
        return ["Not all of it was tried."];
    const spoken = new Map(callers.flatMap(({ apis }) => apis.flatMap(({ tables }) => tables.map((one) => [one.table, one.plain]))));
    const open = proofs.flatMap((one) => one.untried.filter(({ allowed }) => allowed));
    const of = (words) => Object.entries(words).flatMap(([action, word]) => {
        const tables = [...new Set(open.filter((one) => one.action === action).map(({ table }) => spoken.get(table) ?? table))];
        return tables.length ? [`${word} ${(0, names_1.and)(tables)}`] : [];
    });
    const [reads, writes] = [of({ r: "reading" }), of({ c: "adding to", u: "changing", d: "deleting from" })];
    const missing = (0, names_1.and)([...reads, ...writes]);
    const isPartly = proofs.some((one) => one.untried.some(({ allowed }) => !allowed));
    const hasRead = proofs.some((one) => one.hasRead);
    const done = [hasRead ? (reads.length ? "part of the reading" : "reading") : "", isPartly ? "some of what stays closed" : "what stays closed"].filter(Boolean).join(" and ");
    return missing ? [`Tried with real calls: ${done}. Not tried: ${missing}.`, `Not tried: ${writes.length ? "writing" : "part of the reading"}.`] : [`Tried with real calls: ${done}.`, ""];
}
/** What needs no decision of a person is made live, and what does is handed over as a change of the same callers. */
async function inParts(auth, draft) {
    const now = await (0, draft_1.check)(auth, draft.body).catch((error) => {
        if (error instanceof draft_1.Changed)
            return null;
        throw error;
    });
    if (now?.seen !== draft.seen)
        return anew(auth, draft);
    const { now: wanted, rest } = (0, parts_1.partsOf)(draft);
    const whole = "make_live without part_now gives the address of the whole draft";
    const { draft: first } = await (0, draft_1.makeDraft)(auth, wanted, draft.purpose).catch((error) => {
        if (error instanceof facts_1.Told)
            throw new facts_1.Told(`Nothing was made live. A part of this draft does not work alone: ${error.message}\n${whole}.`);
        throw error;
    });
    if (!first || first.person)
        throw new facts_1.Told(`Nothing was made live: no part of this draft can be live before a person decides. ${whole}.`);
    first.busy = true;
    first.notes = [...new Set([...draft.notes, ...first.notes])];
    first.short = { ...first.short, left: draft.short.left, more: draft.short.more };
    const live = await apply(auth, first, draft);
    const columns = (0, names_1.and)([...new Set(draft.against.map((one) => `${one.table}.${one.column}`))]);
    const spoken = (0, draft_1.plainColumns)(draft.callers, draft.against);
    const later = await (0, draft_1.makeDraft)(auth, rest, draft.purpose)
        .then(async ({ draft: second }) => {
        if (!second)
            throw new facts_1.Told("It would change nothing.");
        if (draft.page)
            second.replaces = draft.page; // whoever opens the page of the whole finds that this one counts
        await handOver(auth, second);
        return { done: true, text: (second.answer ?? "").replace(/^[\s\S]*?Details:\s*Nothing is live yet\. /, "").replace(/ Nothing was tried with real calls\.[\s\S]*$/, "") };
    })
        .catch((error) => {
        if (error instanceof facts_1.Told)
            return { done: false, text: `It was not handed over: ${error.message} Call draft_access for it again.` };
        throw error;
    });
    first.answer = draft.answer = [
        firstPart(first, live, [`A person still decides about ${spoken}.`, "A person still decides about some columns."]),
        live.text,
        `Not live yet, because a person decides about ${columns}. ${later.text}`,
        (0, brief_1.closing)(live.page),
    ].join("\n\n");
    return draft.answer;
}
/** `origin`: the draft it is a part of, which is made anew when something was changed in between. */
async function apply(auth, draft, origin = draft) {
    const result = await (0, dreamfactory_1.dreamFactoryFetch)("POST", "system/rule_draft/apply", { auth, body: { ...draft.body, seen: draft.seen, ...(draft.page ? { kept: draft.page } : {}) } });
    if (!result.ok) {
        if ((0, facts_1.contextOf)(result).code === "changed")
            await anew(auth, origin);
        throw new facts_1.Told(`${await (0, draft_1.refused)(auth, result, draft.body)} Nothing was made live.`.replace("Nothing was changed. Nothing was made live.", "Nothing was changed."));
    }
    const { change_id: change, made } = result.data;
    const parts = await Promise.all(draft.callers.map(async (caller) => {
        const role = caller.existing?.roleId ?? made[caller.ref]?.role_id;
        const app = caller.existing?.appId ?? (caller.key ? made[caller.key]?.app_id : undefined);
        const [server, link] = await Promise.all([caller.server && role ? agentServer(auth, caller, role, app, change) : null, caller.key && app ? keyLink(auth, app, caller.name, change) : null]);
        return { caller, app, server, link };
    }));
    const said = [];
    const proofs = [];
    let isWrong = false;
    for (const { caller, app, server, link } of parts) {
        const lines = [`${caller.kind === "ai_agent" ? "AI agent" : "Key"} "${caller.name}" is live${caller.existing ? " with the change" : ""}.`];
        if (server) {
            lines.push(server.address
                ? `- MCP endpoint: ${server.address}\n  An MCP client that reaches this address connects with the header X-DreamFactory-API-Key and the key as its value. ${(0, warnings_1.reachWords)(auth)}`
                : `- The access is live, but the MCP server for the agent was not made: ${server.problem}`);
        }
        if (link)
            lines.push(`- ${link}`);
        const proof = app
            ? await (0, tries_1.tryCaller)(auth, { appId: app, name: caller.name, planned: caller, others: draft.callers.filter((one) => one !== caller), server: server?.name ?? null, hidden: draft.hidden, searchable: draft.searchable }).catch((error) => {
                lines.push(`- It was NOT TRIED${error instanceof facts_1.Told ? `: ${error.message}` : ". Call try_access."}`);
                return null;
            })
            : null;
        if (proof) {
            lines.push(proof.text);
            proofs.push(proof);
        }
        if (proof?.isWrong || (caller.server && !server?.address))
            isWrong = true;
        said.push(lines.join("\n"));
    }
    const text = [
        `Live now. change_id: ${change}`,
        ...said,
        ...(draft.notes.length ? [`Tell the user as well (the draft has it in full):\n${draft.notes.map(shortNote).join("\n")}`] : []),
        `undo with change_id "${change}" takes all of it back.`,
    ].join("\n\n");
    return { text, isWrong, proofs, page: (0, page_1.livePage)(auth, parts.flatMap(({ app }) => app ?? []), change) };
}
/** The MCP server of an agent, as the interface makes it: it reads what the key of the agent may read, and nobody else gets in. */
async function agentServer(auth, caller, role, app, change) {
    const name = await (0, plan_1.freeServer)(auth, caller.server);
    const query = { change_id: change };
    const result = await (0, dreamfactory_1.dreamFactoryFetch)("POST", "system/service", {
        auth,
        query: { fields: "id", ...query },
        body: {
            resource: [
                {
                    name,
                    label: caller.name,
                    description: "For an AI agent",
                    type: "mcp",
                    is_active: true,
                    config: {
                        exposed_services: caller.apis.map((one) => one.api),
                        disabled_tools: [],
                        tool_style: "merged",
                        lazy_mode: "auto",
                        allow_api_key_auth: true,
                        allow_writes: caller.apis.some((one) => one.tables.some(({ can }) => /[cud]/.test(can))),
                        require_role_access: true,
                    },
                },
            ],
        },
    });
    const id = (0, facts_1.listed)(result)[0]?.id;
    if (!result.ok || typeof id !== "number")
        return { name, problem: errorText(result) || "the server did not say its id." };
    const [access] = await Promise.all([
        (0, dreamfactory_1.dreamFactoryFetch)("PATCH", `system/role/${role}`, {
            auth,
            query,
            body: { role_service_access_by_role_id: [{ service_id: id, component: "*", verb_mask: 1, requestor_mask: 3, filters: [], filter_op: "AND" }] },
        }),
        app ? (0, dreamfactory_1.dreamFactoryFetch)("PATCH", `system/app/${app}`, { auth, query, body: { description: "For an AI agent" } }) : null,
    ]);
    return access.ok ? { name, address: serverAddress(auth, name) } : { name, problem: `it is there as "${name}", but the agent may not connect to it. ${(0, facts_1.sentence)(access)}` };
}
/** A link that shows the key once, in place of the key: what stands in a chat is kept there. */
async function keyLink(auth, app, name, change) {
    const result = await (0, dreamfactory_1.dreamFactoryFetch)("POST", "system/key_link", { auth, query: { change_id: change }, body: { app_id: app, valid_for: LINK_HOURS } });
    const token = result.ok ? result.data.token : null;
    if (typeof token === "string")
        return `The key itself is behind this link. It opens once and ends after 24 hours: ${(0, page_1.address)(auth, `key/${token}`)}`;
    return `The key is not shown here. An administrator copies it in the interface under API Keys, "${name}" (links for keys are not possible on this server${result.ok || (0, facts_1.absent)(result) ? "" : `: ${(0, facts_1.sentence)(result).replace(/[.]$/, "")}`}).`;
}
//# sourceMappingURL=live.js.map