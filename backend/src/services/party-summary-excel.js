// Excel export of "PARTY / ITEM WISE SALES SUMMARY". Uses the same line reader as the PDF version.
const { buildPartyWiseReportSheet, buildMappingOptions, extractTabularRows } = require('./tabular-extraction');
const { parsePartyItemSummary } = require('./party-item-summary');

function extractPartySummarySheets(sheets) {
  const sheet = sheets.find((item) => item.rows.some((row) =>
    /PARTY\s*\/\s*ITEM WISE SALES SUMMARY/i.test(String(row?.[0] ?? ''))));
  if (!sheet) return null;

  // One text line per row. Rate and amount need two decimals, as printed.
  const text = sheet.rows.map((row) => Array.from(row || [], (cell, column) =>
    (typeof cell === 'number' && (column === 3 || column === 4) ? cell.toFixed(2) : String(cell ?? '').trim())
  ).filter(Boolean).join(' ')).join('\n');

  const parsed = parsePartyItemSummary(text);
  // The Excel export prints party totals but no grand total.
  const issues = parsed.issues.filter((issue) => issue !== 'Grand total not found');
  if (issues.length) throw new Error(issues.slice(0, 10).join('; '));

  const date = parsed.periodTo.split('-').reverse().join('-');
  const company = text.match(/^Company\s*:\s*(?:[A-Z]\.)?(.+)$/m)?.[1].trim() || null;
  const report = buildPartyWiseReportSheet(parsed.rows.map((r) => [
    r.customer, r.product, company, date, null, null, r.pack, null, r.qty, r.freeQty, r.rate, r.value, null
  ]), {
    reportPeriodStart: parsed.periodFrom,
    reportPeriodEnd: parsed.periodTo,
    printedReportTotal: parsed.grandTotal
  });
  const extraction = extractTabularRows(report, buildMappingOptions(report), '');
  extraction.rows.forEach((row, index) => Object.assign(row, {
    rawSourceLine: parsed.rows[index].source,
    sourceRowNumber: parsed.rows[index].line
  }));
  extraction.statementNotes = [`Monthly summary without bill dates: rows are dated ${date}.`];
  return { ...extraction, stockistName: parsed.stockist, headquarters: parsed.headquarters };
}

module.exports = { extractPartySummarySheets };
