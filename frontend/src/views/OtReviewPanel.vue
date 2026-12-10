<template>
  <section class="review-panel" data-testid="ot-review-panel">
    <div class="review-head">
      <div>
        <h3>光时域测试复查工作台</h3>
        <p class="page-desc">仅显示补校实际通过后生成的复查待办；可凭已有的原测试登记号重新打开历史复核，兼容已有测试读数与校准状态。</p>
      </div>
      <form class="reopen-form" @submit.prevent="reopen">
        <input
          v-model="reopenRegNo"
          data-testid="reopen-reg-no"
          placeholder="输入原测试登记号，例如 OT-70"
        />
        <button class="btn primary" type="submit" data-testid="reopen-button">重新打开复核</button>
      </form>
    </div>

    <p v-if="reopenMessage" class="message-line" :class="reopenError ? 'error-text' : 'pass-text'" data-testid="reopen-message">
      {{ reopenMessage }}
    </p>

    <div class="review-block">
      <h4>复查待办（{{ todos.length }}）</h4>
      <table class="data-table">
        <thead>
          <tr><th>仪器编号</th><th>原测试登记号</th><th>通过凭据数</th><th>原复核人员</th><th>操作</th></tr>
        </thead>
        <tbody>
          <tr v-for="todo in todos" :key="todo.key" :data-testid="`todo-row-${todo.key}`">
            <td>{{ todo.deviceNo }}</td>
            <td>{{ todo.originalRegNo }}</td>
            <td>{{ todo.passedCertCount }}</td>
            <td>{{ todo.reviewer }}</td>
            <td>
              <button class="btn primary" type="button" :data-testid="`claim-${todo.submissionId}`" @click="claim(todo)">
                领取复查
              </button>
            </td>
          </tr>
          <tr v-if="!todos.length"><td colspan="5" class="empty-state">暂无复查待办，未实际通过的补校不会在此生成待办</td></tr>
        </tbody>
      </table>
    </div>

    <div class="review-block">
      <h4>复查回执（同笔回执持续办理，重复提交只生效一次）</h4>
      <article
        v-for="recheckCase in cases"
        :key="recheckCase.id"
        class="case-card"
        :data-testid="`case-${recheckCase.id}`"
        :data-status="recheckCase.status"
      >
        <header class="case-head">
          <div>
            <strong :data-testid="`case-no-${recheckCase.id}`">{{ recheckCase.caseNo }}</strong>
            <span class="case-device">仪器 {{ recheckCase.deviceNo }}</span>
            <span class="status-chip" :data-testid="`case-status-${recheckCase.id}`">{{ recheckCase.status }}</span>
            <span v-if="recheckCase.conflict" class="conflict-chip" :data-testid="`case-conflict-${recheckCase.id}`">凭据时间冲突</span>
          </div>
          <div class="case-actions">
            <button
              v-if="recheckCase.status === '待领取'"
              class="btn primary"
              type="button"
              :data-testid="`case-claim-${recheckCase.id}`"
              @click="claimCase(recheckCase.id)"
            >
              领取
            </button>
            <button
              v-if="canSubmitMaterials(recheckCase.status)"
              class="btn"
              type="button"
              :data-testid="`case-materials-${recheckCase.id}`"
              @click="openMaterials(recheckCase.id)"
            >
              提交补校材料与测量登记
            </button>
            <button
              class="btn"
              type="button"
              :data-testid="`case-close-${recheckCase.id}`"
              :disabled="recheckCase.status === '已办结'"
              @click="closeCase(recheckCase.id)"
            >
              办结校准合格
            </button>
          </div>
        </header>

        <dl class="case-meta">
          <div><dt>原测试登记号</dt><dd :data-testid="`case-orig-${recheckCase.id}`">{{ recheckCase.originalRegNo }}</dd></div>
          <div><dt>当次测量登记</dt><dd>{{ recheckCase.measurementRegNo }}</dd></div>
          <div><dt>当次测量读数</dt><dd :data-testid="`case-reading-${recheckCase.id}`">{{ recheckCase.measurementReading }}</dd></div>
          <div><dt>原复核人员</dt><dd>{{ recheckCase.reviewer }}</dd></div>
          <div><dt>读数核对</dt><dd :data-testid="`case-reading-checked-${recheckCase.id}`">{{ recheckCase.readingChecked ? '已办' : '未办' }}</dd></div>
          <div><dt>有效时点核实</dt><dd :data-testid="`case-time-verified-${recheckCase.id}`">{{ recheckCase.timeVerified ? `已核实（${recheckCase.effectiveCertId}）` : '未核实' }}</dd></div>
        </dl>

        <table class="data-table cert-table">
          <thead>
            <tr><th>补校凭据编号</th><th>材料</th><th>记载补校时间</th><th>核查结论</th><th>有效凭据</th></tr>
          </thead>
          <tbody>
            <tr v-for="cert in recheckCase.certificates" :key="cert.certId" :data-testid="`case-cert-${recheckCase.id}-${cert.certId}`">
              <td>{{ cert.certId }}</td>
              <td>{{ cert.materialName }}</td>
              <td :data-testid="`cert-time-${recheckCase.id}-${cert.certId}`">{{ cert.calibratedAt }}</td>
              <td>{{ cert.conclusion }}</td>
              <td>{{ recheckCase.effectiveCertId === cert.certId ? '★ 对应当次测试' : '—' }}</td>
            </tr>
          </tbody>
        </table>

        <ul class="event-line" :data-testid="`case-events-${recheckCase.id}`">
          <li v-for="(event, index) in recheckCase.events" :key="index">
            <span class="event-at">{{ event.at }}</span>
            <strong>{{ event.action }}</strong>
            <span>{{ event.operator }}</span>
            <span class="event-detail">{{ event.detail }}</span>
          </li>
        </ul>
      </article>
      <p v-if="!cases.length" class="empty-state">暂无复查回执</p>
    </div>

    <div v-if="materialCase" class="modal-backdrop" data-testid="materials-modal">
      <form class="modal" @submit.prevent="submitMaterials">
        <h3>回执 {{ materialCase.caseNo }} — 提交复查材料</h3>
        <p class="page-desc">
          由原复核人员 {{ materialCase.reviewer }} 从原复查回执提交；两份补校证明与当次测量登记均可查后才受理。
        </p>
        <label class="create-field">
          <span>实际提交人（须为原复核人员）*</span>
          <input v-model="materialForm.operator" data-testid="material-operator" />
        </label>
        <fieldset class="cert-checks">
          <legend>实际提交的补校证明 *</legend>
          <label v-for="cert in materialCase.certificates" :key="cert.certId" class="cert-check">
            <input type="checkbox" :value="cert.certId" v-model="materialForm.certificateIds" :data-testid="`material-cert-${cert.certId}`" />
            {{ cert.certId }}｜{{ cert.materialName }}｜{{ cert.calibratedAt }}｜{{ cert.conclusion }}
          </label>
        </fieldset>
        <label class="create-field">
          <span>当次测量登记号 *</span>
          <input v-model="materialForm.measurementRegNo" data-testid="material-measure-reg" />
        </label>
        <label class="create-field">
          <span>实际测量读数 *</span>
          <input v-model="materialForm.measurementReading" data-testid="material-measure-reading" />
        </label>
        <fieldset class="route-choice">
          <legend>本次实际办理 *</legend>
          <label class="cert-check">
            <input type="radio" value="reading" v-model="materialForm.route" data-testid="route-reading" />
            先办成当次测量读数核对（有效时点未核实则仪器台账另开补校时点核实待办）
          </label>
          <label class="cert-check">
            <input type="radio" value="return" v-model="materialForm.route" data-testid="route-return" />
            将原复查交回仪器台账，补校经办人核实后在同笔回执继续复查
          </label>
        </fieldset>
        <p v-if="materialMessage" class="message-line error-text" data-testid="material-message">{{ materialMessage }}</p>
        <div class="page-actions">
          <button class="btn" type="button" @click="materialCase = null">取消</button>
          <button class="btn primary" type="submit" data-testid="submit-materials">确认提交</button>
        </div>
      </form>
    </div>
  </section>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'

