<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { get } from '../api/client'
import type { CardFreeze } from '../api/types'
import { useAction } from '../lib/state'
import DataTable from './DataTable.vue'
import Feedback from './Feedback.vue'
import Modal from './Modal.vue'
const props = defineProps<{ cardId: string }>()
defineEmits<{ close: [] }>()
const rows = ref<CardFreeze[]>([])
const { busy, error, run } = useAction()
onMounted(() => run(async () => { rows.value = await get<CardFreeze[]>('/admin/cards/' + props.cardId + '/freezes') }))
</script>
<template>
  <Modal title="課卡凍結歷程" @close="$emit('close')">
    <Feedback :busy="busy" :error="error" />
    <DataTable v-if="!busy && !error" :rows="rows.map(row => ({ ...row, old_expiry_at: row.old_expiry, new_expiry_at: row.new_expiry }))" :columns="{ status: '狀態', frozen_at: '凍結時間', planned_resume_at: '預計解凍', resumed_at: '實際解凍', old_expiry_at: '原到期', new_expiry_at: '新到期', reason: '凍結原因', resume_reason: '解凍原因' }" />
  </Modal>
</template>
