<script setup lang="ts">
import { ref } from 'vue'
import type { CsvDraft, CsvField } from '../lib/csv'
const draft = defineModel<CsvDraft>({ required: true })
defineProps<{ fields: CsvField[]; disabled?: boolean; bank?: boolean }>()
const issue = ref('')
async function loadFile(event: Event) {
  const field = event.target as HTMLInputElement
  const file = field.files?.[0]
  if (!file) return
  issue.value = ''
  try {
    if (file.size > 4 * 1024 * 1024) throw new Error('單份 CSV 不可超過 4 MiB。')
    draft.value.csv = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
  } catch (cause) {
    issue.value = cause instanceof RangeError || cause instanceof TypeError ? '檔案不是有效的 UTF-8 CSV。' : (cause as Error).message
  } finally {
    field.value = ''
  }
}
</script>
<template>
  <div class="stack">
    <label>選擇 UTF-8 CSV 檔案<input type="file" accept=".csv,text/csv" :disabled="disabled" @change="loadFile" /></label>
    <p v-if="issue" class="message error" role="alert">{{ issue }}</p>
    <label>CSV 內容（含表頭）<textarea v-model="draft.csv" class="csv-input" rows="6" :placeholder="fields.map(field => field.key).join(',')" :disabled="disabled" required></textarea></label>
    <details><summary>自訂欄位對應</summary>
      <p class="quiet">輸入檔案中的實際表頭。留白時採用欄位的標準名稱，選填欄位可從檔案省略。</p>
      <div class="form-grid"><label v-for="field in fields" :key="field.key">{{ field.name }} <small class="optional">{{ field.optional ? '選填' : '' }}</small><input v-model="draft.mapping[field.key]" :placeholder="field.key" :disabled="disabled" /></label></div>
    </details>
    <label v-if="bank" class="check-label"><input v-model="draft.convertYuan" type="checkbox" :disabled="disabled" /> 將來源金額（元）自動轉為分字串</label>
  </div>
</template>
