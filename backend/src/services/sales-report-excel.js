// "SALES REPORT" spreadsheet: PARTY CITY DATE INVNO PRODUCT PACK BATCH QTY FREE AMOUNT,
// an amount-only subtotal row after each party and a grand total at the end.
const { buildPartyWiseReportSheet, buildMappingOptions, extractTabularRows } = require('./tabular-extraction');

// Some months add MRP and RATE before AMOUNT.
const HEADERS = [
  'PARTY|CITY|DATE|INVNO|PRODUCT|PACK|BATCH|QTY|FREE|AMOUNT',
  'PARTY|CITY|DATE|INVNO|PRODUCT|PACK|BATCH|QTY|FREE|MRP|RATE|AMOUNT'
];
const text = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
const paise = (value) => Math.round(Number(value) * 100);

function extractSalesReportSheets(sheets) {
  const headerText = (row) => Array.from(row || [], text).join('|').toUpperCase().replace(/\|+$/, '');
  const isHeader = (row) => HEADERS.includes(headerText(row));
  const sheet = sheets.find((item) => item.rows.some(isHeader));
  if (!sheet) return null;
  const start = sheet.rows.findIndex(isHeader);
  const title = sheet.rows.slice(0, start).map((row) => text(row?.[0])).filter(Boolean);
  if (!title.some((line) => /^SALES REPORT$/i.test(line))) return null;

  const names = headerText(sheet.rows[start]).split('|');
  const rows = [];
  const issues = [];
  let group = [];
  let grand = null;
  const total = (list) => list.reduce((sum, row) => sum + paise(row.amount), 0);
  sheet.rows.slice(start + 1).forEach((row, offset) => {
    if (!row || row.every((cell) => text(cell) === '')) return;
    const line = start + offset + 2;
    const cell = Object.fromEntries(names.map((name, i) => [name, text(row[i])]));
    const { PARTY: party, CITY: city, DATE: date, INVNO: invoice, PRODUCT: product, PACK: pack,
      BATCH: batch, QTY: qty, FREE: free, MRP: mrp, RATE: rate, AMOUNT: amount } = cell;
    if (!party && !product) {
      const printed = Number(amount);
      if (group.length) {
        // Allow a few paise: printed subtotals are rounded from unrounded figures.
        if (Math.abs(total(group) - paise(printed)) > 5) issues.push(`Row ${line}: ${group[0].party} adds up to ${total(group) / 100}, printed ${printed}`);
        group = [];
      } else if (printed) grand = printed;
      return;
    }
    if (!party || !product || !/^\d\d\/\d\d\/\d{4}$/.test(date) || [qty, free, amount].some((v) => v === '' || Number.isNaN(Number(v)))) {
      issues.push(`Row ${line} could not be read`);
      return;
    }
    const item = { line, party, city, date, invoice, product, pack, batch, qty: Number(qty), free: Number(free),
      mrp: mrp ? Number(mrp) : null, rate: rate ? Number(rate) : null, amount: Number(amount) };
    rows.push(item);
    group.push(item);
  });
  if (group.length) issues.push(`Total for ${group[0].party} not found`);
  if (grand === null) issues.push('Grand total not found');
  else if (Math.abs(total(rows) - paise(grand)) > 100) issues.push(`Grand total: rows add up to ${total(rows) / 100}, printed ${grand}`);
  if (issues.length) throw new Error(issues.slice(0, 10).join('; '));

  const sum = total(rows) / 100;
  const dates = rows.map((r) => r.date.split('/').reverse().join('-')).sort();
  const report = buildPartyWiseReportSheet(rows.map((r) => [
    r.party, r.product, null, r.date.replace(/\//g, '-'), r.invoice, null, r.pack, r.batch, r.qty, r.free, r.rate, r.amount, null
  ]), { reportPeriodStart: dates[0], reportPeriodEnd: dates.at(-1), printedReportTotal: sum });
  const extraction = extractTabularRows(report, buildMappingOptions(report), '');
  extraction.rows.forEach((row, i) => Object.assign(row, {
    area: rows[i].city || null,
    mrp: rows[i].mrp,
    sourceRowNumber: rows[i].line
  }));
  if (paise(sum) !== paise(grand)) extraction.statementNotes = [`Rows add up to ${sum}; the file prints ${grand} (rounding).`];
  return { ...extraction, stockistName: title[0], headquarters: title[1]?.replace(/\s*\(.*$/, '') || null };
}

module.exports = { extractSalesReportSheets };
