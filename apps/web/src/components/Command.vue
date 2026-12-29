<script setup lang="ts">
import { nextTick, reactive } from 'vue'
import Feedback from './Feedback.vue'
import FormFields from './FormFields.vue'
import Modal from './Modal.vue'
import { formBody, initialValues, type Field, type FormState } from '../lib/forms'
import { useAction } from '../lib/state'

const props = defineProps<{
  title: string
  description?: string
  fields?: Field[]
  initial?: Record<string, unknown>
  button?: string
  destructive?: boolean
  editField?: (key: string, values: FormState) => void
  submit: (body: Record<string, unknown>) => Promise<void>
}>()
const emit = defineEmits<{ close: [] }>()
const values = reactive(initialValues(props.fields ?? [], props.initial))
const { busy, error, run } = useAction()
async function edit(key: string) {
  if (!props.editField) return
  await nextTick()
  props.editField(key, values)
}
async function save() {
  await run(async () => {
    await props.submit(formBody(props.fields ?? [], values))
    emit('close')
  })
}
</script>

<template>
  <Modal :title="title" :locked="busy" @close="emit('close')">
    <form class="stack" @submit.prevent="save">
      <p v-if="description">{{ description }}</p>
      <FormFields :fields="fields ?? []" :values="values" :disabled="busy" @edit="edit" />
      <Feedback :busy="busy" :error="error" />
      <div class="actions end"><button type="button" class="secondary" :disabled="busy" @click="emit('close')">返回</button><button type="submit" :class="destructive ? 'danger' : 'primary'" :disabled="busy">{{ button ?? '確認送出' }}</button></div>
    </form>
  </Modal>
</template>
