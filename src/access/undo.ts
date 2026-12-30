import { dreamFactoryFetch } from "../dreamfactory";
import type { AuthContext } from "../types";
import { accountOf } from "./drafts";
import { absent, contextOf, listed, sentence, Told } from "./facts";
import { address } from "./page";
import { and, some } from "./names";

/** Taking back a change as a whole, by the change log of the server. */

interface Change {
  id: number;
  at: string;
  action_id: string | null;
  actor: string | null;
  actor_id?: number | null;
  client?: string | null;
  origin?: string | null;
  note: string | null;
  undone: unknown;
  undoes: number | null;
  entries?: { type: string; name: string | null; action: string }[];
  undo?: { possible: boolean; reason: string | null; removes?: { type: string; name: string | null }[]; columns?: number };
}

const KINDS: Record<string, string> = { key: "key", role: "role", limit: "limit on calls", mcp: "MCP server", api: "API", masking: "decisions about personal data", user: "user", admin: "administrator", contact: "contact", decision: "decision", setting: "setting" };
const kind = (type: string) => KINDS[type] ?? type.replace(/_/g, " ");

const WHY: Record<string, string> = {
  taken_back: "It was taken back already.",
  changed_since: "Something it made was changed again since, and taking it back would throw that away. Undo the later change first, or change it by hand.",
  in_use: "Something it made is used by something else now, so it has to stay.",
  gone: "Something it is about does not exist any more.",
  not_kept: "The change log does not hold enough of it, for example of a record that was deleted.",
  cost_not_acknowledged: "It would show rows that cost money, which has to be switched on in the interface.",
};

/** What a change did, in one sentence. */
function did(change: Change): string {
  const removes = change.undo?.removes ?? [];
  const list = removes.map((one) => `the ${kind(one.type)} "${one.name ?? ""}"`);
  const others = (change.entries ?? []).filter((one) => !removes.some((r) => r.type === one.type && r.name === one.name) && !["contact", "decision"].includes(one.type));
  const rest = [...new Set(others.map((one) => (one.type === "masking" ? kind("masking") : `the ${kind(one.type)} "${one.name ?? ""}"`)))];
  return [list.length ? `removes ${and(list)} again` : "", rest.length ? `puts ${some(rest, 8)} back as before` : ""].filter(Boolean).join(" and ");
}

const idOf = (one: Change) => String(one.action_id ?? one.id);
const time = (at: string) => `${at.replace("T", " ").replace(/(:\d\d)(\.\d+)?Z?$/, "$1")} UTC`;

/** Who made it: a person by hand, or an AI client for a person. */
const by = (one: Change) => (one.client ? `${one.client} for ${one.actor ?? "unknown"}` : `${one.actor ?? "unknown"}${one.origin === "ai_client" ? "" : one.origin === "interface" ? " in the interface" : " without an AI client"}`);

/** What "the last change" does not mean: that somebody opened a link to a key. */
const ASIDE = ["link"];

const line = (one: Change) =>
  `- ${idOf(one)}: ${time(one.at)}, ${one.client ? `${one.client} for ${one.actor}` : (one.actor ?? "unknown")}${one.note ? `, "${one.note.slice(0, 80)}"` : ""}${one.undo?.possible ? ` (undo ${did(one) || "puts it back as before"})` : ""}`;

export async function undo(auth: AuthContext | undefined, asked: string | undefined, onlySay: boolean): Promise<string> {
  const result = await dreamFactoryFetch("GET", "system/change_log", { auth, query: { grouped: true, undo: true, limit: 50 } });
  if (absent(result)) throw new Told("This DreamFactory server keeps no change log that can take something back (its df-system is too old). Nothing was changed.");
  if (!result.ok) throw new Told(sentence(result));
  const all = listed(result) as unknown as Change[];
  const open = all.filter((one) => !one.undone && !one.undoes && one.undo?.possible);
  const id = asked?.trim() ?? "";
  if (!id) {
    if (open.length === 0) return "There is no change that can be taken back.";
    return `Which change? The newest that can be taken back:\n${open.slice(0, 5).map(line).join("\n")}\nCall undo with the change_id in front of it.`;
  }
  const change = /^(last|latest|newest|the last one)$/i.test(id) ? newest(auth, all, open) : all.find((one) => one.action_id === id || String(one.id) === id);
  if (!change) {
    throw new Told(`There is no change "${id}" among the last ${all.length}. ${open.length ? `The newest that can be taken back:\n${open.slice(0, 5).map(line).join("\n")}` : ""}`.trim());
  }
  if (!change.undo?.possible) throw new Told(`This cannot be taken back. ${WHY[change.undo?.reason ?? ""] ?? ""} Nothing was changed.`.replace("  ", " "));
  const what = did(change);
  if (onlySay) return `Taking back ${idOf(change)}, made ${time(change.at)} by ${by(change)}, ${what || "puts everything back as it was before"}. Nothing was changed yet.`;
  if (auth?.draftsOnly) {
    throw new Told(`On this connection a person takes changes back, in the interface under Changes: ${address(auth, "activity")}. It ${what}. Nothing was changed.`);
  }
  const done = await dreamFactoryFetch("POST", `system/change_log/${change.id}/undo`, { auth, query: { whole: true }, body: {} });
  if (!done.ok) {
    const reason = String(contextOf(done).reason ?? "");
    const back = contextOf(done).taken_back;
    throw new Told(`This could not be taken back. ${WHY[reason] ?? sentence(done)} ${Array.isArray(back) && back.length ? "A part of it is back already; the change log in the interface shows which." : "Nothing was changed."}`);
  }
  return `Taken back: ${change.note ? `"${change.note}", ` : "a change "}made ${time(change.at)} by ${by(change)}. This ${what || "put everything back as it was before"}.${(change.undo.removes ?? []).some((one) => one.type === "key") ? " The key does not work any more, nor does a link to it." : ""}`;
}

/**
 * The newest change, when an AI client of this account made it and it still stands. Never an older one in its place, and
 * never the work of somebody else: those need their change_id.
 */
function newest(auth: AuthContext | undefined, all: Change[], open: Change[]): Change {
  const last = all.find((one) => !ASIDE.includes(one.origin ?? ""));
  const older = (not?: Change) => {
    const rest = open.filter((one) => one !== not).slice(0, 5);
    return rest.length ? ` Older changes that can be taken back, if the user means one of them, by its change_id:\n${rest.map(line).join("\n")}` : "";
  };
  if (!last) throw new Told("There is no change that can be taken back. Nothing was changed.");
  if (last.undoes || last.undone) throw new Told(`The last change was taken back already, there is nothing after it. Nothing was changed now.${older()}`);
  const account = accountOf(auth);
  const isMine = last.origin === "ai_client" && (account === undefined || last.actor_id === undefined || last.actor_id === null || String(last.actor_id) === account);
  if (!isMine) {
    const how = last.undo?.possible ? `To take it back all the same, when the user says so: change_id "${idOf(last)}".` : "";
    throw new Told(`The newest change is not from here: ${by(last)} made it ${time(last.at)}${last.undo?.possible ? `, and taking it back ${did(last) || "puts it back as before"}` : ""}. Nothing was changed. ${how}${older(last)}`.trim());
  }
  if (!last.undo?.possible) throw new Told(`The last change cannot be taken back. ${WHY[last.undo?.reason ?? ""] ?? ""} Nothing was changed.${older()}`.replace("  ", " "));
  return last;
}
