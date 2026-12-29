export function csvCell(value: string): string {
  // Protect spreadsheet readers that trim whitespace before evaluating a cell.
  const safe = /^[\t\r\n]|^\s*[=+\-@]/.test(value) ? "'" + value : value
  return '"' + safe.replaceAll('"', '""') + '"'
}

export function downloadCsv(filename: string, headers: readonly string[], rows: readonly (readonly string[])[]) {
  const content = '\uFEFF' + [headers, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n'
  const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  // Let Safari finish opening the blob before reclaiming it.
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
