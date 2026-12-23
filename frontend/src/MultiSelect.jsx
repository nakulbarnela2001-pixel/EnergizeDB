import { useEffect, useRef, useState } from 'react'

const key = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '')

const css = `
.ms{position:relative;min-width:220px;text-align:left}
.ms-btn{width:100%;display:flex;justify-content:space-between;gap:10px;padding:12px 16px;background:#fff;border:1px solid #d5e3e0;border-radius:12px;font:inherit;color:#0b2b2a;cursor:pointer}
.ms-btn:focus-visible,.ms-search:focus{outline:2px solid #0f8278;outline-offset:1px}
.ms-pop{position:absolute;z-index:30;top:calc(100% + 6px);right:0;width:100%;min-width:260px;background:#fff;border:1px solid #d5e3e0;border-radius:12px;box-shadow:0 12px 30px rgba(11,58,55,.16);padding:8px}
.ms-search{box-sizing:border-box;width:100%;padding:9px 12px;border:1px solid #d5e3e0;border-radius:8px;font:inherit}
.ms-list{max-height:260px;overflow:auto;margin:6px 0}
.ms-row{display:flex;align-items:center;gap:10px;padding:8px;border-radius:8px;cursor:pointer}
.ms-row:hover{background:#eef7f5}
.ms .ms-row{display:flex;flex-direction:row;align-items:center;margin:0;font-size:15px;color:#0b2b2a}
.ms .ms-row input{width:16px;height:16px;min-height:0;margin:0;padding:0}
.filter-grid .ms{min-width:0}
.ms-row input{width:16px;height:16px;accent-color:#0f8278}
.ms-clear{width:100%;padding:8px;border:0;border-top:1px solid #e6efed;background:none;color:#0f8278;font:inherit;font-weight:700;cursor:pointer}
`

export default function MultiSelect({ options, value, onChange, allLabel = 'All' }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const box = useRef(null)

  useEffect(() => {
    const close = (e) => {
      if (e.key === 'Escape' || (e.type === 'mousedown' && !box.current.contains(e.target))) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', close)
    }
  }, [])

  // Names that differ only in capitals, spaces or dots are shown once
  const groups = new Map()
  options.filter(Boolean).forEach((name) => {
    const k = key(name)
    if (!groups.has(k)) groups.set(k, { label: name, names: [] })
    groups.get(k).names.push(name)
  })

  const picked = [...groups.values()].filter((g) => g.names.some((n) => value.includes(n)))
  const shown = [...groups.values()].filter((g) => key(g.label).includes(key(query)))

  const toggle = (g) => {
    const on = g.names.some((n) => value.includes(n))
    onChange(on ? value.filter((v) => !g.names.includes(v)) : [...value, ...g.names])
  }

  const title = picked.length === 0 ? allLabel : picked.length === 1 ? picked[0].label : `${picked.length} selected`

  return (
    <div className="ms" ref={box}>
      <style>{css}</style>
      <button type="button" className="ms-btn" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span>{title}</span>
        <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="ms-pop" onClick={(e) => { if (!e.target.closest('input,button,label.ms-row')) e.preventDefault() }}>
          <input className="ms-search" placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} />
          <div className="ms-list">
            {shown.map((g) => (
              <label className="ms-row" key={g.label}>
                <input type="checkbox" checked={g.names.some((n) => value.includes(n))} onChange={() => toggle(g)} />
                {g.label}
              </label>
            ))}
            {shown.length === 0 && <div className="ms-row">No matches</div>}
          </div>
          <button type="button" className="ms-clear" onClick={() => onChange([])}>Clear selection</button>
        </div>
      )}
    </div>
  )
}
