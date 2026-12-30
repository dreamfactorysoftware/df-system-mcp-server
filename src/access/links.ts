import type { Structure } from "./facts";
import { and } from "./names";

/**
 * Linked records in one call. DreamFactory gives the rows of a table together with the records that are one link away
 * (`related`), with chosen columns of both (`fields`, `<link>.fields`). A link of a link does not come along.
 */
export interface LinkedCall {
  path: string;
  table: string;
  along: string[];
}

const MOST_CALLS = 3;
const MOST_ALONG = 4;

/**
 * The fewest calls that bring the tables of a caller together. `real` says whether it gets a column as stored: over a link
 * with a covered end no record comes along.
 */
export function linkedCalls(api: string, tables: readonly string[], structure: ReadonlyMap<string, Structure>, columns: (table: string) => string[], real: (table: string, column: string) => boolean): LinkedCall[] {
  const links = new Map(
    tables.map((table) => {
      const by = new Map<string, string>();
      for (const one of structure.get(table)?.related ?? []) {
        const works = one.table !== table && tables.includes(one.table) && one.column && one.refColumn && real(table, one.column) && real(one.table, one.refColumn);
        if (works && !by.has(one.table)) by.set(one.table, one.name);
      }
      return [table, by] as const;
    }),
  );
  const open = new Set(tables);
  const out: LinkedCall[] = [];
  while (open.size > 0 && out.length < MOST_CALLS) {
    const gain = (table: string) => (links.get(table)!.size === 0 ? 0 : [table, ...links.get(table)!.keys()].filter((one) => open.has(one)).length);
    const [best] = [...tables].sort((a, b) => gain(b) - gain(a));
    if (!best || gain(best) === 0) break;
    const along = [...links.get(best)!].sort(([a], [b]) => Number(open.has(b)) - Number(open.has(a))).slice(0, MOST_ALONG);
    out.push({ table: best, along: along.map(([table]) => table), path: address(api, best, along, (table, most) => columns(table).filter((one) => real(table, one)).slice(0, most)) });
    for (const one of [best, ...along.map(([table]) => table)]) open.delete(one);
  }
  return out;
}

function address(api: string, table: string, along: [string, string][], columns: (table: string, most: number) => string[]): string {
  const list = (all: string[]) => all.map(encodeURIComponent).join(",");
  const query = [`fields=${list(columns(table, 3))}`, `related=${list(along.map(([, name]) => name))}`];
  // A name with other signs cannot stand before ".fields": it would not arrive as it is.
  const plain = along.find(([, name]) => /^\w+$/.test(name));
  if (plain) query.push(`${plain[1]}.fields=${list(columns(plain[0], 2))}`);
  return `/api/v2/${encodeURIComponent(api)}/_table/${encodeURIComponent(table)}?${query.join("&")}`;
}

export const linkedWords = (calls: readonly LinkedCall[]): string =>
  `Linked records come in one call, and each call chooses its columns: ${calls.map(({ path, table, along }) => `GET ${path} gives ${table} with its ${and(along)}`).join("; ")}. The columns there are an example; without them all it may get come. ` +
  "Only records one link away come along, and a link to a table it may not read is refused. Over MCP get_table_data takes related as well.";

/** What a person can make in the API Builder of the interface, as far as it goes. */
export const BUILDER =
  "One address of its own for this can be made by a person in the interface under API Builder, not by these tools: one table with ticked columns, and the tables directly linked to it, which come with all columns the caller may get. " +
  "More tables need a second step, written there as text. The key then needs access to that new API as well, and its rights on the tables still count.";
