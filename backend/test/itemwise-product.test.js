const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { parseProductWise } = require('../src/services/itemwise-product-statement');

const text = fs.readFileSync(path.join(__dirname, 'fixtures', 'matoshree-mar26-layout.txt'), 'utf8');
const lines = () => text.split('\n').map((l) => l.replace(/\s+/g, ' ').trim());
const run = (arr) => parseProductWise(arr.join('\n'));
const at = (arr, prefix) => arr.findIndex((l) => l.startsWith(prefix));

test('March layout reads fully and matches the printed Grand Total', () => {
  const r = run(lines());
  assert.strictEqual(r.status, 'verified');
  assert.deepStrictEqual(r.issues, []);
  assert.strictEqual(r.rows.length, 37);
  assert.strictEqual(r.rows.filter((x) => x.docType === 'STOCK-ADJ').length, 5);
  assert.strictEqual(+r.rows.reduce((s, x) => s + x.value, 0).toFixed(2), 61073.98);
  assert.strictEqual(r.grandTotal, 61073.98);
  assert.strictEqual(r.periodFrom, '2026-03-01');
  assert.match(r.statementNotes.join(' '), /5 STOCK ADJUSTMENT/);
});

test('changed amount, dropped row and date outside the period are rejected', () => {
  const a = lines(); a[at(a, 'AR-39656')] = a[at(a, 'AR-39656')].replace('345.72', '345.70');
  assert.strictEqual(run(a).status, 'needs_review');
  const b = lines().filter((l) => !l.startsWith('AR-39656'));
  assert.strictEqual(run(b).status, 'needs_review');
  const c = lines(); c[at(c, 'AR-39656')] = c[at(c, 'AR-39656')].replace(' 10/03 ', ' 10/04 ');
  assert.ok(run(c).issues.some((i) => /not a valid date inside/.test(i)));
});

test('an unreadable bill line is reported and does not swallow the next lines', () => {
  const a = lines(); a[at(a, 'AR-41415')] += ' ZZZ junk';
  const r = run(a);
  assert.strictEqual(r.status, 'needs_review');
  assert.ok(r.issues[0].includes('AR-41415'));
  assert.strictEqual(r.rows.length, 36);
});

// ---- same template, different data ----
const header = ['SOME NEW STOCKIST', 'C/O X HOSPITAL, NANDED', 'Itemwise-Billwise : ENERGIZE PHARMACEUTICAL (P)LTD : 01/11/2026 To 30/11/2026 Page : 1',
  'Bill No. Date Name of Customer Place Batch Qty Free Value'];
const build = (body, grand) => [...header, ...body, `Grand Total ${grand}`];

test('new batch formats, years in dates, returns and a product without pack', () => {
  const r = run(build([
    'ZETAFLEX GEL 15GM',
    'XA-00012 03/11/2026 dr. patil medical store NANDED ABCD-123456 4 1 400.00',
    'XA-00013 05/11/26 NEW LIFE MEDICAL 2ND FLOOR NANDED QWE12RT 2 - 200.00',
    'XA-00014 07/11 NEW LIFE MEDICAL 2ND FLOOR NANDED QWE12RT -1 - -100.00',
    'Total for ZETAFLEX GEL 15GM 5 1 500.00',
    'VITAPLUS',
    'XA-00020 09/11 SHRI SAI AGENCY NANDEDQWE12RT 10 2 1000.00',
    'Total for VITAPLUS 10 2 1000.00',
  ], '1500.00'));
  assert.deepStrictEqual(r.issues, []);
  assert.strictEqual(r.status, 'verified');
  assert.strictEqual(r.rows.length, 4);
  assert.strictEqual(r.rows[0].batch, 'ABCD-123456');
  assert.strictEqual(r.rows[3].product, 'VITAPLUS');
  assert.strictEqual(r.rows[3].pack, null);
  assert.strictEqual(r.rows[3].batch, 'QWE12RT'); // glued to the place, learned from the other lines
  assert.ok(r.statementNotes.some((w) => /negative/.test(w)));
});

test('unclear batch or a wrong total is reported, never guessed', () => {
  const noBatch = run(build(['P TAB 10T', 'XA-1001 03/11 SOME SHOP NANDED 4 - 400.00', 'Total for P TAB 10T 4 - 400.00'], '400.00'));
  assert.strictEqual(noBatch.status, 'needs_review');
  assert.ok(noBatch.issues.some((i) => /batch not found/.test(i)));
  const wrong = run(build(['P TAB 10T', 'XA-1001 03/11 SOME SHOP NANDED AB12CD 4 - 400.00', 'Total for P TAB 10T 4 - 400.00'], '999.00'));
  assert.strictEqual(wrong.status, 'needs_review');
  assert.ok(wrong.issues.some((i) => /Grand total/.test(i)));
});

test('page header repeated in the middle of a product is ignored', () => {
  const r = run(build([
    'P TAB 10T',
    'XA-1001 03/11 SOME SHOP NANDED AB12CD 4 - 400.00',
    'SOME NEW STOCKIST', 'C/O X HOSPITAL, NANDED',
    'Itemwise-Billwise : ENERGIZE PHARMACEUTICAL (P)LTD : 01/11/2026 To 30/11/2026 Page : 2',
    'Bill No. Date Name of Customer Place Batch Qty Free Value',
    'XA-1002 04/11 OTHER SHOP NANDED AB12CD 1 - 100.00',
    'Total for P TAB 10T 5 - 500.00',
  ], '500.00'));
  assert.deepStrictEqual(r.issues, []);
  assert.strictEqual(r.rows.length, 2);
});

