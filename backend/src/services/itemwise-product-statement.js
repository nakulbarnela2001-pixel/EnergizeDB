// "Itemwise-Billwise" statements printed product by product (Matoshree Enterprises, Mar 2026):
// product heading -> bill lines (bill, date, customer+place, batch, qty, free, value) -> "Total for" line.
// The reader learns the batch formats from the file itself, checks every product total and the
// grand total, and reports every line it cannot read. Nothing is guessed or dropped silently.

const NUM = '(?:-(?=\\s|$)|-?\\d[\\d,]*(?:\\.\\d+)?)';
const TAIL = new RegExp(`^(.*?)\\s+(${NUM})\\s+(${NUM})\\s+(${NUM})\\s*$`);
const BILL = /^([A-Z]{1,6}[-/]?\d{2,})\s+(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?\s+(.*)$/;   // '.' is not a date separator: "10.0" is a quantity
const PERIOD = /(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\s+To\s+(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/i;
const CLEAN_BATCH = /^[A-Z]{1,4}-?\d[A-Z0-9-]{3,}$/;       // e.g. CUM02ADA, CD-250532C, FGP25065
const SEED_PREFIXES = ['CUM', 'CD-', 'CF-', 'CT-', 'FGP', 'FTB', 'BFTB', 'PZ'];
const ADJUST = /^STOCK ADJUSTMENT\b/i;
const TOL = 0.005; // printed totals are exact sums of 2-decimal values

const n = (s) => (s === '-' ? 0 : Number(String(s).replace(/,/g, '')));
const r2 = (x) => Math.round(x * 100) / 100;
const norm = (s) => s.replace(/\s+/g, ' ').trim();
const pad = (v) => String(v).padStart(2, '0');

function parse(lines) {
  const out = { stockist: null, headquarters: null, agencyName: null, period: null, rows: [], adjustments: [],
    productTotals: [], grandTotal: null, errors: [], warnings: [] };
  const clean = lines.map(norm);
  const head = clean.findIndex((l) => /^Itemwise-Billwise/i.test(l));
  const headerLines = new Set();
  const before = head > 0 ? clean.slice(0, head).filter(Boolean) : [];
  if (before.length >= 2) {
    out.stockist = before[before.length - 2];
    const address = before[before.length - 1];
    out.headquarters = address.split(',').pop().trim();
    headerLines.add(out.stockist); headerLines.add(address);
    out.agencyName = (clean[head].match(/^Itemwise-Billwise(?:\s+Details)?\s*:\s*(.+?)\s*:\s*\d{1,2}[/.-]/i) || [])[1] || null;
  }

  // ---- pass 1: split the text into products, bill records and printed totals ----
  const records = [];
  let productId = -1, products = [], pending = null;
  const closeRecord = (rec) => {
    const t = rec.text.match(TAIL);
    if (!t) return false;
    rec.body = t[1]; rec.q = n(t[2]); rec.f = n(t[3]); rec.a = n(t[4]);
    records.push(rec);
    return true;
  };
  for (let i = 0; i < clean.length; i++) {
    const line = clean[i];
    if (!line) continue;
    if (pending && (BILL.test(line) || /^(Total for|Grand Total)/i.test(line) || pending.parts >= 5)) {
      out.errors.push(`Line ${pending.no}: row not understood: ${pending.bill} ${pending.text}`);
      pending = null; // a bill never runs into the next bill or total: report it, keep reading
    }
    if (pending) {
      pending.parts++; pending.text += ' ' + line;
      if (closeRecord(pending)) pending = null;
      continue;
    }
    if (/^Bill No\.? ?Date/i.test(line) || /^Itemwise/i.test(line) || headerLines.has(line)) {
      const per = line.match(PERIOD);
      if (per) out.period = { start: `${per[3]}-${pad(per[2])}-${pad(per[1])}`, end: `${per[6]}-${pad(per[5])}-${pad(per[4])}` };
      continue;
    }
    let m = line.match(new RegExp(`^Grand Total((?:\\s+${NUM}){1,3})$`, 'i'));
    if (m) { out.grandTotal = n(m[1].trim().split(' ').pop()); continue; }
    m = line.match(new RegExp(`^Total for (.*?)\\s+(${NUM})\\s+(${NUM})\\s+(${NUM})$`, 'i'));
    if (m) {
      if (productId < 0 || products[productId].closed) { out.errors.push(`Line ${i + 1}: total without a product heading: ${line}`); continue; }
      const p = products[productId];
      p.closed = true;
      p.printed = { quantity: n(m[2]), freeQuantity: n(m[3]), amount: n(m[4]) };
      if (norm(m[1]) !== p.heading) out.warnings.push(`Line ${i + 1}: total is labelled "${norm(m[1])}" but the heading was "${p.heading}"`);
      continue;
    }
    m = line.match(BILL);
    if (m) {
      pending = { no: i + 1, bill: m[1], dd: pad(m[2]), mm: pad(m[3]), yy: m[4] || null, text: m[5], parts: 0, productId };
      if (closeRecord(pending)) pending = null;
      continue;
    }
    // anything else is a product heading: "NAME ... PACK"; it must open a new product
    if (productId >= 0 && !products[productId].closed) {
      out.errors.push(`Line ${i + 1}: not understood (product "${products[productId].heading}" has no total yet): ${line}`);
      continue;
    }
    const parts = line.split(' ');
    const hasPack = parts.length > 1 && /\d/.test(parts[parts.length - 1]);
    products.push({ heading: line, pack: hasPack ? parts[parts.length - 1] : null,
      name: hasPack ? parts.slice(0, -1).join(' ') : line, closed: false, printed: null });
    productId = products.length - 1;
  }
  if (pending) out.errors.push(`Line ${pending.no}: record never ended: ${pending.bill} ${pending.text}`);

  // ---- pass 2: learn the batch formats from this file, then resolve every record ----
  const prefixes = new Set(SEED_PREFIXES);
  const cleanTokens = (text) => text.split(' ').filter((t) => CLEAN_BATCH.test(t));
  for (const rec of records) for (const t of cleanTokens(rec.body)) prefixes.add(t.match(/^([A-Z]{1,4}-?)\d/)[1]);
  const gluedRe = new RegExp(`(?:${[...prefixes].sort((a, b) => b.length - a.length).map((p) => p.replace(/[-]/g, '\\-')).join('|')})\\d[A-Z0-9-]{3,}`, 'g');

  const resolve = (rec) => {
    const tokens = rec.body.split(' ');
    const clean1 = tokens.filter((t) => CLEAN_BATCH.test(t));
    let batch = null, party = null;
    if (clean1.length === 1) {
      batch = clean1[0]; tokens.splice(tokens.indexOf(batch), 1); party = tokens.join(' ');
    } else if (clean1.length === 0) {
      const hits = [...rec.body.matchAll(gluedRe)];          // batch stuck to the place: "LATURCUM02ADA"
      if (hits.length === 1) {
        batch = hits[0][0];
        party = norm(rec.body.slice(0, hits[0].index) + ' ' + rec.body.slice(hits[0].index + batch.length));
      }
    }
    return batch ? { batch, party } : null;
  };

  const { start, end } = out.period || {};
  for (const rec of records) {
    const label = `Line ${rec.no}: ${rec.bill}`;
    const r = resolve(rec);
    if (!r) { out.errors.push(`${label}: batch not found or unclear in "${rec.body}"`); continue; }
    if (rec.productId < 0) { out.errors.push(`${label}: bill line before any product heading`); continue; }
    if (!out.period) { out.errors.push(`${label}: report period not found`); continue; }
    const years = rec.yy ? [rec.yy.length === 2 ? `20${rec.yy}` : rec.yy] : [start.slice(0, 4), end.slice(0, 4)];
    const date = years.map((y) => `${y}-${rec.mm}-${rec.dd}`).find((d) => d >= start && d <= end && !Number.isNaN(Date.parse(d))
      && new Date(`${d}T00:00:00Z`).getUTCDate() === +rec.dd);
    if (!date) { out.errors.push(`${label}: date ${rec.dd}/${rec.mm}${rec.yy ? '/' + rec.yy : ''} is not a valid date inside ${start} to ${end}`); continue; }
    const p = products[rec.productId];
    const row = { sourceLine: rec.no, productId: rec.productId, billNo: rec.bill, date, customer: r.party, batch: r.batch,
      product: p.name, pack: p.pack, quantity: rec.q, freeQuantity: rec.f, amount: rec.a };
    if (!row.customer) { out.errors.push(`${label}: customer name is empty`); continue; }
    if (rec.q === 0 && rec.f === 0) out.warnings.push(`${label}: zero quantity and zero free`);
    if (rec.q < 0 || rec.a < 0) out.warnings.push(`${label}: negative quantity or value (return?) kept as printed`);
    if (ADJUST.test(row.customer)) { row.kind = 'stock-adjustment'; out.adjustments.push(row); } else out.rows.push(row);
  }

  if (!out.stockist) out.errors.push('Statement header (name, address, period) was not found');
  if (!out.period) out.errors.push('Report period (From … To …) not found');
  if (out.grandTotal === null) out.errors.push('Grand total not found');
  out.productTotals = products.filter((p) => p.printed).map((p) => ({ product: p.heading, ...p.printed }));
  validate(out, products);
  return out;
}

function validate(out, products) {
  const all = [...out.rows, ...out.adjustments];
  products.forEach((p, id) => {
    const rows = all.filter((r) => r.productId === id);
    if (!p.printed) {
      out.errors.push(`Product "${p.heading}": no printed total found`);
      return;
    }
    const q = r2(rows.reduce((s, r) => s + r.quantity, 0));
    const f = r2(rows.reduce((s, r) => s + r.freeQuantity, 0));
    const a = r2(rows.reduce((s, r) => s + r.amount, 0));
    if (Math.abs(q - p.printed.quantity) > 0.001 || Math.abs(f - p.printed.freeQuantity) > 0.001 || Math.abs(a - p.printed.amount) > TOL)
      out.errors.push(`Product ${p.heading}: rows ${q}/${f}/${a}, printed ${p.printed.quantity}/${p.printed.freeQuantity}/${p.printed.amount}`);
  });
  const total = r2(all.reduce((s, r) => s + r.amount, 0));
  out.rowsTotal = total;
  if (out.grandTotal !== null && Math.abs(total - out.grandTotal) > TOL)
    out.errors.push(`Grand total: rows ${total}, printed ${out.grandTotal}`);
  const dup = {};
  for (const r of all) { const k = [r.billNo, r.customer, r.product, r.batch, r.quantity, r.freeQuantity, r.amount].join(' '); (dup[k] ||= []).push(r.sourceLine); }
  for (const [k, v] of Object.entries(dup)) if (v.length > 1) out.warnings.push(`Repeated line (kept): ${k} at lines ${v.join(', ')}`);
  if (out.adjustments.length)
    out.warnings.push(`Printed Grand Total ₹${out.grandTotal} = customer sales ₹${r2(out.rows.reduce((s, r) => s + r.amount, 0))} + ${out.adjustments.length} STOCK ADJUSTMENT line(s) ₹${r2(out.adjustments.reduce((s, r) => s + r.amount, 0))}. Adjustments are saved with voucher type STOCK-ADJ so you can filter them out.`);
  out.ok = out.errors.length === 0;
}

// Same result shape as parseItemwise, so the existing save/preview flow is unchanged.
function parseProductWise(text) {
  const p = parse(text.split(/\r?\n/));
  const out = {
    rows: [], issues: p.errors.slice(), warnings: [], warningKeys: [], statementNotes: p.warnings.slice(),
    status: 'needs_review', grandTotal: p.grandTotal, agencyName: p.agencyName,
    stockist: p.stockist ? `${p.stockist}, ${p.headquarters}` : null,
    periodFrom: p.period?.start ?? null, periodTo: p.period?.end ?? null,
  };
  // Stock adjustments are part of the printed Grand Total, so they are saved too, marked STOCK-ADJ.
  out.rows = [...p.rows, ...p.adjustments].sort((a, b) => a.sourceLine - b.sourceLine).map((r) => ({
    line: r.sourceLine, customerCode: r.customer, customerName: r.customer, area: null,
    product: r.product, pack: r.pack, docType: r.kind ? 'STOCK-ADJ' : r.billNo.split('-')[0], docNo: r.billNo, date: r.date,
    batch: r.batch, mrp: null,
    // The statement prints no rate: rate = value / quantity (empty when only free goods were issued).
    qty: r.quantity, freeQty: r.freeQuantity, rate: r.quantity > 0 ? Number((r.amount / r.quantity).toFixed(4)) : null,
    value: r.amount, discount: 0,
    source: `${r.billNo} ${r.date} ${r.customer} ${r.batch} ${r.quantity} ${r.freeQuantity} ${r.amount}`,
  }));
  out.status = p.ok && out.rows.length ? 'verified' : 'needs_review';
  return out;
}

module.exports = { parseProductWise, parseProductWiseLines: parse };
