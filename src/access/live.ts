import { dreamFactoryFetch } from "../dreamfactory";
import type { AuthContext } from "../types";
import { closing, gist, toPassOn, type Part } from "./brief";
import { Changed, check, draftAccess, makeDraft, plainColumns, refused } from "./draft";
import { findDraft, MINUTES, openDrafts, type Draft } from "./drafts";
import { absent, contextOf, listed, sentence, Told } from "./facts";
import { and } from "./names";
import { freeServer, type PlannedCaller } from "./plan";
import { address, draftPage, forPerson, keepForPerson, livePage, notKept, PERSON_ONLY } from "./page";
import { isDivisible, partsOf } from "./parts";
import { tryCaller, type Proof } from "./tries";
import { reachWords, withoutWays } from "./warnings";

const LINK_HOURS = "24h";

const serverAddress = (auth: AuthContext | undefined, name: string) => (auth?.place?.origin ? `${auth.place.origin.replace(/\/+$/, "")}/mcp/${name}` : `/mcp/${name} on this DreamFactory server`);

const errorText = (result: { ok: boolean }) => ("error" in result ? sentence(result as never) : "");

const named = (draft: Draft) => and(draft.callers.map((one) => `"${one.name}"`));

/** The drafts that wait besides this one, for a call that did not say which one it means. */
function waiting(auth: AuthContext | undefined, not?: Draft): string {
  const others = openDrafts(auth).filter((one) => one !== not);
  if (others.length === 0) return "";
  const line = (one: Draft) => `- ${one.id} for ${named(one)}${one.session === (auth?.session ?? "") ? "" : ", made in another session"}`;
  return `Not live yet:\n${others.slice(0, 5).map(line).join("\n")}\nTo make one of them live, call make_live with its id, if the user wants that.`;
}

/** `partNow`: of a draft with something a person decides, the rest is made live at once. Without it none of it is. */
export async function makeLive(auth: AuthContext | undefined, id: string | undefined, partNow = false): Promise<string> {
  const draft = findDraft(auth, id);
  if (!draft) {
    const others = waiting(auth);
    const none = id?.trim() ? `There is no draft "${id}" of yours here.` : "No draft was made in this session.";
    throw new Told(`${none} Drafts are kept for ${MINUTES} minutes and are gone when the server restarts. Nothing was changed. ${others || "Call draft_access again."}`);
  }
  if (draft.answer !== undefined) {
    // The sign-in is looked at by DreamFactory before an answer is given a second time.
    const still = await dreamFactoryFetch("GET", "system/app", { auth, query: { fields: "id", limit: 1 } });
    if (!still.ok) throw new Told(sentence(still));
    return [`Draft ${draft.id} is done already; nothing was done a second time.`, waiting(auth, draft), draft.answer].filter(Boolean).join("\n\n");
  }
  if (draft.replacedBy) {
    throw new Told(`Draft ${draft.id} does not count any more: a later one for the same caller, ${draft.replacedBy}, took its place. Nothing was changed by this call. Use make_live with "${draft.replacedBy}", or draft_access for something else.`);
  }
  if (draft.busy) throw new Told("This draft is being made live at this moment. Ask again in a few seconds.");
  draft.busy = true;
  try {
    if (auth?.draftsOnly || draft.person) return await (partNow && !auth?.draftsOnly && isDivisible(draft) ? inParts(auth, draft) : handOver(auth, draft));
    const live = await apply(auth, draft);
    draft.answer = `${firstPart(draft, live)}\n\n${live.text}\n\n${closing(live.page)}`;
    return draft.answer;
  } finally {
    draft.busy = false;
  }
}

/**
 * The server is another one than when the draft was made. The lines of a role in it are from then and would put back what
 * somebody changed since, so it is made anew from what was asked for, and the answer to that is what has to be agreed to.
 */
async function anew(auth: AuthContext | undefined, draft: Draft): Promise<never> {
  draft.busy = false; // so that the new one takes its place
  const before = "Nothing was made live: somebody changed something this draft is about after it was made.";
  const again = await draftAccess(auth, draft.wanted, draft.purpose).catch((error) => {
    if (error instanceof Told) throw new Told(`${before} What was asked for does not fit any more: ${error.message}`);
    throw error;
  });
  throw new Told(`${before} Here is the same request again, from how it is now. Compare it with what the user agreed to, and ask when it is something else.\n\n${again}`);
}

/** With drafts_only, or when only a person may decide what is in it, it is made live in the interface. */
async function handOver(auth: AuthContext | undefined, draft: Draft): Promise<string> {
  const why = auth?.draftsOnly || !draft.person ? PERSON_ONLY : draft.person.replace(/ \(.*\)$/, "");
  const result = await keepForPerson(auth, draft);
  if (!result.ok || !draft.page) throw new Told(notKept(result, why));
  const page = draftPage(auth, draft.page);
  const asked = draft.against.length ? [`A person decides about ${plainColumns(draft.callers, draft.against)}.`, "A person decides about some columns."] : null;
  draft.answer =
    `${toPassOn(gist(draft.short, "Nothing is live yet: a person makes it live. As drafted:", [asked]), page)}\n\n` +
    `Nothing is live yet. ${why} ${forPerson(page)}` +
    (draft.notes.length ? `\n\nTell the user:\n${draft.notes.map(shortNote).join("\n")}` : "") +
    `\n\n${closing(page)}`;
  return draft.answer;
}

