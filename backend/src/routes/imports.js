const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs/promises');
const express = require('express');
const multer = require('multer');
const pool = require('../config/database');
const { auditImport } = require('../services/import-audit');
const { extractPdf, extractStatementSheets } = require('../services/pdf-extraction');
const { extractPartySummarySheets } = require('../services/party-summary-excel');
const { extractSaleDetailsPdf } = require('../services/sale-details-pdf');
const { extractSalesReportSheets } = require('../services/sales-report-excel');
const {
  buildMappingOptions,
  buildDatasetFromObjects,
  buildDatasetFromSheet,
  extractTabularRows,
  parseWordFile,
  parseTextReportFile,
  parseTabularFile
} = require('../services/tabular-extraction');
const { httpError, parseInteger } = require('../utils/http');
const normalizeName = require('../utils/normalize-name');

const router = express.Router();
const previews = new Map();
const filesBeingSaved = new Set();
const previewLifetimeMs = 30 * 60 * 1000;
const previewPageSize = 25;
const originalsDir = path.join(__dirname, '../../uploads');
const salesTransactionColumns = [
  'import_batch_id', 'customer_id', 'product_id', 'company', 'company_code',
  'customer_address', 'area', 'voucher_date', 'voucher_number', 'voucher_type',
  'pack', 'batch_number', 'expiry_date', 'quantity', 'scheme_quantity',
  'scheme_discount', 'tax_percent', 'discount_value', 'discount_type', 'mrp',
  'rate', 'amount', 'discount_percent', 'source_page', 'source_row_number',
  'raw_source_line'
];
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 1 }
});
const supportedExtensions = new Set([
  '.pdf', '.doc', '.docx', '.txt', '.csv', '.tsv', '.xls', '.xlsx', '.xlsm', '.ods', '.json'
]);

function cleanExpiredPreviews() {
  const now = Date.now();
  for (const [token, preview] of previews) {
    if (preview.expiresAt <= now) previews.delete(token);
  }
}

function safeFilename(value) {
  return path.basename(value).replace(/[\\/]/g, '_').slice(0, 255) || 'sales-report';
}

function previewResponse(preview, token) {
  const summary = { ...preview.extraction };
  delete summary.rows;
  return {
    previewToken: token,
    filename: preview.filename,
    format: preview.format,
    mode: preview.mode,
    datasetMode: preview.mode === 'dataset',
    salesImportEligible: preview.salesImportEligible,
    dataset: {
      columns: preview.dataset.columns,
      rowCount: preview.dataset.rowCount
    },
    ...summary,
    rows: [],
    ...(preview.tabularOptions ? { tabular: preview.tabularOptions } : {})
  };
}

function datasetExtraction(dataset, fileSha256, metadata = {}) {
  return {
    reportPeriodStart: metadata.reportPeriodStart ?? null,
    reportPeriodEnd: metadata.reportPeriodEnd ?? null,
    printedReportTotal: metadata.printedReportTotal ?? null,
    parsedAmountTotal: null,
    reconciliationDifference: null,
    rows: [],
    parsedRowCount: dataset.rowCount,
    validRowCount: dataset.rowCount,
    invalidRowCount: 0,
    fileSha256
  };
}

function isSalesMapping(options) {
  return options.mapping.customerName !== null &&
    options.mapping.productName !== null &&
    options.mapping.voucherDate !== null;
}

function canImportSales(mode, extraction) {
  return mode === 'sales' &&
    !extraction.totalMismatch &&
    extraction.invalidRowCount === 0 &&
    (extraction.reconciliationDifference === null || extraction.reconciliationDifference === 0);
}

function optionalMetadata(value, field, maxLength) {
  if (value == null) return null;
  if (typeof value !== 'string') throw httpError(400, `${field} must be text.`);
  const normalized = value.trim();
  if (normalized.length > maxLength) {
    throw httpError(400, `${field} must be ${maxLength} characters or fewer.`);
  }
  return normalized || null;
}

function quoteDynamicIdentifier(value) {
  if (!/^[a-z][a-z0-9_]{0,63}$/.test(value)) {
    throw new Error('The generated import table contains an invalid identifier.');
  }
  return `\`${value}\``;
}

