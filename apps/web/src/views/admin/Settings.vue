<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { get, write } from '../../api/client'
import BrandMark from '../../components/BrandMark.vue'
import Badge from '../../components/Badge.vue'
import Feedback from '../../components/Feedback.vue'
import { clearStudioPreview, presets, previewStudioSettings, savedStudio, saveStudioSettings, studioDefaults, validHex, type StudioSettings } from '../../lib/branding'
import { dateTime } from '../../lib/format'
import { allowed, useAction } from '../../lib/state'

const draft = reactive<StudioSettings>({ ...savedStudio.value })
const baseline = ref({ ...savedStudio.value })
const fields = Object.keys(studioDefaults) as (keyof StudioSettings)[]
const copy = (value: StudioSettings) => Object.fromEntries(fields.map(key => [key,value[key]])) as unknown as StudioSettings
const ready = ref(false)
const edit = computed(() => allowed('/admin/settings','PATCH'))
const canPublish = computed(() => allowed('/admin/waiver-templates','POST'))
const dirty = computed(() => fields.some(key => draft[key] !== baseline.value[key]))
const info = [
  ['studio_name','教室名稱',60], ['studio_subtitle','教室副標',120], ['contact_phone','聯絡電話',60],
  ['contact_address','教室地址',200], ['business_hours','營業時間',200], ['announcement_banner','公開頁歡迎公告',240],
] as const
const logos = [['BRAND','原版標誌'],['LOTUS','花朵'],['SPARK','星光'],['STUDIO','教室'],['MONOGRAM','文字縮寫']] as const
const colors = [['custom_primary_hex','自訂主色'],['custom_accent_hex','自訂輔色']] as const
const loading = useAction(), saving = useAction(), publishing = useAction(), versions = useAction()
type Template = { id:string; version:number; title:string; content:string; active:boolean; created_at:string; signed_count:number }
const templates = ref<Template[]>([])
const next = reactive({ title:'',content:'' })
function restore() { Object.assign(draft, baseline.value); clearStudioPreview() }
function accept(value: StudioSettings) {
  baseline.value = copy(value)
  restore()
  saveStudioSettings(baseline.value)
}
watch(draft, () => {
  if (ready.value && edit.value && dirty.value) previewStudioSettings(copy(draft))
  else clearStudioPreview()
})
onUnmounted(clearStudioPreview)
async function loadVersions() { templates.value = await get<Template[]>('/admin/waiver-templates') }
function load() {
  void loading.run(async () => { accept(await get<StudioSettings>('/admin/settings')); ready.value = true })
  if (allowed('/admin/waiver-templates')) void versions.run(loadVersions)
}
onMounted(load)
function save() {
  return saving.run(async () => {
    const payload = copy(draft)
    if (payload.theme_preset === 'CUSTOM' && !validHex(payload.custom_primary_hex)) throw new Error('請輸入有效自訂主色（#RRGGBB）。')
    if ([payload.custom_primary_hex,payload.custom_accent_hex].some(value => value !== null && !validHex(value))) throw new Error('自訂色請使用 #RRGGBB。')
    payload.booking_cancel_hours_default = Number(payload.booking_cancel_hours_default)
    accept(await write<StudioSettings>('/admin/settings',payload,'PATCH'))
  }, '已儲存並套用至全站。')
}
function publish() {
  return publishing.run(async () => {
    const created = await write<Template>('/admin/waiver-templates',next)
    templates.value = [created, ...templates.value.map(item => ({ ...item, active:false }))]
    next.title = ''
    next.content = ''
  }, '已發佈新版切結書。')
}
</script>
<template>
  <section class="panel stack">
    <div class="section-head"><h2>品牌外觀與教室資訊</h2><BrandMark /></div>
    <Feedback :busy="loading.busy.value || saving.busy.value" :error="loading.error.value || saving.error.value" :notice="saving.notice.value" />
    <button v-if="!ready && loading.error.value" class="secondary" @click="load">重新載入</button>
    <form v-if="ready" class="stack" @submit.prevent="save">
      <fieldset class="stack settings-fields" :disabled="!edit || saving.busy.value">
        <div class="form-grid">
          <label v-for="[key,label,max] in info" :key="key">{{ label }}<input v-model="draft[key]" :maxlength="max" :required="key === 'studio_name'" /></label>
          <label>標誌樣式<select v-model="draft.logo_style"><option v-for="[id,label] in logos" :key="id" :value="id">{{ label }}</option></select></label>
          <label v-if="draft.logo_style === 'MONOGRAM'">縮寫文字<input v-model="draft.logo_text" maxlength="8" /></label>
          <label>免費取消預設（小時）<input v-model.number="draft.booking_cancel_hours_default" type="number" required min="0" max="720" step="1" /></label>
          <label>預設色彩模式<select v-model="draft.default_color_mode"><option value="AUTO">跟隨系統</option><option value="LIGHT">淺色</option><option value="DARK">深色</option></select></label>
          <label>圓角風格<select v-model="draft.border_radius_style"><option value="ROUNDED">溫潤圓角</option><option value="BALANCED">平衡現代</option><option value="SHARP">俐落商務</option></select></label>
        </div>
        <h3>主題色票</h3>
        <div class="palette-grid">
          <label v-for="[id,name,primary,bg,accent] in presets" :key="id" class="palette-card" :class="{ selected: draft.theme_preset === id }">
            <input v-model="draft.theme_preset" type="radio" name="palette" :value="id" />{{ name }}
            <span class="swatches" aria-hidden="true"><i v-for="color in [primary,bg,accent]" :key="color" :style="{ backgroundColor:color }" /></span>
          </label>
          <label class="palette-card" :class="{ selected: draft.theme_preset === 'CUSTOM' }"><input v-model="draft.theme_preset" type="radio" name="palette" value="CUSTOM" /> 自訂色</label>
        </div>
        <div v-if="draft.theme_preset === 'CUSTOM'" class="form-grid">
          <div v-for="[key,label] in colors" :key="key" class="stack">
            <label>{{ label }}（Hex）<input :value="draft[key] ?? ''" placeholder="#RRGGBB" maxlength="7" :required="key === 'custom_primary_hex'" pattern="#[a-fA-F0-9]{6}" @input="draft[key] = ($event.target as HTMLInputElement).value || null" /></label>
            <input type="color" :aria-label="label + '選色器'" :value="validHex(draft[key]) ? draft[key] : '#24483d'" @input="draft[key] = ($event.target as HTMLInputElement).value" />
          </div>
        </div>
      </fieldset>
      <div v-if="edit" class="actions"><button type="submit" class="primary" :disabled="!dirty || saving.busy.value">儲存並套用至全站</button><button type="button" class="secondary" :disabled="!dirty || saving.busy.value" @click="restore">還原已儲存設定</button></div>
      <p v-if="dirty" class="message warning">即時預覽中（尚未儲存）</p>
    </form>
  </section>
  <section v-if="allowed('/admin/waiver-templates')" class="panel stack">
    <h2>電子健康切結書版本管理</h2>
    <Feedback :busy="versions.busy.value" :error="versions.error.value" />
    <details v-for="item in templates" :key="item.id" class="panel">
      <summary>v{{ item.version }} · {{ item.title }} · <Badge :value="item.active ? 'ACTIVE' : 'INACTIVE'" /> · {{ item.signed_count }} 人簽署 · {{ dateTime(item.created_at) }}</summary>
      <p class="waiver-copy">{{ item.content }}</p>
    </details>
    <form v-if="canPublish" class="stack" @submit.prevent="publish">
      <h3>發佈新版</h3>
      <p class="quiet">舊版簽署紀錄會保留。既有學員下次登入會看到補簽提醒。</p>
      <label>切結書標題<input v-model.trim="next.title" required maxlength="120" /></label>
      <label>切結書全文<textarea v-model.trim="next.content" required minlength="10" maxlength="20000" rows="7" /></label>
      <Feedback :busy="publishing.busy.value" :error="publishing.error.value" :notice="publishing.notice.value" />
      <div><button class="primary" :disabled="publishing.busy.value">發佈新版切結書</button></div>
    </form>
  </section>
</template>
<style scoped>
.settings-fields { border:0; padding:0; margin:0; min-width:0; }
.palette-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(9rem,1fr)); gap:.55rem; }
.palette-card { display:flex; align-items:center; flex-wrap:wrap; gap:.45rem; padding:.6rem; border:1px solid var(--line); border-radius:var(--radius); }
.palette-card.selected { border-color:var(--focus); background:var(--sage); }
.swatches { display:inline-flex; gap:.25rem; }
.swatches i { width:.9rem; height:.9rem; border-radius:50%; border:1px solid var(--line); }
.waiver-copy { white-space:pre-wrap; overflow-wrap:anywhere; margin-top:1rem; }
</style>
