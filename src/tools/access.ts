import type { McpServer, RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { draftAccess, lookAtData, makeLive, Told, tryAccess, undo } from "../access";
import { callers, isYes, names, words } from "../access/input";
import { getAuthForSession } from "../dreamfactory";
import type { ToolTextResponse } from "../types";
import { defineTool, type RegisterToolOptions } from "./define";

/**
 * Tools for a whole job: give an app, a partner or an AI assistant access to a database, prove it, take it back. Each
 * answers in a few plain sentences, and none of them ever returns a value of a table or a key.
 */

/** A list that may come as text, as one thing or not at all; clients are told that it is a list of texts. */
const listOf = (read: (value: unknown) => string[], description: string) => z.preprocess(read, z.array(z.string())).optional().describe(description);
/** A text that may come as a number; clients are told that it is a text. */
const textOf = (description: string) => z.preprocess(words, z.string().optional()).optional().describe(description);
const yes = (description: string) => z.preprocess((value) => (value === undefined ? undefined : isYes(value)), z.boolean().optional()).optional().describe(description);
const calls = (per: string) => z.coerce.number().optional().describe(`At most so many calls per ${per}.`);

async function say(run: () => Promise<string>): Promise<ToolTextResponse> {
  try {
    return { content: [{ type: "text", text: await run() }] };
  } catch (error) {
    const text = error instanceof Told ? error.message : `This did not work, and nothing more is known than: ${error instanceof Error ? error.message.slice(0, 200) : "an unknown error"}`;
    return { content: [{ type: "text", text }], isError: true };
  }
}

const given = (args: object, ...fields: string[]): unknown => fields.map((one) => (args as Record<string, unknown>)[one]).find((one) => one !== undefined && one !== null);

/** What each tool says of itself, by whether a person makes drafts live. */
const describe = (draftsOnly: boolean): Record<string, string> => ({
  look_at_data:
    "Show what is in a connected database and who can use it: tables, columns with their type, links between tables, which " +
      "columns are personal data, what the owner of the database wrote about the columns (what a code means), which rows look delicate, " +
      "and which keys, AI agents and people can already read or change what. Reads only, and never " +
      "returns values from the tables. Without `api` it lists the databases. Not needed before draft_access when the " +
      "user has named the database and the tables.",
  draft_access:
    "Prepare access to a database for an app, a website, a partner or an AI assistant, all in one call: which tables, read only or " +
      "more, only certain rows, how many calls, which columns must never reach it. Use this instead of create_role and create_app " +
      "whenever somebody needs an API, a key or an MCP endpoint. It changes nothing. It checks everything on the server and " +
      "answers what each caller will get, who would lose something, what is not possible and what works instead, and " +
      (draftsOnly ? "the address of a page where a person looks at it and makes it live; give that address to the user. " : "a draft_id for make_live. ") +
      "Names need not be exact. Every table that is not listed is refused. Personal data is covered unless as_stored " +
      "names it. Rows marked as sealed or the like and columns nobody has decided about come first in the answer. Its first part can be passed on as it is, and it has the address of the page that shows the draft: tell the user in one or " +
      "two sentences what matters and point to that page.",
  make_live:
    "Make a draft of draft_access live, all of it or nothing. It makes the key with its rights and limits, for an AI agent also its own " +
      "MCP server, tries it with real calls and says what was not tried, and answers with what was made, the MCP address, a link that shows the key once " +
      "(never the key itself), what the calls gave, and a change_id for undo. Call it right away when the user asked for the access " +
      "to be set up, unless the draft asks for something first or says that somebody loses something: then ask the user. A draft with a decision only a " +
      "person may make is not made live; then the answer is the address to give to the user. The first part of the answer can be passed on as it is, and the page it names " +
      "shows the rest. Only what its line \"Tried\" names was tried.",
  try_access:
    "Prove what a key or an AI agent can do: real calls with its key, made by the server. It reads up to twelve tables it may read, up to three " +
      "it may not, tries one write it may not do, and names in the same line every permission it did not try, such as writing that is allowed. The answer has the status, the names of the columns and which of them do not " +
      "come as stored, never a value. A search by an exact value is checked without one. " +
      (draftsOnly ? "Use it for what is live already: a draft cannot be tried." : "make_live does this for everything it makes, so use this for a later look or for checks of your own."),
  undo:
    (draftsOnly
      ? "Say what taking back one change would do, by its change_id, and give the page where a person does it: on this connection an AI client changes nothing. "
      : "Take back everything one change did, by the change_id of make_live: keys, rights, limits and MCP servers it made are removed, what it " +
        "changed is put back as it was. The answer says what that was. It works for changes made in the DreamFactory interface as well, " +
        "and is refused when something else depends on the change by now. ") +
    "Without a change_id it changes nothing and lists the newest changes.",
});

/**
 * Registers the five tools. With `drafts_only` make_live is not offered and the others do not name it. The answer applies
 * the setting again when it has changed, and tells the client that the list is another one.
 */
export function registerAccessTools(server: McpServer, opts?: RegisterToolOptions): (draftsOnly: boolean) => void {
  let now = opts?.draftsOnly === true;
  const says = describe(now);
  const tools: Record<string, RegisteredTool | null> = {};
  tools.look_at_data = defineTool(
    server,
    opts,
    "look_at_data",
    says.look_at_data,
    {
      api: textOf("The database, by the name it has here or what people call it."),
      tables: listOf(names, "Only these tables. Left out: all of them."),
    },
    async (args, extra) =>
      say(() => {
        const api = given(args, "api", "database", "db", "service", "name");
        return lookAtData(getAuthForSession(extra.sessionId), api === undefined ? undefined : String(api), names(args.tables ?? given(args, "table")));
      }),
    { loose: true },
  );

  tools.draft_access = defineTool(
    server,
    opts,
    "draft_access",
    says.draft_access,
    {
      callers: z
        .preprocess(
          (value) => callers(value),
          z.array(
            z
              .object({
                name: z.string().optional().describe('What the key or AI agent is called, such as "Partner clinic portal". A new name makes a new one, the name of an existing one changes that one.'),
                kind: z.string().optional().describe('"key": an app, a website or a partner calls the API with a key. "ai_agent": an AI assistant such as Claude or Copilot, gets an MCP endpoint of its own.'),
                api: z.string().optional().describe("The database."),
                tables: z.array(z.string()).optional().describe('The tables it may use. One with actions of its own: "notes: read, create".'),
                actions: z.array(z.string()).optional().describe("What it may do there: read, create, change, delete. Left out: read only; a caller that is there keeps what it may do already."),
                only_rows: z
                  .array(z.string())
                  .optional()
                  .describe('Only rows that fit, one condition each: "branch.region = East", "status in (open, new)". Give the condition once; it is applied to every listed table where that is possible, and the answer says where it is not. For a caller that is there it counts in addition to the rule it has.'),
                drop_old_rule: yes("true: only_rows takes the place of the rule the caller has now, which can show it more rows. Only when the user wants that."),
                all_rows: z.array(z.string()).optional().describe("Tables to give without a condition, when the user agrees that all rows of them may be read. For a caller that is there it lifts the rule it has."),
                calls_per_minute: calls("minute"),
                calls_per_hour: calls("hour"),
                calls_per_day: calls("day"),
                as_stored: z.array(z.string()).optional().describe('Columns with personal data it gets as they are, because the user said so: "borrower.name". A person has to decide that, and the answer then has the ways on.'),
                covered: z.array(z.string()).optional().describe("Personal data it gets with a placeholder in place of the value, which needs no mention here. For any other column it means held_back."),
                held_back: z.array(z.string()).optional().describe('Columns the user said must never reach it: "borrower.tax_id". Name none on your own: what is personal is covered anyway, and a report or app that needs only some fields chooses them in its calls (fields=...), which is no reason to hold back the others. One that would come as stored otherwise is a decision of a person, and the answer then has the ways on.'),
                take_away: z.array(z.string()).optional().describe("For a caller that is there: tables it loses."),
                why: z.string().optional().describe("Why it gets personal data as stored, in the words of the user."),
              })
              .passthrough(),
          ),
        )
        .describe("Who gets access. One entry for each key or AI agent and database."),
      purpose: textOf("What it is for, in one short sentence, with how often it is fetched, whether only new or changed rows are wanted, and until when, if the user said so. It is kept with the change."),
    },
    async (args, extra) =>
      say(() => {
        const wanted = args.callers.length > 0 ? callers(args.callers) : callers(undefined, args as Record<string, unknown>);
        if (wanted.length === 0) {
          throw new Told('callers is missing. For example: {"callers":[{"name":"Partner portal","kind":"key","api":"claims","tables":["claims","providers"],"actions":["read"]}]}');
        }
        return draftAccess(getAuthForSession(extra.sessionId), wanted, args.purpose?.trim() ?? "");
      }),
    { loose: true },
  );

  tools.make_live = defineTool(
    server,
    opts,
    "make_live",
    says.make_live,
    {
      draft_id: textOf('The id draft_access answered with, such as "d-3f9a…". Left out: the last draft of this session.'),
      part_now: yes("Only for a draft with columns a person has to decide about. true: everything else is live at once and the rest goes to a person. Left out: nothing is live before the person makes it live."),
    },
    async (args, extra) =>
      say(() => {
        const id = given(args, "draft_id", "id", "draft");
        return makeLive(getAuthForSession(extra.sessionId), id === undefined ? undefined : String(id), args.part_now === true);
      }),
    { loose: true },
  );

  tools.try_access = defineTool(
    server,
    opts,
    "try_access",
    says.try_access,
    {
      caller: textOf("The key or AI agent, by its name."),
      checks: listOf(names, 'Only these calls, such as "read members", "delete from claims" or "search members by phone". Nothing is written by them.'),
    },
    async (args, extra) =>
      say(() => tryAccess(getAuthForSession(extra.sessionId), String(given(args, "caller", "name", "key", "agent") ?? ""), names(args.checks))),
    { loose: true },
  );

  tools.undo = defineTool(
    server,
    opts,
    "undo",
    says.undo,
    {
      change_id: textOf('The id of the change. "last" is the newest change on the server, and only when it was made by an AI client for your account.'),
      only_say: yes("true: only say what it would take back."),
    },
    async (args, extra) =>
      say(() => {
        const id = given(args, "change_id", "id", "change");
        return undo(getAuthForSession(extra.sessionId), id === undefined ? undefined : String(id), args.only_say === true);
      }),
    { loose: true },
  );

  if (tools.make_live) tools.make_live.enabled = !now;
  return (draftsOnly) => {
    if (draftsOnly === now) return;
    now = draftsOnly;
    for (const [name, text] of Object.entries(describe(now))) if (tools[name]) tools[name].description = text;
    if (tools.make_live) tools.make_live.enabled = !now;
    server.sendToolListChanged();
  };
}
