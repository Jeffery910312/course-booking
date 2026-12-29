<script setup lang="ts">
import { nextTick, onMounted, ref } from 'vue'
import { X } from 'lucide-vue-next'

defineProps<{ title: string; locked?: boolean }>()
const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement>()
onMounted(async () => { await nextTick(); dialog.value?.showModal() })
</script>

<template>
  <dialog ref="dialog" :aria-label="title" @cancel.prevent="!locked && emit('close')">
    <div class="modal-head">
      <h2>{{ title }}</h2>
      <button type="button" class="icon-button" aria-label="關閉" :disabled="locked" @click="emit('close')"><X :size="21" /></button>
    </div>
    <slot />
  </dialog>
</template>
