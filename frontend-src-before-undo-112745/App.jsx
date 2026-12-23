import { useCallback, useEffect, useMemo, useState } from 'react'
import axios from 'axios'
import './App.css'
import energizeLogo from './assets/energize-logo-light.png'

const api = axios.create({ baseURL: 'http://127.0.0.1:5000/api', timeout: 30000 })

// A party-wise (PW) statement is recognised from its file name, e.g. "... PW Nov26.pdf" or "... party wise Sep.doc".
function isPartyWise(fileName) {
  return /(^|[^a-z])pw([^a-z]|$)|party[\s_-]*wise/i.test(String(fileName || ''))
}

// The API returns at most 100 imports per request, so page through until every file is loaded.
async function fetchAllImports() {
  const pageSize = 100
  const all = []
  for (let offset = 0; offset < 10000; offset += pageSize) {
    const { data } = await api.get('/imports', { params: { limit: pageSize, offset } })
    all.push(...data.data)
    if (data.data.length < pageSize) break
  }
  return all
}
const navigation = [
  { id: 'dashboard', label: 'Dashboard', icon: 'D' },
  { id: 'sales', label: 'Sales records', icon: 'S' },
  { id: 'customers', label: 'Medical shops', icon: 'M' },
  { id: 'doctors', label: 'Doctor mapping', icon: 'D' },
  { id: 'products', label: 'Products', icon: 'P' },
  { id: 'sponsorships', label: 'Sponsorship ROI', icon: 'R' },
  { id: 'imports', label: 'Data imports', icon: 'I' },
  { id: 'datasets', label: 'Imported tables', icon: 'T' },
]

const money = (value) => new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 2,
}).format(Number(value || 0))

const dateText = (value) => value ? String(value).slice(0, 10) : '—'
const errorText = (error) => error.response?.data?.error || 'Could not connect to the local API. Check that the backend is running.'

