// "PARTY / ITEM WISE SALES SUMMARY": party headings, then ITEM PACK QTY FREE RATE AMOUNT, no bill dates.
const ITEM = /^(.+?)(?:\s+(\d+\*\S+))?\s+(-|-?\d+)\s+(-|-?\d+)\s+([\d,]+\.\d\d)\s+(-?[\d,]+\.\d\d)$/;
const TOTAL = /^(GRAND )?TOTAL\s*:\s*(-|-?\d+)\s+(-|-?\d+)\s+(-?[\d,]+\.\d\d)$/;
const num = (s) => (s === '-' ? 0 : Number(s.replace(/,/g, '')));
const iso = (d) => d.split('/').reverse().join('-');

function parsePartyItemSummary(text) {
  if (!/PARTY\s*\/\s*ITEM WISE SALES SUMMARY/i.test(text)) return null;
  const lines = text.split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim());
  const period = text.match(/FROM\s+(\d\d\/\d\d\/\d{4})\s*-\s*(\d\d\/\d\d\/\d{4})/i);
  const start = lines.findIndex((l) => /QTY\.? FREE RATE AMOUNT/i.test(l));
  if (!period || start < 0) return { rows: [], issues: ['Report period or column header not found'] };
  const title = lines.slice(0, start + 1).filter(Boolean);
  const out = {
    stockist: title[0], headquarters: text.match(/,\s*([A-Za-z]+)\s*\(C\.G/)?.[1] || null,
    periodFrom: iso(period[1]), periodTo: iso(period[2]), grandTotal: null, rows: [], issues: [],
  };
  let party = null;
  let group = [];
  const check = (where, list, t) => {
    const sum = (key) => list.reduce((s, r) => s + Math.round(r[key] * 100), 0) / 100;
    for (const [key, printed] of [['qty', num(t[2])], ['freeQty', num(t[3])], ['value', num(t[4])]]) {
      if (Math.abs(sum(key) - printed) > 0.001) out.issues.push(`${where}: ${key} adds up to ${sum(key)}, printed ${printed}`);
    }
  };
  lines.forEach((line, i) => {
    if (i <= start || !line || /^[-=_ ]+$/.test(line) || title.includes(line)
      || /^(\*|page\b|continued|GRAND TOTAL\s*:$)/i.test(line)) return;
    const total = line.match(TOTAL);
    if (total) {
      check(total[1] ? 'Grand total' : `Total for ${party}`, total[1] ? out.rows : group, total);
      if (total[1]) out.grandTotal = num(total[4]);
      group = [];
      return;
    }
    const m = line.match(ITEM);
    if (m && party) {
      const [, product, pack, qty, free, rate, value] = m;
      // The printed rate is a rounded average, so allow for rounding only.
      if (Math.abs(num(qty) * num(rate) - num(value)) > Math.abs(num(qty)) * 0.006 + 0.02) {
        out.issues.push(`Line ${i + 1}: quantity x rate does not match amount: ${line}`);
      }
      const row = { line: i + 1, customer: party, product, pack: pack || null, qty: num(qty), freeQty: num(free), rate: num(rate), value: num(value), source: line };
      out.rows.push(row);
      group.push(row);
    } else if (/\d\.\d\d/.test(line)) out.issues.push(`Line ${i + 1} not understood: ${line}`);
    else party = line;
  });
  if (out.grandTotal === null) out.issues.push('Grand total not found');
  if (group.length) out.issues.push(`Total for ${party} not found`);
  return out;
}

module.exports = { parsePartyItemSummary };
