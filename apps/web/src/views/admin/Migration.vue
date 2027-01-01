<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ArrowRight } from 'lucide-vue-next'
import { get, previewCsv, write } from '../../api/client'
import type {
  ParallelCheckDetail,
  ParallelCheckSummary,
  ParallelExportKind,
  ParallelExportResult,
  ParallelItemClassification,
  ParallelStatus,
} from '../../api/types'
import Badge from '../../components/Badge.vue'
import Command from '../../components/Command.vue'
import CsvInput from '../../components/CsvInput.vue'
import DataTable from '../../components/DataTable.vue'
import Empty from '../../components/Empty.vue'
import Feedback from '../../components/Feedback.vue'
import Modal from '../../components/Modal.vue'
import { useCommand } from '../../lib/commands'
import { blankCsv, prepareCsv, type CsvDraft, type CsvField } from '../../lib/csv'
import { downloadCsv } from '../../lib/export'
import { dateTime, money, points, statusLabel } from '../../lib/format'
import { textField } from '../../lib/forms'
import { useAction } from '../../lib/state'

type MainTab = 'parallel' | 'wizard'
type Kind = 'students' | 'cards' | 'bookings'
interface Report { totals: Record<string, string | number>; issues: { kind: Kind; line: number; error: string }[] }
interface Batch { id: string; source: string; status: string; report?: Report | null; created_at: string }

const mainTab = ref<MainTab>('parallel')
const demo = import.meta.env.VITE_DEMO_MODE === 'true'

// === 分頁 A：新舊系統並行對帳（互作備份） ===
const parallelFields: CsvField[] = [
  { key: 'remaining_value', name: '剩餘價值（依金額單位）', optional: true },
  { key: 'remaining_value_minor', name: '剩餘價值（分）', optional: true },
  { key: 'reserved_value', name: '保留價值（依金額單位）', optional: true },
  { key: 'reserved_value_minor', name: '保留價值（分）', optional: true },
  { key: 'email', name: '電子郵件', optional: true },
  { key: 'legacy_id', name: '舊系統編號', optional: true },
  { key: 'name', name: '學員姓名', optional: true },
  { key: 'remaining_points', name: '剩餘點數' },
  { key: 'reserved_points', name: '預約保留點數', optional: true },
]
const exportLimit = ref('5000')
const parallelStatus = ref<ParallelStatus>()
const parallelChecks = ref<ParallelCheckSummary[]>([])
const parallelDraft = ref<CsvDraft>(blankCsv())
const valueScale = ref<'TWD' | 'MINOR'>('TWD')
const pointsScale = ref<'DECIMAL' | 'UNITS'>('DECIMAL')
const includeReserved = ref(false)
const parallelSource = ref('OMCEAN')
const parallelNote = ref('')
const compareResult = ref<ParallelCheckDetail>()
const diffFilter = ref<'ALL' | ParallelItemClassification>('ALL')
const detailModal = ref<ParallelCheckDetail>()
const parallelAction = useAction()
const detailAction = useAction()

const filteredCompareItems = computed(() => {
  const items = compareResult.value?.report.items ?? []
  return diffFilter.value === 'ALL' ? items : items.filter(item => item.classification === diffFilter.value)
})

function loadParallel() {
  return parallelAction.run(async () => {
    const [status, checks] = await Promise.all([
      get<ParallelStatus>('/admin/parallel/status'),
      get<ParallelCheckSummary[]>('/admin/parallel/checks'),
    ])
    parallelStatus.value = status
    parallelChecks.value = checks
  })
}

async function fillParallelSample(variant: 'parallel_drift' | 'parallel_clean') {
  parallelDraft.value = { ...blankCsv(), csv: await previewCsv(variant) }
  pointsScale.value = 'DECIMAL'
  includeReserved.value = false
  parallelNote.value = variant === 'parallel_drift' ? '示範日結對帳（含 1 筆差異）' : '示範日結對帳（全一致）'
}

function exportBackup(exportKind: ParallelExportKind) {
  return parallelAction.run(async () => {
    const res = await get<ParallelExportResult>('/admin/parallel/export?kind=' + encodeURIComponent(exportKind) + (exportKind === 'students_cards_detail' ? '&limit=' + exportLimit.value : ''))
    downloadCsv(res.filename, res.headers, res.rows)
    parallelAction.notice.value = '已匯出備份檔案：' + res.filename + '（共 ' + res.rows.length + ' 筆）。' + (res.truncated ? ' 已達逐卡匯出上限，檔案僅含前段資料。' : '')
  })
}

