import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { budget, compactAt, reason, wrongSettings } from '../src/settings.ts';

afterEach(() => {
  delete process.env.DREXPACTOR_AT;
  delete process.env.DREXPACTOR_KEEP;
});

test('DREXPACTOR_AT is a token count, or a percentage of the window that is never under the default', () => {
  assert.deepEqual(compactAt(1_000_000), { tokens: 180_000, by: 'DREXPACTOR_AT=180000, the default' });
  for (const [set, window, tokens, by] of [
    ['300000', 1_000_000, 300_000, 'DREXPACTOR_AT=300000'],
    ['2000', 200_000, 2000, 'DREXPACTOR_AT=2000'],
    ['0', 1_000_000, 0, 'DREXPACTOR_AT=0'],
    ['40%', 1_000_000, 400_000, 'DREXPACTOR_AT=40%'],
    ['40%', 200_000, 180_000, 'DREXPACTOR_AT=40%, minimum 180000'],
    ['0%', 1_000_000, 0, 'DREXPACTOR_AT=0%'],
  ] as const) {
    process.env.DREXPACTOR_AT = set;
    assert.deepEqual(compactAt(window), { tokens, by });
    assert.deepEqual(wrongSettings(), []);
  }
  process.env.DREXPACTOR_AT = '40%';
  assert.equal(budget(1_000_000), 0.35 * 400_000);
  process.env.DREXPACTOR_AT = '0';
  assert.equal(budget(1_000_000), 350_000);
});

test('a setting that cannot be used is said to be, and the default is used', () => {
  for (const set of ['300k', '-1', '150%', 'half', '0.4']) {
    process.env.DREXPACTOR_AT = set;
    assert.equal(compactAt(1_000_000).tokens, 180_000);
    assert.match(wrongSettings()[0], new RegExp(`^DREXPACTOR_AT="${set}" is not valid, so the default 180000 is used\\..* 300000 .* 40%\\.$`));
  }
  delete process.env.DREXPACTOR_AT;
  process.env.DREXPACTOR_KEEP = '35%';
  assert.equal(budget(200_000), 0.35 * 180_000);
  assert.deepEqual(wrongSettings(), ['DREXPACTOR_KEEP="35%" is not valid, so the default 0.35 is used. Use a share from 0 to 1, like 0.35.']);
});

test('the reason gives the context, its share of the window and the setting', () => {
  assert.equal(reason(402_300, 1_000_000, 'DREXPACTOR_AT=40%'), 'Compacted at 402K tokens, 40% of the 1M window (DREXPACTOR_AT=40%)');
});