function App() {
  const [page, setPage] = useState('dashboard')
  const [dashboard, setDashboard] = useState(null)
  const [sales, setSales] = useState({
    data: [],
    summary: { totalAmount: 0 },
    pagination: { page: 1, pages: 0, total: 0 },
  })
  const [salesFilters, setSalesFilters] = useState({})
  const [customers, setCustomers] = useState([])
  const [products, setProducts] = useState([])
  const [customerSearch, setCustomerSearch] = useState('')
  const [productSearch, setProductSearch] = useState('')
  const [selectedCustomer, setSelectedCustomer] = useState(null)
  const [selectedProduct, setSelectedProduct] = useState(null)
  const [customerDetail, setCustomerDetail] = useState(null)
  const [productDetail, setProductDetail] = useState(null)
  const [preview, setPreview] = useState(null)
  const [previewPageData, setPreviewPageData] = useState(null)
  const [mappingDraft, setMappingDraft] = useState(null)
  const [mappingDirty, setMappingDirty] = useState(false)
  const [stockistName, setStockistName] = useState('')
  const [headquarters, setHeadquarters] = useState('')
  const [history, setHistory] = useState([])
  const [previewPage, setPreviewPage] = useState(1)
  const [salesPage, setSalesPage] = useState(1)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const refreshDashboard = useCallback(async () => {
    const { data } = await api.get('/dashboard')
    setDashboard(data)
  }, [])

  const refreshHistory = useCallback(async () => {
    setHistory(await fetchAllImports())
  }, [])

  const refreshSales = useCallback(async (filters = salesFilters, currentPage = salesPage) => {
    const params = Object.fromEntries(
      Object.entries({ ...filters, page: currentPage, limit: 25 }).filter(([, value]) => value !== '' && value != null),
    )
    const { data } = await api.get('/sales', { params })
    setSales(data)
  }, [salesFilters, salesPage])

  useEffect(() => {
    let active = true
    async function loadPage() {
      setError('')
      setBusy(true)
      try {
        if (page === 'dashboard') {
          const { data } = await api.get('/dashboard')
          if (active) setDashboard(data)
        } else if (page === 'sales') {
          const params = Object.fromEntries(
            Object.entries({ ...salesFilters, page: salesPage, limit: 25 }).filter(([, value]) => value !== '' && value != null),
          )
          const { data } = await api.get('/sales', { params })
          if (active) {
            setSales(data)
            // Stay on the page the server really returned (it moves back when the filters shrink the result).
            if (data.pagination.page !== salesPage) setSalesPage(data.pagination.page)
          }
        } else if (page === 'customers') {
          const { data } = await api.get('/customers', { params: { search: customerSearch, limit: 100 } })
          if (active) setCustomers(data.data)
        } else if (page === 'products') {
          const { data } = await api.get('/products', { params: { search: productSearch, limit: 100 } })
          if (active) setProducts(data.data)
        } else if (page === 'imports') {
          const imports = await fetchAllImports()
          if (active) setHistory(imports)
        }
      } catch (requestError) {
        if (active) setError(errorText(requestError))
      } finally {
        if (active) setBusy(false)
      }
    }
    loadPage()
    return () => { active = false }
  }, [page, salesFilters, salesPage, customerSearch, productSearch])

  useEffect(() => {
    let active = true
    if (!preview || page !== 'imports') return () => { active = false }

    api.get(`/imports/${preview.previewToken}/rows`, {
      params: { page: previewPage, limit: 25 },
    }).then(({ data }) => {
      if (active) setPreviewPageData({ preview, page: previewPage, rows: data.data })
    }).catch((requestError) => {
      if (active) setError(errorText(requestError))
    })
    return () => { active = false }
  }, [page, preview, previewPage])

  async function openCustomer(customer) {
    setSelectedCustomer(customer)
    setCustomerDetail(null)
    setError('')
    try {
      const { data } = await api.get(`/customers/${customer.customer_id}`)
      setCustomerDetail(data)
    } catch (requestError) {
      setError(errorText(requestError))
    }
  }

  async function openProduct(product) {
    setSelectedProduct(product)
    setProductDetail(null)
    setError('')
    try {
      const { data } = await api.get(`/products/${product.product_id}`)
      setProductDetail(data)
    } catch (requestError) {
      setError(errorText(requestError))
    }
  }

  async function runSalesSearch(event) {
    event.preventDefault()
    setSalesPage(1)
    setBusy(true)
    setError('')
    try {
      await refreshSales(salesFilters, 1)
    } catch (requestError) {
      setError(errorText(requestError))
    } finally {
      setBusy(false)
    }
  }

  async function exportSalesRecords(format = 'xlsx') {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const params = Object.fromEntries(
        Object.entries(salesFilters).filter(([, value]) => value !== '' && value != null),
      )
      const csv = format === 'csv'
      const response = await api.get(csv ? '/sales/export.csv' : '/sales/export', { params, responseType: 'blob' })
      const downloadUrl = window.URL.createObjectURL(response.data)
      const link = document.createElement('a')
      link.href = downloadUrl
      link.download = csv ? 'sales-records.csv' : 'sales-records.xlsx'
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.setTimeout(() => window.URL.revokeObjectURL(downloadUrl), 1000)
      setNotice(`Downloaded ${sales.pagination.total} matching Sales records.`)
    } catch (requestError) {
      let message = errorText(requestError)
      if (requestError.response?.data instanceof Blob) {
        const responseText = await requestError.response.data.text()
        try {
          message = JSON.parse(responseText).error || message
        } catch {
          message = errorText(requestError)
        }
      }
      setError(message)
    } finally {
      setBusy(false)
    }
  }

  async function printSalesReport() {
    const reportWindow = window.open('', '_blank')
    if (!reportWindow) {
      setError('Allow pop-ups for this local app to print or save a PDF report.')
      return
    }
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const params = Object.fromEntries(
        Object.entries(salesFilters).filter(([, value]) => value !== '' && value != null),
      )
      const { data } = await api.get('/sales/report', { params })
      reportWindow.document.open()
      reportWindow.document.write(salesPrintDocument(data, salesFilters))
      reportWindow.document.close()
      reportWindow.focus()
      window.setTimeout(() => reportWindow.print(), 250)
      setNotice(`Prepared a PDF-ready report with ${data.summary.total} matching transactions.`)
    } catch (requestError) {
      reportWindow.close()
      setError(errorText(requestError))
    } finally {
      setBusy(false)
    }
  }

  async function uploadFile(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    const formData = new FormData()
    formData.append('file', file)
    setBusy(true)
    setError('')
    setNotice('')
    setPreview(null)
    setStockistName('')
    setHeadquarters('')
    try {
      const { data } = await api.post('/imports/preview', formData, { timeout: 120000 })
      setPreview(data)
      setMappingDraft(data.tabular ? {
        sheetName: data.tabular.selectedSheet,
        headerRowIndex: data.tabular.selectedHeaderRowIndex,
        mapping: data.tabular.mapping,
      } : null)
      setMappingDirty(false)
      setPreviewPage(1)
    } catch (requestError) {
      setError(errorText(requestError))
    } finally {
      setBusy(false)
    }
  }

  function changeMappingDraft(nextDraft) {
    setMappingDraft(nextDraft)
    setMappingDirty(true)
  }

  async function applyMapping() {
    if (!preview || !mappingDraft) return
    setBusy(true)
    setError('')
    try {
      const { data } = await api.post(`/imports/${preview.previewToken}/mapping`, {
        sheetName: mappingDraft.sheetName,
        headerRowIndex: mappingDraft.headerRowIndex,
        mapping: mappingDraft.mapping,
      })
      setPreview(data)
      setMappingDraft({
        sheetName: data.tabular.selectedSheet,
        headerRowIndex: data.tabular.selectedHeaderRowIndex,
        mapping: data.tabular.mapping,
      })
      setMappingDirty(false)
      setPreviewPage(1)
    } catch (requestError) {
      setError(errorText(requestError))
    } finally {
      setBusy(false)
    }
  }

  async function confirmImport() {
    const question = preview?.totalMismatch
      ? `The file's totals do NOT match its rows:\n\n${preview.totalMismatch.join('\n')}\n\nSave the ${preview.dataset.rowCount} listed rows anyway?`
      : `Save ${preview?.dataset.rowCount} rows to a new table in your local database?`
    if (!preview || mappingDirty || !window.confirm(question)) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const { data } = await api.post(`/imports/${preview.previewToken}/confirm`, {
        acceptDifference: Boolean(preview.totalMismatch),
        stockistName,
        headquarters,
      }, { timeout: 120000 })
      const salesNotice = data.importedSalesRows
        ? ` ${data.importedSalesRows} rows were also added to Sales records.`
        : ''
      const skipped = data.skippedDuplicates || []
      const skippedNotice = skipped.length
        ? ` ${skipped.length} rows (₹${skipped.reduce((sum, item) => sum + Number(item.amount || 0), 0).toFixed(2)}) were already saved earlier and were skipped: ${skipped.slice(0, 5).map((item) => `${item.customer} inv ${item.invoice} (import ${item.savedInImport})`).join('; ')}${skipped.length > 5 ? '…' : ''}.`
        : ''
      setNotice(`${data.message} ${data.importedRows} rows were saved in a per-upload table with ${data.datasetColumns} columns.${salesNotice}${skippedNotice}`)
      setPreview(null)
      setMappingDraft(null)
      setMappingDirty(false)
      await Promise.all([refreshHistory(), refreshDashboard()])
    } catch (requestError) {
      setError(errorText(requestError))
    } finally {
      setBusy(false)
    }
  }

  async function saveImportMetadata(importBatchId, metadata) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await api.patch(`/imports/${importBatchId}/metadata`, metadata)
      await refreshHistory()
      setNotice('Stockist and headquarters saved to import history.')
    } catch (requestError) {
      setError(errorText(requestError))
      return false
    } finally {
      setBusy(false)
    }
    return true
  }

  async function viewImportFile(row) {
    setError('')
    setNotice('')
    // Open the tab straight away so the browser does not block it as a pop-up.
    const tab = window.open('', '_blank')
    try {
      const response = await api.get(`/imports/${row.import_batch_id}/file`, { responseType: 'blob' })
      const type = String(response.headers['content-type'] || '')
      const url = URL.createObjectURL(response.data)
      if (tab && (type.includes('pdf') || type.startsWith('text/plain'))) {
        tab.location.href = url
      } else {
        // Word, Excel and similar files cannot be shown by the browser, so they are downloaded instead.
        tab?.close()
        const link = document.createElement('a')
        link.href = url
        link.download = row.original_filename
        document.body.appendChild(link)
        link.click()
        link.remove()
      }
      setTimeout(() => URL.revokeObjectURL(url), 120000)
    } catch (requestError) {
      tab?.close()
      let message = errorText(requestError)
      const body = requestError.response?.data
      if (body instanceof Blob) {
        try { message = JSON.parse(await body.text()).error || message } catch { /* keep the default message */ }
      }
      setError(message)
    }
  }

  async function deleteImport(row) {
    const sales = Number(row.imported_sales_row_count) || 0
    const question = `Delete "${row.original_filename}"?\n\nThis permanently removes its ${sales} sales rows` +
      `${sales ? ` (${money(row.imported_amount_total)})` : ''}, its saved table and its history line.\nThis cannot be undone.`
    if (!window.confirm(question)) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const { data } = await api.delete(`/imports/${row.import_batch_id}`)
      setNotice(`Deleted ${data.filename}: ${data.deletedSalesRows} sales rows removed.`)
      await Promise.all([refreshHistory(), refreshDashboard()])
    } catch (requestError) {
      setError(errorText(requestError))
    } finally {
      setBusy(false)
    }
  }

  function goTo(nextPage) {
    setPage(nextPage)
    setError('')
    setNotice('')
    setSelectedCustomer(null)
    setSelectedProduct(null)
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <img className="brand-logo" src={energizeLogo} alt="Energize - Serving for Better Life" />
        </div>
        <div className="nav-caption">WORKSPACE</div>
        <nav>
          {navigation.map((item) => (
            <button key={item.id} className={`nav-item ${page === item.id ? 'active' : ''}`} onClick={() => goTo(item.id)}>
              <span className="nav-icon">{item.icon}</span>{item.label}
              {page === item.id && <span className="nav-indicator" />}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <span className="online-dot" /> Local database connected
          <small>Private · This computer only</small>
        </div>
      </aside>

      <main className="main-panel">
        <header className="topbar">
          <div className="breadcrumb">Energize Pharma <span>/</span> {navigation.find((item) => item.id === page)?.label}</div>
          <div className="local-badge"><span className="online-dot" /> Local workspace</div>
        </header>
        <div className="content">
          {error && <div className="alert error-alert" role="alert">{error}</div>}
          {notice && <div className="alert success-alert" role="status">{notice}</div>}
          {busy && <div className="loading-line">Working with your local database…</div>}

          {page === 'dashboard' && <Dashboard data={dashboard} onImport={() => goTo('imports')} />}
          {page === 'sales' && (
            <SalesPage
              filters={salesFilters}
              onChange={(name, value) => { setSalesPage(1); setSalesFilters((previous) => ({ ...previous, [name]: value })) }}
              onSubmit={runSalesSearch}
              onExport={exportSalesRecords}
              onPrint={printSalesReport}
              data={sales}
              currentPage={salesPage}
              setPage={setSalesPage}
              busy={busy}
            />
          )}
          {page === 'customers' && (
            <CustomersPage
              customers={customers}
              search={customerSearch}
              setSearch={setCustomerSearch}
              selected={selectedCustomer}
              detail={customerDetail}
              onOpen={openCustomer}
              onBack={() => { setSelectedCustomer(null); setCustomerDetail(null) }}
            />
          )}
          {page === 'doctors' && <DoctorsPage />}
          {page === 'products' && (
            <ProductsPage
              products={products}
              search={productSearch}
              setSearch={setProductSearch}
              selected={selectedProduct}
              detail={productDetail}
              onOpen={openProduct}
              onBack={() => { setSelectedProduct(null); setProductDetail(null) }}
            />
          )}
          {page === 'sponsorships' && <SponsorshipsPage />}
          {page === 'imports' && (
            <ImportsPage
              preview={preview}
              rows={previewPageData?.preview === preview && previewPageData.page === previewPage ? previewPageData.rows : []}
              previewPage={previewPage}
              setPreviewPage={setPreviewPage}
              history={history}
              onUpload={uploadFile}
              stockistName={stockistName}
              setStockistName={setStockistName}
              headquarters={headquarters}
              setHeadquarters={setHeadquarters}
              mappingDraft={mappingDraft}
              mappingDirty={mappingDirty}
              onMappingChange={changeMappingDraft}
              onApplyMapping={applyMapping}
              onConfirm={confirmImport}
              onSaveMetadata={saveImportMetadata}
              onDelete={deleteImport}
              onViewFile={viewImportFile}
              busy={busy}
            />
          )}
          {page === 'datasets' && <ImportedDataPage />}
        </div>
      </main>
    </div>
  )
}

function PageHeading({ eyebrow, title, description, action }) {
  return (
    <div className="page-heading">
      <div><div className="eyebrow">{eyebrow}</div><h1>{title}</h1><p>{description}</p></div>
      {action}
    </div>
  )
}

function MetricCard({ label, value, note, tone = 'green' }) {
  return <article className={`metric-card ${tone}`}><span>{label}</span><strong>{value}</strong><small>{note}</small></article>
}

function Dashboard({ data, onImport }) {
  if (!data) return <PageHeading eyebrow="OVERVIEW" title="Good day" description="Your sales overview will appear once the local API is ready." />
  const total = data.totals
  const maxMonthly = Math.max(1, ...data.monthlySales.map((item) => Math.abs(Number(item.net_sales))))
  return (
    <>
      <PageHeading
        eyebrow="OVERVIEW"
        title="Sales at a glance"
        description="A live view of transactions saved in your local database."
        action={<button className="primary-button" onClick={onImport}>＋ Import a report</button>}
      />
      <section className="metric-grid">
        <MetricCard label="Net sales" value={money(total.total_sales)} note="Sales less signed returns" />
        <MetricCard label="Medical shops" value={Number(total.medical_shops).toLocaleString('en-IN')} note="With saved transactions" tone="blue" />
        <MetricCard label="Products" value={Number(total.products).toLocaleString('en-IN')} note="In your sales history" tone="violet" />
        <MetricCard label="Sales returns" value={money(data.returns.return_amount)} note={`${data.returns.return_count} return transaction(s)`} tone="orange" />
      </section>
      <div className="dashboard-grid">
        <section className="panel monthly-panel">
          <div className="panel-heading"><div><h2>Monthly sales</h2><p>Net amount by month · returns remain negative</p></div><span className="panel-tag">12 months</span></div>
          {data.monthlySales.length ? (
            <div className="bar-list">
              {data.monthlySales.map((item) => (
                <div className="bar-row" key={`${item.year}-${item.month}`}>
                  <span>{new Date(Number(item.year), Number(item.month) - 1).toLocaleString('en', { month: 'short', year: '2-digit' })}</span>
                  <div className="bar-track"><div className="bar-fill" style={{ width: `${Math.max(1, Math.abs(Number(item.net_sales)) / maxMonthly * 100)}%` }} /></div>
                  <strong>{money(item.net_sales)}</strong>
                </div>
              ))}
            </div>
          ) : <EmptyState text="Import a sales report to see monthly performance." />}
        </section>
        <section className="panel">
          <div className="panel-heading"><div><h2>Top-selling products</h2><p>Ranked by net sales amount</p></div></div>
          <RankList rows={data.topSellingProducts} nameKey="product_name" amountKey="net_sales" />
        </section>
        <section className="panel">
          <div className="panel-heading"><div><h2>Top medical shops</h2><p>Ranked by net sales amount</p></div></div>
          <RankList rows={data.topMedicalShops} nameKey="medical_name" amountKey="net_sales" />
        </section>
        <section className="panel insight-panel">
          <div className="insight-icon">↗</div><div><h2>Net sales, not just invoices</h2><p>Returns are kept as negative values in every total, chart, and report.</p></div>
        </section>
      </div>
    </>
  )
}

function RankList({ rows, nameKey, amountKey }) {
  if (!rows.length) return <EmptyState text="No saved sales yet." />
  return <div className="rank-list">{rows.map((row, index) => (
    <div className="rank-row" key={row.product_id || row.customer_id}>
      <span className="rank-number">{String(index + 1).padStart(2, '0')}</span>
      <span className="rank-name">{row[nameKey]}<small>{row.quantity_sold !== undefined ? `${row.quantity_sold} units` : `${row.transaction_count} transactions`}</small></span>
      <strong>{money(row[amountKey])}</strong>
    </div>
  ))}</div>
}

function SalesPage({ filters, onChange, onSubmit, onExport, onPrint, data, currentPage, setPage, busy }) {
  const [options, setOptions] = useState({ stockists: [], headquarters: [] })
  const [optionsError, setOptionsError] = useState(false)
  useEffect(() => {
    api.get('/sales/filter-options')
      .then(({ data: result }) => setOptions(result))
      .catch(() => setOptionsError(true))
  }, [])
  const fields = [
    ['stockistName', 'Stockist', ''],
    ['headquarters', 'HQ', ''],
    ['medicalName', 'Medical shop', 'e.g. SHIVANSH'],
    ['productName', 'Product', 'e.g. BONULTRA'],
    ['month', 'Month', ''],
    ['year', 'Year', ''],
    ['startDate', 'From date', ''],
    ['endDate', 'To date', ''],
    ['voucherNumber', 'Voucher no.', 'e.g. SO123'],
    ['voucherType', 'Voucher type', 'e.g. CRB'],
    ['pack', 'Pack', 'e.g. 10TAB'],
    ['batchNumber', 'Batch no.', 'e.g. CUM03ACA'],
    ['company', 'Company', 'e.g. ENE'],
    ['type', 'Transaction', ''],
  ]
  return (
    <>
      <PageHeading eyebrow="TRANSACTIONS" title="Sales records" description="Combine filters; records are queried from MySQL on the backend." />
      <form className="panel filter-panel" onSubmit={onSubmit}>
        <div className="filter-grid">
          {fields.map(([name, label, placeholder]) => (
            <label key={name}>{label}
              {name === 'stockistName' || name === 'headquarters' ? (
                <select value={filters[name] || ''} onChange={(event) => onChange(name, event.target.value)}>
                  <option value="">{name === 'stockistName' ? 'All stockists' : 'All HQs'}</option>
                  {(name === 'stockistName' ? options.stockists : options.headquarters).map((value) => <option value={value} key={value}>{value}</option>)}
                </select>
              ) : name === 'type' ? (
                <select value={filters[name] || ''} onChange={(event) => onChange(name, event.target.value)}>
                  <option value="">All transactions</option><option value="sale">Sales</option><option value="return">Returns</option>
                </select>
              ) : name === 'month' ? (
                <select value={filters[name] || ''} onChange={(event) => onChange(name, event.target.value)}>
                  <option value="">Any month</option>{Array.from({ length: 12 }, (_, index) => <option value={index + 1} key={index}>{new Date(2026, index).toLocaleString('en', { month: 'long' })}</option>)}
                </select>
              ) : (
                <input
                  type={name.includes('Date') ? 'date' : name === 'year' ? 'number' : 'search'}
                  min={name === 'year' ? 1900 : undefined}
                  max={name === 'year' ? 9999 : undefined}
                  placeholder={placeholder}
                  value={filters[name] || ''}
                  onChange={(event) => onChange(name, event.target.value)}
                />
              )}
            </label>
          ))}
        </div>
        {optionsError && <p role="alert">Stockist and HQ lists could not be loaded. Restart the backend and refresh the page.</p>}
        <div className="filter-actions">
          <span>{data.pagination.total} matching transactions</span>
          <div className="filter-buttons">
            <button type="button" className="secondary-button" onClick={() => onExport('xlsx')} disabled={busy}>Export Excel</button>
            <button type="button" className="secondary-button" onClick={() => onExport('csv')} disabled={busy}>Export CSV</button>
            <button type="button" className="secondary-button" onClick={onPrint} disabled={busy}>Print / Save PDF</button>
            <button className="primary-button" disabled={busy}>Apply filters</button>
          </div>
        </div>
      </form>
      <section className="panel sales-total" aria-label="Total sale amount for selected filters">
        <div>
          <span>Total sale amount for selected filters</span>
          <small>Net amount across all matching transactions; returns reduce the total.</small>
        </div>
        <strong>{money(data.summary.totalAmount)}</strong>
      </section>
      <div className="panel table-panel">
        <DataTable rows={data.data} columns={saleColumns} empty="No sales records match these filters." />
        <Pagination page={currentPage} pages={data.pagination.pages} onPage={setPage} />
      </div>
    </>
  )
}

function salesPrintDocument(report, filters) {
  const filterSummary = Object.entries(filters)
    .filter(([, value]) => value !== '' && value != null)
    .map(([name, value]) => `<span><strong>${escapeHtml(name)}:</strong> ${escapeHtml(value)}</span>`)
    .join(' · ')
  const rows = report.data.map((row) => `
    <tr>
      <td>${escapeHtml(dateText(row.voucher_date))}</td>
      <td>${escapeHtml(row.voucher_number || '—')}</td>
      <td>${escapeHtml(row.stockist_name || '—')}</td>
      <td>${escapeHtml(row.headquarters || '—')}</td>
      <td>${escapeHtml(row.medical_name || '—')}</td>
      <td>${escapeHtml(row.product_name || '—')}</td>
      <td class="numeric">${escapeHtml(row.quantity ?? '—')}</td>
      <td class="numeric ${Number(row.amount) < 0 ? 'negative' : ''}">${escapeHtml(money(row.amount))}</td>
      <td class="numeric">${escapeHtml(row.import_batch_id)}</td>
      <td class="numeric">${escapeHtml(row.source_row_number)}</td>
    </tr>`).join('')

  return `<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8">
        <title>Sales report</title>
        <style>
          @page { size: landscape; margin: 12mm; }
          body { color: #263329; font: 12px Arial, sans-serif; margin: 20px; }
          h1 { font-size: 22px; margin: 0 0 8px; }
          .meta { color: #5e6b60; margin: 5px 0; }
          .summary { font-size: 15px; font-weight: bold; margin: 16px 0; }
          table { border-collapse: collapse; width: 100%; }
          th, td { border: 1px solid #dfe5dc; padding: 6px; text-align: left; }
          th { background: #f0f4ec; font-size: 10px; text-transform: uppercase; }
          .numeric { text-align: right; white-space: nowrap; }
          .negative { color: #a53d34; }
          .print-button { background: #273b2c; border: 0; border-radius: 5px; color: white; cursor: pointer; margin: 0 0 15px; padding: 9px 13px; }
          @media print { body { margin: 0; } .print-button { display: none; } }
        </style>
      </head>
      <body>
        <button class="print-button" onclick="window.print()">Print / Save as PDF</button>
        <h1>Filtered Sales Report</h1>
        <p class="meta">Generated ${escapeHtml(new Date().toLocaleString('en-IN'))} · ${escapeHtml(report.summary.total)} transaction(s)</p>
        <p class="meta">Filters: ${filterSummary || 'None'}</p>
        <p class="summary">Net sales: ${escapeHtml(money(report.summary.totalAmount))}</p>
        <table>
          <thead><tr><th>Date</th><th>Voucher</th><th>Stockist</th><th>HQ</th><th>Medical shop</th><th>Product</th><th>Quantity</th><th>Net amount</th><th>Import batch</th><th>Source row</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="10">No matching transactions.</td></tr>'}</tbody>
        </table>
      </body>
    </html>`
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character])
}

