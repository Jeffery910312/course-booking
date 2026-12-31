<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { Search } from 'lucide-vue-next'
import { adminNavigation } from '../lib/navigation'
import { allowed, user } from '../lib/state'
import Modal from './Modal.vue'

const router = useRouter()
const keywords: Record<string,string> = { overview:'dashboard', analytics:'analytics metrics reporting 營運 數據', schedule:'calendar schedule', programs:'cohorts class', people:'students members teachers 名冊', cards:'cards credits', orders:'orders bank payments', payroll:'salary payroll', accounting:'accounting audit', erp:'reports', engagement:'announcements line', migration:'migration import', settings:'brand theme settings 主題 設定', account:'account profile' }
const shortcuts = [
  { name:'現場掃碼報到',path:'/admin/schedule?action=checkin',permission:'/admin/checkin/scan',write:true, terms:'qr checkin scan 報到' },
  { name:'代客預約',path:'/admin/schedule?tab=list',permission:'/admin/bookings',write:true,terms:'book reservation' },
  { name:'現場代建單',path:'/admin/orders?action=counter',permission:'/admin/orders',write:true,terms:'order checkout' },
  { name:'網銀對帳',path:'/admin/orders?tab=matches',permission:'/admin/bank/matches',write:false,terms:'bank reconcile' },
]
const list = computed(() => [
  ...shortcuts.filter(item => allowed(item.permission,item.write ? 'POST' : 'GET')),
  ...adminNavigation(user.value?.roles ?? []).map(item => ({ ...item, name:item.key === 'checkin' ? '報到看板（NS010 掃碼站）' : item.name, terms:item.key === 'checkin' ? 'kiosk checkin usb' : keywords[item.key] ?? '' })),
])
const open = ref(false)
const query = ref('')
const selected = ref(0)
const input = ref<HTMLInputElement>()
const trigger = ref<HTMLButtonElement>()
const matches = computed(() => {
  const words = query.value.trim().toLowerCase().split(/\s+/)
  return list.value.filter(item => words.every(word => (item.name+' '+item.terms).toLowerCase().includes(word)))
})
const activeId = computed(() => matches.value[selected.value] ? 'jump-option-' + selected.value : undefined)
watch(query, () => { selected.value = 0 })
async function show() { query.value = ''; selected.value = 0; open.value = true; await nextTick(); input.value?.focus() }
async function close() { open.value = false; await nextTick(); trigger.value?.focus() }
function activate(index = selected.value) {
  const item = matches.value[index]
  if (item) { void close(); void router.push(item.path) }
}
function move(delta:number) {
  if (!matches.value.length) return
  selected.value = (selected.value + delta + matches.value.length) % matches.value.length
  document.getElementById('jump-option-' + selected.value)?.scrollIntoView({ block:'nearest' })
}
function keydown(event:KeyboardEvent) {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== 'k' || event.repeat) return
  if (event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"])')) return
  if (document.querySelector('dialog[open], #app[inert]')) return
  event.preventDefault()
  void show()
}
onMounted(() => window.addEventListener('keydown',keydown))
onUnmounted(() => window.removeEventListener('keydown',keydown))
</script>
<template>
  <button ref="trigger" type="button" class="secondary small quick-trigger" aria-label="快速跳轉 Ctrl+K" @click="show"><Search :size="18" /><span>快速跳轉 <kbd>Ctrl+K</kbd></span></button>
  <Modal v-if="open" title="快速跳轉" @close="close">
    <label>搜尋指令<input ref="input" autofocus v-model="query" role="combobox" aria-expanded="true" aria-controls="jump-options" :aria-activedescendant="activeId" @keydown.down.prevent="move(1)" @keydown.up.prevent="move(-1)" @keydown.enter.prevent="activate()" /></label>
    <div id="jump-options" class="jump-options" role="listbox" aria-label="可前往的頁面">
      <div v-for="(item,index) in matches" :id="'jump-option-' + index" :key="item.path" role="option" :aria-selected="selected === index" @click="activate(index)">{{ item.name }}</div>
    </div>
    <p v-if="!matches.length" class="quiet">找不到符合的指令。</p>
  </Modal>
</template>
<style scoped>
.jump-options { max-height: min(45vh,25rem); overflow:auto; }
.jump-options [role=option] { cursor:pointer; border-radius:var(--radius); padding:.65rem; }
.jump-options [aria-selected=true] { color:var(--accent-ink); background:var(--nav-selected); }
@media (max-width:600px) { .quick-trigger span { display:none; } }
</style>
