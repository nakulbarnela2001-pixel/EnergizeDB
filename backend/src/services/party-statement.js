// Parser for "Customer-Wise Product-Wise Sales" statements (Sachin Enterprises layout).
// Money is handled in paise (integers) to avoid rounding errors.
const paise = s => Math.round(Number(s.replace(/,/g, '')) * 100);
const iso = s => { const [d, m, y] = s.split('/'); return `${y.length === 2 ? '20' + y : y}-${m}-${d}`; };

const ROW = /^(\d{8})\s+(.+?)\s+(INV|DM|[A-Z]{2,5})\s+(\S+)\s+(\d\d\/\d\d\/\d\d)\s+(\S.*?)\s+(-?\d+)(?:\s+(-?\d+))?\s+([\d,]+\.\d\d)\s+(-?[\d,]+\.\d\d)\s+(-?[\d,]+\.\d\d)$/;
const PACK = /^(.*?)\s+(\d+\s?[xX*]\s?\d+\s?[A-Z']*|\d+(?:\.\d+)?\s?(?:T|TAB|TABS|C|CAP|CAPS|S|'S|G|GM|GMS|MG|KG|ML|L|LTR|PCS|PC|VIAL|AMP|SAC|SACH|UNIT|DOSE|MD))$/i;

// Second layout: dates like 9-Oct-25, decimal quantities, Free and Prod.Dis often blank.
const ROW2 = /^(\d{8})\s+(.+?)\s+(INV|DM)\s+(\S+)\s+(\d{1,2})-([A-Za-z]{3})-(\d\d)\s+(\S+)((?:\s+[\d,]+\.\d\d){3,5})$/;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// A blank column leaves no text, so qty x rate = value decides which number is which.
function readAmounts(tail) {
  const n = tail.trim().split(' ').map(paise);
  const fits = (rate, value) => Math.abs(n[0] / 100 * rate - value) <= Math.max(5, n[0] / 200);
  const withFree = n.length >= 4 && fits(n[2], n[3]);
  if (!withFree && !fits(n[1], n[2])) return null;
  const at = withFree ? 2 : 1;
  if (n.length > at + 3) return null;
  return { qty: n[0] / 100, freeQty: withFree ? n[1] / 100 : 0, rate: n[at] / 100, value: n[at + 1] / 100, discount: (n[at + 2] || 0) / 100 };
}

