import type { Draft } from "./drafts";
import { fold, parseTable } from "./names";
import type { PlannedCaller, Wanted, Wish } from "./plan";

/**
 * A draft with something a person has to decide, in two: what can be live at once, and the rest. The first part never
 * gives more than was asked for: a column that must not come as stored takes its table along to the rest, and one that
 * is to come as stored comes as the server gives it until a person decides.
 */
export interface Parts {
  now: Wanted[];
  rest: Wanted[];
}

const named = (one: Wish) => `${one.table}.${one.column}`;

export function partsOf(draft: Pick<Draft, "wanted" | "against" | "callers" | "wishes">): Parts {
  const now: Wanted[] = [];
  const rest: Wanted[] = [];
  draft.wanted.forEach((want, i) => {
    const mine = draft.against.filter((one) => one.from === i);
    if (mine.length === 0) return void now.push(want);
    const caller = draft.callers.find((one) => one.ref === mine[0].role) as PlannedCaller;
    const planned = caller.apis.find((one) => one.api === mine[0].service)?.tables ?? [];
    const closed = new Set(mine.filter((one) => !one.real).map((one) => one.table));
    const settled = draft.wishes.filter((one) => one.from === i && !mine.includes(one) && !closed.has(one.table));
    const of = (field: Wish["field"], all: readonly Wish[]) => [...new Set(all.filter((one) => one.field === field).map(named))];
    const isClosed = (given: string) => [...closed].some((table) => fold(table) === fold(given) || fold(table) === fold(given.replace(/^.*\./, "")));
    const given = (isLater: boolean) => planned.filter((one) => one.can && closed.has(one.table) === isLater).map((one) => `${one.table}: ${[...one.can].map((letter) => ACTIONS[letter]).join(", ")}`);
    const [tables, later] = [given(false), given(true)];
    if (tables.length === 0 && want.take_away.length === 0) return void rest.push(want);
    now.push({
      ...want,
      tables,
      as_stored: of("as_stored", settled),
      covered: of("covered", settled),
      held_back: of("held_back", settled),
      all_rows: want.all_rows.filter((one) => !isClosed(parseTable(one).table)),
    });
    rest.push({
      name: want.name,
      kind: want.kind,
      api: want.api,
      why: want.why,
      actions: [],
      tables: later,
      only_rows: later.length ? want.only_rows : [],
      drop_old_rule: want.drop_old_rule,
      all_rows: want.all_rows.filter((one) => isClosed(parseTable(one).table)),
      as_stored: of("as_stored", mine),
      covered: of("covered", draft.wishes.filter((one) => one.from === i && (mine.includes(one) || closed.has(one.table)))),
      held_back: of("held_back", draft.wishes.filter((one) => one.from === i && (mine.includes(one) || closed.has(one.table)))),
      take_away: [],
    });
  });
  return { now, rest };
}

const ACTIONS: Record<string, string> = { r: "read", c: "create", u: "change", d: "delete" };

/** Whether something of it can be live before a person decides. */
export const isDivisible = (draft: Pick<Draft, "wanted" | "against" | "callers" | "wishes">): boolean => draft.against.length > 0 && partsOf(draft).now.length > 0;
