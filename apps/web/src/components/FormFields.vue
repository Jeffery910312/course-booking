<script setup lang="ts">
import { useId } from 'vue'
import type { Field, FormState } from '../lib/forms'
defineProps<{ fields: Field[]; values: FormState; disabled?: boolean }>()
const id = useId()
const emit = defineEmits<{ edit: [key: string] }>()
</script>

<template>
  <div v-if="fields.length" class="form-grid">
    <template v-for="field in fields" :key="field.key">
      <label v-if="!field.visible || field.visible(values)" :class="{ 'check-label': field.type === 'check', 'full-width': field.type === 'textarea' }">
        <template v-if="field.type === 'check'"><input v-model="values[field.key]" type="checkbox" :disabled="disabled" />{{ field.label }}</template>
        <template v-else>
          {{ field.label }}<small v-if="field.optional" class="optional">選填</small>
          <select v-if="field.type === 'select'" v-model="values[field.key]" :aria-label="field.label" :aria-describedby="field.hint ? id + '-' + field.key : undefined" :required="!field.optional" :disabled="disabled" @change="emit('edit', field.key)"><option value="">請選擇</option><option v-for="item in field.options" :key="item.value" :value="item.value">{{ item.label }}</option></select>
          <textarea v-else-if="field.type === 'textarea'" :value="String(values[field.key] ?? '')" :aria-label="field.label" :aria-describedby="field.hint ? id + '-' + field.key : undefined" rows="3" :maxlength="field.maxlength" :required="!field.optional" :disabled="disabled" @input="values[field.key] = ($event.target as HTMLTextAreaElement).value"></textarea>
          <input v-else v-model="values[field.key]" :type="field.type === 'integer' ? 'number' : field.type === 'datetime' ? 'datetime-local' : (field.type === 'decimal' ? 'text' : field.type ?? 'text')"
            :inputmode="field.type === 'decimal' ? 'decimal' : undefined" :pattern="field.type === 'decimal' ? '-?[0-9]+(\\.[0-9]{1,2})?' : undefined"
            :aria-label="field.label" :aria-describedby="field.hint ? id + '-' + field.key : undefined" :min="field.min" :max="field.max" :maxlength="field.maxlength" :step="field.type === 'integer' ? 1 : field.type === 'datetime' ? 'any' : undefined" :required="!field.optional" :disabled="disabled" @input="emit('edit', field.key)" />
        </template>
        <small v-if="field.hint" :id="id + '-' + field.key" class="quiet">{{ field.hint }}</small>
      </label>
    </template>
  </div>
</template>
