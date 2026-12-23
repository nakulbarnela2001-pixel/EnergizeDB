// Independent checks run on every upload, whatever its format. Nothing is corrected or
// guessed here: problems are reported, and "errors" stop the save.
const cents = (value) => Math.round(Number(value) * 100);
const text = (value) => String(value ?? '').trim();
const toNumber = (value) => {
  if (typeof value === 'number') return value;
  const cleaned = text(value).replace(/[,₹\s]/g, '');
  return /^-?\d+(\.\d+)?$/.test(cleaned) ? Number(cleaned) : null;
};

function auditImport({ extraction, sheets, options, mode }) {
  const errors = [];
  const warnings = [];
  const notes = new Map();
  const note = (message, row) => {
    if (!notes.has(message)) notes.set(message, []);
    if (row !== undefined) notes.get(message).push(row);
  };
  const rows = extraction.rows || [];
  const seen = new Map();

  for (const row of rows) {
    const at = row.sourceRowNumber;
    (row.warnings || []).filter((warning) => !/is missing( or invalid)?\.$/.test(warning)).forEach((warning) => note(warning, at));
    if (row.quantity > 0 && row.rate != null && row.amount != null &&
        Math.abs(row.quantity * row.rate - row.amount) > Math.max(0.05, row.quantity * 0.005)) {
      note('Quantity x rate differs from amount (check discount or tax).', at);
    }
    const { reportPeriodStart: from, reportPeriodEnd: to } = extraction;
    if (from && to && row.voucherDate && (row.voucherDate < from || row.voucherDate > to)) {
      note('Date is outside the statement period.', at);
    }
    const key = JSON.stringify([row.customerName, row.productName, row.voucherDate, row.voucherNumber,
      row.batchNumber, row.quantity, row.schemeQuantity, row.amount]);
    if (seen.has(key)) note('Same line appears more than once (kept, please check).', at);
    seen.set(key, true);
  }

  let totalChecked = extraction.printedReportTotal != null;
  if (mode !== 'sales') {
    warnings.push('NO sales records will be created: party, product or date column was not identified.');
  }

  (extraction.statementNotes || []).forEach((message) => warnings.push(message));

  const sheet = sheets?.find((item) => item.name === options?.selectedSheet);
  if (sheet && mode === 'sales') {
    const column = options.mapping.amount;
    const headers = Array.from(sheet.rows[options.selectedHeaderRowIndex] || [], text);
    if (headers.filter((h) => /^(free|scheme|scm)( qty| quantity)?$/i.test(h)).length > 1) {
      errors.push('This sheet has separate Free and Scheme quantity columns. Only one would be saved, so add them into one column first.');
    }
    if (column == null) errors.push('No Amount/Value column is selected, so figures would be saved blank. Map that column first.');
    if (options.mapping.quantity == null) errors.push('No Quantity column is selected. Map that column first.');
    const read = new Set(rows.map((row) => row.sourceRowNumber));
    const unread = [];
    let printed = null;
    sheet.rows.forEach((source, index) => {
      if (index <= options.selectedHeaderRowIndex || read.has(index + 1) || column == null) return;
      const amount = toNumber(source?.[column]);
      if (amount === null) return;
      const label = Array.from(source, text).join(' ').toLowerCase();
      if (/grand\s*total|total\s*value/.test(label)) printed = { amount, grand: true, row: index + 1 };
      else if (/\btotal\b/.test(label)) {
        if (!printed?.grand) printed = { amount, grand: false, row: index + 1 };
      } else unread.push(index + 1);
    });
    if (unread.length) errors.push(`Rows with an amount that were not read: ${unread.slice(0, 20).join(', ')}.`);
    if (printed && extraction.printedReportTotal == null) {
      const matches = Math.abs(cents(printed.amount) - cents(extraction.parsedAmountTotal)) <= 5;
      totalChecked = matches;
      if (!matches) {
        (printed.grand ? errors : warnings).push(
          `Total on row ${printed.row} is ${printed.amount}, but the rows read add up to ${extraction.parsedAmountTotal}.`);
      }
    }
  }

  for (const other of sheets || []) {
    if (other === sheet) continue;
    const numeric = other.rows.filter((row) => Array.from(row || []).some((cell) => toNumber(cell) !== null)).length;
    if (sheet && mode === 'sales' && numeric >= 3) errors.push(`Worksheet "${other.name}" has ${numeric} rows with numbers that would NOT be saved. Upload that sheet as its own file (or delete it if it is only a summary).`);
  }

  for (const [message, at] of notes) {
    warnings.push(`${message} ${at.length} row(s): ${at.slice(0, 10).join(', ')}${at.length > 10 ? '…' : ''}`);
  }
  if (mode === 'sales' && !totalChecked) {
    warnings.push('No matching printed total was found, so this file is UNVERIFIED. Compare the total yourself.');
  }
  return { errors, warnings };
}

module.exports = { auditImport };
