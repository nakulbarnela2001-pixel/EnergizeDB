const express = require('express');
const pool = require('../config/database');
const { httpError, parseDateParameter, parseInteger } = require('../utils/http');
const { createSalesCsv, createSalesWorkbook } = require('../services/sales-export');

const router = express.Router();
const maxPrintReportRows = 5000;

const salesRowQuery = `SELECT st.transaction_id, st.import_batch_id, c.customer_id, c.display_name AS medical_name,
                              p.product_id, p.display_name AS product_name, st.company, st.company_code,
                              st.customer_address, st.area,
                              DATE_FORMAT(st.voucher_date, '%Y-%m-%d') AS voucher_date,
                              st.voucher_number, st.voucher_type, st.pack, st.batch_number,
                              DATE_FORMAT(st.expiry_date, '%Y-%m-%d') AS expiry_date, st.quantity,
                              st.scheme_quantity, st.scheme_discount, st.tax_percent, st.discount_value,
                              st.discount_type, st.mrp, st.rate, st.amount, st.discount_percent,
                              st.source_page, st.source_row_number,
                              ibm.stockist_name, ibm.headquarters
                       FROM sales_transactions st
                       JOIN customers c ON c.customer_id = st.customer_id
                       JOIN products p ON p.product_id = st.product_id
                       LEFT JOIN import_batches ibm ON ibm.import_batch_id = st.import_batch_id`;

function buildSalesFilters(query) {
  const conditions = [];
  const parameters = [];

  for (const [parameter, column] of [
    ['medicalName', 'c.display_name'],
    ['productName', 'p.display_name'],
    ['voucherNumber', 'st.voucher_number'],
    ['voucherType', 'st.voucher_type'],
    ['pack', 'st.pack'],
    ['batchNumber', 'st.batch_number'],
    ['company', 'st.company']
  ]) {
    if (query[parameter] !== undefined && String(query[parameter]).trim()) {
      conditions.push(`${column} LIKE ?`);
      parameters.push(`%${String(query[parameter]).trim()}%`);
    }
  }

  // Stockist and HQ are stored on the import that each sale came from.
  for (const [parameter, column] of [['stockistName', 'stockist_name'], ['headquarters', 'headquarters']]) {
    if (query[parameter] !== undefined && String(query[parameter]).trim()) {
      conditions.push(`EXISTS (SELECT 1 FROM import_batches ib
        WHERE ib.import_batch_id = st.import_batch_id AND TRIM(ib.${column}) IN (${String(query[parameter]).trim().split('|').map(() => '?')}))`);
      parameters.push(...String(query[parameter]).trim().split('|'));
    }
  }

  const months = !query.month ? [] : String(query.month).split('|').map((m) => parseInteger(m, 'month', { min: 1, max: 12 }));
  const month = months.length === 1 ? months[0] : null;
  if (months.length > 1) { conditions.push(`MONTH(st.voucher_date) IN (${months.map(() => '?')})`); parameters.push(...months); }
  const year = !query.year ? null : parseInteger(query.year, 'year', { min: 1900, max: 9999 });
  if (month && year) {
    const start = `${year}-${String(month).padStart(2, '0')}-01`;
    const endDate = new Date(Date.UTC(year, month, 1));
    const end = endDate.toISOString().slice(0, 10);
    conditions.push('st.voucher_date >= ? AND st.voucher_date < ?');
    parameters.push(start, end);
  } else if (year) {
    conditions.push('st.voucher_date >= ? AND st.voucher_date < ?');
    parameters.push(`${year}-01-01`, `${year + 1}-01-01`);
  } else if (month) {
    conditions.push('MONTH(st.voucher_date) = ?');
    parameters.push(month);
  }

  const startDate = parseDateParameter(query.startDate || query.fromDate, 'startDate');
  const endDate = parseDateParameter(query.endDate || query.toDate, 'endDate');
  if (startDate && endDate && startDate > endDate) {
    throw httpError(400, 'startDate must be on or before endDate.');
  }
  if (startDate) {
    conditions.push('st.voucher_date >= ?');
    parameters.push(startDate);
  }
  if (endDate) {
    conditions.push('st.voucher_date <= ?');
    parameters.push(endDate);
  }

  const type = query.type || query.transactionType;
  if (type !== undefined) {
    if (type !== 'sale' && type !== 'return') {
      throw httpError(400, 'type must be either "sale" or "return".');
    }
    conditions.push(type === 'return'
      ? '(COALESCE(st.quantity, 0) < 0 OR COALESCE(st.amount, 0) < 0)'
      : '(COALESCE(st.quantity, 0) >= 0 AND COALESCE(st.amount, 0) >= 0)');
  }

  return {
    sql: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '',
    parameters
  };
}

