// Each way a ticket_resumed row is one gg's read refuses or cannot use, by what is wrong with it: one per column that
// eventLog copies and per field it saves, as the SQL assignment that plants it over a saved row.
import * as eventRead from '../../lib/event-read.ts';
import * as events from '../../lib/events.ts';

export const ROW_CORRUPTIONS: Record<string, string> = {
  ...Object.fromEntries(
    eventRead.COLUMNS.map((column) => [`its ${column} column`, `${column} = ${column === 'ticket' ? 99 : "'other'"}`]),
  ),
  ...Object.fromEntries(
    ['schemaVersion', 'time', 'type', ...Object.keys(events.LIFECYCLE.ticket_resumed)].map((key) => [
      `no ${key} field`,
      `json = json_remove(json, '$.${key}')`,
    ]),
  ),
  'a head that is not a string': `json = json_set(json, '$.head', 5)`,
  'a null head': `json = json_set(json, '$.head', json('null'))`,
  'an undeclared field': `json = json_set(json, '$.extra', 1)`,
  'JSON that does not parse': `json = substr(json, 1, length(json) - 1)`,
};
