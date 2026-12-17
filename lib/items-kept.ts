// The `items-kept` Check's comparison (#722), for lib/check-action.ts alone: an item an Agent's response lists keeps
// its id and its words in the responses of the Vertex's later Visits, until one settles it with why.

// A list of the response whose items are held: the fields that are an item's words, in the same order for every list,
// since an item may move between lists; and, with `where`, which items a later response must account for.
export interface HeldList {
  list: string;
  fields: string[];
  where?: Record<string, unknown>;
}
// The Check's own keys: the lists held, and the list of what is settled, each item with its `id` and `why`. Each path
// starts inside the response, as a `response` Check's do.
export interface ItemsKept {
  lists: HeldList[];
  settled: string;
}

// Each way `response` breaks the rule against the `earlier` responses of the same Vertex, oldest first, as a sentence
// the Agent can act on; none when it keeps every item.
export function misses(held: ItemsKept, response: unknown, earlier: unknown[]): string[] {
  return [`not built: ${held.lists.length} lists, ${earlier.length} earlier responses, ${typeof response}`];
}
