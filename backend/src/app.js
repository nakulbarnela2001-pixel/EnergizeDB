const cors = require('cors');
const express = require('express');
const pool = require('./config/database');
const errorHandler = require('./middleware/error-handler');
const customersRouter = require('./routes/customers');
const dashboardRouter = require('./routes/dashboard');
const doctorsRouter = require('./routes/doctors');
const importsRouter = require('./routes/imports');
const productsRouter = require('./routes/products');
const reportsRouter = require('./routes/reports');
const salesRouter = require('./routes/sales');
const sponsorshipsRouter = require('./routes/sponsorships');

const app = express();
const frontendOrigin = process.env.FRONTEND_ORIGIN || 'http://localhost:5173';
const allowedFrontendOrigins = new Set([
  frontendOrigin,
  'http://localhost:5173',
  'http://127.0.0.1:5173'
]);

app.disable('x-powered-by');
app.use(cors({
  origin: (origin, callback) => {
    callback(null, !origin || allowedFrontendOrigins.has(origin));
  }
}));
app.use(express.json({ limit: '1mb' }));

app.use('/api/sales', salesRouter);
app.use('/api/customers', customersRouter);
app.use('/api/doctors', doctorsRouter);
app.use('/api/products', productsRouter);
app.use('/api/dashboard', dashboardRouter);
app.use('/api/reports', reportsRouter);
app.use('/api/imports', importsRouter);
app.use('/api/sponsorships', sponsorshipsRouter);

// Attach-files page: http://localhost:5000/upload.html
app.use(express.static(require('node:path').join(__dirname, '../public')));

// Product analysis download: http://localhost:5000/api/analysis.csv
app.get('/api/analysis.csv', async (req, res, next) => {
  try {
    const csv = await require('./services/analysis').analysisCsv(pool);
    res.attachment('product-analysis.csv').send(csv);
  } catch (error) {
    next(error);
  }
});

app.get('/api/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', database: 'connected' });
  } catch (error) {
    console.error('Health check could not reach MySQL:', error.message);
    res.status(503).json({ status: 'error', database: 'unavailable' });
  }
});

app.use(errorHandler);

module.exports = app;
