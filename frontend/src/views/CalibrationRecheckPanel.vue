<template>
  <section class="recheck-panel" data-testid="calibration-recheck-panel">
    <div class="recheck-block">
      <h3>选择待校仪器</h3>
      <label class="select-all">
        <input type="checkbox" data-testid="select-all-devices" :checked="allSelected" @change="toggleAll" />
        全选当前台账（{{ devices.length }} 台）
      </label>
      <div class="device-pick-list">
        <label v-for="row in devices" :key="String(row.id)" class="device-pick" :data-testid="`device-pick-${row.id}`">
          <input
            type="checkbox"
            :data-testid="`device-select-${row.id}`"
            :value="Number(row.id)"
            :model-value="modelValue"
            @change="toggleOne(Number(row.id), ($event.target as HTMLInputElement).checked)"
          />
          <span>{{ row['仪器编号'] }}</span>
          <span class="muted">{{ row['仪器型号'] }}</span>
          <span class="muted">校准日期：{{ row['校准日期'] }}</span>
        </label>
        <p v-if="!devices.length" class="empty-state">台账暂无仪器，先在上方登记仪器</p>
      </div>
    </div>

    <div v-if="verificationTodos.length" class="recheck-block" data-testid="verification-block">
      <h3>补校时点核实待办（仪器台账办理）</h3>
      <table class="data-table">
        <thead>
          <tr><th>回执</th><th>仪器</th><th>核实原因</th><th>状态</th><th>认定有效凭据</th><th>经办人</th><th>操作</th></tr>
        </thead>
        <tbody>
          <tr v-for="todo in verificationTodos" :key="todo.key" :data-testid="`verify-row-${todo.caseId}`">
            <td>{{ todo.caseNo }}</td>
            <td>{{ todo.deviceNo }}</td>
            <td>{{ todo.reason }}</td>
            <td :data-testid="`verify-status-${todo.caseId}`">{{ todo.status }}</td>
            <td>
              <select :data-testid="`verify-cert-${todo.caseId}`" v-model="verifyForms[todo.caseId].certId">
                <option value="" disabled>请选择有效凭据</option>
                <option v-for="cert in certsOf(todo.caseId)" :key="cert.certId" :value="cert.certId">
                  {{ cert.certId }}（{{ cert.calibratedAt }}）
                </option>
              </select>
            </td>
            <td>
              <input :data-testid="`verify-operator-${todo.caseId}`" v-model="verifyForms[todo.caseId].operator" placeholder="补校经办人" />
            </td>
            <td>
              <button
                class="btn"
                type="button"
                :data-testid="`verify-submit-${todo.caseId}`"
                :disabled="todo.status === '已核实'"
                @click="doVerify(todo.caseId)"
              >
                核实并回到同笔回执
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="recheck-block" data-testid="submission-block">
      <h3>补校复核提交记录</h3>
      <table class="data-table">
        <thead>
          <tr><th>仪器</th><th>原测试登记号</th><th>测量登记</th><th>凭据数</th><th>实际通过</th><th>时间冲突</th><th>OT复查待办</th></tr>
        </thead>
        <tbody>
          <tr v-for="item in submissions" :key="item.id" :data-testid="`submission-${item.id}`">
            <td>{{ item.deviceNo }}</td>
            <td>{{ item.originalRegNo }}</td>
            <td>{{ item.measurementRegNo }}</td>
            <td>{{ item.certificates.length }}</td>
            <td :data-testid="`submission-passed-${item.id}`" :class="item.passed ? 'pass-text' : 'fail-text'">
              {{ item.passed ? '通过（已生成待办）' : '未通过（不生成待办）' }}
            </td>
            <td :data-testid="`submission-conflict-${item.id}`" :class="item.conflict ? 'fail-text' : ''">
              {{ item.conflict ? '冲突待核实' : '无' }}
            </td>
            <td>{{ todoOf(item) ? '已在光时域测试工作台' : '无' }}</td>
          </tr>
          <tr v-if="!submissions.length"><td colspan="7" class="empty-state">暂无补校复核提交</td></tr>
        </tbody>
      </table>
    </div>

    <div v-if="showModal" class="modal-backdrop" data-testid="batch-recheck-modal">
      <form class="modal modal-wide" @submit.prevent="submitBatch">
        <h3>批量补校复核（{{ batchForms.length }} 台）</h3>
        <p class="page-desc">每台仪器逐台填写补校凭据与核查结论；只有全部凭据实际通过，才在光时域测试工作台生成复查待办。</p>
        <div v-for="form in batchForms" :key="String(form.deviceId)" class="batch-device-card" :data-testid="`recheck-device-${form.deviceId}`">
          <header>
            <strong>{{ form.deviceNo }}</strong>
            <span class="muted">{{ form.deviceModel }}</span>
          </header>
          <div class="batch-field-grid">
            <label>
              <span>原测试登记号 *</span>
              <input :data-testid="`orig-${form.deviceId}`" v-model="form.originalRegNo" placeholder="例如 OT-70" />
            </label>
            <label>
              <span>当次测量登记号 *</span>
              <input :data-testid="`measure-reg-${form.deviceId}`" v-model="form.measurementRegNo" />
            </label>
            <label>
              <span>当次测量读数 *</span>
              <input :data-testid="`measure-reading-${form.deviceId}`" v-model="form.measurementReading" />
            </label>
            <label>
              <span>复核人员 *</span>
              <input :data-testid="`reviewer-${form.deviceId}`" v-model="form.reviewer" />
            </label>
          </div>
          <div class="cert-list">
            <div v-for="(cert, index) in form.certificates" :key="index" class="cert-row" :data-testid="`cert-row-${form.deviceId}-${index}`">
              <input :data-testid="`cert-id-${form.deviceId}-${index}`" v-model="cert.certId" placeholder="补校凭据编号 *" />
              <input :data-testid="`cert-name-${form.deviceId}-${index}`" v-model="cert.materialName" placeholder="材料名称" />
              <input :data-testid="`cert-time-${form.deviceId}-${index}`" v-model="cert.calibratedAt" placeholder="补校时间 *" type="date" />
              <select :data-testid="`cert-conclusion-${form.deviceId}-${index}`" v-model="cert.conclusion">
                <option value="" disabled>核查结论 *</option>
                <option value="通过">通过</option>
                <option value="不通过">不通过</option>
              </select>
              <button class="btn ghost" type="button" @click="removeCert(form, index)">删除</button>
            </div>
            <button class="btn" type="button" :data-testid="`add-cert-${form.deviceId}`" @click="addCert(form)">添加补校凭据</button>
          </div>
        </div>
        <p v-if="message" class="message-line" :class="messageError ? 'error-text' : 'pass-text'" data-testid="recheck-message">
          {{ message }}
        </p>
        <div class="page-actions">
          <button class="btn" type="button" @click="showModal = false">取消</button>
          <button class="btn primary" type="submit" data-testid="submit-batch-recheck">提交批量复核</button>
        </div>
      </form>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'

