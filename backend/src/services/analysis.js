// Per-product analysis kept in the database as a view, so it always matches the saved sales.
const VIEW = `CREATE OR REPLACE VIEW product_monthly_analysis AS
SELECT b.stockist_name AS stockist, DATE_FORMAT(s.voucher_date, '%Y-%m') AS month,
  p.display_name AS product, s.pack,
  SUM(CASE WHEN s.quantity > 0 THEN s.quantity ELSE 0 END) AS sold_qty,
  SUM(CASE WHEN s.quantity < 0 THEN -s.quantity ELSE 0 END) AS return_qty,
  COALESCE(SUM(s.scheme_quantity), 0) AS free_scheme_qty,
  COALESCE(SUM(s.scheme_discount), 0) AS scheme_discount,
  SUM(s.amount) AS net_amount,
  ROUND(SUM(CASE WHEN s.quantity > 0 THEN s.amount END) / NULLIF(SUM(CASE WHEN s.quantity > 0 THEN s.quantity END), 0), 2) AS average_rate,
  MIN(CASE WHEN s.quantity > 0 THEN s.rate END) AS lowest_rate,
  MAX(CASE WHEN s.quantity > 0 THEN s.rate END) AS highest_rate,
  ROUND(SUM(s.amount) / NULLIF(SUM(s.quantity + COALESCE(s.scheme_quantity, 0)), 0), 2) AS rate_including_free
FROM sales_transactions s
JOIN import_batches b ON b.import_batch_id = s.import_batch_id AND b.status = 'committed'
JOIN products p ON p.product_id = s.product_id
WHERE s.voucher_type IS NULL OR s.voucher_type <> 'STOCK-ADJ'
GROUP BY b.stockist_name, DATE_FORMAT(s.voucher_date, '%Y-%m'), p.display_name, s.pack`;

// Excel would run text starting with = + - @ as a formula, so such text is quoted with '.
const cell = (v) => {
  let text = String(v ?? '');
  if (/^[=+@\t\r]|^-(?![\d.])/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
};

const createView = (pool) => pool.query(VIEW);

async function analysisCsv(pool) {
  const [rows, fields] = await pool.query('SELECT * FROM product_monthly_analysis ORDER BY stockist, month, product');
  const names = fields.map((f) => f.name);
  return `\ufeff${[names, ...rows.map((r) => names.map((n) => r[n]))].map((r) => r.map(cell).join(',')).join('\r\n')}`;
}

module.exports = { createView, analysisCsv };