async function insertSalesTransactionBatch(connection, rows) {
  const rowPlaceholders = `(${salesTransactionColumns.map(() => '?').join(', ')})`;
  const placeholders = rows.map(() => rowPlaceholders).join(', ');
  const values = rows.flat();
  await connection.execute(
    `INSERT INTO sales_transactions (${salesTransactionColumns.join(', ')})
     VALUES ${placeholders}`,
    values
  );
}

router.post('/preview', upload.fields([
  { name: 'file', maxCount: 1 },
  { name: 'pdf', maxCount: 1 }
]), async (req, res, next) => {
  try {
    cleanExpiredPreviews();
    const file = req.files?.file?.[0] || req.files?.pdf?.[0];
    if (!file) throw httpError(400, 'Choose a PDF, Word, text, CSV, TSV, Excel, OpenDocument, or JSON file to import.');
    const extension = path.extname(file.originalname).toLowerCase();
    if (!supportedExtensions.has(extension)) {
      throw httpError(415, 'Supported formats are PDF, DOC, DOCX, TXT, CSV, TSV, XLS, XLSX, XLSM, ODS, and JSON.');
    }

    if (extension === '.pdf' &&
        !file.buffer.subarray(0, 1024).includes(Buffer.from('%PDF-'))) {
      throw httpError(400, 'The uploaded file is not a valid PDF.');
    }

    const fileSha256 = crypto.createHash('sha256').update(file.buffer).digest('hex');
    const [existing] = await pool.execute(
      `SELECT import_batch_id, original_filename, created_at
       FROM import_batches WHERE file_sha256 = ? AND status = 'committed' LIMIT 1`,
      [fileSha256]
    );
    if (existing.length) {
      return res.status(409).json({
        error: 'This exact file has already been imported.',
        existingImport: existing[0]
      });
    }

    // Keep the untouched upload for auditing, named by its fingerprint.
    await fs.mkdir(originalsDir, { recursive: true });
    await fs.writeFile(path.join(originalsDir, `${fileSha256}${extension}`), file.buffer);

    let extraction;
    let tabularData = null;
    let tabularOptions = null;
    let dataset;
    let mode;
    try {
      if (extension === '.pdf') {
        extraction = await extractSaleDetailsPdf(file.buffer) || await extractPdf(file.buffer);
        dataset = buildDatasetFromObjects(extraction.rows);
        mode = 'sales';
      } else {
        if (extension === '.doc' || extension === '.docx') {
          tabularData = await parseWordFile(file.buffer, extension);
        } else if (extension === '.txt') {
          tabularData = parseTextReportFile(file.buffer);
        } else {
          tabularData = parseTabularFile(file.buffer, extension);
        }
        const statement = extractSalesReportSheets(tabularData) || extractPartySummarySheets(tabularData) || extractStatementSheets(tabularData);
        if (!statement) tabularOptions = buildMappingOptions(tabularData);
        dataset = statement
          ? buildDatasetFromObjects(statement.rows)
          : buildDatasetFromSheet(tabularData, tabularOptions);
        if (statement) {
          // A recognised statement needs no manual column mapping.
          extraction = { ...statement, fileSha256 };
          tabularData = null;
          mode = 'sales';
        } else if (isSalesMapping(tabularOptions)) {
          extraction = extractTabularRows(tabularData, tabularOptions, fileSha256);
          mode = 'sales';
        } else {
          extraction = datasetExtraction(dataset, fileSha256, tabularData.find(
            (sheet) => sheet.name === tabularOptions.selectedSheet
          ));
          mode = 'dataset';
        }
      }
    } catch (error) {
      throw httpError(422, `Could not extract this file: ${error.message}`);
    }
    if (extraction.parsedRowCount === 0 || !dataset.rowCount) {
      throw httpError(422, 'No transaction rows were found in this file. Check the selected worksheet and header row.');
    }

    extraction.audit = auditImport({ extraction, sheets: tabularData, options: tabularOptions, mode });

    const previewToken = crypto.randomUUID();
    const preview = {
      fileSha256,
      filename: safeFilename(file.originalname),
      format: extension.slice(1).toUpperCase(),
      extraction,
      dataset,
      mode,
      salesImportEligible: canImportSales(mode, extraction),
      tabularData,
      tabularOptions,
      expiresAt: Date.now() + previewLifetimeMs,
      committing: false
    };
    previews.set(previewToken, preview);

    res.json(previewResponse(preview, previewToken));
  } catch (error) {
    next(error);
  }
});