import {
  listEntries,
  listRecheckCases,
  listRecheckSubmissions,
  listReviewTodos,
  listVerificationTodos,
  submitCalibrationRecheck,
  verifyCalibrationTime,
} from '@/api/local-service'
import type { EntryRow } from '@/data/types'
import type { CalibrationCertificate, RecheckSubmission, RecheckSubmissionInput, ReviewTodo, VerificationTodo } from '@/domain/recheck'

interface BatchForm {
  deviceId: number
  deviceNo: string
  deviceModel: string
  originalRegNo: string
  measurementRegNo: string
  measurementReading: string
  reviewer: string
  certificates: CalibrationCertificate[]
}

const devices = ref<EntryRow[]>([])
const props = defineProps<{ modelValue: number[] }>()
const emit = defineEmits<{ 'update:modelValue': [number[]] }>()
const submissions = ref<RecheckSubmission[]>([])
const todos = ref<ReviewTodo[]>([])
const verificationTodos = ref<VerificationTodo[]>([])
const cases = ref(listRecheckCases())
const showModal = ref(false)
const batchForms = ref<BatchForm[]>([])
const message = ref('')
const messageError = ref(false)
const verifyForms = reactive<Record<number, { certId: string; operator: string }>>({})

const selectedIds = computed(() => new Set(props.modelValue))
const allSelected = computed(() => devices.value.length > 0 && props.modelValue.length === devices.value.length)

function emitSelection(next: number[]) {
  emit('update:modelValue', next)
}

function toggleOne(deviceId: number, checked: boolean) {
  const current = new Set(props.modelValue)
  if (checked) current.add(deviceId)
  else current.delete(deviceId)
  emitSelection([...current])
}