const shortNote = (one: string) => `- ${withoutWays(one)}`;

interface Live {
  text: string;
  /** Something is not as set up. */
  isWrong: boolean;
  /** What was tried with each caller, and what was not; empty where nothing could be. */
  proofs: Proof[];
  /** The page that shows it. */
  page: string;
}

const firstPart = (draft: Draft, live: Live, pending?: Part): string =>
  toPassOn(gist(draft.short, "It is live.", [live.isWrong ? ["Real calls gave something that is NOT as set up."] : null, pending ?? null], proven(draft, live), true), live.page);

/** What the real calls showed and what nobody tried, in one sentence. */
function proven({ callers }: Draft, { proofs, isWrong }: Live): Part | null {
  if (isWrong) return null;
  if (proofs.length < callers.length) return ["Not all of it was tried."];
  const spoken = new Map(callers.flatMap(({ apis }) => apis.flatMap(({ tables }) => tables.map((one) => [one.table, one.plain] as const))));
  const open = proofs.flatMap((one) => one.untried.filter(({ allowed }) => allowed));
  const of = (words: Record<string, string>) =>
    Object.entries(words).flatMap(([action, word]) => {
      const tables = [...new Set(open.filter((one) => one.action === action).map(({ table }) => spoken.get(table) ?? table))];
      return tables.length ? [`${word} ${and(tables)}`] : [];
    });
  const [reads, writes] = [of({ r: "reading" }), of({ c: "adding to", u: "changing", d: "deleting from" })];
  const missing = and([...reads, ...writes]);
  const isPartly = proofs.some((one) => one.untried.some(({ allowed }) => !allowed));
  const hasRead = proofs.some((one) => one.hasRead);
  const done = [hasRead ? (reads.length ? "part of the reading" : "reading") : "", isPartly ? "some of what stays closed" : "what stays closed"].filter(Boolean).join(" and ");
  return missing ? [`Tried with real calls: ${done}. Not tried: ${missing}.`, `Not tried: ${writes.length ? "writing" : "part of the reading"}.`] : [`Tried with real calls: ${done}.`, ""];
}

/** What needs no decision of a person is made live, and what does is handed over as a change of the same callers. */
async function inParts(auth: AuthContext | undefined, draft: Draft): Promise<string> {
  const now = await check(auth, draft.body).catch((error) => {
    if (error instanceof Changed) return null;
    throw error;
  });
  if (now?.seen !== draft.seen) return anew(auth, draft);
  const { now: wanted, rest } = partsOf(draft);
  const whole = "make_live without part_now gives the address of the whole draft";
  const { draft: first } = await makeDraft(auth, wanted, draft.purpose).catch((error) => {
    if (error instanceof Told) throw new Told(`Nothing was made live. A part of this draft does not work alone: ${error.message}\n${whole}.`);
    throw error;
  });
  if (!first || first.person) throw new Told(`Nothing was made live: no part of this draft can be live before a person decides. ${whole}.`);
  first.busy = true;
  first.notes = [...new Set([...draft.notes, ...first.notes])];
  first.short = { ...first.short, left: draft.short.left, more: draft.short.more };
  const live = await apply(auth, first, draft);
  const columns = and([...new Set(draft.against.map((one) => `${one.table}.${one.column}`))]);
  const spoken = plainColumns(draft.callers, draft.against);
  const later = await makeDraft(auth, rest, draft.purpose)
    .then(async ({ draft: second }) => {
      if (!second) throw new Told("It would change nothing.");
      if (draft.page) second.replaces = draft.page; // whoever opens the page of the whole finds that this one counts
      await handOver(auth, second);
      return { done: true, text: (second.answer ?? "").replace(/^[\s\S]*?Details:\s*Nothing is live yet\. /, "").replace(/ Nothing was tried with real calls\.[\s\S]*$/, "") };
    })
    .catch((error) => {
      if (error instanceof Told) return { done: false, text: `It was not handed over: ${error.message} Call draft_access for it again.` };
      throw error;
    });
  first.answer = draft.answer = [
    firstPart(first, live, [`A person still decides about ${spoken}.`, "A person still decides about some columns."]),
    live.text,
    `Not live yet, because a person decides about ${columns}. ${later.text}`,
    closing(live.page),
  ].join("\n\n");
  return draft.answer;
}