const saleColumns = [
  { key: 'voucher_date', title: 'Date', render: (row) => dateText(row.voucher_date) },
  { key: 'voucher_number', title: 'Voucher' },
  { key: 'voucher_type', title: 'Type' },
  { key: 'stockist_name', title: 'Stockist', render: (row) => row.stockist_name || '—' },
  { key: 'headquarters', title: 'HQ', render: (row) => row.headquarters || '—' },
  { key: 'medical_name', title: 'Medical shop' },
  { key: 'customer_address', title: 'Address' },
  { key: 'area', title: 'Area' },
  { key: 'product_name', title: 'Product' },
  { key: 'pack', title: 'Pack' },
  { key: 'batch_number', title: 'Batch no.' },
  { key: 'expiry_date', title: 'Expiry', render: (row) => dateText(row.expiry_date) },
  { key: 'company', title: 'Company' },
  { key: 'company_code', title: 'Company code' },
  { key: 'quantity', title: 'Qty', render: (row) => row.quantity ?? '—' },
  { key: 'scheme_quantity', title: 'Scheme', render: (row) => row.scheme_quantity ?? '—' },
  { key: 'scheme_discount', title: 'Scheme discount', render: (row) => row.scheme_discount == null ? '—' : money(row.scheme_discount) },
  { key: 'tax_percent', title: 'Tax %', render: (row) => row.tax_percent == null ? '—' : `${row.tax_percent}%` },
  { key: 'discount_value', title: 'Discount', render: (row) => row.discount_value == null ? '—' : `${row.discount_value}${row.discount_type === 'percent' ? '%' : row.discount_type === 'amount' ? ' amount' : ''}` },
  { key: 'mrp', title: 'MRP', render: (row) => row.mrp == null ? '—' : money(row.mrp) },
  { key: 'rate', title: 'Rate', render: (row) => row.rate == null ? '—' : money(row.rate) },
  { key: 'amount', title: 'Amount', render: (row) => <span className={Number(row.amount) < 0 ? 'negative' : ''}>{row.amount == null ? '—' : money(row.amount)}</span> },
  { key: 'discount_percent', title: 'Disc % (legacy)', render: (row) => row.discount_percent == null ? '—' : `${row.discount_percent}%` },
]

