import Papa from 'papaparse'
import { decimalToMinor } from './format'

export interface CsvDraft {
  csv: string
  mapping: Record<string, string>
  convertYuan: boolean
}
export type CsvField = { key: string; name: string; optional?: boolean }
export const blankCsv = (): CsvDraft => ({ csv: '', mapping: {}, convertYuan: false })

interface BankPreset {
  id: string
  name: string
  mapping: Record<string, string>
  convertYuan: boolean
  last5Alternatives?: string[]
}
export const bankPresets: BankPreset[] = [
  { id: 'standard', name: '標準系統格式', convertYuan: false, mapping: { tx_date: 'tx_date', amount_minor: 'amount_minor', last5: 'last5', reference: 'reference' } },
  { id: 'taishin', name: '台新銀行', convertYuan: true, mapping: { tx_date: '交易日期', amount_minor: '存入金額', last5: '對方帳號末五碼', reference: '交易序號' } },
  { id: 'cathay', name: '國泰世華', convertYuan: true, mapping: { tx_date: '交易日期', amount_minor: '存入', last5: '轉出帳號末五碼', reference: '交易序號' } },
  { id: 'ctbc', name: '中國信託', convertYuan: true, mapping: { tx_date: '交易日期', amount_minor: '存入金額', last5: '帳號末五碼', reference: '交易編號' } },
  { id: 'esun', name: '玉山銀行', convertYuan: true, mapping: { tx_date: '交易日期', amount_minor: '存入金額', last5: '備註或末五碼', reference: '交易序號' }, last5Alternatives: ['末五碼', '備註'] },
  { id: 'post', name: '中華郵政', convertYuan: true, mapping: { tx_date: '交易日期', amount_minor: '存入金額', last5: '局帳號末五碼', reference: '流水號' } },
]

export function prepareCsv(draft: CsvDraft, fields: CsvField[], bank = false, preset?: BankPreset) {
  const csv = draft.csv.replace(/^\uFEFF/, '')
  if (!csv.trim()) throw new Error('請選擇 UTF-8 CSV 檔案，或貼上 CSV 內容。')
  const parsed = Papa.parse<string[]>(csv, { delimiter: ',', skipEmptyLines: 'greedy' })
  if (parsed.errors.length) throw new Error('CSV 格式錯誤，請確認逗號或引號。')
  const [header, ...rows] = parsed.data
  if (!header?.length) throw new Error('CSV 需包含表頭。')
  if (rows.length > 5000) throw new Error('每份 CSV 最多 5,000 筆資料。')
  const names = header.map(item => item.trim())
  if (new Set(names).size !== names.length) throw new Error('CSV 表頭重複，請使用唯一名稱。')
  const mapping: Record<string, string> = {}
  for (const field of fields) {
    const explicit = draft.mapping[field.key]?.trim()
    const name = explicit || field.key
    const alternatives = bank && field.key === 'last5' && name === preset?.mapping.last5 ? preset.last5Alternatives ?? [] : []
    const index = [name, ...alternatives].map(label => names.indexOf(label)).find(position => position >= 0) ?? -1
    if (index >= 0) mapping[field.key] = header[index]
    else if (!field.optional || (explicit && explicit !== preset?.mapping[field.key])) throw new Error('找不到「' + field.name + '」的表頭：' + name)
  }
  if (new Set(Object.values(mapping)).size !== Object.keys(mapping).length) throw new Error('同一個表頭只能對應一個欄位。')
  let content = csv
  if (bank && draft.convertYuan) {
    const index = header.indexOf(mapping.amount_minor)
    for (const [line, row] of rows.entries()) {
      if (row.length !== header.length) throw new Error('第 ' + (line + 2) + ' 筆資料的欄位數與表頭不同。含逗號的金額請以雙引號包住。')
      const amount = row[index]?.trim() ?? ''
      if (!/^(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:\.[0-9]{1,2})?$/.test(amount)) {
        throw new Error('第 ' + (line + 2) + ' 筆資料的來源金額無效。請輸入元，最多兩位小數。')
      }
      row[index] = decimalToMinor(amount.replaceAll(',', ''))
    }
    content = Papa.unparse([header, ...rows])
  }
  const body = { csv: content, mapping }
  if (new TextEncoder().encode(JSON.stringify(body)).length > 4 * 1024 * 1024) throw new Error('CSV 請求超過 4 MiB。')
  return body
}
