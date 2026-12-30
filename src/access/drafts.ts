import { createHash, randomBytes } from "crypto";
import type { AuthContext } from "../types";
import { fold } from "./names";
import type { Short } from "./brief";
import type { DraftBody, PlannedCaller, Wanted, Wish } from "./plan";

/**
 * Drafts between draft_access and make_live. They are kept here, in the memory of this server and for half an hour, so that
 * the model does not have to send one again, and so that what is made live is what was checked.
 *
 * Of several drafts for the same caller in one session only the last one counts: a corrected draft replaces the one before.
 */
export const MINUTES = 30;
const MOST = 500;

export interface Draft {
  id: string;
  owner: string;
  /** The MCP session it was made in. */
  session: string;
  until: number;
  /** What was asked for. When the server is another one by now, the draft is made from it again. */
  wanted: Wanted[];
  purpose: string;
  body: DraftBody;
  /** Of the answer of check, for apply. */
  seen: string;
  callers: PlannedCaller[];
  notes: string[];
  /** The same for the page of the draft: one plain sentence each, what matters most first. */
  forPage: string[];
  /** Columns the server says do not come as stored, by caller and table. */
  hidden: Map<string, string[]>;
  /** Covered columns by whose exact value rows are found all the same, by caller and table. */
  searchable: Map<string, string[]>;
  /** What it is about in a few words. */
  short: Short;
  /** What a person has to decide in it. */
  against: Wish[];
  /** Everything the request says about single columns. */
  wishes: Wish[];
  /** "table.column" that an earlier draft for the caller held back and this one does not, by the name of the caller. */
  given: Map<string, string[]>;
  /** Under which id DreamFactory keeps it for a person to look at. */
  page?: string;
  /** That id of an earlier draft for the same caller, which does not count any more when this one is kept. */
  replaces?: string;
  /** Why a person has to make it live; undefined when this connection may. */
  person?: string;
  /** Set once it was made live, or handed to a person: the answer is given again and nothing is done twice. */
  answer?: string;
  /** Somebody is making it live at this moment. */
  busy?: boolean;
  /** The later draft for the same caller. */
  replacedBy?: string;
}

const drafts = new Map<string, Draft>();

/** The id of the account of the sign-in. The token is only read here, DreamFactory itself checks it with every call. */
export function accountOf(auth: AuthContext | undefined): string | undefined {
  try {
    const claims = JSON.parse(Buffer.from((auth?.sessionToken ?? "").split(".")[1] ?? "", "base64url").toString("utf8")) as Record<string, unknown>;
    return typeof claims.user_id === "number" || typeof claims.user_id === "string" ? String(claims.user_id) : undefined;
  } catch {
    return undefined; // not such a token
  }
}

/** Whose drafts these are: the account on this server. A client can come with a new session token for the same person. */
export function ownerOf(auth: AuthContext | undefined): string {
  const account = accountOf(auth);
  return createHash("sha256").update(`${auth?.baseUrl ?? ""}\n${account !== undefined ? `user ${account}` : (auth?.sessionToken ?? "")}`).digest("hex");
}

function sweep(now = Date.now()): void {
  for (const [id, draft] of drafts) if (draft.until <= now) drafts.delete(id);
  while (drafts.size > MOST) drafts.delete(drafts.keys().next().value as string);
}

type Kept = Omit<Draft, "id" | "until" | "owner" | "session">;

export function keepDraft(auth: AuthContext | undefined, draft: Kept, now = Date.now()): Draft {
  sweep(now);
  const kept: Draft = { ...draft, id: `d-${randomBytes(6).toString("hex")}`, owner: ownerOf(auth), session: auth?.session ?? "", until: now + MINUTES * 60_000 };
  const names = new Set(kept.callers.map((one) => fold(one.name)));
  for (const one of drafts.values()) {
    const same = one.owner === kept.owner && one.session === kept.session && one.callers.some(({ name }) => names.has(fold(name)));
    if (!same || one.busy) continue;
    kept.replaces = one.page ?? one.replaces ?? kept.replaces;
    if (one.answer === undefined) one.replacedBy = kept.id;
  }
  drafts.set(kept.id, kept);
  return kept;
}

/** The drafts of this person that can still be made live, the last one first. */
export function openDrafts(auth: AuthContext | undefined, now = Date.now()): Draft[] {
  sweep(now);
  const owner = ownerOf(auth);
  return [...drafts.values()].filter((one) => one.owner === owner && one.answer === undefined && !one.replacedBy).reverse();
}

/** The draft with this id. Without an id the last one of this session, whether it was made live or not. */
export function findDraft(auth: AuthContext | undefined, id: string | undefined, now = Date.now()): Draft | undefined {
  sweep(now);
  const owner = ownerOf(auth);
  const mine = [...drafts.values()].filter((one) => one.owner === owner);
  const asked = id?.trim().toLowerCase();
  if (!asked || /^(last|latest|newest)$/.test(asked)) return mine.filter((one) => one.session === (auth?.session ?? "")).pop();
  return mine.find((one) => one.id === asked || one.id === `d-${asked}`);
}

export function forgetDrafts(): void {
  drafts.clear();
}