function CustomersPage({ customers, search, setSearch, selected, detail, onOpen, onBack }) {
  if (selected) return (
    <>
      <button className="back-button" onClick={onBack}>← All medical shops</button>
      <PageHeading eyebrow="MEDICAL SHOP" title={selected.display_name} description="Purchase history and monthly net sales." />
      {detail && <>
        <section className="metric-grid compact">
          <MetricCard label="Net sales" value={money(detail.summary.net_sales)} note="After returns" />
          <MetricCard label="Transactions" value={detail.summary.transaction_count} note="Saved purchase lines" tone="blue" />
          <MetricCard label="Return amount" value={money(detail.summary.returns_amount)} note="Signed negative total" tone="orange" />
        </section>
        <div className="detail-grid">
          <section className="panel table-panel"><PanelTitle title="Product-wise purchases" /><DataTable rows={detail.productPurchases} columns={[
            { key: 'product_name', title: 'Product' }, { key: 'quantity', title: 'Net quantity' }, { key: 'net_sales', title: 'Net sales', render: (row) => money(row.net_sales) },
          ]} empty="No purchase history." /></section>
          <section className="panel table-panel"><PanelTitle title="Monthly sales" /><DataTable rows={detail.monthlySales} columns={[
            { key: 'month', title: 'Month', render: (row) => `${String(row.month).padStart(2, '0')}/${row.year}` }, { key: 'net_sales', title: 'Net sales', render: (row) => money(row.net_sales) },
          ]} empty="No monthly history." /></section>
        </div>
        <section className="panel table-panel history-panel"><PanelTitle title="Purchase history · latest 100 rows" /><DataTable rows={detail.purchaseHistory} columns={[
          { key: 'voucher_date', title: 'Date', render: (row) => dateText(row.voucher_date) },
          { key: 'voucher_number', title: 'Voucher' }, { key: 'product_name', title: 'Product' },
          { key: 'company', title: 'Company' }, { key: 'quantity', title: 'Qty', render: (row) => <span className={Number(row.quantity) < 0 ? 'negative' : ''}>{row.quantity ?? '—'}</span> },
          { key: 'scheme_quantity', title: 'Scheme qty', render: (row) => row.scheme_quantity ?? '—' },
          { key: 'amount', title: 'Amount', render: (row) => <span className={Number(row.amount) < 0 ? 'negative' : ''}>{row.amount == null ? '—' : money(row.amount)}</span> },
        ]} empty="No purchase history." /></section>
      </>}
    </>
  )
  return (
    <>
      <PageHeading eyebrow="CUSTOMERS" title="Medical shops" description="Search shops and open a complete purchase profile." />
      <div className="toolbar"><input className="search-input" type="search" placeholder="Search medical shop name…" value={search} onChange={(event) => setSearch(event.target.value)} /><span>{customers.length} shown</span></div>
      <div className="panel table-panel"><DataTable rows={customers} columns={[
        { key: 'display_name', title: 'Medical shop', render: (row) => <button className="link-button" onClick={() => onOpen(row)}>{row.display_name}</button> },
        { key: 'transaction_count', title: 'Transactions' }, { key: 'net_sales', title: 'Net sales', render: (row) => money(row.net_sales) },
      ]} empty="No matching medical shops." /></div>
    </>
  )
}

function ProductsPage({ products, search, setSearch, selected, detail, onOpen, onBack }) {
  if (selected) return (
    <>
      <button className="back-button" onClick={onBack}>← All products</button>
      <PageHeading eyebrow="PRODUCT DETAIL" title={selected.display_name} description="Sales performance, returns, and medical-wise purchases." />
      {detail && <>
        <section className="metric-grid compact">
          <MetricCard label="Net sales" value={money(detail.summary.net_sales)} note="After returns" />
          <MetricCard label="Net quantity" value={detail.summary.net_quantity} note="Signed units" tone="blue" />
          <MetricCard label="Return amount" value={money(detail.summary.returns_amount)} note="Signed negative total" tone="orange" />
        </section>
        <div className="detail-grid">
          <section className="panel table-panel"><PanelTitle title="Medical-wise purchases" /><DataTable rows={detail.medicalPurchases} columns={[
            { key: 'medical_name', title: 'Medical shop' }, { key: 'quantity', title: 'Net quantity' }, { key: 'net_sales', title: 'Net sales', render: (row) => money(row.net_sales) },
          ]} empty="No purchase history." /></section>
          <section className="panel table-panel"><PanelTitle title="Monthly performance" /><DataTable rows={detail.monthlyPerformance} columns={[
            { key: 'month', title: 'Month', render: (row) => `${String(row.month).padStart(2, '0')}/${row.year}` }, { key: 'quantity', title: 'Quantity' }, { key: 'net_sales', title: 'Net sales', render: (row) => money(row.net_sales) },
          ]} empty="No monthly history." /></section>
        </div>
      </>}
    </>
  )
  return (
    <>
      <PageHeading eyebrow="CATALOG" title="Products" description="Product sales and performance from saved transactions." />
      <div className="toolbar"><input className="search-input" type="search" placeholder="Search product name…" value={search} onChange={(event) => setSearch(event.target.value)} /><span>{products.length} shown</span></div>
      <div className="panel table-panel"><DataTable rows={products} columns={[
        { key: 'display_name', title: 'Product', render: (row) => <button className="link-button" onClick={() => onOpen(row)}>{row.display_name}</button> },
        { key: 'quantity_sold', title: 'Net quantity' }, { key: 'transaction_count', title: 'Transactions' }, { key: 'net_sales', title: 'Net sales', render: (row) => money(row.net_sales) },
      ]} empty="No matching products." /></div>
    </>
  )
}

function DoctorsPage() {
  const [doctors, setDoctors] = useState([])
  const [mappings, setMappings] = useState([])
  const [customers, setCustomers] = useState([])
  const [doctorName, setDoctorName] = useState('')
  const [selectedDoctor, setSelectedDoctor] = useState('')
  const [selectedCustomer, setSelectedCustomer] = useState('')
  const [effectiveFrom, setEffectiveFrom] = useState('')
  const [effectiveTo, setEffectiveTo] = useState('')
  const [closingDates, setClosingDates] = useState({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const loadData = useCallback(async () => {
    const [{ data: doctorData }, customersData] = await Promise.all([
      api.get('/doctors'),
      loadAllCustomers(),
    ])
    return { ...doctorData, customers: customersData }
  }, [])

  useEffect(() => {
    let active = true
    loadData()
      .then((data) => {
        if (!active) return
        setDoctors(data.doctors)
        setMappings(data.mappings)
        setCustomers(data.customers)
        if (data.doctors.length) setSelectedDoctor(String(data.doctors[0].doctor_id))
        if (data.customers.length) setSelectedCustomer(String(data.customers[0].customer_id))
      })
      .catch((requestError) => { if (active) setError(errorText(requestError)) })
    return () => { active = false }
  }, [loadData])

  async function refreshData() {
    const data = await loadData()
    setDoctors(data.doctors)
    setMappings(data.mappings)
    setCustomers(data.customers)
    return data
  }

  async function createDoctor(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const { data } = await api.post('/doctors', { displayName: doctorName })
      setDoctorName('')
      setSelectedDoctor(String(data.doctor.doctor_id))
      await refreshData()
      setNotice(`${data.doctor.display_name} added to the doctor master.`)
    } catch (requestError) {
      setError(errorText(requestError))
    } finally {
      setBusy(false)
    }
  }

  async function createMapping(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await api.post(`/doctors/${selectedDoctor}/chemists`, {
        customerId: Number(selectedCustomer),
        effectiveFrom,
        effectiveTo: effectiveTo || null,
      })
      await refreshData()
      setNotice('Doctor–chemist mapping saved with its effective dates.')
    } catch (requestError) {
      setError(errorText(requestError))
    } finally {
      setBusy(false)
    }
  }

  async function endMapping(mapping) {
    const effectiveEndDate = closingDates[mapping.mapping_id] || latestDate(todayDate(), mapping.effective_from)
    if (!window.confirm(`End ${mapping.doctor_name}’s mapping to ${mapping.chemist_name} on ${effectiveEndDate}?`)) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await api.patch(`/doctors/${mapping.doctor_id}/chemists/${mapping.mapping_id}`, {
        effectiveTo: effectiveEndDate,
      })
      await refreshData()
      setNotice('Mapping end date saved. Imported sales records were not changed.')
    } catch (requestError) {
      setError(errorText(requestError))
    } finally {
      setBusy(false)
    }
  }

  const mappingColumns = [
    { key: 'doctor_name', title: 'Doctor' },
    { key: 'chemist_name', title: 'Chemist / medical shop' },
    { key: 'effective_from', title: 'Effective from' },
    { key: 'effective_to', title: 'Effective to', render: (row) => row.effective_to || 'Ongoing' },
    { key: 'end_mapping', title: 'End mapping', render: (row) => row.effective_to
      ? '—'
      : <div className="mapping-end-date">
        <input
          type="date"
          min={row.effective_from}
          value={closingDates[row.mapping_id] || latestDate(todayDate(), row.effective_from)}
          disabled={busy}
          aria-label={`End date for ${row.doctor_name} and ${row.chemist_name}`}
          onChange={(event) => setClosingDates((dates) => ({ ...dates, [row.mapping_id]: event.target.value }))}
        />
        <button className="secondary-button" disabled={busy} onClick={() => endMapping(row)}>End</button>
      </div> },
  ]

  return (
    <>
      <PageHeading eyebrow="DOCTOR–CHEMIST" title="Doctor mapping" description="Maintain effective-dated links between doctors and medical shops without changing imported sales history." />
      {error && <div className="alert error-alert" role="alert">{error}</div>}
      {notice && <div className="alert success-alert" role="status">{notice}</div>}
      <div className="doctor-forms">
        <form className="panel filter-panel doctor-form" onSubmit={createDoctor}>
          <div><h2>Add doctor</h2><p>Names are normalized for duplicate detection.</p></div>
          <label>Doctor name
            <input className="search-input" required maxLength={255} value={doctorName} disabled={busy} onChange={(event) => setDoctorName(event.target.value)} />
          </label>
          <button className="primary-button" disabled={busy}>Add doctor</button>
        </form>
        <form className="panel filter-panel doctor-form" onSubmit={createMapping}>
          <div><h2>Link doctor to a chemist</h2><p>Date ranges are inclusive; overlapping links for the same pair are rejected.</p></div>
          <label>Doctor
            <select required value={selectedDoctor} disabled={busy || !doctors.length} onChange={(event) => setSelectedDoctor(event.target.value)}>
              <option value="">Choose a doctor</option>
              {doctors.map((doctor) => <option key={doctor.doctor_id} value={doctor.doctor_id}>{doctor.display_name}</option>)}
            </select>
          </label>
          <label>Chemist / medical shop
            <select required value={selectedCustomer} disabled={busy || !customers.length} onChange={(event) => setSelectedCustomer(event.target.value)}>
              <option value="">Choose a medical shop</option>
              {customers.map((customer) => <option key={customer.customer_id} value={customer.customer_id}>{customer.display_name}</option>)}
            </select>
          </label>
          <label>Effective from
            <input type="date" required value={effectiveFrom} disabled={busy} onChange={(event) => setEffectiveFrom(event.target.value)} />
          </label>
          <label>Effective to (optional)
            <input type="date" min={effectiveFrom || undefined} value={effectiveTo} disabled={busy} onChange={(event) => setEffectiveTo(event.target.value)} />
          </label>
          <button className="primary-button" disabled={busy || !doctors.length || !customers.length}>Save mapping</button>
        </form>
      </div>
      <section className="panel table-panel history-panel">
        <div className="panel-heading"><div><h2>Doctor master</h2><p>{doctors.length} doctor(s) · names remain independent of imported sales records</p></div></div>
        <DataTable rows={doctors} columns={[
          { key: 'display_name', title: 'Doctor' },
        ]} empty="No doctors added yet." />
      </section>
      <section className="panel table-panel history-panel">
        <div className="panel-heading"><div><h2>Mapping history</h2><p>Ending a link records its effective end date; mappings are not deleted.</p></div></div>
        <DataTable rows={mappings} columns={mappingColumns} empty="No doctor–chemist mappings yet." />
      </section>
      <DoctorSalesAnalysis doctorId={selectedDoctor} />
    </>
  )
}

