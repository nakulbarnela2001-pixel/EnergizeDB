const crypto = require('node:crypto');
const path = require('node:path');
const {
  buildMappingOptions,
  buildPartyWiseReportSheet,
  extractTabularRows
} = require('./tabular-extraction');
const { parseStatement } = require('./party-statement');
const { parseItemwise } = require('./itemwise-statement');
const { parsePartyItemSummary } = require('./party-item-summary');
const { parseUniversal } = require('./universal-statement');

const standardFontDataUrl = `${path.join(
  path.dirname(require.resolve('pdfjs-dist/legacy/build/pdf.mjs')),
  '..',
  '..',
  'standard_fonts'
)}${path.sep}`;
const DATE_PATTERN = /^\d{2}-\d{2}-\d{2,4}$/;
const SLASH_DATE_PATTERN = /^\d{2}\/\d{2}\/\d{4}$/;
const NUMBER_PATTERN = /^-?\d+(?:\.\d{1,3})?$/;

function groupItemsIntoRows(items) {
  const rows = [];

  for (const item of items) {
    const text = item.str.trim();
    if (!text) continue;

    const x = item.transform[4];
    const y = item.transform[5];
    let row = rows.find((candidate) => Math.abs(candidate.y - y) <= 1.5);
    if (!row) {
      row = { y, items: [] };
      rows.push(row);
    }
    row.items.push({ x, text });
  }

  return rows
    .map((row) => ({
      y: row.y,
      items: row.items.sort((left, right) => left.x - right.x)
    }))
    .sort((left, right) => right.y - left.y);
}

function parseDate(value) {
  if (!DATE_PATTERN.test(value)) return null;
  const [day, month, shortYear] = value.split('-').map(Number);
  const year = shortYear < 100 ? 2000 + shortYear : shortYear;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function parseSlashDate(value) {
  const [day, month, year] = value.split('/').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) return null;
  return date.toISOString().slice(0, 10);
}

function parseNumber(value) {
  // Accept thousands separators, including Indian grouping (2,25,155.05).
  const plain = String(value).replace(/,(?=\d{2,3}(?:[,.]|$))/g, '');
  if (!NUMBER_PATTERN.test(plain)) return null;
  const number = Number(plain);
  return Number.isFinite(number) ? number : null;
}

