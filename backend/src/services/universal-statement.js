// Fallback reader for statement layouts that have no dedicated parser.
// Columns come from the file's own header line. It accepts a file only when every line with a
// date is read, rows add up to every printed total, and a Grand Total exists. It never guesses.
const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
const DATE = /(?:^|\s)(\d{1,2})[\/-](\d{1,2}|[A-Za-z]{3})(?:[\/-](\d{2}|\d{4}))?(?=\s)/;
const PERIOD = /(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})\s*(?:To|-)\s*(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})/i;
const NUMBER = /^(-|-?\d[\d,]*(\.\d+)?)$/;
const COLUMNS = [['qty', /^(qty|quantity)\.?$/i], ['freeQty', /^(free|scheme|sch)\.?$/i], ['mrp', /^mrp$/i],
  ['rate', /^rate$/i], ['value', /^(value|amount|amt)\.?$/i], ['discount', /^(disc|discount|prod\.?dis)\.?$/i]];
const num = (s) => (s === '-' ? 0 : Number(s.replace(/,/g, '')));
const cents = (v) => Math.round(v * 100);
const pad = (v) => String(v).padStart(2, '0');

function trailingNumbers(tokens) {
  let i = tokens.length;
  while (i > 0 && NUMBER.test(tokens[i - 1])) i -= 1;
  return { words: tokens.slice(0, i), numbers: tokens.slice(i) };
}

function readHeader(line) {
  const found = line.split(' ').map((t) => COLUMNS.find(([, re]) => re.test(t))?.[0]).filter(Boolean);
  if (!found.includes('qty') || !found.includes('value') || /\d\.\d/.test(line)) return null;
  return { columns: found, batch: /\bbatch/i.test(line),
    // A "Customer/Party" column means headings are products, otherwise headings are parties.
    rowsNameParty: /\b(customer|party|chemist)\b/i.test(line) };
}

// Blank columns leave no text. Try every optional-column combination; accept only one answer.
function assign(numbers, columns) {
  const optional = columns.filter((c) => c === 'freeQty' || c === 'discount');
  const answers = new Map();
  for (let mask = 0; mask < 1 << optional.length; mask += 1) {
    const used = columns.filter((c) => !optional.includes(c) || mask & (1 << optional.indexOf(c)));
    if (used.length !== numbers.length) continue;
    const v = Object.fromEntries(used.map((c, i) => [c, num(numbers[i])]));
    if (v.rate != null && Math.abs(v.qty * v.rate - v.value) > Math.max(0.05, Math.abs(v.qty) * 0.005)) continue;
    answers.set(JSON.stringify(v), v);
  }
  return answers.size === 1 ? [...answers.values()][0] : null;
}

function parseUniversal(text) {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim());
  const out = { stockist: null, headquarters: null, periodFrom: null, periodTo: null, rows: [], issues: [], grandTotal: null };
  const at = lines.findIndex((l) => readHeader(l));
  if (at < 0) return null;
  const header = readHeader(lines[at]);
  for (const line of lines.slice(0, at)) {
    const p = line.match(PERIOD);
    if (p) { out.periodFrom = `${p[3]}-${pad(p[2])}-${pad(p[1])}`; out.periodTo = `${p[6]}-${pad(p[5])}-${pad(p[4])}`; }
  }
  const title = lines.slice(0, at).filter((l) => l && !PERIOD.test(l));
  out.stockist = title[0] || null;
  out.headquarters = title[1]?.includes(',') ? title[1].split(',').pop().trim() : null;
  if (!out.periodFrom) out.issues.push('Report period (From ... To ...) not found');

  let heading = null;
  let group = [];
  lines.forEach((line, index) => {
    if (index <= at || !line || /^[-=_ ]+$/.test(line) || readHeader(line) || PERIOD.test(line)
      || title.includes(line) || /^(page\b|continued)/i.test(line)) return;
    const where = `Line ${index + 1}`;
    const { words, numbers } = trailingNumbers(line.split(' '));
    if (/\btotal\b/i.test(words.join(' '))) {
      if (!numbers.length) { out.issues.push(`${where}: total without a number`); return; }
      // The printed value is the last number with decimals.
      const printed = num([...numbers].reverse().find((n) => n.includes('.')) ?? numbers.at(-1));
      const grand = /grand|report total|total value/i.test(line);
      const list = grand ? out.rows : group;
      const got = list.reduce((s, r) => s + cents(r.value), 0);
      if (Math.abs(got - cents(printed)) > 5) out.issues.push(`${where}: rows add up to ${got / 100}, printed ${printed}`);
      if (grand) out.grandTotal = printed;
      group = [];
      return;
    }
    const d = ` ${line} `.match(DATE);
    if (!d) {
      if (numbers.length >= 2) out.issues.push(`${where} has figures but no date: ${line}`);
      else heading = line;
      return;
    }
    const month = /^\d+$/.test(d[2]) ? +d[2] : MONTHS.indexOf(d[2].toLowerCase()) + 1;
    const years = d[3] ? [d[3].length === 2 ? 2000 + +d[3] : +d[3]]
      : [out.periodFrom, out.periodTo].filter(Boolean).map((x) => +x.slice(0, 4));
    const date = years.map((y) => `${y}-${pad(month)}-${pad(d[1])}`).find((x) => {
      const real = new Date(`${x}T00:00:00Z`);
      return !Number.isNaN(real.getTime()) && real.getUTCDate() === +d[1]
        && (!out.periodFrom || (x >= out.periodFrom && x <= out.periodTo));
    });
    const values = assign(numbers, header.columns);
    const before = line.slice(0, d.index).trim().split(' ').filter(Boolean);
    const after = words.join(' ').slice(d.index + d[0].trim().length).trim().split(' ').filter(Boolean);
    const batch = header.batch ? after.pop() : null;
    const name = after.join(' ');
    if (!date || !values || !name || !heading) { out.issues.push(`${where} not understood: ${line}`); return; }
    const row = {
      line: index + 1, customer: header.rowsNameParty ? name : heading, product: header.rowsNameParty ? heading : name,
      docNo: before.join(' ') || null, date, batch: batch || null, qty: values.qty, freeQty: values.freeQty ?? 0,
      mrp: values.mrp ?? null, rate: values.rate ?? (values.qty > 0 ? Number((values.value / values.qty).toFixed(4)) : null),
      value: values.value, discount: values.discount ?? 0, source: line,
    };
    out.rows.push(row);
    group.push(row);
  });
  if (out.grandTotal === null) out.issues.push('Grand total not found');
  out.verified = out.rows.length > 0 && out.issues.length === 0;
  return out;
}

module.exports = { parseUniversal };
