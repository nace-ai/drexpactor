import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { cases } from '../python/tests/parity.ts';

test('the cases the Python port is checked against are what this core gives (else: node python/tests/parity.ts)', async () => {
  const saved = JSON.parse(readFileSync(new URL('../python/tests/parity.json', import.meta.url), 'utf8'));
  assert.deepEqual(JSON.parse(JSON.stringify(await cases())), saved);
});
