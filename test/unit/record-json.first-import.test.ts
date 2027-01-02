// Each test file runs in a process of its own in the full and changed stages, so this file's import of
// lib/record-json.ts is the first of the lib/record.ts <-> lib/record-json.ts cycle there. Importing any other
// project module above it, or in this file at all, removes what it shows. In the coverage stage, which runs
// test/unit/ in one process, it passes whatever the load order (#761).
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('lib/record-json.ts loads as the first module of its process', async () => {
  const recordJson = await import('../../lib/record-json.ts');
  assert.equal(typeof recordJson.RECORD_SCHEMA_VERSION, 'number');
});