/** `origin`: the draft it is a part of, which is made anew when something was changed in between. */
async function apply(auth: AuthContext | undefined, draft: Draft, origin = draft): Promise<Live> {
  const result = await dreamFactoryFetch("POST", "system/rule_draft/apply", { auth, body: { ...draft.body, seen: draft.seen, ...(draft.page ? { kept: draft.page } : {}) } });
  if (!result.ok) {
    if (contextOf(result).code === "changed") await anew(auth, origin);
    throw new Told(`${await refused(auth, result, draft.body)} Nothing was made live.`.replace("Nothing was changed. Nothing was made live.", "Nothing was changed."));
  }
  const { change_id: change, made } = result.data as { change_id: string; made: Record<string, { role_id?: number; app_id?: number }> };
  const parts = await Promise.all(
    draft.callers.map(async (caller) => {
      const role = caller.existing?.roleId ?? made[caller.ref]?.role_id;
      const app = caller.existing?.appId ?? (caller.key ? made[caller.key]?.app_id : undefined);
      const [server, link] = await Promise.all([caller.server && role ? agentServer(auth, caller, role, app, change) : null, caller.key && app ? keyLink(auth, app, caller.name, change) : null]);
      return { caller, app, server, link };
    }),
  );
  const said: string[] = [];
  const proofs: Proof[] = [];
  let isWrong = false;
  for (const { caller, app, server, link } of parts) {
    const lines = [`${caller.kind === "ai_agent" ? "AI agent" : "Key"} "${caller.name}" is live${caller.existing ? " with the change" : ""}.`];
    if (server) {
      lines.push(
        server.address
          ? `- MCP endpoint: ${server.address}\n  An MCP client that reaches this address connects with the header X-DreamFactory-API-Key and the key as its value. ${reachWords(auth)}`
          : `- The access is live, but the MCP server for the agent was not made: ${server.problem}`,
      );
    }
    if (link) lines.push(`- ${link}`);
    const proof = app
      ? await tryCaller(auth, { appId: app, name: caller.name, planned: caller, others: draft.callers.filter((one) => one !== caller), server: server?.name ?? null, hidden: draft.hidden, searchable: draft.searchable }).catch((error) => {
          lines.push(`- It was NOT TRIED${error instanceof Told ? `: ${error.message}` : ". Call try_access."}`);
          return null;
        })
      : null;
    if (proof) {
      lines.push(proof.text);
      proofs.push(proof);
    }
    if (proof?.isWrong || (caller.server && !server?.address)) isWrong = true;
    said.push(lines.join("\n"));
  }
  const text = [
    `Live now. change_id: ${change}`,
    ...said,
    ...(draft.notes.length ? [`Tell the user as well (the draft has it in full):\n${draft.notes.map(shortNote).join("\n")}`] : []),
    `undo with change_id "${change}" takes all of it back.`,
  ].join("\n\n");
  return { text, isWrong, proofs, page: livePage(auth, parts.flatMap(({ app }) => app ?? []), change) };
}

/** The MCP server of an agent, as the interface makes it: it reads what the key of the agent may read, and nobody else gets in. */
async function agentServer(auth: AuthContext | undefined, caller: PlannedCaller, role: number, app: number | undefined, change: string): Promise<{ name: string; address?: string; problem?: string }> {
  const name = await freeServer(auth, caller.server as string);
  const query = { change_id: change };
  const result = await dreamFactoryFetch("POST", "system/service", {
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
  const id = listed(result)[0]?.id;
  if (!result.ok || typeof id !== "number") return { name, problem: errorText(result) || "the server did not say its id." };
  const [access] = await Promise.all([
    dreamFactoryFetch("PATCH", `system/role/${role}`, {
      auth,
      query,
      body: { role_service_access_by_role_id: [{ service_id: id, component: "*", verb_mask: 1, requestor_mask: 3, filters: [], filter_op: "AND" }] },
    }),
    app ? dreamFactoryFetch("PATCH", `system/app/${app}`, { auth, query, body: { description: "For an AI agent" } }) : null,
  ]);
  return access.ok ? { name, address: serverAddress(auth, name) } : { name, problem: `it is there as "${name}", but the agent may not connect to it. ${sentence(access)}` };
}

/** A link that shows the key once, in place of the key: what stands in a chat is kept there. */
async function keyLink(auth: AuthContext | undefined, app: number, name: string, change: string): Promise<string> {
  const result = await dreamFactoryFetch("POST", "system/key_link", { auth, query: { change_id: change }, body: { app_id: app, valid_for: LINK_HOURS } });
  const token = result.ok ? (result.data as { token?: unknown }).token : null;
  if (typeof token === "string") return `The key itself is behind this link. It opens once and ends after 24 hours: ${address(auth, `key/${token}`)}`;
  return `The key is not shown here. An administrator copies it in the interface under API Keys, "${name}" (links for keys are not possible on this server${result.ok || absent(result) ? "" : `: ${sentence(result).replace(/[.]$/, "")}`}).`;
}
