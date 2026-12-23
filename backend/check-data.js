// Read-only check of what is already in the database. Run: node check-data.js
require('dotenv').config({ path: require('node:path').join(__dirname, '.env'), quiet: true });
const pool = require('./src/config/database');

(async () => {
  const [rows] = await pool.query(`
    SELECT b.import_batch_id AS id, b.original_filename AS file, b.stockist_name AS stockist,
           b.parsed_row_count AS fileRows, b.printed_report_total AS printed,
           COUNT(s.transaction_id) AS saved, COALESCE(SUM(s.amount), 0) AS amount,
           COALESCE(SUM(s.amount IS NULL), 0) AS blank
    FROM import_batches b LEFT JOIN sales_transactions s ON s.import_batch_id = b.import_batch_id
    WHERE b.status = 'committed'
    GROUP BY b.import_batch_id ORDER BY b.import_batch_id`);
  let bad = 0;
  for (const r of rows) {
    const problems = [];
    if (!Number(r.saved)) problems.push('NO sales records saved');
    else if (Number(r.saved) < r.fileRows) problems.push(`${r.fileRows - r.saved} of ${r.fileRows} rows not saved`);
    if (Number(r.blank)) problems.push(`${r.blank} rows have no amount`);
    const gap = r.printed == null ? 0 : Number(r.printed) - Number(r.amount);
    if (Math.abs(gap) > 0.05) problems.push(`amount differs from printed total by ${gap.toFixed(2)}`);
    if (!problems.length) continue;
    bad += 1;
    console.log(`#${r.id} ${r.file} (${r.stockist || 'no stockist'}): ${problems.join('; ')}`);
  }
  console.log(`\n${rows.length} imports checked, ${bad} need attention.`);
  await pool.end();
})().catch((error) => { console.error(error.message); process.exit(1); });
