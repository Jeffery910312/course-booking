<script setup lang="ts">
import { computed, onMounted, ref, shallowRef } from 'vue'
import { Plus, RefreshCw } from 'lucide-vue-next'
import { get, write } from '../api/client'
import type { Row } from '../api/types'
import type { Field } from '../lib/forms'
import { allowed, useAction } from '../lib/state'
import Command from './Command.vue'
import DataTable from './DataTable.vue'
import Feedback from './Feedback.vue'

const props = defineProps<{
  title: string
  path: string
  fields: Field[]
  columns: Record<string, string>
  removable?: boolean
  removalText?: string
  editFields?: Field[]
  filterRows?: (rows: Row[]) => Row[]
  prepare?: (body: Record<string, unknown>) => Record<string, unknown>
}>()
const items = shallowRef<Row[]>([])
const visible = computed(() => props.filterRows ? props.filterRows(items.value) : items.value)
const edit = ref<Record<string, unknown>>()
const editId = ref('')
const remove = ref('')
const { busy, error, notice, run } = useAction()
function refresh() { return run(async () => { items.value = await get<Row[]>(props.path) }) }
onMounted(refresh)
function begin(row?: Row) {
  editId.value = row?.id ?? ''
  edit.value = row ? { ...row } : {}
}
async function save(body: Record<string, unknown>) {
  await write(props.path + (editId.value ? '/' + editId.value : ''), props.prepare ? props.prepare(body) : body, editId.value ? 'PATCH' : 'POST')
  await refresh()
  notice.value = '已儲存。'
}
async function deleteRow() {
  await write(props.path + '/' + remove.value, {}, 'DELETE')
  await refresh()
  notice.value = '已' + (props.removalText ?? '停用') + '。'
}
</script>

<template>
  <section class="panel stack">
    <div class="section-head"><h2>{{ title }}</h2><div class="actions"><button class="secondary small" :disabled="busy" @click="refresh"><RefreshCw :size="15" /> 重新整理</button><button v-if="allowed(path, 'POST')" class="primary small" @click="begin()"><Plus :size="16" /> 新增</button></div></div>
    <Feedback :busy="busy" :error="error" :notice="notice" />
    <slot name="filters" :rows="items" />
    <DataTable searchable v-if="!busy || items.length" :rows="visible" :columns="columns">
      <template v-if="$slots.name" #name="{ row }"><slot name="name" :row="row as Row" /></template>
      <template v-if="$slots.toolbar" #toolbar="{ rows }"><slot name="toolbar" :rows="rows as Row[]" /></template>
      <template #actions="{ row }">
        <button v-if="allowed(path + '/' + (row as Row).id, 'PATCH')" class="secondary small" @click="begin(row as Row)">編輯</button>
        <slot name="actions" :row="row as Row" :refresh="refresh" />
        <button v-if="removable && allowed(path + '/' + (row as Row).id, 'DELETE') && !['INACTIVE','ARCHIVED'].includes(String((row as Row).status)) && (row as Row).active !== false" class="danger small" @click="remove = (row as Row).id">{{ removalText ?? '停用' }}</button>
      </template>
    </DataTable>
    <Command v-if="edit" :title="(editId ? '編輯' : '新增') + title" :fields="editId ? editFields ?? fields : fields" :initial="edit" :submit="save" button="儲存" @close="edit = undefined" />
    <Command v-if="remove" :title="(removalText ?? '停用') + title" :description="'確認處理選取的紀錄？'" :button="removalText ?? '停用'" destructive :submit="deleteRow" @close="remove = ''" />
  </section>
</template>