function DoctorSalesAnalysis({ doctorId }) {
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [appliedDates, setAppliedDates] = useState({ startDate: '', endDate: '' })
  const [page, setPage] = useState(1)
  const [analysis, setAnalysis] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!doctorId) return undefined
    let active = true
    const params = { page, limit: 25 }
    if (appliedDates.startDate) params.startDate = appliedDates.startDate
    if (appliedDates.endDate) params.endDate = appliedDates.endDate
    api.get(`/doctors/${doctorId}/analysis`, { params })
      .then(({ data }) => {
        if (active) setAnalysis({
          ...data,
          doctorId,
          page,
          startDate: appliedDates.startDate,
          endDate: appliedDates.endDate,
        })
      })
      .catch((requestError) => {
        if (active) setError(errorText(requestError))
      })
    return () => { active = false }
  }, [doctorId, page, appliedDates])

  function applyDateFilter(event) {
    event.preventDefault()
    setPage(1)
    setError('')
    setAppliedDates({ startDate, endDate })
  }

  const currentAnalysis = analysis?.doctorId === doctorId &&
      analysis.page === page &&
      analysis.startDate === appliedDates.startDate &&
      analysis.endDate === appliedDates.endDate
    ? analysis
    : null

  return (
    <>
      <section className="panel filter-panel doctor-analysis-panel">
        <div className="panel-heading"><div><h2>Doctor-wise sales analysis</h2><p>Transactions follow the doctor–chemist mapping effective on each voucher date.</p></div></div>
        <form className="filter-grid" onSubmit={applyDateFilter}>
          <label>From date
            <input type="date" value={startDate} onChange={(event) => setStartDate(event.target.value)} />
          </label>
          <label>To date
            <input type="date" min={startDate || undefined} value={endDate} onChange={(event) => setEndDate(event.target.value)} />
          </label>
          <button className="primary-button">Apply analysis dates</button>
        </form>
        {error && <div className="alert error-alert" role="alert">{error}</div>}
        <p className="analysis-attribution-note">A medical shop may be linked to multiple doctors; its sales therefore appear in each applicable doctor’s analysis. Do not sum separate doctor totals as unique sales.</p>
        {currentAnalysis && (
          <>
            <section className="metric-grid compact">
              <MetricCard label="Attributed net sales" value={money(currentAnalysis.summary.net_sales)} note="Returns remain negative" />
              <MetricCard label="Transactions" value={Number(currentAnalysis.summary.transaction_count).toLocaleString('en-IN')} note="Voucher-dated source records" tone="blue" />
              <MetricCard label="Mapped medical shops" value={Number(currentAnalysis.summary.chemist_count).toLocaleString('en-IN')} note="With matching sales" tone="violet" />
              <MetricCard label="Products" value={Number(currentAnalysis.summary.product_count).toLocaleString('en-IN')} note="In attributed history" tone="orange" />
            </section>
            <div className="detail-grid">
              <section className="panel table-panel">
                <div className="panel-heading"><div><h2>Medical-shop performance</h2></div></div>
                <DataTable rows={currentAnalysis.chemists} columns={[
                  { key: 'medical_name', title: 'Medical shop' },
                  { key: 'transaction_count', title: 'Transactions' },
                  { key: 'net_sales', title: 'Net sales', render: (row) => money(row.net_sales) },
                ]} empty="No mapped medical shops have sales in this period." />
              </section>
              <section className="panel table-panel">
                <div className="panel-heading"><div><h2>Product performance</h2></div></div>
                <DataTable rows={currentAnalysis.products} columns={[
                  { key: 'product_name', title: 'Product' },
                  { key: 'net_quantity', title: 'Net quantity' },
                  { key: 'net_sales', title: 'Net sales', render: (row) => money(row.net_sales) },
                ]} empty="No products have attributed sales in this period." />
              </section>
            </div>
            <section className="panel table-panel history-panel">
              <div className="panel-heading"><div><h2>Attributed source transactions</h2><p>Use the import file and source row to trace each result.</p></div></div>
              <DataTable rows={currentAnalysis.salesTransactions} columns={[
                { key: 'voucher_date', title: 'Date', render: (row) => dateText(row.voucher_date) },
                { key: 'medical_name', title: 'Medical shop' },
                { key: 'voucher_number', title: 'Voucher' },
                { key: 'product_name', title: 'Product' },
                { key: 'amount', title: 'Net amount', render: (row) => money(row.amount) },
                { key: 'original_filename', title: 'Imported file' },
                { key: 'source_row_number', title: 'Source row' },
              ]} empty="No source transactions match this doctor and date range." />
              <Pagination page={page} pages={currentAnalysis.pagination.pages} onPage={setPage} />
            </section>
          </>
        )}
      </section>
    </>
  )
}

async function loadAllCustomers() {
  const customers = []
  let offset = 0
  while (true) {
    const { data } = await api.get('/customers', { params: { limit: 100, offset } })
    customers.push(...data.data)
    if (data.data.length < 100) return customers
    offset += 100
  }
}

function todayDate() {
  const today = new Date()
  return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
}

function latestDate(first, second) {
  return first > second ? first : second
}

