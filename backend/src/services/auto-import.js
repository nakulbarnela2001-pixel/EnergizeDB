// Put statements in EnergizeDB\inbox\<Stockist name>\ and they are imported by themselves.
// Only fully verified files are saved. Everything else is moved aside with the reason.
const fs = require('node:fs/promises');
const path = require('node:path');

const root = process.env.INBOX_DIR || path.join(__dirname, '../../../inbox');
const skip = new Set(['saved', 'needs-attention', 'already-saved']);
const types = /\.(pdf|docx?|txt|csv|tsv|xlsx?|xlsm|ods|json)$/i;

async function waiting() {
  const found = [];
  for (const entry of await fs.readdir(root, { withFileTypes: true })) {
    if (entry.isFile()) found.push({ file: path.join(root, entry.name), stockist: null });
    else if (!skip.has(entry.name)) {
      for (const name of await fs.readdir(path.join(root, entry.name))) {
        found.push({ file: path.join(root, entry.name, name), stockist: entry.name });
      }
    }
  }
  return found.filter((f) => types.test(f.file) && !path.basename(f.file).startsWith('~$'));
}

async function move(file, folder, note) {
  const target = path.join(root, folder, `${Date.now()}_${path.basename(file)}`);
  await fs.rename(file, target);
  await fs.writeFile(`${target}.note.log`, note);
  console.log(`Inbox: ${path.basename(file)} -> ${folder}: ${note}`);
}

async function call(url, options) {
  const res = await fetch(url, options);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error?.message || body.error || `Error ${res.status}`), { status: res.status });
  return body;
}

async function importFile(api, { file, stockist }) {
  // Wait until copying has finished.
  if (Date.now() - (await fs.stat(file)).mtimeMs < 5000) return;
  try {
    const data = new FormData();
    data.append('file', new Blob([await fs.readFile(file)]), path.basename(file));
    const p = await call(`${api}/preview`, { method: 'POST', body: data });
    const name = stockist || p.stockistName;
    const reasons = [...(p.audit?.errors || [])];
    if (!p.salesImportEligible) reasons.push('Rows are invalid, totals differ, or columns need mapping.');
    if ((p.audit?.warnings || []).some((w) => /UNVERIFIED|general reader|New layout/i.test(w))) {
      reasons.push('No matching printed total, or a new layout. Check it on the upload page.');
    }
    if (!name) reasons.push('Stockist unknown. Put the file in a folder named after the stockist.');
    if (reasons.length) return await move(file, 'needs-attention', reasons.join('\n'));
    const r = await call(`${api}/${p.previewToken}/confirm`, { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stockistName: name, headquarters: p.headquarters || null }) });
    const skipped = r.skippedDuplicates?.length || 0;
    await move(file, 'saved', `Saved ${r.importedSalesRows} rows for ${name}. Skipped as already saved: ${skipped}.`);
  } catch (error) {
    // Server or database trouble: leave the file in place and try again later.
    if (!error.status || error.status >= 500) return console.error(`Inbox: will retry ${path.basename(file)}: ${error.message}`);
    await move(file, error.status === 409 ? 'already-saved' : 'needs-attention', error.message);
  }
}

async function startAutoImport(port) {
  for (const folder of skip) await fs.mkdir(path.join(root, folder), { recursive: true });
  const api = `http://127.0.0.1:${port}/api/imports`;
  const run = async () => {
    try {
      for (const item of await waiting()) await importFile(api, item);
    } catch (error) {
      console.error('Inbox:', error.message);
    }
    setTimeout(run, 10000).unref();
  };
  console.log(`Inbox folder: ${root}`);
  run();
}

module.exports = { startAutoImport };
