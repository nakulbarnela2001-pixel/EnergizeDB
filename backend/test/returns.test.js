const test = require('node:test');
const assert = require('node:assert');
const { extractStatementSheets } = require('../src/services/pdf-extraction');

const run = (rows, sub, grand) => extractStatementSheets([{ name: 'Report', rows: [
  'TEST AGENCY,NAGPUR', 'Customer-Wise Product-Wise Sales From : 01/09/2026 To : 30/09/2026', 'Customer: [A396] TEST MEDICAL',
  ...rows, `Total: ${sub} 0.00`, `Grand Total : ${grand} 0.00`].map((line) => [line]) }]);
const sale = '10380015 BONULTRA D3 TAB 10 JB 38001 02/09/26 CUM01AKA 4 162.32 649.28 0.00';
const back = '10380015 BONULTRA D3 TAB 10 JB 38690 08/09/26 CUM01AKA -2 126.43 -252.86 0.00';

test('return lines reduce the totals and stay valid', () => {
  const r = run([sale, back], '396.42', '396.42');
  assert.strictEqual(r.invalidRowCount, 0);
  assert.deepStrictEqual(r.rows.map((x) => [x.quantity, x.amount]), [[4, 649.28], [-2, -252.86]]);
  assert.strictEqual(r.parsedAmountTotal, 396.42);
});
test('a customer with only a return has a negative total', () => {
  assert.strictEqual(run([back], '-252.86', '-252.86').parsedAmountTotal, -252.86);
});
test('a wrong total is flagged, so it is not saved without approval', () => assert.ok(run([sale], '396.42', '396.42').totalMismatch));
