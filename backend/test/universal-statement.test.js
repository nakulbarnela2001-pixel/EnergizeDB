const test = require('node:test');
const assert = require('node:assert');
const { parseUniversal } = require('../src/services/universal-statement');

const head = ['NEW AGENCY', 'MAIN ROAD, LATUR', 'Party wise sales 01/11/2026 To 30/11/2026',
  'Bill Date Product Batch Qty Free Rate Value'];
const body = ['SHREE MEDICAL', 'A-101 03/11 CALCI TAB AB123 10 2 50.00 500.00', 'A-102 04-Nov-26 IRON SYP CD456 3 80.00 240.00',
  'Total for SHREE MEDICAL 740.00', 'OM CHEMIST', 'A-103 05/11/2026 CALCI TAB AB123 -1 50.00 -50.00', 'Total for OM CHEMIST -50.00'];
const run = (b = body, grand = 'Grand Total 690.00') => parseUniversal([...head, ...b, grand].join('\n'));

test('reads an unknown layout, blank Free column and returns included', () => {
  const r = run();
  assert.deepStrictEqual(r.issues, []);
  assert.strictEqual(r.rows.length, 3);
  assert.deepStrictEqual([r.rows[1].qty, r.rows[1].freeQty, r.rows[1].product, r.rows[1].customer], [3, 0, 'IRON SYP', 'SHREE MEDICAL']);
});
test('rejects a changed amount', () => assert.ok(!run(body.map((l) => l.replace('240.00', '241.00'))).verified));
test('rejects a dropped row', () => assert.ok(!run(body.filter((l) => !l.startsWith('A-102'))).verified));
test('rejects a wrong grand total', () => assert.ok(!run(body, 'Grand Total 700.00').verified));
test('rejects a missing grand total', () => assert.ok(!run(body, '').verified));
test('rejects a date outside the period', () => assert.ok(!run(body.map((l) => l.replace('03/11', '03/12'))).verified));
test('reports a figure line without a date', () => assert.ok(!run([...body, 'CALCI TAB 5 250.00']).verified));
test('random statements: every row and paisa is kept', () => {
  let seed = 7;
  const rnd = (n) => (seed = (seed * 16807) % 2147483647) % n;
  for (let file = 0; file < 500; file += 1) {
    const lines = []; let total = 0; let count = 0;
    for (let p = 0; p <= rnd(5); p += 1) {
      lines.push(`PARTY ${'ABCDE'[p]} MEDICAL`); let sub = 0;
      for (let i = 0; i <= rnd(8); i += 1) {
        const qty = 1 + rnd(50); const rate = 100 + rnd(90000); const free = rnd(2) ? 1 + rnd(5) : '';
        lines.push(`B-${100 + count} ${1 + rnd(28)}/11 ITEM ${rnd(9)} TAB BT${1000 + rnd(999)} ${qty} ${free} ${(rate / 100).toFixed(2)} ${(qty * rate / 100).toFixed(2)}`);
        sub += qty * rate; count += 1;
      }
      lines.push(`Total for party ${(sub / 100).toFixed(2)}`); total += sub;
    }
    const r = run(lines, `Grand Total ${(total / 100).toFixed(2)}`);
    assert.deepStrictEqual(r.issues, []);
    assert.strictEqual(r.rows.length, count);
    assert.strictEqual(r.rows.reduce((s, x) => s + Math.round(x.value * 100), 0), total);
  }
});