function displayText(items) {
  return items
    .sort((left, right) => left.x - right.x)
    .map((item) => item.text)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseDetailRow(row, page, customerName, sourceRowNumber) {
  const items = row.items;
  const productName = displayText(items.filter((item) => item.x < 166));
  const dateText = items.find((item) => item.x >= 185 && item.x < 255 && DATE_PATTERN.test(item.text))?.text;
  const voucherNumber = items.find((item) => item.x >= 255 && item.x < 350)?.text || null;
  const company = items.find((item) => item.x >= 166 && item.x < 190)?.text || null;
  const numeric = items.filter((item) => item.x >= 350);
  const values = {
    quantity: null,
    schemeQuantity: null,
    schemeDiscount: null,
    amount: null
  };
  const warnings = [];
  const errors = [];

  if (!customerName) errors.push('No customer heading was found for this row.');
  if (!productName) errors.push('Product name is missing.');

  for (const item of numeric) {
    const value = parseNumber(item.text);
    if (value === null) {
      warnings.push(`Could not parse numeric value "${item.text}".`);
      continue;
    }
    if (item.x < 390) values.quantity = value;
    else if (item.x < 448) values.schemeQuantity = value;
    else if (item.x < 500) values.schemeDiscount = value;
    else values.amount = value;
  }

  const voucherDate = dateText ? parseDate(dateText) : null;
  if (!voucherDate) errors.push(dateText ? `Invalid voucher date "${dateText}".` : 'Voucher date is missing.');
  if (!voucherNumber) warnings.push('Voucher number is missing.');
  if (!company) warnings.push('Company code is missing.');
  if (values.quantity === null) errors.push('Quantity is missing.');
  if (values.amount === null) errors.push('Amount is missing.');

  if (values.quantity !== null && values.amount !== null) {
    if (values.quantity < 0 && values.amount > 0) {
      errors.push('Quantity and amount have different signs.');
    } else if (values.quantity > 0 && values.amount < 0) {
      errors.push('Quantity and amount have different signs.');
    }
  }

  return {
    sourceRowNumber,
    sourcePage: page,
    customerName: customerName || '',
    productName,
    company,
    voucherDate,
    voucherNumber,
    ...values,
    rawSourceLine: displayText(items).slice(0, 1000),
    errors,
    warnings
  };
}

function looksLikeCustomerHeading(row) {
  return row.items.some((item) => item.x >= 20 && item.x < 100) &&
    !row.items.some((item) =>
      (item.x >= 166 && item.x < 350) ||
      DATE_PATTERN.test(item.text) ||
      SLASH_DATE_PATTERN.test(item.text) ||
      item.text === 'Totals:'
    );
}

function partyWisePdfReport(rows, buffer) {
  const rowText = (row) => displayText(row.items);
  const reportHeaderIndex = rows.findIndex((row) => /Company-Party wise Sale for/i.test(rowText(row)));
  if (reportHeaderIndex < 0) return null;

  const header = rows.find((row) =>
    rowText(row).includes('Vou.No.') &&
    rowText(row).includes('Batch No.') &&
    rowText(row).includes('Disc%')
  );
  if (!header) throw new Error('The party-wise PDF report is missing its column headings.');

  const reportInfo = rowText(rows[reportHeaderIndex]).match(
    /Company-Party wise Sale for\s+(.+?)\s+from\s+(\d{2}\/\d{2}\/\d{4})\s+to\s+(\d{2}\/\d{2}\/\d{4})/i
  );
  if (!reportInfo) throw new Error('Could not read the company and date range from the PDF report header.');

  const records = [];
  const sourcePages = [null];
  let currentCustomer = '';
  let skipThrough = reportHeaderIndex;

  for (let index = reportHeaderIndex + 1; index < rows.length; index += 1) {
    if (index <= skipThrough) continue;
    const row = rows[index];
    const text = rowText(row);
    const firstItem = row.items.find((item) => item.x < 100);
    const detail = firstItem?.text.match(
      /^(\d+)\s+([A-Z0-9/-]+)\s+(\d{2}\/\d{2}\/\d{4})\s+(.+)$/i
    );

    if (detail) {
      if (!currentCustomer) throw new Error(`Could not find a customer heading before PDF row ${records.length + 1}.`);
      const numericItems = row.items
        .filter((item) => item.x >= 400 && item.x < 500 && /^-?[\d,.]+$/.test(item.text))
        .sort((left, right) => left.x - right.x);
      if (numericItems.length < 2 || numericItems.length > 3) {
        throw new Error(`Could not parse quantity and rate on PDF row ${records.length + 1}.`);
      }

      let amount = null;
      let rate = null;
      let discountPercent = null;
      let amountLineIndex = -1;
      let discountLineIndex = -1;
      const mainValues = numericItems.map((item) => Number(item.text.replace(/,/g, '')));
      const quantity = mainValues[0];
      const schemeQuantity = mainValues[1];
      if (mainValues.length === 3) rate = mainValues[2];

      for (let nextIndex = index + 1; nextIndex < rows.length; nextIndex += 1) {
        const nextRow = rows[nextIndex];
        const nextText = rowText(nextRow);
        const nextFirstItem = nextRow.items.find((item) => item.x < 100);
        if (nextFirstItem && /^\d+\s+[A-Z0-9/-]+\s+\d{2}\/\d{2}\/\d{4}\s/i.test(nextFirstItem.text)) break;
        if (/^\s*Total\b/i.test(nextText)) break;

        const leftNumbers = nextRow.items
          .filter((item) => item.x < 200 && /^-?[\d,.]+$/.test(item.text))
          .sort((left, right) => left.x - right.x);
        if (rate === null && leftNumbers.length >= 2) {
          rate = Number(leftNumbers[0].text.replace(/,/g, ''));
          amount = Number(leftNumbers[leftNumbers.length - 1].text.replace(/,/g, ''));
          amountLineIndex = nextIndex;
        } else if (rate === null && leftNumbers.length === 1) {
          rate = Number(leftNumbers[0].text.replace(/,/g, ''));
        } else if (rate !== null && leftNumbers.length && amount === null) {
          amount = Number(leftNumbers[leftNumbers.length - 1].text.replace(/,/g, ''));
          amountLineIndex = nextIndex;
        }

        for (const item of nextRow.items) {
          if (!/^-?[\d,.]+$/.test(item.text)) continue;
          if (item.x >= 200 && item.x < 410 && discountPercent === null) {
            discountPercent = Number(item.text.replace(/,/g, ''));
            discountLineIndex = nextIndex;
          }
        }
        if (rate !== null && amount !== null && discountPercent !== null) break;
      }
      if (rate === null || amount === null || discountPercent === null) {
        throw new Error(`Could not read rate, amount, and discount on PDF row ${records.length + 1}.`);
      }

      const fragments = row.items
        .filter((item) => item.x >= 200 && item.x < 410)
        .map((item) => item.text);
      const description = [detail[4], ...fragments].join(' ').replace(/\s+/g, ' ').trim();
      const packAndBatch = description.match(
        /^(.*?)\s+(\d+\s*(?:TAB|CAP|SACH|SAC))\s+([A-Z0-9][A-Z0-9-]*)\s*$/i
      );
      const parts = description.split(/\s+/);
      const batchNumber = packAndBatch ? packAndBatch[3] : parts.pop();
      const productName = (packAndBatch ? packAndBatch[1] : parts.join(' ')).trim();
      const pack = packAndBatch ? packAndBatch[2].replace(/\s+/g, '') : null;
      const voucherDate = parseSlashDate(detail[3]);

      if (!productName || !batchNumber || !voucherDate ||
          !Number.isFinite(amount) || !Number.isFinite(discountPercent)) {
        throw new Error(`Could not parse product fields on PDF row ${records.length + 1}.`);
      }
      records.push([
        currentCustomer,
        productName,
        reportInfo[1].trim(),
        voucherDate,
        detail[1],
        detail[2],
        pack,
        batchNumber,
        quantity,
        schemeQuantity,
        rate,
        amount,
        discountPercent
      ]);
      sourcePages.push(row.pageNumber);
      skipThrough = Math.max(amountLineIndex, discountLineIndex);
      continue;
    }

    if (
      /Company-Party wise Sale|Vou\.No\.|^Page\b|^\s*-{3,}|^\s*(?:Grand\s+)?Total\b/i.test(text) ||
      /\b\d{2}\/\d{2}\/\d{4}\b/.test(text) ||
      row.items.every((item) => /^-?[\d,.]+$/.test(item.text))
    ) continue;
    if (firstItem) currentCustomer = text.replace(/\s+/g, ' ');
  }

  if (!records.length) return null;
  const grandTotalRow = rows.find((row) => /^\s*Grand Total\b/i.test(rowText(row)));
  const totalMatch = grandTotalRow && rowText(grandTotalRow).match(/Grand Total\s+([\d,.]+)/i);
  const sheets = buildPartyWiseReportSheet(records, {
    reportPeriodStart: parseSlashDate(reportInfo[2]),
    reportPeriodEnd: parseSlashDate(reportInfo[3]),
    printedReportTotal: totalMatch ? Number(totalMatch[1].replace(/,/g, '')) : null,
    sourcePages
  });
  return extractTabularRows(
    sheets,
    buildMappingOptions(sheets),
    crypto.createHash('sha256').update(buffer).digest('hex')
  );
}

function productCustomerWisePdfReport(rows, buffer) {
  const rowText = (row) => displayText(row.items);
  if (!rows.some((row) => /Product-wise,\s*customer-wise sale\/DC details/i.test(rowText(row)))) {
    return null;
  }

  const allText = rows.map(rowText).join('\n');
  const periodMatch = allText.match(/(\d{2}-\d{2}-\d{2,4})\s+to\s+(\d{2}-\d{2}-\d{2,4})/i);
  const records = [];
  const sourcePages = [null];
  let currentProduct = '';
  let currentCompany = null;
  let printedReportTotal = null;

  for (const row of rows) {
    const text = rowText(row);
    if (row.items.some((item) => item.text === 'Totals:')) {
      const amountItem = [...row.items].reverse().find((item) => item.x >= 500);
      if (amountItem) printedReportTotal = parseNumber(amountItem.text.replace(/,/g, ''));
      continue;
    }

    const dateItem = row.items.find((item) =>
      item.x >= 185 && item.x < 255 && DATE_PATTERN.test(item.text)
    );
    const voucherItem = row.items.find((item) => item.x >= 255 && item.x < 350);
    if (!dateItem || !voucherItem) {
      const companyItem = row.items.find((item) =>
        item.x >= 166 && item.x < 190 && /^[A-Z]{2,6}$/i.test(item.text)
      );
      if (companyItem) {
        currentProduct = displayText(row.items.filter((item) => item.x < 166));
        currentCompany = companyItem.text;
      }
      continue;
    }

    const valueAt = (start, end = Infinity) => {
      const item = row.items.find((candidate) =>
        candidate.x >= start && candidate.x < end && /^-?[\d,.]+$/.test(candidate.text)
      );
      if (!item) return null;
      return parseNumber(item.text.replace(/,/g, ''));
    };
    const customerName = displayText(row.items.filter((item) => item.x < 166));
    const quantity = valueAt(350, 390);
    const schemeQuantity = valueAt(390, 448);
    const amount = valueAt(520);
    const voucherDate = parseDate(dateItem.text);
    records.push([
      customerName,
      currentProduct,
      currentCompany,
      voucherDate,
      voucherItem.text,
      null,
      null,
      null,
      quantity,
      schemeQuantity,
      null,
      amount,
      null
    ]);
    sourcePages.push(row.pageNumber);
  }

  if (!records.length) {
    throw new Error('The product-wise customer report uses an unsupported or incomplete column layout.');
  }
  const sheets = buildPartyWiseReportSheet(records, {
    reportPeriodStart: periodMatch ? parseDate(periodMatch[1]) : null,
    reportPeriodEnd: periodMatch ? parseDate(periodMatch[2]) : null,
    printedReportTotal,
    sourcePages
  });
  return extractTabularRows(
    sheets,
    buildMappingOptions(sheets),
    crypto.createHash('sha256').update(buffer).digest('hex')
  );
}

function wrappedCustomerProductPdfReport(rows, buffer, tableHeaderIndex) {
  const headerRows = rows.slice(Math.max(0, tableHeaderIndex - 3), tableHeaderIndex + 4);
  const headerItems = headerRows.flatMap((row) => row.items);
  const findHeaderX = (pattern) => headerItems.find((item) => pattern.test(item.text))?.x;
  const particularsX = findHeaderX(/^Particulars$/i);
  const companyX = findHeaderX(/^Com(?:pany)?$/i);
  const dateX = findHeaderX(/^Vch\s+dat/i) ??
    headerItems.find((item) => item.text === 'Vch' && item.x < (findHeaderX(/^Vch\s+no/i) ?? Infinity))?.x;
  const voucherX = findHeaderX(/^Vch\s+no/i);
  const quantityX = findHeaderX(/^Qty$/i);
  const schemeColumns = headerItems
    .filter((item) => /^Scm(?:\s|$)/i.test(item.text))
    .map((item) => item.x)
    .sort((left, right) => left - right);
  const amountX = findHeaderX(/^Amount$/i);
  const rateX = headerItems
    .filter((item) => /^(?:Sale(?:\s+rate)?|rate)$/i.test(item.text) && item.x < amountX)
    .map((item) => item.x)
    .sort((left, right) => left - right)[0];

  if ([particularsX, companyX, dateX, voucherX, quantityX, schemeColumns[0], amountX, rateX]
    .some((value) => value === undefined)) {
    throw new Error('The customer-wise product report has incomplete column headings.');
  }

  const nextColumn = (position, columns) =>
    columns.filter((column) => column > position).sort((left, right) => left - right)[0] ?? Infinity;
  const columnStarts = [
    companyX, dateX, voucherX, quantityX, ...schemeColumns, rateX, amountX
  ].sort((left, right) => left - right);
  const cellTextAt = (row, start, end) => row
    ? displayText(row.items.filter((item) => item.x >= start && item.x < end))
    : '';
  const numberAt = (row, start, end) => {
    if (!row) return null;
    const item = row.items.find((candidate) =>
      candidate.x >= start && candidate.x < end && /^-?[\d,.]+$/.test(candidate.text)
    );
    return item ? parseNumber(item.text.replace(/,/g, '')) : null;
  };
  const records = [];
  const sourcePages = [null];
  const particularsSplit = (particularsX + companyX) / 2;
  const periodMatch = rows.map((row) => displayText(row.items)).join('\n')
    .match(/(\d{2}-\d{2}-\d{2,4})\s+to\s+(\d{2}-\d{2}-\d{2,4})/i);
  let currentCustomerParts = [];
  let inCustomerDetails = false;
  let printedReportTotal = null;

  for (let index = tableHeaderIndex + 1; index < rows.length; index += 1) {
    const row = rows[index];
    if (row.items.some((item) => item.text === 'Totals:')) {
      const amountItem = [...row.items].reverse().find((item) => item.x >= amountX - 10);
      if (amountItem) printedReportTotal = parseNumber(amountItem.text.replace(/,/g, ''));
      continue;
    }

    const company = cellTextAt(row, companyX, dateX);
    const productItems = row.items.filter((item) =>
      item.x >= particularsX && item.x < companyX && !/^-?[\d,.]+$/.test(item.text)
    );
    const previous = rows[index - 1]?.pageNumber === row.pageNumber ? rows[index - 1] : null;
    const next = rows[index + 1]?.pageNumber === row.pageNumber ? rows[index + 1] : null;
    const directDate = cellTextAt(row, dateX, voucherX);
    const dateText = directDate || [
      cellTextAt(previous, dateX, voucherX),
      cellTextAt(next, dateX, voucherX)
    ].join('');
    const directVoucher = cellTextAt(row, voucherX, quantityX);
    const voucherNumber = directVoucher || [
      cellTextAt(previous, voucherX, quantityX),
      cellTextAt(next, voucherX, quantityX)
    ].join('');
    const quantity = numberAt(row, quantityX - 5, nextColumn(quantityX, columnStarts));
    const amount = numberAt(row, amountX - 10, Infinity);
    const hasVoucherContext = Boolean(dateText && voucherNumber);
    const isDetailRow = Boolean(
      company && productItems.length && (quantity !== null || amount !== null || hasVoucherContext)
    );

    if (!isDetailRow) {
      const customerText = displayText(row.items.filter((item) =>
        item.x >= particularsX && item.x < particularsSplit &&
        !/^-?[\d,.]+$/.test(item.text)
      ));
      if (customerText && !/^(?:Page\s+No\.?|Grand\s+Total|Total)$/i.test(customerText)) {
        if (inCustomerDetails) currentCustomerParts = [];
        currentCustomerParts.push(customerText);
        inCustomerDetails = false;
      }
      continue;
    }

    const productName = displayText(productItems.filter((item) => item.x < particularsSplit));
    const pack = displayText(productItems.filter((item) => item.x >= particularsSplit)) || null;
    const schemeQuantityX = schemeColumns[0];
    const schemeDiscountX = schemeColumns[1];
    const voucherDate = parseDate(dateText.replace(/\s+/g, ''));
    records.push([
      currentCustomerParts.join(' ').trim(),
      productName,
      company,
      voucherDate,
      voucherNumber.replace(/\s+/g, '') || null,
      null,
      pack,
      null,
      quantity,
      numberAt(row, schemeQuantityX - 5, nextColumn(schemeQuantityX, columnStarts)),
      numberAt(row, rateX - 15, amountX - 10),
      amount,
      null
    ]);
    sourcePages.push(row.pageNumber);
    inCustomerDetails = true;
  }

  if (!records.length) {
    throw new Error('The customer-wise product report uses an unsupported or incomplete column layout.');
  }
  const sheets = buildPartyWiseReportSheet(records, {
    reportPeriodStart: periodMatch ? parseDate(periodMatch[1]) : null,
    reportPeriodEnd: periodMatch ? parseDate(periodMatch[2]) : null,
    printedReportTotal,
    sourcePages
  });
  return extractTabularRows(
    sheets,
    buildMappingOptions(sheets),
    crypto.createHash('sha256').update(buffer).digest('hex')
  );
}

function customerProductPdfReport(rows, buffer) {
  const rowText = (row) => displayText(row.items);
  if (!rows.some((row) => /Customer-wise,\s*product-wise sale\/DC details/i.test(rowText(row)))) {
    return null;
  }

  const tableHeaderIndex = rows.findIndex((row) => rowText(row).includes('Particulars'));
  if (tableHeaderIndex < 0) {
    throw new Error('The customer-wise product report has no column headings.');
  }
  const headerRows = rows.slice(Math.max(0, tableHeaderIndex - 3), tableHeaderIndex + 4);
  const companyX = headerRows
    .flatMap((row) => row.items)
    .find((item) => /^Com(?:pany)?$/i.test(item.text))?.x;
  if (companyX !== undefined && companyX >= 250) {
    return wrappedCustomerProductPdfReport(rows, buffer, tableHeaderIndex);
  }

  const allText = rows.map(rowText).join('\n');
  const periodMatch = allText.match(/(\d{2}-\d{2}-\d{2,4})\s+to\s+(\d{2}-\d{2}-\d{2,4})/i);
  const records = [];
  const sourcePages = [null];
  let currentCustomer = '';
  let printedReportTotal = null;

  for (let index = tableHeaderIndex; index < rows.length; index += 1) {
    const row = rows[index];
    const text = rowText(row);
    if (text.includes('Particulars')) {
      continue;
    }
    if (row.items.some((item) => item.text === 'Totals:')) {
      const amountItem = [...row.items].reverse().find((item) => item.x >= 700);
      if (amountItem) printedReportTotal = parseNumber(amountItem.text.replace(/,/g, ''));
      continue;
    }

    const dateItem = row.items.find((item) =>
      item.x >= 185 && item.x < 235 && DATE_PATTERN.test(item.text)
    );
    const voucherItem = row.items.find((item) => item.x >= 230 && item.x < 304);
    const leftText = displayText(row.items.filter((item) => item.x < 166));
    if (!dateItem || !voucherItem) {
      if (leftText && !/^(?:Page\s+No\.?|Grand\s+Total|Total)$/i.test(leftText)) {
        currentCustomer = leftText;
      }
      continue;
    }

    const valueAt = (start, end = Infinity) => {
      const item = row.items.find((candidate) =>
        candidate.x >= start && candidate.x < end && /^-?[\d,.]+$/.test(candidate.text)
      );
      if (!item) return null;
      return parseNumber(item.text.replace(/,/g, ''));
    };
    const productName = displayText(row.items.filter((item) => item.x < 130));
    const pack = displayText(row.items.filter((item) => item.x >= 130 && item.x < 163)) || null;
    const company = row.items.find((item) => item.x >= 163 && item.x < 185)?.text || null;
    const voucherDate = parseDate(dateItem.text);
    records.push([
      currentCustomer,
      productName,
      company,
      voucherDate,
      voucherItem.text,
      null,
      pack,
      row.items.find((item) => item.x >= 426 && item.x < 499)?.text || null,
      valueAt(300, 350),
      valueAt(350, 410),
      valueAt(670, 740),
      valueAt(740),
      valueAt(638, 676)
    ]);
    sourcePages.push(row.pageNumber);
  }

  if (!records.length) {
    throw new Error('The customer-wise product report uses an unsupported or incomplete column layout.');
  }
  const sheets = buildPartyWiseReportSheet(records, {
    reportPeriodStart: periodMatch ? parseDate(periodMatch[1]) : null,
    reportPeriodEnd: periodMatch ? parseDate(periodMatch[2]) : null,
    printedReportTotal,
    sourcePages
  });
  return extractTabularRows(
    sheets,
    buildMappingOptions(sheets),
    crypto.createHash('sha256').update(buffer).digest('hex')
  );
}

// Excel version of the same template: rebuild each row as the text line the PDF would have,
// taking cells by their column heading so that blank Free / Prod.Dis cells are handled.
function statementTextFromSheets(sheets) {
  // Numbers may be real cells or text ("1", "1606.8", "1,606.80", "₹ 160.68", "-").
  const money = (value) => {
    const clean = String(value ?? '').replace(/[,₹\s]/g, '');
    if (clean === '-') return '';
    return /^-?(\d+\.?\d*|\.\d+)$/.test(clean) ? Number(clean).toFixed(2) : clean;
  };
  const day = (value) => {
    let date;
    if (value instanceof Date) {
      // Local midnight, sometimes a few seconds short: move to midday before reading the day.
      const midday = new Date(value.getTime() + 43200000);
      date = new Date(Date.UTC(midday.getFullYear(), midday.getMonth(), midday.getDate()));
    } else if (typeof value === 'number') {
      date = new Date(Math.round((value - 25569) * 86400000));
    } else {
      // Text dates: 31-Jan-26, 31 Jan 2026, 31/01/2026, 31.01.26 (day first) or 2026-01-31.
      const raw = String(value ?? '').trim();
      const months = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
      let m = raw.match(/^(\d{4})-(\d\d?)-(\d\d?)/);
      let parts = m && [+m[1], +m[2], +m[3]];
      if (!parts && (m = raw.match(/^(\d\d?)[-\/. ](\d\d?|[A-Za-z]{3,9})[-\/. ](\d\d|\d{4})$/))) {
        const number = /^\d+$/.test(m[2]) ? +m[2] : months.indexOf(m[2].slice(0, 3).toLowerCase()) + 1;
        parts = [m[3].length === 2 ? 2000 + +m[3] : +m[3], number, +m[1]];
      }
      if (parts) date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
      // An impossible or unknown date stays as written, so the line is reported, not guessed.
      if (!parts || date.getUTCMonth() !== parts[1] - 1 || date.getUTCDate() !== parts[2]) return raw;
    }
    const month = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')[date.getUTCMonth()];
    return `${date.getUTCDate()}-${month}-${String(date.getUTCFullYear()).slice(2)}`;
  };
  const names = ['code', 'productname', 'pack', 'invser', 'invdmno', 'date', 'batchno', 'qty', 'free', 'rate', 'value', 'proddis'];
  let columns = null;
  const lines = [];
  for (const sheet of sheets) {
    for (const row of sheet.rows) {
      const cells = Array.from(row || [], (cell) => String(cell ?? '').trim());
      const filled = cells.filter(Boolean);
      // Keep blank rows so line numbers still match the sheet's row numbers.
      if (!filled.length) { lines.push(''); continue; }
      const keys = cells.map((cell) => cell.toLowerCase().replace(/[^a-z]/g, ''));
      const get = (name) => row[columns?.[name]] ?? '';
      const totalAt = cells.findIndex((cell) => /^(total:?|total value:?|grand total:?)$/i.test(cell));
      if (keys.includes('code') && keys.includes('productname')) {
        columns = Object.fromEntries(names.map((name) => [name, keys.indexOf(name)]));
        lines.push('Code Product Name Pack');
      } else if (totalAt >= 0) {
        const numbers = row.slice(totalAt + 1).filter((cell) => String(cell ?? '').trim()).map(money);
        if (numbers.length === 1) numbers.push('0.00');
        lines.push(`${cells[totalAt].replace(/:?$/, /value|grand/i.test(cells[totalAt]) ? '' : ':')} ${numbers.join(' ')}`);
      } else if (columns && /^\d{8}$/.test(String(get('code')).trim())) {
        const text = ['code', 'productname', 'pack', 'invser', 'invdmno'].map(get);
        lines.push([...text, day(get('date')), get('batchno'), ...['qty', 'free', 'rate', 'value', 'proddis'].map((name) => money(get(name)))]
          .map((part) => String(part).trim()).filter(Boolean).join(' '));
      } else {
        lines.push(filled.join(' '));
      }
    }
  }
  return lines.join('\n');
}

function extractStatementSheets(sheets) {
  return statementFromText(statementTextFromSheets(sheets));
}

function customerProductSalesStatement(rows) {
  return statementFromText(rows.map((row) => displayText(row.items)).join('\n'));
}

function statementFromText(text) {
  const itemwise = /^Itemwise-Billwise/m.test(text);
  if (!itemwise && (!/Customer-Wise Product-Wise Sales/i.test(text) || !/Customer: \[\w+\]/.test(text))) return null;

  const parsed = itemwise ? parseItemwise(text) : parseStatement(text);
  // Never import a partial statement: any unread line or total mismatch stops the upload.
  if (parsed.status === 'needs_review') throw new Error(parsed.issues.slice(0, 5).join('; ') || 'No rows were read.');

  const agency = itemwise ? [null, null, parsed.agencyName] : text.match(/Agency : \[(\w+)\] (.+)/);
  const sheets = buildPartyWiseReportSheet(parsed.rows.map((row) => [
    row.customerName, row.product, agency?.[2] ?? null, row.date.split('-').reverse().join('-'),
    row.docNo, row.docType, row.pack, row.batch, row.qty, row.freeQty, row.rate, row.value, null
  ]), {
    reportPeriodStart: parsed.periodFrom,
    reportPeriodEnd: parsed.periodTo,
    printedReportTotal: parsed.status === 'total_mismatch'
      ? parsed.grandTotal
      : Number(parsed.rows.reduce((sum, row) => sum + row.value, 0).toFixed(2))
  });
  const extraction = extractTabularRows(sheets, buildMappingOptions(sheets), '');
  extraction.rows.forEach((row, index) => Object.assign(row, {
    companyCode: agency?.[1] ?? null,
    discount: parsed.rows[index].discount,
    discountType: 'amount',
    rawSourceLine: parsed.rows[index].source.slice(0, 1000),
    sourceRowNumber: parsed.rows[index].line
  }));
  // Show printed-total mistakes on the affected rows in the preview.
  for (const [noteIndex, note] of parsed.warnings.entries()) {
    const code = parsed.warningKeys ? parsed.warningKeys[noteIndex] : note.split(' ')[1];
    extraction.rows.forEach((row, index) => {
      if (parsed.rows[index].customerCode === code) row.warnings?.push(`Printed total in the file is wrong. ${note}`);
    });
  }
  if (parsed.statementNotes?.length) extraction.statementNotes = parsed.statementNotes;
  if (parsed.status === 'total_mismatch') extraction.totalMismatch = parsed.issues;
  const [stockistName, headquarters] = parsed.stockist.split(',').map((part) => part.trim());
  return { ...extraction, stockistName, headquarters: headquarters || null };
}

function universalExtraction(parsed) {
  const sheets = buildPartyWiseReportSheet(parsed.rows.map((r) => [
    r.customer, r.product, null, r.date.split('-').reverse().join('-'), r.docNo,
    r.docNo?.match(/^[A-Z]+/)?.[0] ?? null, null, r.batch, r.qty, r.freeQty, r.rate, r.value, null
  ]), {
    reportPeriodStart: parsed.periodFrom,
    reportPeriodEnd: parsed.periodTo,
    printedReportTotal: parsed.grandTotal
  });
  const extraction = extractTabularRows(sheets, buildMappingOptions(sheets), '');
  extraction.rows.forEach((row, index) => Object.assign(row, {
    mrp: parsed.rows[index].mrp,
    discount: parsed.rows[index].discount,
    discountType: 'amount',
    rawSourceLine: parsed.rows[index].source.slice(0, 1000),
    sourceRowNumber: parsed.rows[index].line
  }));
  extraction.statementNotes = ['New layout read by the general reader. Check party and product names in the preview before saving.'];
  return { ...extraction, stockistName: parsed.stockist, headquarters: parsed.headquarters };
}

// The summary has no bill dates, so every row is dated the last day of the report period.
function summaryExtraction(parsed) {
  if (parsed.issues.length) throw new Error(parsed.issues.slice(0, 10).join('; '));
  const date = parsed.periodTo.split('-').reverse().join('-');
  const sheets = buildPartyWiseReportSheet(parsed.rows.map((r) => [
    r.customer, r.product, r.pack, date, null, null, null, null, r.qty, r.freeQty, r.rate, r.value, null
  ]), {
    reportPeriodStart: parsed.periodFrom,
    reportPeriodEnd: parsed.periodTo,
    printedReportTotal: parsed.grandTotal
  });
  const extraction = extractTabularRows(sheets, buildMappingOptions(sheets), '');
  extraction.rows.forEach((row, index) => Object.assign(row, {
    rawSourceLine: parsed.rows[index].source,
    sourceRowNumber: parsed.rows[index].line
  }));
  extraction.statementNotes = [`Monthly summary without bill dates: rows are dated ${date}.`];
  return { ...extraction, stockistName: parsed.stockist, headquarters: parsed.headquarters };
}

async function extractPdf(buffer) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({
    data: new Uint8Array(buffer),
    disableWorker: true,
    standardFontDataUrl
  });
  const document = await task.promise;

  try {
    const pages = [];
    const allText = [];
    const positionedRows = [];
    let printedReportTotal = null;
    let customerName = '';
    let sourceRowNumber = 0;

    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();
      const rows = groupItemsIntoRows(content.items);
      let tableHeaderSeen = false;

      for (const row of rows) {
        positionedRows.push({ pageNumber, ...row });
        const rowText = displayText(row.items);
        allText.push(rowText);

        if (row.items.some((item) => item.text === 'Totals:')) {
          const amountItem = [...row.items].reverse().find((item) => item.x >= 500);
          if (amountItem) printedReportTotal = parseNumber(amountItem.text);
          continue;
        }
        if (row.items.some((item) => item.text === 'Particulars')) {
          tableHeaderSeen = true;
          continue;
        }
        if (!tableHeaderSeen || /^(Continued|Generated at)/i.test(rowText)) continue;

        const dateItem = row.items.find((item) => item.x >= 185 && item.x < 255 && DATE_PATTERN.test(item.text));
        const voucherItem = row.items.find((item) =>
          item.x >= 255 && item.x < 350 && /^(SO|SCN\/)/i.test(item.text)
        );
        const companyItem = row.items.find((item) =>
          item.x >= 166 && item.x < 190 && /^[A-Z]{2,6}$/i.test(item.text)
        );
        const hasProductText = row.items.some((item) => item.x >= 20 && item.x < 166);
        if (dateItem || voucherItem || (companyItem && hasProductText)) {
          sourceRowNumber += 1;
          pages.push(parseDetailRow(row, pageNumber, customerName, sourceRowNumber));
          continue;
        }

        if (looksLikeCustomerHeading(row)) {
          customerName = displayText(row.items.filter((item) => item.x < 166));
        }
      }
    }

    const pageText = positionedRows.map((row) => displayText(row.items)).join('\n');
    const summary = parsePartyItemSummary(pageText);
    if (summary) return summaryExtraction(summary);
    const universal = parseUniversal(pageText);
    const reportExtraction = customerProductSalesStatement(positionedRows, buffer) ||
      partyWisePdfReport(positionedRows, buffer) ||
      productCustomerWisePdfReport(positionedRows, buffer) ||
      customerProductPdfReport(positionedRows, buffer) ||
      (universal?.verified ? universalExtraction(universal) : null);
    if (reportExtraction) {
      return { ...reportExtraction, pageCount: document.numPages, fileSha256: crypto.createHash('sha256').update(buffer).digest('hex') };
    }

    // Say exactly which lines failed instead of saving part of a statement.
    if (!pages.length && universal) throw new Error(universal.issues.slice(0, 10).join('; ') || 'No rows were read.');

    const allTextJoined = allText.join('\n');
    const periodMatch = allTextJoined.match(/(\d{2}-\d{2}-\d{2,4})\s+to\s+(\d{2}-\d{2}-\d{2,4})/i);
    const periodStart = periodMatch ? parseDate(periodMatch[1]) : null;
    const periodEnd = periodMatch ? parseDate(periodMatch[2]) : null;
    const validRowCount = pages.filter((row) => row.errors.length === 0).length;
    const parsedAmountTotal = Number(
      pages.reduce((sum, row) => sum + (row.amount === null ? 0 : row.amount), 0).toFixed(2)
    );

    return {
      pageCount: document.numPages,
      reportPeriodStart: periodStart,
      reportPeriodEnd: periodEnd,
      printedReportTotal,
      parsedAmountTotal,
      reconciliationDifference: printedReportTotal === null
        ? null
        : Number((parsedAmountTotal - printedReportTotal).toFixed(2)),
      rows: pages,
      parsedRowCount: pages.length,
      validRowCount,
      invalidRowCount: pages.length - validRowCount,
      fileSha256: crypto.createHash('sha256').update(buffer).digest('hex')
    };
  } finally {
    await document.destroy();
  }
}

module.exports = { extractPdf, extractStatementSheets };