function runParallelCompare() {
  return parallelAction.run(async () => {
    const prepared = prepareCsv(parallelDraft.value, parallelFields)
    const result = await write<ParallelCheckDetail>('/admin/parallel/compare', {
      csv: prepared.csv,
      mapping: prepared.mapping ?? {},
      points_scale: pointsScale.value,
      value_scale: valueScale.value,
      include_reserved: includeReserved.value,
      source: parallelSource.value.trim() || 'OMCEAN',
      note: parallelNote.value.trim(),
    })
    compareResult.value = result
    diffFilter.value = 'ALL'
    const [status, checks] = await Promise.all([
      get<ParallelStatus>('/admin/parallel/status'),
      get<ParallelCheckSummary[]>('/admin/parallel/checks'),
    ])
    parallelStatus.value = status
    parallelChecks.value = checks
    parallelAction.notice.value = result.status === 'CLEAN'
      ? '對帳完成：兩系統點數完全一致（零差異）！'
      : '對帳完成：偵測到差異，請檢視下方差異明細表。'
  })
}

function openCheckDetail(id: string) {
  return detailAction.run(async () => {
    detailModal.value = await get<ParallelCheckDetail>('/admin/parallel/checks/' + encodeURIComponent(id))
  })
}

onMounted(loadParallel)