function parseStatement(text) {
  const out = { stockist: null, periodFrom: null, periodTo: null, rows: [], issues: [] };
  const subtotals = [];
  let customer = null, grand = null;

  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim().replace(/\s+/g, ' ');
    let m;
    if (!line || /^[-=]+$/.test(line)) return;
    if ((m = line.match(/^(.*?) Printed On:/))) { out.stockist = m[1]; return; }
    if ((m = line.match(/From : (\S+) To : (\S+)/))) { out.periodFrom = iso(m[1]); out.periodTo = iso(m[2]); return; }
    if (/^(Agency :|Product Name |Code Product Name )/.test(line)) return;
    if (!out.stockist && !out.periodFrom && /^[^:]+,[^:]+$/.test(line)) { out.stockist = line; return; }
    if (customer && (m = line.match(ROW2))) {
      const [, productCode, desc, docType, docNo, day, month, year, batch, tail] = m;
      const amounts = readAmounts(tail);
      const monthNumber = MONTHS.indexOf(month.toLowerCase()) + 1;
      // Reject impossible dates such as 31 Feb, so the line is reported.
      const realDay = +day >= 1 && +day <= new Date(Date.UTC(2000 + +year, monthNumber, 0)).getUTCDate();
      if (amounts && monthNumber && realDay) {
        const p = desc.match(PACK);
        out.rows.push({
          line: i + 1, customerCode: customer.code, customerName: customer.name,
          productCode, product: p ? p[1] : desc, pack: p ? p[2] : null, docType, docNo,
          date: `20${year}-${String(monthNumber).padStart(2, '0')}-${day.padStart(2, '0')}`,
          batch, ...amounts, source: raw.trim(),
        });
        return;
      }
    }
    if ((m = line.match(/^Customer: \[(\w+)\] (.+)$/))) { customer = { code: m[1], name: m[2] }; return; }
    // The grand total line may carry an extra leading number; value and discount are the last two.
    if ((m = line.match(/^(?:Total Value|Grand Total) ?:?((?: -?[\d,]+\.\d\d){2,3})$/))) {
      const [value, discount] = m[1].trim().split(' ').slice(-2).map(paise);
      grand = { value, discount };
      return;
    }
    if ((m = line.match(/^Total: (-?[\d,.]+) (-?[\d,.]+)/))) { subtotals.push({ code: customer?.code, value: paise(m[1]), discount: paise(m[2]) }); return; }
    if (customer && (m = line.replace(/DM\s+\/\s+\/\s/, "DM 0 00/00/00 ").replace(/\sSM6\s/, " SMP ").replace(/\s(SMP|JB|DM)(\d{4,})\s/, " $1 $2 ").match(ROW))) {
      const [, productCode, desc, docType, docNo, date, printedBatch, qty, free, rate, value, disc] = m;
      // PDFs print batches with gaps or stray marks ("CU M02AEA", "CUM01AMB ."). The batch is cleaned;
      // the source line keeps it as printed. Quantity x rate and the totals are still checked.
      const batch = printedBatch.split(' ').filter((part) => /[A-Z0-9]/i.test(part)).join('') || null;
      let p = desc.match(PACK);
      // Layouts with a separate Pack column end the description with a bare pack such as "TAB 10".
      if (!p && (p = desc.match(/^(.+?\S)\s+(\d+[A-Z]*)$/i))) p = [desc, p[1], p[2]];
      const row = {
        line: i + 1, customerCode: customer.code, customerName: customer.name,
        productCode, product: p ? p[1] : desc, pack: p ? p[2] : null,
        docType: /\sSM6\s/.test(line) ? "SM6" : docType, docNo: date === "00/00/00" ? "" : docNo, date: date === "00/00/00" ? out.rows?.at(-1)?.date : iso(date), batch, qty: +qty, freeQty: +(free || 0),
        rate: paise(rate) / 100, value: paise(value) / 100, discount: paise(disc) / 100, source: raw.trim(),
      };
      if (Math.abs(row.qty * paise(rate) - paise(value)) > Math.max(5, Math.abs(row.qty) / 2)) out.issues.push(`Line ${row.line}: qty x rate does not match value`);
      out.rows.push(row);
      return;
    }
    out.issues.push(`Line ${i + 1} not understood: ${line}`);
  });

  const sum = (list, key) => list.reduce((t, r) => t + Math.round(r[key] * 100), 0);
  // Printed totals can differ by a few paise because the source adds unrounded values.
  const close = (a, b) => Math.abs(a - b) <= 5;
  const check = (label, list, total) => {
    for (const key of ['value', 'discount'])
      if (!close(sum(list, key), total[key])) out.issues.push(`${label} ${key}: rows ${sum(list, key) / 100}, printed ${total[key] / 100}`);
  };
  // A wrong customer total is only a warning when every row still adds up to the grand total.
  const grandMatches = grand && close(sum(out.rows, 'value'), grand.value) && close(sum(out.rows, 'discount'), grand.discount);
  out.warnings = [];
  subtotals.forEach(s => {
    const before = out.issues.length;
    check(`Customer ${s.code}`, out.rows.filter(r => r.customerCode === s.code), s);
    if (grandMatches) out.warnings.push(...out.issues.splice(before));
  });
  // Without a grand total, accept only if every row's customer has a printed total.
  const allSubtotalled = out.rows.every(r => subtotals.some(s => s.code === r.customerCode));
  if (grand) check('Grand total', out.rows, grand); else if (!allSubtotalled) out.issues.push('Grand total not found');
  if (!out.stockist || !out.periodFrom) out.issues.push('Stockist or period missing');
  // 'total_mismatch': every line was read and only printed totals disagree, so the user may decide.
  const onlyTotals = grand && out.issues.every(issue => /^(Customer \w+|Grand total) (value|discount):/.test(issue));
  out.grandTotal = grand ? grand.value / 100 : null;
  out.status = !out.rows.length ? 'needs_review' : !out.issues.length ? 'verified' : onlyTotals ? 'total_mismatch' : 'needs_review';
  return out;
}
module.exports = { parseStatement };