function reload() {
  devices.value = listEntries('device').items
  submissions.value = listRecheckSubmissions()
  todos.value = listReviewTodos()
  verificationTodos.value = listVerificationTodos()
  cases.value = listRecheckCases()
  for (const todo of verificationTodos.value) {
    if (!verifyForms[todo.caseId]) verifyForms[todo.caseId] = { certId: '', operator: '' }
  }
  // 过滤掉已不存在的仪器选择，保持计数与台账一致。
  const validIds = new Set(devices.value.map((row) => Number(row.id)))
  if (props.modelValue.some((id) => !validIds.has(id))) {
    emitSelection(props.modelValue.filter((id) => validIds.has(id)))
  }
}

function toggleAll(event: Event) {
  emitSelection((event.target as HTMLInputElement).checked ? devices.value.map((row) => Number(row.id)) : [])
}

function addCert(form: BatchForm) {
  form.certificates.push({ certId: '', materialName: '补校证明', calibratedAt: '', conclusion: '' })
}

function removeCert(form: BatchForm, index: number) {
  form.certificates.splice(index, 1)
}

function openBatchModal() {
  message.value = ''
  batchForms.value = devices.value
    .filter((row) => selectedIds.value.has(Number(row.id)))
    .map((row) => ({
      deviceId: Number(row.id),
      deviceNo: String(row['仪器编号'] ?? ''),
      deviceModel: String(row['仪器型号'] ?? ''),
      originalRegNo: '',
      measurementRegNo: '',
      measurementReading: '',
      reviewer: '',
      certificates: [{ certId: '', materialName: '补校证明', calibratedAt: '', conclusion: '' }],
    }))
  showModal.value = true
}

function submitBatch() {
  const inputs: RecheckSubmissionInput[] = batchForms.value.map((form) => ({
    deviceId: form.deviceId,
    deviceNo: form.deviceNo,
    originalRegNo: form.originalRegNo,
    measurementRegNo: form.measurementRegNo,
    measurementReading: form.measurementReading,
    reviewer: form.reviewer,
    certificates: form.certificates.map((cert) => ({ ...cert })),
  }))
  const payload = submitCalibrationRecheck(inputs)
  message.value = payload.result.message
  messageError.value = !payload.result.ok
  if (payload.accepted.length) {
    showModal.value = false
    emitSelection([])
  }
  reload()
}

function certsOf(caseId: number) {
  return cases.value.find((item) => item.id === caseId)?.certificates ?? []
}

function todoOf(item: RecheckSubmission): ReviewTodo | undefined {
  return todos.value.find((todo) => todo.deviceNo === item.deviceNo && todo.originalRegNo === item.originalRegNo)
}

function doVerify(caseId: number) {
  const form = verifyForms[caseId]
  const result = verifyCalibrationTime({ caseId, operator: form.operator, effectiveCertId: form.certId })
  message.value = result.message
  messageError.value = !result.ok
  reload()
}

onMounted(reload)

// 暴露给工作台顶层粘性条调用。
defineExpose({
  openBatchModal,
})
</script>

<style scoped>
.recheck-panel {
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 14px;
  margin: 16px 0;
}
.recheck-block {
  margin-top: 16px;
}
.recheck-block h3 {
  margin: 0 0 8px;
  font-size: 15px;
}
.device-pick-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 6px;
  max-height: 260px;
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 8px;
}
.device-pick {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  padding: 4px 6px;
  border-radius: 6px;
}
.device-pick:hover {
  background: #f2f5f0;
}
.muted {
  color: var(--muted);
  font-size: 12px;
}
.select-all {
  display: flex;
  gap: 6px;
  align-items: center;
  font-size: 13px;
  margin-bottom: 8px;
}
.modal-wide {
  width: min(860px, 100%);
}
.batch-device-card {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 12px;
  margin-bottom: 12px;
  background: #fafbfc;
}
.batch-device-card header {
  display: flex;
  gap: 10px;
  align-items: baseline;
  margin-bottom: 8px;
}
.batch-field-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 8px;
}
.batch-field-grid label span {
  display: block;
  font-size: 12px;
  color: var(--muted);
  margin-bottom: 4px;
}
.batch-field-grid input {
  width: 100%;
  padding: 7px;
  border: 1px solid #9eafa4;
  border-radius: 6px;
}
.cert-list {
  margin-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.cert-row {
  display: grid;
  grid-template-columns: 1.1fr 1fr 1fr 1fr auto;
  gap: 6px;
}
.cert-row input,
.cert-row select {
  padding: 6px;
  border: 1px solid #9eafa4;
  border-radius: 6px;
  min-width: 0;
}
.message-line {
  font-size: 13px;
}
.pass-text {
  color: #176a4c;
}
.fail-text {
  color: #b42318;
}
</style>