// === 分頁 B：首次轉移精靈（Omcean 匯入） ===
const fields: Record<Kind, CsvField[]> = {
  students: [{ key: 'legacy_id', name: '來源學生鍵' }, { key: 'email', name: '電子郵件' }, { key: 'name', name: '姓名' }, { key: 'phone', name: '電話', optional: true }],
  cards: [
    { key: 'legacy_id', name: '來源課卡鍵' }, { key: 'student_id', name: '來源學生鍵' },
    { key: 'original_points', name: '原始點數（百分之一點）' }, { key: 'remaining_points', name: '可用點數（百分之一點）' },
    { key: 'paid_amount_minor', name: '原始金額（分）' }, { key: 'remaining_value_minor', name: '可用價值（分）' },
    { key: 'purchased_at', name: '購買時間' }, { key: 'activated_at', name: '啟用時間' }, { key: 'expires_at', name: '到期時間' },
    { key: 'category', name: '分類', optional: true },
  ],
  bookings: [
    { key: 'legacy_id', name: '來源預約鍵' }, { key: 'student_id', name: '來源學生鍵' }, { key: 'session_id', name: '新系統場次 UUID' },
    { key: 'card_id', name: '來源課卡鍵' }, { key: 'points', name: '待核銷點數（百分之一點）' }, { key: 'amount_minor', name: '待核銷價值（分）' }, { key: 'already_deducted', name: '已扣點（true）' },
  ],
}
const titles: Record<Kind, string> = { students: '學生', cards: '課卡', bookings: '未來預約' }
const draft = ref<Record<Kind, CsvDraft>>({ students: blankCsv(), cards: blankCsv(), bookings: blankCsv() })
const kind = ref<Kind>('students')
async function fillSample() {
  const selected = kind.value
  draft.value[selected] = { ...blankCsv(), csv: await previewCsv(selected) }
}
const id = ref('')
const batch = ref<Batch>()
const report = ref<Report>()
const uploaded = ref<Kind[]>([])
const { command, post } = useCommand()
const { busy, error, notice, run } = useAction()
const editable = computed(() => !!batch.value && !['COMMITTED', 'ROLLED_BACK'].includes(batch.value.status))
const totals: Record<string, string> = {
  students: '學生', cards: '課卡', bookings: '預約', skipped: '略過',
  available_points: '可用點數', reserved_points: '待核銷點數', available_value_minor: '可用價值',
  reserved_value_minor: '待核銷價值', due_30_points: '30 天內到期點數',
}
function displayTotal(key: string, value: string | number) {
  if (key.endsWith('_minor')) return money(String(value))
  if (key.endsWith('_points')) return points(String(value))
  return String(value)
}
function endpoint() { return '/admin/migrations/' + encodeURIComponent(batch.value?.id ?? id.value.trim()) }
async function reload() {
  const data = await get<Batch>(endpoint())
  batch.value = data
  id.value = data.id
  report.value = data.report ?? undefined
}
function openBatch() {
  return run(async () => { batch.value = undefined; report.value = undefined; uploaded.value = []; await reload() })
}
function create() {
  post<Batch>('/admin/migrations', {
    title: '建立轉移批次', fields: [textField('source', '來源商家', true)], initial: { source: 'OMCEAN' },
    description: '同一家 Omcean 商店重跑時請沿用相同來源名稱。', button: '建立批次',
  }, result => { batch.value = result; report.value = undefined; id.value = result.id; uploaded.value = [] })
}
function upload() {
  const type = kind.value
  return run(async () => {
    const data = prepareCsv(draft.value[type], fields[type])
    const result = await write<{ status: string }>(endpoint() + '/files', { kind: type, ...data })
    if (batch.value) batch.value = { ...batch.value, status: result.status }
    report.value = undefined
    if (!uploaded.value.includes(type)) uploaded.value.push(type)
  }, titles[type] + ' CSV 已上傳。請重新執行 Dry-Run。')
}
function step(operation: 'dry-run' | 'commit' | 'rollback') {
  const config = {
    'dry-run': { title: 'Dry-Run 預檢', description: '逐列模擬資料轉移，並列出筆數及錯誤。', button: '執行預檢' },
    commit: { title: 'Commit 正式匯入', description: '請核對預檢總數、可用及待核銷價值。提交後將建立正式資料與期初分錄。', button: '確認正式匯入' },
    rollback: { title: 'Rollback 回滾批次', description: '僅未發生後續業務異動且帳號未被認領的批次可回滾。系統會以反向流水保留完整紀錄。', button: '確認回滾', destructive: true },
  }[operation]
  post<Report | { id: string; status: string }>(endpoint() + '/' + operation, config, async result => {
    if ('status' in result) {
      if (batch.value) batch.value = { ...batch.value, status: result.status }
    } else {
      report.value = result
      if (batch.value && operation === 'commit') batch.value = { ...batch.value, status: 'COMMITTED' }
      if (batch.value && operation === 'dry-run' && result.issues.length === 0) batch.value = { ...batch.value, status: 'VALIDATED' }
    }
    await run(async () => {
      const fresh = await get<Batch>(endpoint())
      batch.value = fresh
      if ('totals' in result) report.value = result
      else report.value = fresh.report ?? undefined
    })
  })
}
</script>
<template>
  <div class="tabs">
    <button type="button" :class="{ active: mainTab === 'parallel' }" @click="mainTab = 'parallel'; loadParallel()">新舊系統並行對帳（互作備份）</button>
    <button type="button" :class="{ active: mainTab === 'wizard' }" @click="mainTab = 'wizard'">首次轉移精靈（Omcean 匯入）</button>
  </div>

  <!-- 分頁 A：新舊系統並行對帳 -->
  <template v-if="mainTab === 'parallel'">
    <Feedback :busy="parallelAction.busy.value" :error="parallelAction.error.value" :notice="parallelAction.notice.value" />

    <section v-if="parallelStatus" class="panel stack">
      <div class="section-head">
        <div>
          <h2>並行總覽與切轉就緒看板</h2>
          <p class="quiet">基準日期：{{ parallelStatus.taipei_today }}（台北時間）</p>
        </div>
        <div class="actions">
          <span class="badge" :class="parallelStatus.cutover_ready ? 'good' : 'warning'">
            {{ statusLabel(parallelStatus.cutover_grade || 'NOT_READY') }}
          </span>
          <button type="button" class="secondary small" :disabled="parallelAction.busy.value" @click="loadParallel">重新整理</button>
        </div>
      </div>

      <div class="message" :class="parallelStatus.cutover_ready ? 'success' : 'warning'">
        <template v-if="parallelStatus.cutover_ready">
          <strong>已達切轉門檻（連續 {{ parallelStatus.consecutive_cutover_days }} 日通過完整核驗且六大健檢通過）</strong>，可安心安排停止舊系統並正式切轉。
        </template>
        <template v-else>
          <strong>完整核驗 {{ parallelStatus.consecutive_cutover_days ?? 0 }} / 3 天</strong> · 連續點數零差異天數 <strong>{{ parallelStatus.consecutive_clean_days }} / 3 天</strong>；最新六大帳務健檢：
          <strong>{{ parallelStatus.latest_reconciliation ? (parallelStatus.latest_reconciliation.result === 'PASS' ? '通過（PASS）' : '異常（FAIL）') : '尚未執行' }}</strong>。
          <ul v-if="parallelStatus.cutover_blockers?.length" style="margin: 6px 0 0; padding-left: 18px;">
            <li v-for="blocker in parallelStatus.cutover_blockers" :key="blocker">{{ statusLabel(blocker) }}</li>
          </ul>
        </template>
      </div>

      <div class="metrics">
        <div><small class="quiet">啟用學員數</small><strong>{{ parallelStatus.live_summary.active_students_count }} 人</strong></div>
        <div><small class="quiet">有效課卡數</small><strong>{{ parallelStatus.live_summary.active_cards_count }} 張</strong></div>
        <div><small class="quiet">凍結課卡</small><strong>{{ parallelStatus.live_summary.frozen_cards_count ?? 0 }} 張</strong></div>
        <div><small class="quiet">凍結點數（已含於總額）</small><strong>{{ points(parallelStatus.live_summary.frozen_points ?? '0') }}</strong></div>
        <div><small class="quiet">凍結預收價值（已含於總額）</small><strong>{{ money(parallelStatus.live_summary.frozen_value_minor ?? '0') }}</strong></div>
        <div><small class="quiet">課卡餘額（含凍結）</small><strong>{{ points(parallelStatus.live_summary.total_available_points) }}</strong></div>
        <div><small class="quiet">預約保留點數</small><strong>{{ points(parallelStatus.live_summary.total_reserved_points) }}</strong></div>
        <div><small class="quiet">系統預收總金額</small><strong>{{ money(parallelStatus.live_summary.total_deferred_minor) }}</strong></div>
        <div><small class="quiet">未來預約數</small><strong>{{ parallelStatus.live_summary.upcoming_bookings_count }} 筆</strong></div>
      </div>
    </section>

    <section class="panel stack">
      <div class="section-head">
        <div>
          <h2>每日雙邊互備匯出</h2>
          <p class="quiet">從本系統一鍵匯出 UTF-8 BOM 防公式注入 CSV，作為每日離線備份並與 Omcean 交叉留底。</p>
        </div>
      </div>
      <div class="actions">
        <button type="button" class="secondary" :disabled="parallelAction.busy.value" @click="exportBackup('students_balances')">匯出學員點數餘額 CSV</button>
        <label>逐卡匯出上限<select v-model="exportLimit" :disabled="parallelAction.busy.value"><option value="5000">5,000 筆</option><option value="10000">10,000 筆</option></select></label>
        <button type="button" class="secondary" :disabled="parallelAction.busy.value" @click="exportBackup('students_cards_detail')">逐卡效期與價值明細 CSV</button>
        <button type="button" class="secondary" :disabled="parallelAction.busy.value" @click="exportBackup('upcoming_bookings')">匯出未來預約清單 CSV</button>
        <button type="button" class="secondary" :disabled="parallelAction.busy.value" @click="exportBackup('recent_orders')">匯出近期訂單核帳 CSV</button>
      </div>
    </section>

    <section class="panel stack">
      <div class="section-head">
        <h2>上傳 Omcean 每日點數 CSV 執行比對</h2>
        <div v-if="demo" class="actions">
          <button type="button" class="secondary small" :disabled="parallelAction.busy.value" @click="fillParallelSample('parallel_drift')">載入示範 CSV（含 1 筆差異）</button>
          <button type="button" class="secondary small" :disabled="parallelAction.busy.value" @click="fillParallelSample('parallel_clean')">載入示範 CSV（全一致零差異）</button>
        </div>
      </div>
      <form class="stack" @submit.prevent="runParallelCompare">
        <CsvInput v-model="parallelDraft" :fields="parallelFields" :disabled="parallelAction.busy.value" />
        <div class="form-grid">
          <label>點數格式
            <select v-model="pointsScale" :disabled="parallelAction.busy.value">
              <option value="DECIMAL">小數點數（DECIMAL，如 8.5）</option>
              <option value="UNITS">百分之一點整數（UNITS，如 850）</option>
            </select>
          </label>
          <label>金額單位<select v-model="valueScale" :disabled="parallelAction.busy.value"><option value="TWD">新台幣元</option><option value="MINOR">分</option></select></label>
          <label>來源識別碼<input v-model="parallelSource" type="text" maxlength="64" :disabled="parallelAction.busy.value" /></label>
          <label>對帳備註<span class="optional">選填</span><input v-model="parallelNote" type="text" maxlength="500" placeholder="例如：2026-12-29 晚間日結對帳" :disabled="parallelAction.busy.value" /></label>
        </div>
        <label class="check-label"><input v-model="includeReserved" type="checkbox" :disabled="parallelAction.busy.value" /> 比對包含「預約保留點數（reserved_points）」</label>
        <div class="actions">
          <button type="submit" class="primary" :disabled="parallelAction.busy.value">執行雙系統比對並留存紀錄</button>
        </div>
      </form>

      <template v-if="compareResult">
        <div class="section-head">
          <h3>本次比對結果</h3>
          <Badge :value="compareResult.status" />
        </div>
        <div class="metrics">
          <div><small class="quiet">舊系統總點數</small><strong>{{ points(compareResult.legacy_total_points) }}</strong></div>
          <div><small class="quiet">新系統總點數</small><strong>{{ points(compareResult.new_total_points) }}</strong></div>
          <div><small class="quiet">點數差額（新 − 舊）</small><strong>{{ points(compareResult.points_diff) }}</strong></div>
          <div><small class="quiet">完全一致</small><strong>{{ compareResult.matched_count }} 人</strong></div>
          <div><small class="quiet">點數差異</small><strong>{{ compareResult.drift_count - (compareResult.report.value_drift_count ?? 0) }} 人</strong></div>
          <div><small class="quiet">預收價值差異</small><strong>{{ compareResult.report.value_drift_count ?? 0 }} 人</strong></div>
          <div><small class="quiet">身分對應衝突</small><strong>{{ compareResult.report.identity_conflict_count ?? 0 }} 筆</strong></div>
          <div v-if="compareResult.report.value_checked"><small class="quiet">價值差額（新 − 舊）</small><strong>{{ money(compareResult.report.value_diff_minor ?? '0') }}</strong></div>
          <div><small class="quiet">僅舊／僅新</small><strong>{{ compareResult.only_legacy_count }} ／ {{ compareResult.only_new_count }}</strong></div>
        </div>
        <div class="actions">
          <button type="button" class="small" :class="diffFilter === 'ALL' ? 'primary' : 'secondary'" @click="diffFilter = 'ALL'">全部（{{ compareResult.report.items.length }}）</button>
          <button type="button" class="small" :class="diffFilter === 'POINT_DRIFT' ? 'primary' : 'secondary'" @click="diffFilter = 'POINT_DRIFT'">點數差異（{{ compareResult.drift_count - (compareResult.report.value_drift_count ?? 0) }}）</button>
          <button v-for="kind in (['VALUE_DRIFT', 'IDENTITY_CONFLICT'] as const)" :key="kind" type="button" class="small" :class="diffFilter === kind ? 'primary' : 'secondary'" @click="diffFilter = kind">{{ statusLabel(kind) }}</button>
          <button type="button" class="small" :class="diffFilter === 'ONLY_IN_LEGACY' ? 'primary' : 'secondary'" @click="diffFilter = 'ONLY_IN_LEGACY'">僅舊系統（{{ compareResult.only_legacy_count }}）</button>
          <button type="button" class="small" :class="diffFilter === 'ONLY_IN_NEW' ? 'primary' : 'secondary'" @click="diffFilter = 'ONLY_IN_NEW'">僅新系統（{{ compareResult.only_new_count }}）</button>
          <button type="button" class="small" :class="diffFilter === 'MATCHED' ? 'primary' : 'secondary'" @click="diffFilter = 'MATCHED'">完全一致（{{ compareResult.matched_count }}）</button>
        </div>
        <Empty v-if="!filteredCompareItems.length" text="此篩選分類沒有資料" />
        <div v-else class="table-scroll">
          <table>
            <thead>
              <tr>
                <th>分類</th>
                <th>學員</th>
                <th>Email ／ 舊鍵</th>
                <th class="num">舊系統點數</th>
                <th class="num">新系統點數</th>
                <th class="num">差額（新 − 舊）</th><th class="num">舊系統價值</th><th class="num">新系統價值</th><th class="num">價值差額</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(item, idx) in filteredCompareItems" :key="(item.student_id ?? item.email ?? idx) + '-' + idx">
                <td><Badge :value="item.classification" /></td>
                <td>{{ item.name ?? '—' }}<small v-if="item.csv_line" class="quiet"> · CSV 第 {{ item.csv_line }} 列</small>
                  <div v-if="item.classification === 'IDENTITY_CONFLICT'" class="quiet wrap">舊編號：{{ item.legacy_student_id ?? item.legacy_id_student_id ?? '—' }}<br />Email：{{ item.email_student_id ?? '—' }}</div>
                </td>
                <td>{{ item.email ?? '—' }}<br v-if="item.legacy_id" /><small v-if="item.legacy_id" class="quiet">{{ item.legacy_id }}</small></td>
                <td class="num">{{ points(item.legacy_points) }}</td>
                <td class="num">{{ points(item.new_points) }}</td>
                <td class="num">{{ item.classification === 'IDENTITY_CONFLICT' ? '—' : points(item.diff_points ?? '0') }}</td>
                <td class="num">{{ item.legacy_value_minor == null ? '—' : money(item.legacy_value_minor) }}</td>
                <td class="num">{{ item.new_value_minor == null ? '—' : money(item.new_value_minor) }}</td>
                <td class="num">{{ item.value_diff_minor == null ? '—' : money(item.value_diff_minor) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
    </section>

    <section class="panel stack">
      <div class="section-head">
        <h2>對帳歷史紀錄（不可篡改稽核留痕）</h2>
      </div>
      <Feedback :busy="detailAction.busy.value" :error="detailAction.error.value" />
      <Empty v-if="!parallelChecks.length && !parallelAction.busy.value" text="尚未有雙系統對帳紀錄" />
      <div v-else class="table-scroll">
        <table>
          <thead>
            <tr>
              <th>對帳日期</th>
              <th>建立時間</th>
              <th>狀態</th>
              <th class="num">一致</th>
              <th class="num">差異</th>
              <th class="num">僅舊／僅新</th>
              <th class="num">點數差額</th>
              <th>備註</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="chk in parallelChecks" :key="chk.id">
              <td>{{ chk.check_date }}</td>
              <td>{{ dateTime(chk.created_at) }}</td>
              <td><Badge :value="chk.status" /></td>
              <td class="num">{{ chk.matched_count }}</td>
              <td class="num">{{ chk.drift_count }}</td>
              <td class="num">{{ chk.only_legacy_count }} ／ {{ chk.only_new_count }}</td>
              <td class="num">{{ points(chk.points_diff) }}</td>
              <td>{{ chk.note || '—' }}</td>
              <td><button type="button" class="secondary small" :disabled="detailAction.busy.value" @click="openCheckDetail(chk.id)">查看明細</button></td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <Modal v-if="detailModal" :title="'對帳明細 — ' + detailModal.check_date" @close="detailModal = undefined">
      <div class="section-head">
        <span class="quiet">{{ dateTime(detailModal.created_at) }} · {{ detailModal.source }}</span>
        <Badge :value="detailModal.status" />
      </div>
      <p v-if="detailModal.note">{{ detailModal.note }}</p>
      <div class="metrics">
        <div><small class="quiet">舊系統總點數</small><strong>{{ points(detailModal.legacy_total_points) }}</strong></div>
        <div><small class="quiet">新系統總點數</small><strong>{{ points(detailModal.new_total_points) }}</strong></div>
        <div><small class="quiet">點數差額</small><strong>{{ points(detailModal.points_diff) }}</strong></div>
      </div>
      <Empty v-if="!detailModal.report.items.length" text="此筆紀錄無明細列" />
      <div v-else class="table-scroll">
        <table>
          <thead>
            <tr><th>分類</th><th>學員</th><th>Email</th><th class="num">舊點數</th><th class="num">新點數</th><th class="num">差額</th></tr>
          </thead>
          <tbody>
            <tr v-for="(item, idx) in detailModal.report.items" :key="(item.student_id ?? item.email ?? idx) + '-' + idx">
              <td><Badge :value="item.classification" /></td>
              <td>{{ item.name ?? '—' }}<small v-if="item.csv_line" class="quiet"> · CSV 第 {{ item.csv_line }} 列</small>
                  <div v-if="item.classification === 'IDENTITY_CONFLICT'" class="quiet wrap">舊編號：{{ item.legacy_student_id ?? item.legacy_id_student_id ?? '—' }}<br />Email：{{ item.email_student_id ?? '—' }}</div>
                </td>
              <td>{{ item.email ?? '—' }}</td>
              <td class="num">{{ points(item.legacy_points) }}</td>
              <td class="num">{{ points(item.new_points) }}</td>
              <td class="num">{{ item.classification === 'IDENTITY_CONFLICT' ? '—' : points(item.diff_points ?? '0') }}</td>
                <td class="num">{{ item.legacy_value_minor == null ? '—' : money(item.legacy_value_minor) }}</td>
                <td class="num">{{ item.new_value_minor == null ? '—' : money(item.new_value_minor) }}</td>
                <td class="num">{{ item.value_diff_minor == null ? '—' : money(item.value_diff_minor) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="actions end"><button type="button" class="primary" @click="detailModal = undefined">關閉</button></div>
    </Modal>
  </template>

  <!-- 分頁 B：首次轉移精靈（保留既有功能） -->
  <template v-else>
    <section class="panel stack">
      <div class="section-head"><h2>轉移批次</h2><button class="primary" :disabled="busy" @click="create">建立批次</button></div>
      <form class="actions form-actions" @submit.prevent="openBatch"><label class="grow">開啟既有批次<input v-model="id" placeholder="輸入批次 UUID" required /></label><button class="secondary" type="submit" :disabled="busy">載入批次</button></form>
      <Feedback :busy="busy" :error="error" :notice="notice" />
      <dl v-if="batch" class="details"><dt>批次</dt><dd><code class="wrap">{{ batch.id }}</code></dd><dt>來源</dt><dd>{{ batch.source }}</dd><dt>狀態</dt><dd><Badge :value="batch.status" /></dd></dl>
    </section>
    <section v-if="editable" class="panel stack">
      <div class="section-head"><h2>上傳轉移 CSV</h2><button v-if="demo" type="button" class="secondary small" :disabled="busy" @click="fillSample">填入示範 CSV</button></div>
      <p class="quiet">學生與課卡使用 Omcean 來源鍵，日期時間須含時區。未來預約必須已扣點、僅用同批一張課卡，並對應到新系統場次 UUID。同類重傳會替換整份檔案。</p>
      <div class="tabs"><button v-for="(title, key) in titles" :key="key" :class="{ active: kind === key }" :disabled="busy" @click="kind = key">{{ title }}{{ uploaded.includes(key) ? ' ✓' : '' }}</button></div>
      <form class="stack" @submit.prevent="upload"><CsvInput :key="kind" v-model="draft[kind]" :fields="fields[kind]" :disabled="busy" /><div><button class="secondary" :disabled="busy" type="submit">上傳 {{ titles[kind] }} CSV</button></div></form>
    </section>
    <section v-if="batch" class="panel stack">
      <div class="section-head"><h2>預檢、匯入與回滾</h2><Badge :value="batch.status" /></div>
      <div class="actions">
        <button v-if="editable" class="secondary" :disabled="busy" @click="step('dry-run')">Dry-Run 預檢</button>
        <button v-if="editable" class="primary" :disabled="busy || batch.status !== 'VALIDATED'" @click="step('commit')">Commit 正式匯入 <ArrowRight :size="16" /></button>
        <button v-if="batch.status === 'COMMITTED'" class="danger" :disabled="busy" @click="step('rollback')">Rollback 回滾</button>
      </div>
      <template v-if="report">
        <div class="dashboard-grid"><div v-for="(value, key) in report.totals" :key="key" class="check-card"><span>{{ totals[key] ?? key }}</span><strong>{{ displayTotal(key, value) }}</strong></div></div>
        <h3>逐列錯誤</h3><DataTable :rows="report.issues ?? []" :columns="{ kind: '檔案', line: '列', error: '錯誤' }" empty="沒有逐列錯誤" />
      </template>
    </section>
  </template>
  <Command v-if="command" v-bind="command" @close="command = undefined" />
</template>
