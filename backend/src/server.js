require('dotenv').config();

const app = require('./app');
const pool = require('./config/database');
const { startAutoImport } = require('./services/auto-import');
const { createView } = require('./services/analysis');

async function startServer() {
  const connection = await pool.getConnection();
  connection.release();
  await createView(pool).catch((error) => console.error('Product analysis view not created:', error.message));

  const port = Number(process.env.PORT || 5000);
  const server = app.listen(port, '127.0.0.1', () => {
    console.log(`Medical Sales API listening at http://127.0.0.1:${port}`);
    startAutoImport(port).catch((error) => console.error('Inbox not started:', error.message));
  });
  server.on('error', async (error) => {
    console.error(error.code === 'EADDRINUSE'
      ? `Port ${port} is already in use. The server is probably running in another terminal.`
      : error.message);
    await pool.end();
    process.exitCode = 1;
  });
}

startServer().catch(async (error) => {
  console.error('API startup failed. Check the MySQL service and backend/.env:', error.message);
  await pool.end();
  process.exitCode = 1;
});
