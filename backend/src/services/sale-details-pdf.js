// "SALE DETAILS" PDF (e.g. Singhania Medico): product heading, then SHOP QTY FREE AMOUNT GST NET.AMT.
// Product subtotals and the grand total are checked. Rows are dated the last day of the period.
const crypto = require('node:crypto');
const path = require('node:path');
const { buildPartyWiseReportSheet, buildMappingOptions, extractTabularRows } = require('./tabular-extraction');

const MONEY = '(-?[\\d,]+\\.\\d\\d)';
const ROW = new RegExp(`^(.+?)\\s+(-?\\d+)(?:\\s+(\\d+))?\\s+${MONEY}\\s+${MONEY}\\s+${MONEY}$`);
const SUBTOTAL = new RegExp(`^(-?\\d+)(?:\\s+(\\d+))?\\s+${MONEY}\\s+${MONEY}\\s+${MONEY}$`);
const GRAND = new RegExp(`^${MONEY}\\s+${MONEY}\\s+${MONEY}$`);
const HEADER = /^QTY FREE AMOUNT GST NET\.? ?AMT$/i;
const num = (s) => Number(String(s ?? 0).replace(/,/g, ''));
const sum = (list, key) => list.reduce((s, r) => s + Math.round(r[key] * 100), 0) / 100;

async function pdfLines(buffer) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const standardFontDataUrl = path.join(path.dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts') + '/';
  const document = await getDocument({ data: new Uint8Array(buffer), disableWorker: true, standardFontDataUrl }).promise;
  const lines = [];
  try {
    for (let page = 1; page <= document.numPages; page += 1) {
      const { items } = await (await document.getPage(page)).getTextContent();
      const rows = [];
      for (const item of items.filter((i) => i.str.trim())) {
        const y = item.transform[5];
        let row = rows.find((r) => Math.abs(r.y - y) < 3);
        if (!row) rows.push(row = { y, items: [] });
        row.items.push(item);
      }
      rows.sort((a, b) => b.y - a.y);
      for (const row of rows) {
        lines.push(row.items.sort((a, b) => a.transform[4] - b.transform[4])
          .map((i) => i.str).join(' ').replace(/\s+/g, ' ').trim());
      }
    }
    return { lines, pageCount: document.numPages };
  } finally {
    await document.destroy();
  }
}

async function extractSaleDetailsPdf(buffer) {
  const { lines, pageCount } = await pdfLines(buffer);
  const start = lines.findIndex((l) => HEADER.test(l));
  const title = lines.slice(0, Math.max(start, 0));
  if (start < 0 || !title.some((l) => /^SALE DETAILS$/i.test(l))) return null;
  const period = title.join(' ').match(/(\d\d)\/(\d\d)\/(\d{4})\s*-\s*(\d\d)\/(\d\d)\/(\d{4})/);
  if (!period) throw new Error('Report period not found.');
  const [, d1, m1, y1, d2, m2, y2] = period;

  const rows = [];
  const issues = [];
  let product = null;
  let group = [];
  let grand = null;
  lines.forEach((line, i) => {
    if (HEADER.test(line) || title.includes(line)) return;
    let m;
    if ((m = line.match(SUBTOTAL))) {
      const printed = { qty: num(m[1]), free: num(m[2]), amount: num(m[3]), gst: num(m[4]), net: num(m[5]) };
      for (const [key, value] of Object.entries(printed)) {
        if (Math.abs(sum(group, key) - value) > 0.001) issues.push(`${product}: ${key} adds up to ${sum(group, key)}, printed ${value}`);
      }
      group = [];
      product = null;
    } else if ((m = line.match(GRAND))) {
      grand = { amount: num(m[1]), gst: num(m[2]), net: num(m[3]) };
    } else if ((m = line.match(ROW)) && product) {
      const row = { line: i + 1, customer: m[1], product, qty: num(m[2]), free: num(m[3]), amount: num(m[4]), gst: num(m[5]), net: num(m[6]), source: line };
      rows.push(row);
      group.push(row);
    } else if (/\d\.\d\d/.test(line)) issues.push(`Line ${i + 1} not understood: ${line}`);
    else product = line;
  });
  if (group.length) issues.push(`Total for ${product} not found`);
  if (!grand) issues.push('Grand total not found');
  else for (const [key, value] of Object.entries(grand)) {
    if (Math.abs(sum(rows, key) - value) > 0.001) issues.push(`Grand total: ${key} adds up to ${sum(rows, key)}, printed ${value}`);
  }
  if (issues.length) throw new Error(issues.slice(0, 10).join('; '));

  const date = `${d2}-${m2}-${y2}`;
  const report = buildPartyWiseReportSheet(rows.map((r) => [
    r.customer, r.product, null, date, null, null, null, null, r.qty, r.free, null, r.amount, null
  ]), { reportPeriodStart: `${y1}-${m1}-${d1}`, reportPeriodEnd: `${y2}-${m2}-${d2}`, printedReportTotal: grand.amount });
  const extraction = extractTabularRows(report, buildMappingOptions(report), '');
  extraction.rows.forEach((row, i) => Object.assign(row, { rawSourceLine: rows[i].source, sourceRowNumber: rows[i].line }));
  extraction.statementNotes = [`Monthly summary without bill dates: rows are dated ${date}. Amounts exclude GST.`];
  return {
    ...extraction,
    stockistName: title[0],
    headquarters: title[1]?.replace(/\s*\(.*$/, '') || null,
    pageCount,
    fileSha256: crypto.createHash('sha256').update(buffer).digest('hex')
  };
}

module.exports = { extractSaleDetailsPdf };