import {
  claimReviewTodo,
  closeRecheckCase,
  listRecheckCases,
  listReviewTodos,
  reopenRecheckByOriginalRegNo,
  submitReviewMaterials,
} from '@/api/local-service'
import type { RecheckCase, RecheckCaseStatus, ReviewTodo } from '@/domain/recheck'

const todos = ref<ReviewTodo[]>([])
const cases = ref<RecheckCase[]>([])
const reopenRegNo = ref('OT-70')
const reopenMessage = ref('')
const reopenError = ref(false)
const materialCase = ref<RecheckCase | null>(null)
const materialMessage = ref('')
const materialForm = ref({ operator: '', certificateIds: [] as string[], measurementRegNo: '', measurementReading: '', route: 'reading' as 'reading' | 'return' })

function reload() {
  todos.value = listReviewTodos()
  cases.value = listRecheckCases()
}

function canSubmitMaterials(status: RecheckCaseStatus): boolean {
  return ['待办理', '读数核对已办', '已交回'].includes(status)
}

function claim(todo: ReviewTodo) {
  const result = claimReviewTodo(caseIdOf(todo), todo.reviewer)
  reopenMessage.value = result.message
  reopenError.value = !result.ok
  reload()
}

function caseIdOf(todo: ReviewTodo): number {
  const target = listRecheckCases().find((item) => item.deviceNo === todo.deviceNo && item.originalRegNo === todo.originalRegNo)
  return target?.id ?? 0
}