function SponsorshipsPage() {
  const [sponsorships, setSponsorships] = useState([])
  const [customers, setCustomers] = useState([])
  const [selectedCustomer, setSelectedCustomer] = useState('')
  const [campaignName, setCampaignName] = useState('')
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [spend, setSpend] = useState('')
  const [selectedSponsorship, setSelectedSponsorship] = useState('')
  const [salesPage, setSalesPage] = useState(1)
  const [campaignSales, setCampaignSales] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const loadData = useCallback(async () => {
    const [{ data: sponsorshipData }, chemists] = await Promise.all([
      api.get('/sponsorships'),
      loadAllCustomers(),
    ])
    return { sponsorships: sponsorshipData.data, customers: chemists }
  }, [])

  useEffect(() => {
    let active = true
    loadData()
      .then((data) => {
        if (!active) return
        setSponsorships(data.sponsorships)
        setCustomers(data.customers)
        if (data.customers.length) setSelectedCustomer(String(data.customers[0].customer_id))
      })
      .catch((requestError) => { if (active) setError(errorText(requestError)) })
    return () => { active = false }
  }, [loadData])

  useEffect(() => {
    if (!selectedSponsorship) {
      return undefined
    }
    let active = true
    api.get(`/sponsorships/${selectedSponsorship}/sales`, {
      params: { page: salesPage, limit: 25 },
    }).then(({ data }) => {
      if (active) setCampaignSales({ ...data, sponsorshipId: selectedSponsorship })
    }).catch((requestError) => {
      if (active) setError(errorText(requestError))
    })
    return () => { active = false }
  }, [selectedSponsorship, salesPage])

  async function refreshData() {
    const data = await loadData()
    setSponsorships(data.sponsorships)
    setCustomers(data.customers)
    return data
  }

  async function createSponsorship(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const { data } = await api.post('/sponsorships', {
        customerId: Number(selectedCustomer),
        campaignName,
        startDate,
        endDate,
        spend,
      })
      await refreshData()
      setCampaignName('')
      setStartDate('')
      setEndDate('')
      setSpend('')
      setSelectedSponsorship(String(data.sponsorshipId))
      setSalesPage(1)
      setNotice('Sponsorship saved. Its medical-shop sales and revenue-based ROI will update from imported sales records.')
    } catch (requestError) {
      setError(errorText(requestError))
    } finally {
      setBusy(false)
    }
  }

  const campaignColumns = [
    { key: 'campaign_name', title: 'Campaign' },
    { key: 'medical_name', title: 'Medical shop' },
    { key: 'period', title: 'Period', render: (row) => `${dateText(row.start_date)} – ${dateText(row.end_date)}` },
    { key: 'spend', title: 'Sponsorship spend', render: (row) => money(row.spend) },
    { key: 'attributed_net_sales', title: 'Attributed net sales', render: (row) => money(row.attributed_net_sales) },
    { key: 'roi_percent', title: 'Revenue ROI proxy', render: (row) => row.roi_percent == null
      ? 'Awaiting sales'
      : <span className={Number(row.roi_percent) < 0 ? 'negative' : 'positive'}>{Number(row.roi_percent).toFixed(2)}%</span> },
    { key: 'campaign_status', title: 'Status' },
    { key: 'source_sales', title: 'Source rows', render: (row) => (
      <button className="link-button" onClick={() => {
        setSelectedSponsorship(String(row.sponsorship_id))
        setSalesPage(1)
      }}>{Number(row.sales_transaction_count).toLocaleString('en-IN')} · inspect</button>
    ) },
  ]

  const selectedCampaign = sponsorships.find((item) => String(item.sponsorship_id) === selectedSponsorship)
  const visibleCampaignSales = campaignSales?.sponsorshipId === selectedSponsorship &&
      campaignSales.pagination.page === salesPage
    ? campaignSales
    : { data: [], pagination: { page: salesPage, pages: 0, total: 0 } }

  return (
    <>
      <PageHeading eyebrow="MEDICAL-SHOP SPONSORSHIPS" title="Sponsorship ROI" description="Measure sponsorship against net sales at the selected medical shop during the campaign period." />
      {error && <div className="alert error-alert" role="alert">{error}</div>}
      {notice && <div className="alert success-alert" role="status">{notice}</div>}
      <form className="panel filter-panel sponsorship-form" onSubmit={createSponsorship}>
        <div><h2>Record sponsorship</h2><p>Campaign periods for the same medical shop cannot overlap, preventing sales from being attributed twice.</p></div>
        <div className="filter-grid">
          <label>Medical shop
            <select required value={selectedCustomer} disabled={busy || !customers.length} onChange={(event) => setSelectedCustomer(event.target.value)}>
              <option value="">Choose a medical shop</option>
              {customers.map((customer) => <option key={customer.customer_id} value={customer.customer_id}>{customer.display_name}</option>)}
            </select>
          </label>
          <label>Campaign name
            <input required maxLength={255} value={campaignName} disabled={busy} onChange={(event) => setCampaignName(event.target.value)} />
          </label>
          <label>Start date
            <input type="date" required value={startDate} disabled={busy} onChange={(event) => setStartDate(event.target.value)} />
          </label>
          <label>End date
            <input type="date" required min={startDate || undefined} value={endDate} disabled={busy} onChange={(event) => setEndDate(event.target.value)} />
          </label>
          <label>Sponsorship spend (INR)
            <input type="number" min="0.01" step="0.01" required value={spend} disabled={busy} onChange={(event) => setSpend(event.target.value)} />
          </label>
        </div>
        <button className="primary-button" disabled={busy || !customers.length}>Save sponsorship</button>
      </form>
      <div className="alert sponsorship-note" role="note">
        ROI proxy = (medical-shop net sales during the campaign − sponsorship spend) ÷ sponsorship spend.
        Returns reduce attributed sales. This is revenue-based, not gross-profit ROI because product-cost history is not available.
      </div>
      <section className="panel table-panel history-panel">
        <div className="panel-heading"><div><h2>Sponsorship history</h2><p>Calculations are derived from normalized sales transactions.</p></div></div>
        <DataTable rows={sponsorships} columns={campaignColumns} empty="No sponsorships recorded yet." />
      </section>
      {selectedCampaign && (
        <section className="panel table-panel history-panel">
          <div className="panel-heading"><div>
            <h2>Attributed source sales · {selectedCampaign.campaign_name}</h2>
            <p>{selectedCampaign.medical_name} · source file and row references are retained for audit.</p>
          </div></div>
          <DataTable rows={visibleCampaignSales.data} columns={[
            { key: 'voucher_date', title: 'Date', render: (row) => dateText(row.voucher_date) },
            { key: 'voucher_number', title: 'Voucher' },
            { key: 'product_name', title: 'Product' },
            { key: 'quantity', title: 'Quantity' },
            { key: 'amount', title: 'Net amount', render: (row) => <span className={Number(row.amount) < 0 ? 'negative' : ''}>{money(row.amount)}</span> },
            { key: 'original_filename', title: 'Imported file' },
            { key: 'source_row_number', title: 'Source row' },
          ]} empty="No sales records fall within this sponsorship period." />
          <Pagination page={salesPage} pages={visibleCampaignSales.pagination.pages} onPage={setSalesPage} />
        </section>
      )}
    </>
  )
}

