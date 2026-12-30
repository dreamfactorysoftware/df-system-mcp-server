import { dreamFactoryFetch } from "../dreamfactory";
import type { AuthContext, DreamFactoryResult } from "../types";
import type { Draft } from "./drafts";
import { absent, sentence } from "./facts";

/** Pages of the interface that show what an answer is about. Without a known address of the server it names the page only. */
export function address(auth: AuthContext | undefined, page: string): string {
  const { interface: at } = auth?.place ?? {};
  return at ? `${at.replace(/\/+$/, "")}/${page}` : `#/${page} in the DreamFactory interface`;
}

export const draftPage = (auth: AuthContext | undefined, id: string): string => address(auth, `draft?id=${encodeURIComponent(id)}`);

/** The page of the callers that were made or changed, with the change that did it. */
export function livePage(auth: AuthContext | undefined, apps: readonly number[], change: string): string {
  const [first, ...also] = apps;
  if (first === undefined) return address(auth, "activity");
  return address(auth, `home/live/${first}?change=${encodeURIComponent(change)}${also.length ? `&also=${also.join(".")}` : ""}`);
}

/**
 * Has DreamFactory keep the draft for a day, so that a person can look at it. Nothing of the access is changed by it. A
 * draft it takes the place of does not open any more.
 */
export async function keepForPerson(auth: AuthContext | undefined, draft: Draft): Promise<DreamFactoryResult> {
  if (draft.page) return { ok: true, status: 200, data: { id: draft.page } };
  const client = auth?.clientName ? `Prepared by ${auth.clientName}: ` : "Prepared by an AI client: ";
  const result = await dreamFactoryFetch("POST", "system/rule_draft/keep", {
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
  const id = result.ok ? (result.data as { id?: unknown } | null)?.id : undefined;
  if (typeof id === "string" && id) draft.page = id;
  return result;
}

/** Why DreamFactory did not keep a draft for a person, for the answer. */
export function notKept(result: DreamFactoryResult, why: string): string {
  return absent(result)
    ? `Nothing was made live. ${why} This server cannot keep a draft for a person yet (its df-system is too old), so an administrator makes this access by hand in the interface.`
    : `Nothing was made live, and the draft could not be handed over. ${sentence(result)}`;
}

/** What a person does with the page of a draft. */
export const forPerson = (page: string): string =>
  `The draft is ready at\n${page}\nAn administrator opens it, looks at it and presses Make live. It is kept for 24 hours. The key and, for an AI agent, the MCP address are shown there afterwards. Nothing was tried with real calls.`;

export const PERSON_ONLY = "On this connection an AI client prepares access and a person makes it live.";