router.post('/:token/mapping', express.json({ limit: '32kb' }), (req, res, next) => {
  try {
    const preview = previews.get(req.params.token);
    if (!preview || preview.expiresAt <= Date.now()) {
      previews.delete(req.params.token);
      throw httpError(404, 'Preview expired. Upload the file again to create a new preview.');
    }
    if (!preview.tabularData || !preview.tabularOptions) {
      throw httpError(400, 'Column mapping is only available for tabular file imports.');
    }
    if (preview.committing) throw httpError(409, 'This import is already being saved.');

    const tabularOptions = {
      ...preview.tabularOptions,
      selectedSheet: req.body.sheetName,
      selectedHeaderRowIndex: req.body.headerRowIndex,
      mapping: req.body.mapping
    };
    let extraction;
    let dataset;
    let mode;
    try {
      dataset = buildDatasetFromSheet(preview.tabularData, tabularOptions);
      if (isSalesMapping(tabularOptions)) {
        extraction = extractTabularRows(preview.tabularData, tabularOptions, preview.fileSha256);
        mode = 'sales';
      } else {
        extraction = datasetExtraction(dataset, preview.fileSha256, preview.tabularData.find(
          (sheet) => sheet.name === tabularOptions.selectedSheet
        ));
        mode = 'dataset';
      }
    } catch (error) {
      throw httpError(400, error.message);
    }
    if (extraction.parsedRowCount === 0) {
      throw httpError(422, 'No transaction rows were found after this header row.');
    }

    preview.tabularOptions = tabularOptions;
    preview.extraction = extraction;
    preview.dataset = dataset;
    preview.mode = mode;
    extraction.audit = auditImport({ extraction, sheets: preview.tabularData, options: tabularOptions, mode });
    preview.salesImportEligible = canImportSales(mode, extraction);
    res.json(previewResponse(preview, req.params.token));
  } catch (error) {
    next(error);
  }
});

router.get('/:token/rows', (req, res, next) => {
  try {
    const preview = previews.get(req.params.token);
    if (!preview || preview.expiresAt <= Date.now()) {
      previews.delete(req.params.token);
      throw httpError(404, 'Preview expired. Upload the file again to create a new preview.');
    }

    const page = parseInteger(req.query.page, 'page', { fallback: 1 });
    const limit = parseInteger(req.query.limit, 'limit', {
      min: 1,
      max: 100,
      fallback: previewPageSize
    });
    const offset = (page - 1) * limit;
    if (!Number.isSafeInteger(offset)) throw httpError(400, 'page is too large.');
    const sourceRows = preview.mode === 'dataset'
      ? preview.dataset.rows
      : preview.extraction.rows;
    const rows = sourceRows.slice(offset, offset + limit);
    res.json({
      data: rows,
      pagination: {
        page,
        limit,
        total: sourceRows.length,
        pages: Math.ceil(sourceRows.length / limit)
      }
    });
  } catch (error) {
    next(error);
  }
});

