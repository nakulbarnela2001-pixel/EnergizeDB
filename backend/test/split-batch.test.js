const test = require('node:test');
const assert = require('node:assert');
const { parseStatement } = require('../src/services/party-statement');

const lines = [
  '10380027 TOPENZO TAB 10 JB 5128 22/04/26 CU M02AEA 1 194.06 194.06 0.00',
  '10380027 TOPENZO TAB 10 JB 2871 13/04/26 CU M02AEA 1 194.06 194.06 0.00',
  '10380027 TOPENZO TAB 10 JB 5373 23/04/26 CU M02AEA 2 194.06 388.12 0.00',
  '10380027 TOPENZO TAB 10 JB 6381 28/04/26 CU M02AEA 2 194.06 388.12 0.00',
  '10380027 TOPENZO TAB 10 JB 5557 24/04/26 CU M02AEA 10 1 194.06 1940.60 0.00',
  '10380027 TOPENZO TAB 10 JB 5600 25/04/26 CUM02AEA 3 194.06 582.18 0.00',
];
const run = (rows, total) => parseStatement(['TEST AGENCY,NAGPUR', 'Customer-Wise Product-Wise Sales From : 01/04/2026 To : 30/04/2026',
  'Customer: [C1] TEST MEDICAL', ...rows, `Grand Total : ${total} 0.00`].join('\n'));

test('batch numbers printed with a gap are read with all quantities', () => {
  const r = run(lines, '3687.14');
  assert.deepStrictEqual(r.issues, []);
  assert.strictEqual(r.rows.length, 6);
  assert.ok(r.rows.every((x) => x.batch === 'CUM02AEA'));
  assert.deepStrictEqual([r.rows[4].qty, r.rows[4].freeQty, r.rows[4].value], [10, 1, 1940.6]);
});
test('a missing row is still caught', () => assert.notStrictEqual(run(lines.slice(1), '3687.14').status, 'verified'));

test('stray marks after the batch are ignored and the line is kept', () => {
  const r = run([
    '10380024 PREGAWELL TAB 10 JB 50523 27/10/26 CUM01AMB . 1 175.22 175.22 0.00',
    '10380036 AXAGIC GEL 30*GM JB 50519 27/10/26 CUM02AHB . 5 187.43 937.15 0.00',
    '10380036 AXAGIC GEL 30*GM JB 50116 26/10/26 CUM02AHB - 5 1 187.43 937.15 0.00',
  ], '2049.52');
  assert.deepStrictEqual(r.issues, []);
  assert.deepStrictEqual(r.rows.map((x) => [x.batch, x.qty, x.freeQty]), [['CUM01AMB', 1, 0], ['CUM02AHB', 5, 0], ['CUM02AHB', 5, 1]]);
});