test('"Itemwise-Billwise Details : ALL_ITEMS" header is read, and ALL_ITEMS is not stored as the company', () => {
  const { parseItemwise } = require('../src/services/itemwise-statement');
  const r = parseItemwise([
    'MATOSHREE ENTERPRISES', 'C/O BAHETI HOSPITAL, LATUR',
    'Itemwise-Billwise Details : ALL_ITEMS : 01/05/2026 To 31/05/2026 Page : 1',
    'AHMEDPUR', 'VIHIT MEDICAL AND GENERAL STORES',
    'TC-01041 30/05 TOPENZO TAB CUM02AEA 254.71 194.06 10 2 1940.60',
    'Total for VIHIT MEDICAL AND GENERAL STORES 1,940.60',
    'AHMEDPUR 1940.60', 'Grand Total 1,940.60',
  ].join('\n'));
  assert.deepStrictEqual(r.issues, []);
  assert.strictEqual(r.status, 'verified');
  assert.strictEqual(r.periodTo, '2026-05-31');
  assert.strictEqual(r.agencyName, null);
});

test('batch codes with a dash after the digits (AS2605-033) are read, also when glued to the place', () => {
  const r = run(build([
    'COLLESTA SACHET 12G 12G',
    'TC-02242 04/11 C-VIVEK AUSHDHALYA LATUR D-G LATUR AS2605-033 5.0 - 500.00',
    'TR-14136 12/11 THE SPINE PHARMA TILAK NAGAR LATURAS2605-033 50.0 10.0 5000.00',
    'Total for COLLESTA SACHET 12G 12G 55.0 10.0 5500.00',
  ], '5500.00'));
  assert.deepStrictEqual(r.issues, []);
  assert.deepStrictEqual(r.rows.map((x) => x.batch), ['AS2605-033', 'AS2605-033']);
  assert.strictEqual(r.rows[1].customerName, 'THE SPINE PHARMA TILAK NAGAR LATUR');
});

test('area/customer layout with "Qty Free Rate Value" columns, a Packing column and bill numbers without a dash', () => {
  const { parseItemwise } = require('../src/services/itemwise-statement');
  const r = parseItemwise([
    'MANOJ MEDICAL & GEN STORES', 'D1/3530/4,MAHESHWARI HEIGHTS,DAVA BAZAR, LATUR',
    'Itemwise-Billwise : ENERGIZE PHARMACEUTICLAS PVT L : 01/05/2025 To 31/05/2025 Page : 1',
    'Bill No. Bill Product Name Packing Batch Qty Free Rate Value', 'Date', 'LATUR',
    'APURVA MEDICAL STORES, LATUR LATUR',
    'RMM03060 19/05 COLLESTA SACHET 10S FG25014 100 10 73.90 7390.00',
    'Total for APURVA MEDICAL STORES, LATUR 7390.00',
    'ONKAR MEDICAL AND GEN. STORES, LATU LATUR',
    'UPI00255 07/05 FULLEST GOLD CAP 10S CD-240942A 1 164.29 164.29',
    'Total for ONKAR MEDICAL AND GEN. STORES, LATU 164.29',
    'Total for LATUR 7554.29', 'Grand Total 7,554.29',
  ].join('\n'));
  assert.deepStrictEqual(r.issues, []);
  assert.strictEqual(r.status, 'verified');
  assert.deepStrictEqual(r.rows.map((x) => [x.docNo, x.product, x.pack, x.qty, x.freeQty, x.rate, x.value]),
    [['RMM03060', 'COLLESTA SACHET', '10S', 100, 10, 73.9, 7390], ['UPI00255', 'FULLEST GOLD CAP', '10S', 1, 0, 164.29, 164.29]]);
});

test('Manoj layout: free-only line with a rate, "8 S" pack, and an unreadable bill line is never taken as a customer name', () => {
  const { parseItemwise } = require('../src/services/itemwise-statement');
  const head = ['MANOJ MEDICAL & GEN STORES', 'D1/3530/4,MAHESHWARI HEIGHTS,DAVA BAZAR, LATUR',
    'Itemwise-Billwise : ENERGIZE PHARMACEUTICLAS PVT L : 01/11/2025 To 30/11/2025 Page : 1',
    'Bill No. Bill Product Name Packing Batch Qty Free Rate Value', 'Date', 'LATUR'];
  const spine = ['THE SPINE PHARMA',
    'RMM15845 21/11 ARTHRASPAZ-4 10S CUM01ADA 70 14 172.86 12100.20',
    'RMM15845 21/11 COLLESTA SACHET 10S FGP25029 0 2 73.90 -',
    'RMM15845 21/11 BONULTRA-60K 8 S PZ15AI03 30 6 196.93 5907.90',
    'Total for THE SPINE PHARMA 18,008.10'];
  const tail = ['Total for LATUR 18,008.10', 'Grand Total 18,008.10'];
  const ok = parseItemwise([...head, ...spine, ...tail].join('\n'));
  assert.deepStrictEqual(ok.issues, []);
  assert.strictEqual(ok.status, 'verified');
  assert.deepStrictEqual(ok.rows.map((x) => [x.customerName, x.pack, x.freeQty]), [['THE SPINE PHARMA', '10S', 14], ['THE SPINE PHARMA', '10S', 2], ['THE SPINE PHARMA', '8S', 6]]);
  const bad = parseItemwise([...head, ...spine.map((l) => l.replace('0 2 73.90 -', '0 2 ?? -')), ...tail].join('\n'));
  assert.strictEqual(bad.status, 'needs_review');
  assert.ok(bad.issues.some((i) => /not understood: RMM15845/.test(i)));
});