function claimCase(caseId: number) {
  const target = cases.value.find((item) => item.id === caseId)
  const result = claimReviewTodo(caseId, target?.reviewer ?? '')
  reopenMessage.value = result.message
  reopenError.value = !result.ok
  reload()
}

function reopen() {
  const payload = reopenRecheckByOriginalRegNo(reopenRegNo.value)
  reopenMessage.value = payload.result.message
  reopenError.value = !payload.result.ok
  if (payload.result.ok) cases.value = payload.cases
}

function openMaterials(caseId: number) {
  const target = cases.value.find((item) => item.id === caseId)
  if (!target) return
  materialCase.value = target
  materialMessage.value = ''
  materialForm.value = {
    operator: target.reviewer,
    certificateIds: target.certificates.map((cert) => cert.certId),
    measurementRegNo: target.measurementRegNo,
    measurementReading: target.measurementReading,
    route: 'reading',
  }
}

function submitMaterials() {
  if (!materialCase.value) return
  const result = submitReviewMaterials({ caseId: materialCase.value.id, ...materialForm.value })
  materialMessage.value = result.message
  if (result.ok) {
    materialCase.value = null
    reload()
  }
}

function closeCase(caseId: number) {
  const target = cases.value.find((item) => item.id === caseId)
  const result = closeRecheckCase(caseId, target?.reviewer ?? '')
  reopenMessage.value = result.message
  reopenError.value = !result.ok
  reload()
}

onMounted(reload)
</script>

<style scoped>
.review-panel {
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 14px;
  margin: 16px 0;
}
.review-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  flex-wrap: wrap;
}
.review-head h3 {
  margin: 0 0 4px;
}
.reopen-form {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.reopen-form input {
  padding: 8px 10px;
  border: 1px solid #9eafa4;
  border-radius: 6px;
  min-width: 220px;
}
.review-block {
  margin-top: 16px;
}
.review-block h4 {
  margin: 0 0 8px;
  font-size: 14px;
}
.case-card {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 12px;
  margin-bottom: 12px;
  background: #fafbfc;
}
.case-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.case-device {
  margin: 0 8px;
  color: var(--muted);
}
.status-chip {
  background: #e6ede7;
  border-radius: 999px;
  padding: 2px 10px;
  font-size: 12px;
}
.conflict-chip {
  background: #fde8e6;
  color: #b42318;
  border-radius: 999px;
  padding: 2px 10px;
  font-size: 12px;
  margin-left: 6px;
}
.case-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.case-meta {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 8px;
  margin: 10px 0;
}
.case-meta dt {
  font-size: 12px;
  color: var(--muted);
}
.case-meta dd {
  margin: 2px 0 0;
  font-size: 13px;
}
.cert-table {
  margin: 8px 0;
}
.event-line {
  list-style: none;
  margin: 8px 0 0;
  padding: 8px 10px;
  background: #173c32;
  color: #d5e4db;
  border-radius: 6px;
  font-size: 12px;
}
.event-line li {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  padding: 2px 0;
}
.event-at {
  font-family: monospace;
  opacity: 0.75;
}
.event-detail {
  flex-basis: 100%;
  color: #b9cdc2;
}
.cert-checks,
.route-choice {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 10px;
  margin: 0 0 12px;
}
.cert-check {
  display: flex;
  gap: 6px;
  align-items: center;
  font-size: 13px;
  padding: 4px 0;
}
.message-line {
  font-size: 13px;
}
.pass-text {
  color: #176a4c;
}
.error-text {
  color: #b42318;
}
</style>