router.post('/:token/confirm', async (req, res, next) => {
  const preview = previews.get(req.params.token);
  if (!preview || preview.expiresAt <= Date.now()) {
    previews.delete(req.params.token);
    return next(httpError(404, 'Preview expired. Upload the file again to create a new preview.'));
  }
  if (preview.committing) return next(httpError(409, 'This import is already being saved.'));
  if (preview.extraction.audit?.errors.length) {
    return next(httpError(422, `Nothing was saved. ${preview.extraction.audit.errors.join(' ')}`));
  }
  // A file saved without sales records looks uploaded but never appears in Sales records.
  if (preview.mode !== 'sales') {
    return next(httpError(422, 'Nothing was saved. The party, product and date columns were not all identified, so no sales records would be created. Map those columns first.'));
  }
  // Printed totals disagree: save only on the user's explicit acceptance.
  if (preview.extraction.totalMismatch && req.body?.acceptDifference === true &&
      preview.extraction.invalidRowCount === 0) {
    preview.salesImportEligible = true;
  }
  // Silently saving a file without its sales is worse than refusing it.
  if (preview.mode === 'sales' && !preview.salesImportEligible) {
    const bad = preview.extraction.rows.filter((row) => row.errors.length).slice(0, 5)
      .map((row) => `row ${row.sourceRowNumber}: ${row.errors.join(' ')}`);
    const difference = preview.extraction.reconciliationDifference;
    if (difference) bad.push(`rows differ from the printed total by ${difference}`);
    return next(httpError(422, `Nothing was saved. Fix these first - ${bad.join('; ')}`));
  }
  if (filesBeingSaved.has(preview.fileSha256)) return next(httpError(409, 'This file is already being saved.'));
  filesBeingSaved.add(preview.fileSha256);
  preview.committing = true;
  let connection;
  let batchId = null;
  let tableName = null;
  let tableCreated = false;
  let commitCompleted = false;
  try {
    const stockistName = optionalMetadata(req.body?.stockistName, 'Stockist name', 255);
    const headquarters = optionalMetadata(req.body?.headquarters, 'Headquarters', 500);
    if (!preview.dataset.columns.length || !preview.dataset.rows.length) {
      throw httpError(422, 'The selected data has no columns or rows to save.');
    }

    connection = await pool.getConnection();

    // Remove leftovers of a save that was interrupted (crash or restart) for this file.
    const [stale] = await connection.execute(
      `SELECT b.import_batch_id AS id, d.table_name AS tableName FROM import_batches b
       LEFT JOIN import_datasets d ON d.import_batch_id = b.import_batch_id
       WHERE b.file_sha256 = ? AND b.status <> 'committed'`,
      [preview.fileSha256]
    );
    for (const item of stale) {
      for (const table of ['sales_transactions', 'import_datasets', 'import_batches']) {
        await connection.execute(`DELETE FROM ${table} WHERE import_batch_id = ?`, [item.id]);
      }
      if (item.tableName) await connection.query(`DROP TABLE IF EXISTS ${quoteDynamicIdentifier(item.tableName)}`);
    }

    await connection.beginTransaction();

    const [duplicateRows] = await connection.execute(
      `SELECT import_batch_id FROM import_batches WHERE file_sha256 = ? LIMIT 1`,
      [preview.fileSha256]
    );
    if (duplicateRows.length) {
      await connection.rollback();
      previews.delete(req.params.token);
      throw httpError(409, 'This exact file has already been imported.');
    }

    const extraction = preview.extraction;
    const [batchResult] = await connection.execute(
      `INSERT INTO import_batches
       (original_filename, file_sha256, report_period_start, report_period_end,
        stockist_name, headquarters, status, parsed_row_count, valid_row_count,
        invalid_row_count, printed_report_total, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, 'preview', ?, ?, ?, ?, NULL)`,
      [
        preview.filename,
        preview.fileSha256,
        extraction.reportPeriodStart,
        extraction.reportPeriodEnd,
        stockistName ?? extraction.stockistName ?? null,
        headquarters ?? extraction.headquarters ?? null,
        extraction.parsedRowCount,
        extraction.validRowCount,
        extraction.invalidRowCount,
        extraction.printedReportTotal
      ]
    );
    batchId = batchResult.insertId;
    tableName = `import_data_${batchId}`;
    const quotedTableName = quoteDynamicIdentifier(tableName);
    const columnDefinitions = preview.dataset.columns.map((column) =>
      `${quoteDynamicIdentifier(column.key)} LONGTEXT NULL`
    );
    await connection.query(
      `CREATE TABLE ${quotedTableName} (
         record_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
         source_row_number INT UNSIGNED NOT NULL,
         ${columnDefinitions.join(',\n         ')},
         PRIMARY KEY (record_id),
         KEY idx_source_row_number (source_row_number)
       ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
    );
    tableCreated = true;

    await connection.beginTransaction();
    await connection.execute(
      `INSERT INTO import_datasets (import_batch_id, table_name, columns_json, row_count)
       VALUES (?, ?, ?, ?)`,
      [
        batchId,
        tableName,
        JSON.stringify(preview.dataset.columns),
        preview.dataset.rowCount
      ]
    );

    const quotedColumns = preview.dataset.columns.map((column) =>
      quoteDynamicIdentifier(column.key)
    );
    const insertColumns = ['source_row_number', ...quotedColumns].join(', ');
    const batchSize = Math.max(1, Math.floor(60000 / (quotedColumns.length + 1)));
    for (let offset = 0; offset < preview.dataset.rows.length; offset += batchSize) {
      const batch = preview.dataset.rows.slice(offset, offset + batchSize);
      const valuePlaceholders = batch
        .map(() => `(${Array.from({ length: quotedColumns.length + 1 }, () => '?').join(', ')})`)
        .join(', ');
      const values = batch.flatMap((row) => [
        row.sourceRowNumber,
        ...preview.dataset.columns.map((column) => row.values[column.key] ?? null)
      ]);
      await connection.query(
        `INSERT INTO ${quotedTableName} (${insertColumns}) VALUES ${valuePlaceholders}`,
        values
      );
    }

    const customerIds = new Map();
    const productIds = new Map();

    async function resolveEntity(table, cache, displayName) {
      const nameKey = normalizeName(displayName);
      if (cache.has(nameKey)) return cache.get(nameKey);
      await connection.execute(
        `INSERT INTO ${table} (display_name, name_key) VALUES (?, ?)
         ON DUPLICATE KEY UPDATE display_name = VALUES(display_name)`,
        [displayName, nameKey]
      );
      const idColumn = table === 'customers' ? 'customer_id' : 'product_id';
      const [[entity]] = await connection.execute(
        `SELECT ${idColumn} AS id FROM ${table} WHERE name_key = ?`,
        [nameKey]
      );
      if (!entity) throw new Error(`Could not resolve ${table} record.`);
      cache.set(nameKey, entity.id);
      return entity.id;
    }

    if (preview.salesImportEligible) {
      let salesBatch = [];
      const skippedDuplicates = [];
      for (const row of extraction.rows) {
        if (row.errors.length) continue;
        const customerId = await resolveEntity('customers', customerIds, row.customerName);
        const productId = await resolveEntity('products', productIds, row.productName);
        // The same invoice line from an earlier upload (e.g. a re-exported file) is a duplicate.
        const [repeated] = await connection.execute(
          `SELECT import_batch_id FROM sales_transactions
           WHERE import_batch_id <> ? AND customer_id = ? AND product_id = ?
             AND voucher_date <=> ? AND voucher_number <=> ? AND batch_number <=> ?
             AND quantity <=> ? AND scheme_quantity <=> ? AND amount <=> ?
             AND EXISTS (SELECT 1 FROM import_batches b
                         WHERE b.import_batch_id = sales_transactions.import_batch_id
                           AND (b.stockist_name IS NULL OR ? IS NULL OR b.stockist_name = ?)) LIMIT 1`,
          [batchId, customerId, productId, row.voucherDate, row.voucherNumber, row.batchNumber,
            row.quantity, row.schemeQuantity, row.amount,
            stockistName ?? extraction.stockistName ?? null, stockistName ?? extraction.stockistName ?? null]
        );
        if (repeated.length) {
          // Already saved by an earlier import: leave it out, keep everything else, and report it.
          skippedDuplicates.push({
            sourceRow: row.sourceRowNumber, customer: row.customerName, invoice: row.voucherNumber,
            product: row.productName, amount: row.amount, savedInImport: repeated[0].import_batch_id
          });
          continue;
        }
        salesBatch.push([
          batchId, customerId, productId, row.company, row.companyCode,
          row.address, row.area, row.voucherDate, row.voucherNumber, row.voucherType,
          row.pack, row.batchNumber, row.expiryDate, row.quantity, row.schemeQuantity,
          row.schemeDiscount, row.taxPercent, row.discount, row.discountType, row.mrp,
          row.rate, row.amount, row.discountPercent, row.sourcePage, row.sourceRowNumber,
          row.rawSourceLine
        ]);
        if (salesBatch.length >= 500) {
          await insertSalesTransactionBatch(connection, salesBatch);
          salesBatch = [];
        }
      }
      if (salesBatch.length) await insertSalesTransactionBatch(connection, salesBatch);
      if (skippedDuplicates.length) {
        if (skippedDuplicates.length === extraction.validRowCount) {
          throw httpError(409, 'Every row of this file was already saved by earlier imports. Nothing was saved.');
        }
        await connection.execute('UPDATE import_batches SET valid_row_count = ? WHERE import_batch_id = ?',
          [extraction.validRowCount - skippedDuplicates.length, batchId]);
      }
      preview.skippedDuplicates = skippedDuplicates;
    }

    await connection.execute(
      `UPDATE import_batches SET status = 'committed', completed_at = CURRENT_TIMESTAMP
       WHERE import_batch_id = ?`,
      [batchId]
    );
    await connection.commit();
    commitCompleted = true;
    previews.delete(req.params.token);
    res.status(201).json({
      message: 'Import saved successfully.',
      importBatchId: batchId,
      importedRows: preview.dataset.rowCount,
      importedSalesRows: preview.salesImportEligible ? extraction.validRowCount - (preview.skippedDuplicates?.length || 0) : 0,
      skippedDuplicates: preview.skippedDuplicates || [],
      datasetColumns: preview.dataset.columns.length,
      printedReportTotal: extraction.printedReportTotal,
      parsedAmountTotal: extraction.parsedAmountTotal,
      reconciliationDifference: extraction.reconciliationDifference
    });
  } catch (error) {
    if (connection && !commitCompleted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error('Import transaction rollback failed:', rollbackError.message);
      }
      if (tableCreated) {
        try {
          await connection.query(`DROP TABLE IF EXISTS ${quoteDynamicIdentifier(tableName)}`);
        } catch (cleanupError) {
          console.error('Failed to remove a partial imported-data table:', cleanupError.message);
        }
      }
      if (batchId) {
        try {
          await connection.execute(
            'DELETE FROM import_batches WHERE import_batch_id = ?',
            [batchId]
          );
        } catch (cleanupError) {
          console.error('Failed to remove a partial import batch:', cleanupError.message);
        }
      }
    }
    preview.committing = false;
    next(error);
  } finally {
    filesBeingSaved.delete(preview.fileSha256);
    if (connection) connection.release();
  }
});

router.patch('/:batchId/metadata', async (req, res, next) => {
  try {
    const batchId = parseInteger(req.params.batchId, 'batchId');
    if (!req.body || typeof req.body !== 'object' ||
        !Object.hasOwn(req.body, 'stockistName') ||
        !Object.hasOwn(req.body, 'headquarters')) {
      throw httpError(400, 'Provide both stockistName and headquarters.');
    }
    const stockistName = optionalMetadata(req.body.stockistName, 'Stockist name', 255);
    const headquarters = optionalMetadata(req.body.headquarters, 'Headquarters', 500);
    const [[batch]] = await pool.execute(
      `SELECT import_batch_id FROM import_batches
       WHERE import_batch_id = ? AND status = 'committed'`,
      [batchId]
    );
    if (!batch) throw httpError(404, 'Committed import was not found.');
    await pool.execute(
      `UPDATE import_batches SET stockist_name = ?, headquarters = ?
       WHERE import_batch_id = ?`,
      [stockistName, headquarters, batchId]
    );
    res.json({ importBatchId: batchId, stockistName, headquarters });
  } catch (error) {
    next(error);
  }
});

// Deletes one statement completely: its sales records, its per-upload table and its history line.
// The original uploaded file in backend/uploads is kept for auditing.
router.delete('/:batchId', async (req, res, next) => {
  let connection;
  try {
    const batchId = parseInteger(req.params.batchId, 'batchId');
    connection = await pool.getConnection();
    const [[batch]] = await connection.execute(
      `SELECT b.import_batch_id AS id, b.original_filename AS filename, d.table_name AS tableName,
              (SELECT COUNT(*) FROM sales_transactions s WHERE s.import_batch_id = b.import_batch_id) AS salesRows
       FROM import_batches b LEFT JOIN import_datasets d ON d.import_batch_id = b.import_batch_id
       WHERE b.import_batch_id = ?`,
      [batchId]
    );
    if (!batch) throw httpError(404, 'Import was not found.');
    await connection.beginTransaction();
    for (const table of ['sales_transactions', 'import_datasets', 'import_batches']) {
      await connection.execute(`DELETE FROM ${table} WHERE import_batch_id = ?`, [batchId]);
    }
    await connection.commit();
    if (batch.tableName) await connection.query(`DROP TABLE IF EXISTS ${quoteDynamicIdentifier(batch.tableName)}`);
    res.json({ deletedImportId: batchId, filename: batch.filename, deletedSalesRows: Number(batch.salesRows) });
  } catch (error) {
    if (connection) await connection.rollback().catch(() => {});
    next(error);
  } finally {
    connection?.release();
  }
});

router.get('/', async (req, res, next) => {
  try {
    const limit = parseInteger(req.query.limit, 'limit', { min: 1, max: 100, fallback: 25 });
    const offset = parseInteger(req.query.offset, 'offset', { min: 0, fallback: 0 });
    const [rows] = await pool.execute(
      `SELECT ib.import_batch_id, ib.original_filename,
              DATE_FORMAT(ib.report_period_start, '%Y-%m-%d') AS report_period_start,
              DATE_FORMAT(ib.report_period_end, '%Y-%m-%d') AS report_period_end,
              ib.stockist_name, ib.headquarters, ib.status,
              ib.parsed_row_count, ib.valid_row_count,
              ib.invalid_row_count, ib.printed_report_total, ib.created_at, ib.completed_at,
              COALESCE(sales.imported_amount_total, 0) AS imported_amount_total,
              COALESCE(sales.imported_sales_row_count, 0) AS imported_sales_row_count,
              dataset.table_name AS dataset_table_name,
              LEFT(dataset.table_name, 19) = 'import_data_legacy_' AS dataset_is_legacy,
              dataset.row_count AS dataset_row_count
       FROM import_batches ib
       LEFT JOIN (
         SELECT import_batch_id, SUM(amount) AS imported_amount_total,
                COUNT(*) AS imported_sales_row_count
         FROM sales_transactions GROUP BY import_batch_id
       ) sales ON sales.import_batch_id = ib.import_batch_id
       LEFT JOIN import_datasets dataset ON dataset.import_batch_id = ib.import_batch_id
       ORDER BY ib.created_at DESC
       LIMIT ? OFFSET ?`,
      [limit, offset]
    );
    res.json({ data: rows });
  } catch (error) {
    next(error);
  }
});

router.get('/:batchId/data', async (req, res, next) => {
  try {
    const batchId = parseInteger(req.params.batchId, 'batchId');
    const page = parseInteger(req.query.page, 'page', { fallback: 1 });
    const limit = parseInteger(req.query.limit, 'limit', { min: 1, max: 100, fallback: 25 });
    const offset = (page - 1) * limit;
    if (!Number.isSafeInteger(offset)) throw httpError(400, 'page is too large.');

    const [[dataset]] = await pool.execute(
      `SELECT ib.original_filename, dataset.table_name, dataset.columns_json, dataset.row_count
       FROM import_datasets dataset
       JOIN import_batches ib ON ib.import_batch_id = dataset.import_batch_id
       WHERE dataset.import_batch_id = ?`,
      [batchId]
    );
    if (!dataset) throw httpError(404, 'Imported data table was not found.');

    const columns = typeof dataset.columns_json === 'string'
      ? JSON.parse(dataset.columns_json)
      : dataset.columns_json;
    if (!Array.isArray(columns)) throw new Error('Imported table column metadata is invalid.');
    const tableName = quoteDynamicIdentifier(dataset.table_name);
    const filterValue = typeof req.query.value === 'string' ? req.query.value.trim() : '';
    const filterKey = typeof req.query.column === 'string' ? req.query.column : '';
    const filters = [];
    const parameters = [];
    if (filterValue) {
      if (filterKey === '__all') {
        filters.push(`(${columns.map((column) =>
          `LOCATE(?, ${quoteDynamicIdentifier(column.key)}) > 0`
        ).join(' OR ')})`);
        parameters.push(...columns.map(() => filterValue));
      } else {
        const filterColumn = columns.find((column) => column.key === filterKey);
        if (!filterColumn) throw httpError(400, 'Choose a valid column to filter.');
        filters.push(`LOCATE(?, ${quoteDynamicIdentifier(filterColumn.key)}) > 0`);
        parameters.push(filterValue);
      }
    }
    const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
    const [[count]] = await pool.execute(
      `SELECT COUNT(*) AS total FROM ${tableName} ${where}`,
      parameters
    );
    const selectedColumns = columns.map((column) =>
      quoteDynamicIdentifier(column.key)
    ).join(', ');
    const [rows] = await pool.execute(
      `SELECT record_id, source_row_number, ${selectedColumns}
       FROM ${tableName} ${where}
       ORDER BY source_row_number, record_id
       LIMIT ? OFFSET ?`,
      [...parameters, limit, offset]
    );

    res.json({
      importBatchId: batchId,
      filename: dataset.original_filename,
      legacyNormalized: dataset.table_name.startsWith('import_data_legacy_'),
      columns,
      data: rows,
      pagination: {
        page,
        limit,
        total: count.total,
        pages: Math.ceil(count.total / limit)
      }
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