router.get('/export', async (req, res, next) => {
  try {
    const filters = buildSalesFilters(req.query);
    const [rows] = await pool.execute(
      `${salesRowQuery}
       ${filters.sql}
       ORDER BY st.voucher_date DESC, st.transaction_id DESC`,
      filters.parameters
    );
    const workbook = createSalesWorkbook(rows);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="sales-records.xlsx"');
    res.setHeader('X-Export-Record-Count', String(rows.length));
    res.send(workbook);
  } catch (error) {
    next(error);
  }
});

router.get('/report', async (req, res, next) => {
  try {
    const filters = buildSalesFilters(req.query);
    const [[summary]] = await pool.execute(
      `SELECT COUNT(*) AS total, COALESCE(SUM(st.amount), 0) AS total_amount
       FROM sales_transactions st
       JOIN customers c ON c.customer_id = st.customer_id
       JOIN products p ON p.product_id = st.product_id
       ${filters.sql}`,
      filters.parameters
    );
    if (Number(summary.total) > maxPrintReportRows) {
      throw httpError(413, `Print/PDF reports are limited to ${maxPrintReportRows} matching transactions. Use Excel or CSV for larger exports.`);
    }
    const [rows] = await pool.execute(
      `${salesRowQuery}
       ${filters.sql}
       ORDER BY st.voucher_date DESC, st.transaction_id DESC
       LIMIT ?`,
      [...filters.parameters, maxPrintReportRows + 1]
    );
    if (rows.length > maxPrintReportRows) {
      throw httpError(413, `Print/PDF reports are limited to ${maxPrintReportRows} matching transactions. Use Excel or CSV for larger exports.`);
    }
    res.json({
      data: rows,
      summary: { total: summary.total, totalAmount: summary.total_amount }
    });
  } catch (error) {
    next(error);
  }
});

router.get('/export.csv', async (req, res, next) => {
  try {
    const filters = buildSalesFilters(req.query);
    const [rows] = await pool.execute(
      `${salesRowQuery}
       ${filters.sql}
       ORDER BY st.voucher_date DESC, st.transaction_id DESC`,
      filters.parameters
    );
    const csv = createSalesCsv(rows);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="sales-records.csv"');
    res.setHeader('X-Export-Record-Count', String(rows.length));
    res.send(csv);
  } catch (error) {
    next(error);
  }
});

router.get('/filter-options', async (req, res, next) => {
  try {
    const [rows] = await pool.execute(
      `SELECT DISTINCT TRIM(ib.stockist_name) AS stockist, TRIM(ib.headquarters) AS hq
       FROM import_batches ib
       WHERE EXISTS (SELECT 1 FROM sales_transactions st WHERE st.import_batch_id = ib.import_batch_id)`
    );
    const unique = (key) => [...new Set(rows.map((row) => row[key]).filter(Boolean))]
      .sort((left, right) => left.localeCompare(right));
    res.json({ stockists: unique('stockist'), headquarters: unique('hq') });
  } catch (error) {
    next(error);
  }
});

router.get('/', async (req, res, next) => {
  try {
    const page = parseInteger(req.query.page, 'page', { fallback: 1 });
    const limit = parseInteger(req.query.limit, 'limit', { min: 1, max: 100, fallback: 25 });
    const offset = (page - 1) * limit;
    if (!Number.isSafeInteger(offset)) throw httpError(400, 'page is too large.');
    const filters = buildSalesFilters(req.query);
    const [countRows] = await pool.execute(
      `SELECT COUNT(*) AS total, COALESCE(SUM(st.amount), 0) AS total_amount
       FROM sales_transactions st
       JOIN customers c ON c.customer_id = st.customer_id
       JOIN products p ON p.product_id = st.product_id
       ${filters.sql}`,
      filters.parameters
    );
    const [rows] = await pool.execute(
      `${salesRowQuery}
       ${filters.sql}
       ORDER BY st.voucher_date DESC, st.transaction_id DESC
       LIMIT ? OFFSET ?`,
      [...filters.parameters, limit, offset]
    );
    res.json({
      data: rows,
      summary: { totalAmount: countRows[0].total_amount },
      pagination: { page, limit, total: countRows[0].total, pages: Math.ceil(countRows[0].total / limit) }
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
