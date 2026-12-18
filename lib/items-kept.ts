// The `items-kept` Check's comparison (#722), for lib/check-action.ts alone: an item an Agent's response lists keeps
// its id and its words in the responses of the Vertex's later Visits, until one settles it with why. A response the
// Check refused lists no item: it posted no batch, though the next Visit's Brief still shows it.
import { isDeepStrictEqual } from 'node:util';
import * as checks from './checks.ts';
import * as referencePaths from './reference-paths.ts';

// A list of the response whose items are held: the fields that are an item's words, in the same order for every list,
// since an item may move between lists; and, with `where`, which items a later response must account for. A list named
// twice holds the items either `where` takes, by the first one's fields.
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

type Item = Record<string, unknown> & { id: string };
// An item as a response lists it: its words as compared, the sentence's copy of it, and whether a later response must
// account for it.
interface Listed {
  id: string;
  words: unknown;
  shown: string;
  owed: boolean;
}

const itemsAt = (response: unknown, path: string) => (referencePaths.read(response, path) ?? []) as Item[];

// A field's value as compared: each string in it as the `repeat` Check reads one, so a moved line is no other item.
function comparable(value: unknown): unknown {
  if (typeof value === 'string') return checks.normalise(value);
  if (Array.isArray(value)) return value.map(comparable);
  if (!referencePaths.isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, comparable(each)]));
}

// The items of the held lists, each once, though two held lists may name one list.
function listedIn({ lists }: ItemsKept, response: unknown): Listed[] {
  const listed = new Map<Item, Listed>();
  for (const { list, fields, where = {} } of lists) {
    for (const item of itemsAt(response, list)) {
      const owed = checks.matches(item, where);
      const seen = listed.get(item);
      if (seen) seen.owed ||= owed;
      else
        listed.set(item, {
          id: item.id,
          words: fields.map((field) => comparable(item[field])),
          shown: JSON.stringify(Object.fromEntries(['id', ...fields].map((field) => [field, item[field]]))),
          owed,
        });
    }
  }
  return [...listed.values()];
}

// The item of `known` that `item` lists again under a second id. Two that one response lists in the same words are two
// places, so `known` holds earlier responses alone.
const originalOf = (item: Listed, known: Map<string, Listed>) =>
  known.has(item.id) ? undefined : [...known.values()].find(({ words }) => isDeepStrictEqual(words, item.words));

// Every item the accepted responses listed, by id.
function firstListed(held: ItemsKept, accepted: unknown[]) {
  const first = new Map<string, Listed>();
  for (const response of accepted) {
    for (const item of listedIn(held, response)) {
      const seen = first.get(item.id);
      if (seen) seen.owed ||= item.owed;
      else first.set(item.id, item);
    }
  }
  return first;
}

const numberOf = (id: string) => Number(/\d+$/.exec(id)?.[0] ?? 0);

// Each way `response` breaks the rule against the `earlier` responses of the same Vertex, oldest first, as a sentence
// the Agent can act on; none when it keeps every item. gg reads back no Check's result of an earlier Visit, so each
// earlier response is judged again here, by today's rule and lists, and one that fails is left out.
export function misses(held: ItemsKept, response: unknown, earlier: unknown[]): string[] {
  const accepted: unknown[] = [];
  for (const each of earlier) if (!missesAfter(held, each, accepted).length) accepted.push(each);
  return missesAfter(held, response, accepted);
}

function missesAfter(held: ItemsKept, response: unknown, accepted: unknown[]): string[] {
  const known = firstListed(held, accepted);
  const open = listedIn(held, response);
  const settled = itemsAt(response, held.settled);
  const ids = [...open, ...settled].map(({ id }) => id);
  const used = accepted.flatMap((each) => [...listedIn(held, each), ...itemsAt(each, held.settled)]);
  const last = Math.max(0, ...used.map(({ id }) => numberOf(id)));

  const copied = open.flatMap((item) => {
    const original = originalOf(item, known)?.id;
    if (!original) return [];
    if (!ids.includes(original)) return [`${original} came back as ${item.id}. Return it as ${original}.`];
    return [`${item.id} repeats ${original}. Leave ${item.id} out or, if it is another item, say how in its words.`];
  });
  const changed = [...known.values()].flatMap(({ id, words, shown, owed }) => {
    const now = open.find((item) => item.id === id);
    if (now && isDeepStrictEqual(now.words, words)) return [];
    if (now && owed) return [`${id} is not as it was. Return it unchanged: ${shown}`];
    if (now)
      return [
        `${id} was another item: ${shown}. Return that one unchanged, ` +
          `or give the new one an id that ends in a number after ${last}.`,
      ];
    if (!owed || ids.includes(id)) return [];
    if (open.some((item) => originalOf(item, known)?.id === id)) return [];
    return [`${id} is missing. Return it as it was, or in ${held.settled} with why: ${shown}`];
  });
  // An open item under an id that no item had is new, though a response settled the id; so is a copy whose earlier item
  // the response also lists, since it may be another item. A settled id may have any number: it may be a second id that
  // the Check refused.
  const isNew = (id: string) =>
    open.some((item) => {
      const original = originalOf(item, known)?.id;
      return item.id === id && !known.has(id) && (!original || ids.includes(original));
    });
  const misnumbered = [...new Set(ids)].flatMap((id) => {
    const times = ids.filter((other) => other === id).length;
    return [
      ...(times > 1 ? [`${id} is listed ${times} times. List it once.`] : []),
      ...(isNew(id) && numberOf(id) <= last ? [`${id} is new, so its id must end in a number after ${last}.`] : []),
    ];
  });
  const unexplained = settled.filter(({ why }) => !String(why).trim()).map(({ id }) => `${id} is settled with no why.`);
  return [...copied, ...changed, ...misnumbered, ...unexplained];
}
