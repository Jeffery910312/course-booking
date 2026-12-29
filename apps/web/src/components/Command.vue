<script setup lang="ts">
import { reactive } from 'vue'
import Feedback from './Feedback.vue'
import FormFields from './FormFields.vue'
import Modal from './Modal.vue'
import { formBody, initialValues, type Field } from '../lib/forms'
import { useAction } from '../lib/state'

const props = defineProps<{
  title: string
  description?: string
  fields?: Field[]
  initial?: Record<string, unknown>
  button?: string
  destructive?: boolean
  submit: (body: Record<string, unknown>) => Promise<void>
}>()
const emit = defineEmits<{ close: [] }>()
const values = reactive(initialValues(props.fields ?? [], props.initial))
const { busy, error, run } = useAction()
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
      <FormFields :fields="fields ?? []" :values="values" :disabled="busy" />
      <Feedback :busy="busy" :error="error" />
      <div class="actions end"><button type="button" class="secondary" :disabled="busy" @click="emit('close')">返回</button><button type="submit" :class="destructive ? 'danger' : 'primary'" :disabled="busy">{{ button ?? '確認送出' }}</button></div>
    </form>
  </Modal>
</template>
