<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { get } from '../api/client'
import type { Announcement } from '../api/types'
import Badge from './Badge.vue'
import Modal from './Modal.vue'
import { dateTime, statusLabel } from '../lib/format'

const items = ref<Announcement[]>([])
const selected = ref<Announcement>()

onMounted(async () => {
  try {
    items.value = await get<Announcement[]>('/announcements')
  } catch {
    items.value = []
  }
})
</script>

<template>
  <section v-if="items.length" class="announcement-strip" aria-label="教室公告">
    <button
      v-for="item in items"
      :key="item.id"
      type="button"
      class="announcement-card"
      :class="'level-' + item.level"
      @click="selected = item"
    >
      <div class="section-head">
        <strong>{{ item.title }}</strong>
        <div class="actions">
          <span v-if="item.pinned" class="badge warning">置頂</span>
          <Badge :value="item.level" />
        </div>
      </div>
      <p>{{ item.body }}</p>
    </button>
  </section>

  <Modal v-if="selected" :title="selected.title" @close="selected = undefined">
    <div class="actions">
      <span v-if="selected.pinned" class="badge warning">置頂</span>
      <Badge :value="selected.level" />
      <span class="badge">{{ statusLabel(selected.audience) }}</span>
    </div>
    <p class="quiet">發布時間：{{ dateTime(selected.starts_at) }}<template v-if="selected.ends_at"> · 結束：{{ dateTime(selected.ends_at) }}</template></p>
    <p class="announcement-body">{{ selected.body }}</p>
    <div class="actions end">
      <button type="button" class="primary" @click="selected = undefined">知道了</button>
    </div>
  </Modal>
</template>