function ImportsPage({
  preview, rows, previewPage, setPreviewPage, history, onUpload,
  stockistName, setStockistName, headquarters, setHeadquarters,
  mappingDraft, mappingDirty, onMappingChange, onApplyMapping, onConfirm,
  onSaveMetadata, onDelete, onViewFile, busy,
}) {
  const [historyDrafts, setHistoryDrafts] = useState({})
  const [historyType, setHistoryType] = useState('all')
  const [historySearch, setHistorySearch] = useState('')
  const [historyStockist, setHistoryStockist] = useState('')
  const [historySort, setHistorySort] = useState('imported')
  const pwCount = useMemo(() => history.filter((row) => isPartyWise(row.original_filename)).length, [history])
  const stockistOptions = useMemo(
    () => [...new Set(history.map((row) => String(row.stockist_name || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    [history],
  )
  const visibleHistory = useMemo(() => {
    const term = historySearch.trim().toLowerCase()
    const rows = history.filter((row) => {
      if (historyType === 'pw' && !isPartyWise(row.original_filename)) return false
      if (historyStockist && String(row.stockist_name || '').trim() !== historyStockist) return false
      if (term && !`${row.original_filename} ${row.stockist_name || ''} ${row.headquarters || ''}`.toLowerCase().includes(term)) return false
      return true
    })
    const period = (row) => String(row.report_period_start || '')
    if (historySort === 'period-desc') rows.sort((a, b) => period(b).localeCompare(period(a)))
    if (historySort === 'period-asc') rows.sort((a, b) => period(a).localeCompare(period(b)))
    return rows
  }, [history, historyType, historySearch, historyStockist, historySort])

  function updateHistoryDraft(row, field, value) {
    setHistoryDrafts((drafts) => {
      const current = drafts[row.import_batch_id] || {
        stockistName: row.stockist_name || '',
        headquarters: row.headquarters || '',
      }
      return {
        ...drafts,
        [row.import_batch_id]: { ...current, [field]: value },
      }
    })
  }

  async function saveMetadata(row) {
    const metadata = historyDrafts[row.import_batch_id] || {
      stockistName: row.stockist_name || '',
      headquarters: row.headquarters || '',
    }
    if (await onSaveMetadata(row.import_batch_id, metadata)) {
      setHistoryDrafts((drafts) => {
        const nextDrafts = { ...drafts }
        delete nextDrafts[row.import_batch_id]
        return nextDrafts
      })
    }
  }

  const mappingFields = [
    ['customerName', 'Party name', true],
    ['address', 'Address', false],
    ['area', 'Area', false],
    ['productName', 'Product', true],
    ['pack', 'Pack', false],
    ['voucherDate', 'Date', true],
    ['voucherNumber', 'Invoice number', false],
    ['voucherType', 'Type', false],
    ['batchNumber', 'Batch', false],
    ['expiryDate', 'Expiry', false],
    ['quantity', 'Quantity', true],
    ['schemeQuantity', 'Free quantity', false],
    ['taxPercent', 'Tax percent', false],
    ['discount', 'Discount', false],
    ['mrp', 'MRP', false],
    ['rate', 'Rate', false],
    ['amount', 'Amount', true],
    ['companyCode', 'Company code', false],
    ['company', 'Company name (legacy)', false],
    ['schemeDiscount', 'Scheme discount (legacy)', false],
  ]
  const selectedSheet = preview?.tabular?.sheets.find((sheet) => sheet.name === mappingDraft?.sheetName)
  const selectedHeader = selectedSheet?.candidates.find((candidate) =>
    candidate.headerRowIndex === Number(mappingDraft?.headerRowIndex)
  )

  return (
    <>
      <PageHeading eyebrow="DATA IMPORT" title="Import structured data" description="Review the detected rows, then save them into a table created for that upload." />
      <section className="upload-panel panel">
        <div className="upload-symbol">FILE</div>
        <div className="upload-copy"><h2>Choose a structured file</h2><p>PDF, Word (.doc, .docx), text (.txt), CSV, TSV, Excel (.xls, .xlsx, .xlsm), OpenDocument (.ods), or JSON · Up to 15 MB · Original columns are retained in a per-upload table.</p></div>
        <label className="primary-button upload-button">{busy ? 'Please wait…' : 'Choose file'}<input type="file" accept=".pdf,.doc,.docx,.txt,.csv,.tsv,.xls,.xlsx,.xlsm,.ods,.json,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/csv,application/json" disabled={busy} onChange={onUpload} /></label>
      </section>
      {preview && (
        <section className="panel preview-panel">
          <div className="panel-heading preview-heading">
            <div><div className="eyebrow">PREVIEW · {preview.filename}</div><h2>{preview.datasetMode ? 'Review detected rows' : 'Review extracted transactions'}</h2><p>{preview.format} · {preview.dataset.columns.length} detected column(s){preview.reportPeriodStart ? ` · ${dateText(preview.reportPeriodStart)} – ${dateText(preview.reportPeriodEnd)}` : ''}{preview.pageCount ? ` · ${preview.pageCount} pages` : ''}</p></div>
            <button className="primary-button" onClick={onConfirm} disabled={busy || mappingDirty}>Confirm &amp; save {preview.dataset.rowCount} rows</button>
          </div>
          <div className="mapping-panel stockist-panel">
            <div><h3>Stockist details</h3><p>Saved with this import and editable later in import history.</p></div>
            <div className="mapping-selects">
              <label>Stockist name
                <input value={stockistName} maxLength={255} disabled={busy} onChange={(event) => setStockistName(event.target.value)} />
              </label>
              <label>Headquarters
                <input value={headquarters} maxLength={500} disabled={busy} onChange={(event) => setHeadquarters(event.target.value)} />
              </label>
            </div>
          </div>
          {preview.tabular && mappingDraft && (
            <div className="mapping-panel">
              <div><h3>Sales field mapping</h3><p>Review suggested columns before adding normalized Sales records. Any unrecognized or low-confidence suggestion stays unmapped; all original values are still saved in this upload’s table.</p></div>
              <div className="mapping-selects">
                <label>Worksheet or table
                  <select value={mappingDraft.sheetName} disabled={busy} onChange={(event) => {
                    const sheet = preview.tabular.sheets.find((item) => item.name === event.target.value)
                    const candidate = sheet?.candidates[0]
                    if (candidate) onMappingChange({
                      sheetName: sheet.name,
                      headerRowIndex: candidate.headerRowIndex,
                      mapping: candidate.mapping,
                    })
                  }}>
                    {preview.tabular.sheets.map((sheet) => <option key={sheet.name} value={sheet.name}>{sheet.name}</option>)}
                  </select>
                </label>
                <label>Header row
                  <select value={mappingDraft.headerRowIndex} disabled={busy || !selectedSheet} onChange={(event) => {
                    const candidate = selectedSheet?.candidates.find((item) => item.headerRowIndex === Number(event.target.value))
                    if (candidate) onMappingChange({ ...mappingDraft, headerRowIndex: candidate.headerRowIndex, mapping: candidate.mapping })
                  }}>
                    {selectedSheet?.candidates.map((candidate) => (
                      <option key={candidate.headerRowIndex} value={candidate.headerRowIndex}>
                        {candidate.headerRowEndIndex > candidate.headerRowIndex
                          ? `Rows ${candidate.headerRowIndex + 1}–${candidate.headerRowEndIndex + 1}`
                          : `Row ${candidate.headerRowIndex + 1}`}
                        : {candidate.headers.filter((header) => !header.startsWith('Column ')).slice(0, 5).join(' · ')}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {selectedSheet?.metadata && (
                <p className="structure-notice">
                  Workbook structure: {selectedSheet.metadata.hiddenRowCount} hidden row(s), {selectedSheet.metadata.hiddenColumnCount} hidden column(s), and {selectedSheet.metadata.mergedRangeCount} merged range(s).
                  {' '}Hidden rows and columns are included. Merged headers use their top-left value; original cells remain unchanged in the imported table.
                </p>
              )}
              <div className="mapping-grid">
                {mappingFields.map(([field, label, required]) => {
                  const suggested = selectedHeader?.mappingSuggestions?.[field]
                  const selectedIndex = mappingDraft.mapping[field]
                  const status = selectedIndex == null
                    ? suggested
                      ? `Verify suggestion: ${suggested.header} (${Math.round(suggested.score * 100)}%)`
                      : 'No confident match found'
                    : suggested?.index === Number(selectedIndex) && suggested.score >= 0.9
                      ? `Auto-matched · ${Math.round(suggested.score * 100)}%`
                      : `Selected manually${suggested ? ` · suggestion ${suggested.header} (${Math.round(suggested.score * 100)}%)` : ''}`
                  return (
                    <label key={field}>{label}{required ? ' *' : ''}
                      <select value={selectedIndex ?? ''} disabled={busy || !selectedHeader} onChange={(event) => onMappingChange({
                        ...mappingDraft,
                        mapping: { ...mappingDraft.mapping, [field]: event.target.value === '' ? null : Number(event.target.value) },
                      })}>
                        <option value="">Not mapped</option>
                        {selectedHeader?.headers.map((header, index) => <option key={`${field}-${index}`} value={index}>{header}</option>)}
                      </select>
                      <small className={selectedIndex == null && suggested ? 'mapping-confidence mapping-confidence-review' : 'mapping-confidence'}>{status}</small>
                    </label>
                  )
                })}
              </div>
              <button className="secondary-button" onClick={onApplyMapping} disabled={busy || !mappingDirty}>
                {busy ? 'Applying…' : 'Apply mapping and refresh preview'}
              </button>
              {mappingDirty && <span className="mapping-notice">Apply your column changes to refresh the preview before saving.</span>}
            </div>
          )}
          {(preview.audit?.errors.length > 0 || preview.audit?.warnings.length > 0) && (
            <div role="alert" style={{ marginBottom: 16 }}>
              <strong>Checks to review before saving</strong>
              <ul>
                {preview.audit.errors.map((message) => <li key={message} className="negative">Blocks saving: {message}</li>)}
                {preview.audit.warnings.map((message) => <li key={message}>{message}</li>)}
              </ul>
            </div>
          )}
          <div className={`validation-grid ${preview.datasetMode ? 'generic-validation-grid' : ''}`}>
            <div><strong>{preview.parsedRowCount}</strong><span>Rows found</span></div>
            <div><strong className={preview.invalidRowCount ? 'negative' : 'positive'}>{preview.validRowCount}</strong><span>Valid rows</span></div>
            <div><strong className={preview.invalidRowCount ? 'negative' : ''}>{preview.invalidRowCount}</strong><span>Rows with errors</span></div>
            {!preview.datasetMode && <div><strong>{money(preview.parsedAmountTotal)}</strong><span>Extracted amount total</span></div>}
            {!preview.datasetMode && <div><strong>{preview.printedReportTotal == null ? '—' : money(preview.printedReportTotal)}</strong><span>Printed report total</span></div>}
          </div>
          {preview.reconciliationDifference != null && (
            <div className={`reconciliation ${preview.reconciliationDifference === 0 ? 'positive' : 'negative'}`}>
              {preview.reconciliationDifference === 0 ? '✓ ' : '⚠ '}
              Total difference: {money(preview.reconciliationDifference)}
            </div>
          )}
          {preview.totalMismatch && (
            <div role="alert" style={{ marginBottom: 16 }}>
              <strong>The file's totals do not match its rows. You can still save the listed rows.</strong>
              <ul>{preview.totalMismatch.map((message) => <li key={message}>{message}</li>)}</ul>
            </div>
          )}
          {preview.mode === 'sales' && !preview.salesImportEligible && !preview.totalMismatch && (
            <div className="alert error-alert">
              {preview.invalidRowCount > 0
                ? 'Some rows have missing or invalid sales fields.'
                : 'The extracted total does not match the printed report total.'}
              {' '}This file can still be saved to its own table, but it will not be added to Sales records. Review the mapping or source before confirming.
            </div>
          )}
          <div className="table-scroll"><table>
            {preview.datasetMode ? (
              <>
                <thead><tr><th>Source row</th>{preview.dataset.columns.map((column) => <th key={column.key}>{column.label}</th>)}</tr></thead>
                <tbody>{rows.map((row) => <tr key={row.sourceRowNumber}>
                  <td>{row.sourceRowNumber}</td>{preview.dataset.columns.map((column) => <td key={column.key}>{row.values[column.key] ?? '—'}</td>)}
                </tr>)}</tbody>
              </>
            ) : (
              <>
                <thead><tr>{[preview.format === 'PDF' ? 'Page' : 'Source row', 'Party name', 'Address', 'Area', 'Product', 'Company code', 'Company', 'Date', 'Invoice', 'Type', 'Pack', 'Batch no.', 'Expiry', 'Qty', 'Free qty', 'Scheme disc', 'Tax %', 'Discount', 'MRP', 'Rate', 'Amount', 'Validation'].map((head) => <th key={head}>{head}</th>)}</tr></thead>
                <tbody>{rows.map((row) => <tr key={row.sourceRowNumber}>
                  <td>{row.sourcePage ?? row.sourceRowNumber}</td><td>{row.customerName}</td><td>{row.address || '—'}</td><td>{row.area || '—'}</td>
                  <td>{row.productName}</td><td>{row.companyCode || '—'}</td><td>{row.company || '—'}</td>
                  <td>{dateText(row.voucherDate)}</td><td>{row.voucherNumber || '—'}</td><td>{row.voucherType || '—'}</td>
                  <td>{row.pack || '—'}</td><td>{row.batchNumber || '—'}</td><td>{dateText(row.expiryDate)}</td>
                  <td className={Number(row.quantity) < 0 ? 'negative' : ''}>{row.quantity ?? '—'}</td>
                  <td>{row.schemeQuantity ?? '—'}</td><td>{row.schemeDiscount ?? '—'}</td>
                  <td>{row.taxPercent == null ? '—' : `${row.taxPercent}%`}</td>
                  <td>{row.discount == null ? '—' : `${row.discount}${row.discountType === 'percent' ? '%' : row.discountType === 'amount' ? ' amount' : ''}`}</td>
                  <td>{row.mrp == null ? '—' : money(row.mrp)}</td>
                  <td>{row.rate == null ? '—' : money(row.rate)}</td>
                  <td className={Number(row.amount) < 0 ? 'negative' : ''}>{row.amount == null ? '—' : money(row.amount)}</td>
                  <td>{row.errors.length ? <span className="status-pill status-error">{row.errors.join(' ')}</span> : row.warnings.length ? <button className="warning-chip" title={row.warnings.join(' ')} onClick={() => window.alert(row.warnings.join('\n'))}>Review {row.warnings.length} note(s)</button> : <span className="status-pill status-ok">Valid</span>}</td>
                </tr>)}</tbody>
              </>
            )}
          </table></div>
          <Pagination page={previewPage} pages={Math.ceil(preview.parsedRowCount / 25)} onPage={setPreviewPage} />
        </section>
      )}
      <section className="panel table-panel history-panel">
        <div className="panel-heading"><div><h2>Import history</h2><p>Previously confirmed local imports</p></div></div>
        <div className="history-toolbar">
          <div className="segmented" role="group" aria-label="Statement type">
            <button type="button" className={historyType === 'all' ? 'active' : ''} onClick={() => setHistoryType('all')}>All statements <b>{history.length}</b></button>
            <button type="button" className={historyType === 'pw' ? 'active' : ''} onClick={() => setHistoryType('pw')}>PW statements <b>{pwCount}</b></button>
          </div>
          <input className="search-input" type="search" placeholder="Search file, stockist or headquarters" aria-label="Search import history" value={historySearch} onChange={(event) => setHistorySearch(event.target.value)} />
          <select className="history-select" aria-label="Filter by stockist" value={historyStockist} onChange={(event) => setHistoryStockist(event.target.value)}>
            <option value="">All stockists</option>
            {stockistOptions.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
          <select className="history-select" aria-label="Sort import history" value={historySort} onChange={(event) => setHistorySort(event.target.value)}>
            <option value="imported">Recently imported</option>
            <option value="period-desc">Period: latest first</option>
            <option value="period-asc">Period: oldest first</option>
          </select>
          <span className="history-count">Showing {visibleHistory.length} of {history.length}</span>
        </div>
        <DataTable rows={visibleHistory} columns={[
          { key: 'original_filename', title: 'File', render: (row) => <>{row.original_filename}{isPartyWise(row.original_filename) && <span className="pw-badge">PW</span>}</> },
          { key: 'report_period_start', title: 'Period', render: (row) => `${dateText(row.report_period_start)} – ${dateText(row.report_period_end)}` },
          { key: 'stockist_name', title: 'Stockist', render: (row) => {
            const draft = historyDrafts[row.import_batch_id] || { stockistName: row.stockist_name || '', headquarters: row.headquarters || '' }
            return <input className="metadata-input" aria-label={`Stockist for ${row.original_filename}`} value={draft.stockistName} maxLength={255} disabled={busy} onChange={(event) => updateHistoryDraft(row, 'stockistName', event.target.value)} />
          } },
          { key: 'headquarters', title: 'Headquarters', render: (row) => {
            const draft = historyDrafts[row.import_batch_id] || { stockistName: row.stockist_name || '', headquarters: row.headquarters || '' }
            return <input className="metadata-input" aria-label={`Headquarters for ${row.original_filename}`} value={draft.headquarters} maxLength={500} disabled={busy} onChange={(event) => updateHistoryDraft(row, 'headquarters', event.target.value)} />
          } },
          { key: 'row_actions', title: 'Actions', render: (row) => (
            <div className="row-actions">
              <button className="secondary-button" onClick={() => onViewFile(row)}>View file</button>
              <button className="primary-button row-update" disabled={busy} onClick={() => saveMetadata(row)}>Update</button>
              <button className="secondary-button row-delete" disabled={busy} onClick={() => onDelete(row)}>Delete</button>
            </div>
          ) },
          { key: 'dataset_row_count', title: 'Rows saved' },
          { key: 'imported_sales_row_count', title: 'Sales rows' },
          { key: 'imported_amount_total', title: 'Sales amount', render: (row) => Number(row.imported_sales_row_count) ? money(row.imported_amount_total) : '—' },
          { key: 'created_at', title: 'Imported', render: (row) => dateText(row.created_at) },
        ]} empty={history.length ? 'No statements match these filters.' : 'No reports imported yet.'} />
      </section>
    </>
  )
}

function ImportedDataPage() {
  const [history, setHistory] = useState([])
  const [selectedBatch, setSelectedBatch] = useState('')
  const [table, setTable] = useState({ columns: [], data: [], pagination: { page: 1, pages: 0, total: 0 } })
  const [filterColumn, setFilterColumn] = useState('__all')
  const [filterValue, setFilterValue] = useState('')
  const [appliedFilter, setAppliedFilter] = useState({ column: '__all', value: '' })
  const [page, setPage] = useState(1)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    fetchAllImports()
      .then((imports) => {
        if (!active) return
        setHistory(imports.filter((item) => item.dataset_table_name))
        const firstDataset = imports.find((item) => item.dataset_table_name)
        if (firstDataset) setSelectedBatch(String(firstDataset.import_batch_id))
      })
      .catch((requestError) => { if (active) setError(errorText(requestError)) })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!selectedBatch) return undefined
    let active = true
    const params = { page, limit: 25 }
    if (appliedFilter.value) {
      params.column = appliedFilter.column
      params.value = appliedFilter.value
    }
    api.get(`/imports/${selectedBatch}/data`, { params })
      .then(({ data }) => {
        if (!active) return
        setTable(data)
        setError('')
      })
      .catch((requestError) => { if (active) setError(errorText(requestError)) })
      .finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [selectedBatch, page, appliedFilter])

  function applyFilter(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setPage(1)
    setAppliedFilter({ column: filterColumn, value: filterValue.trim() })
  }

  const selectedImport = history.find((item) => String(item.import_batch_id) === selectedBatch)
  const displayedTable = selectedBatch
    ? table
    : { columns: [], data: [], pagination: { page: 1, pages: 0, total: 0 } }
  const tableColumns = [
    { key: 'source_row_number', title: 'Source row' },
    ...displayedTable.columns.map((column) => ({ key: column.key, title: column.label }))
  ]

  return (
    <>
      <PageHeading eyebrow="IMPORTED DATA" title="Imported tables" description="Every confirmed upload has its own database table with the detected source columns." />
      {error && <div className="alert error-alert" role="alert">{error}</div>}
      <form className="panel filter-panel" onSubmit={applyFilter}>
        <div className="filter-grid">
          <label>Uploaded file
            <select value={selectedBatch} onChange={(event) => {
              setBusy(Boolean(event.target.value))
              setError('')
              setSelectedBatch(event.target.value)
              setPage(1)
              setFilterColumn('__all')
              setFilterValue('')
              setAppliedFilter({ column: '__all', value: '' })
            }}>
              <option value="">Choose an imported table</option>
              {history.map((item) => <option key={item.import_batch_id} value={item.import_batch_id}>{item.original_filename}</option>)}
            </select>
          </label>
          <label>Search in
            <select value={filterColumn} onChange={(event) => setFilterColumn(event.target.value)} disabled={!displayedTable.columns.length}>
              <option value="__all">All columns</option>
              {displayedTable.columns.map((column) => <option key={column.key} value={column.key}>{column.label}</option>)}
            </select>
          </label>
          <label>Filter value
            <input type="search" value={filterValue} onChange={(event) => setFilterValue(event.target.value)} placeholder="Search imported values…" disabled={!selectedBatch} />
          </label>
        </div>
        <div className="filter-actions">
          <span>{busy ? 'Loading rows…' : `${displayedTable.pagination.total} matching row(s) · ${displayedTable.columns.length} column(s)`}</span>
          <button className="primary-button" disabled={busy || !selectedBatch}>Apply filter</button>
        </div>
      </form>
      <section className="panel table-panel">
        {selectedImport && <div className="panel-heading"><div><h2>{selectedImport.original_filename}</h2><p>{selectedImport.dataset_row_count} row(s) in this upload’s table{table.legacyNormalized ? ' · reconstructed from saved sales rows; original file was not retained' : ''}</p></div></div>}
        <DataTable rows={displayedTable.data} columns={tableColumns} empty={selectedBatch ? 'No rows match this filter.' : 'No imported tables yet. Upload and confirm a structured file first.'} />
        <Pagination page={page} pages={displayedTable.pagination.pages} onPage={(nextPage) => {
          setBusy(true)
          setPage(nextPage)
        }} />
      </section>
    </>
  )
}

function PanelTitle({ title }) { return <div className="panel-heading"><div><h2>{title}</h2></div></div> }

function DataTable({ rows, columns, empty }) {
  if (!rows.length) return <EmptyState text={empty} />
  return (
    <div className="table-scroll"><table><thead><tr>{columns.map((column) => <th key={column.key}>{column.title}</th>)}</tr></thead>
      <tbody>{rows.map((row, index) => <tr key={row.transaction_id || row.record_id || row.mapping_id || row.doctor_id || row.product_id || row.customer_id || row.import_batch_id || `${row.year}-${row.month}-${index}`}>
        {columns.map((column) => <td key={column.key}>{column.render ? column.render(row) : row[column.key] ?? '—'}</td>)}
      </tr>)}</tbody>
    </table></div>
  )
}

function Pagination({ page, pages, onPage }) {
  if (pages <= 1) return null
  return <div className="pagination"><button onClick={() => onPage(Math.max(1, page - 1))} disabled={page <= 1}>Previous</button><span>Page {page} of {pages}</span><button onClick={() => onPage(Math.min(pages, page + 1))} disabled={page >= pages}>Next</button></div>
}

function EmptyState({ text }) { return <div className="empty-state">{text}</div> }

export default App
