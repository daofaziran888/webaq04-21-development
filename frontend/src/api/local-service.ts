import { MODULE_BY_KEY } from '@/data/modules'
import { allRows, listRows, resetRows, saveRows } from '@/data/local-store'
import type { ActionResult, EntryRow, ModuleMeta, OverviewResult, PageResult } from '@/data/types'
import { domainFor } from '@/domain'
import {
  buildDedupeKey,
  canCloseCase,
  closeBlockReason,
  fail,
  hasTimeConflict,
  ok,
  statusAfterMaterials,
  statusAfterVerification,
  submissionPassed,
  todoKey,
  validateSubmissionInput,
  type CalibrationCertificate,
  type RecheckCase,
  type RecheckSubmission,
  type RecheckSubmissionInput,
  type ReviewTodo,
  type VerificationTodo,
} from '@/domain/recheck'
import { recheckData, resetRecheckData, saveRecheckData } from '@/data/recheck-store'

// 会写进数据的「往回走」动作：命中就把这条记录标成异常态，看板上能一眼看出来。
const NEGATIVE_ACTIONS = ['撤回', '撤销', '作废', '拒绝', '驳回', '停用', '忽略', '下线', '回滚']

export function moduleMeta(key: string): ModuleMeta {
  const meta = MODULE_BY_KEY.get(key)
  if (!meta) {
    throw new Error(`没有登记名为 ${key} 的业务模块`)
  }
  return meta
}

export function filterRows(rows: EntryRow[], filters: Record<string, string>): EntryRow[] {
  const pairs = Object.entries(filters).filter(([, value]) => value.trim() !== '')
  if (pairs.length === 0) {
    return rows
  }
  return rows.filter((row) =>
    pairs.every(([field, value]) => String(row[field] ?? '').includes(value.trim())),
  )
}

export function listEntries(key: string, filters: Record<string, string> = {}): PageResult {
  const matched = filterRows(listRows(key), filters)
  return { items: matched, total: matched.length, page: 1, size: matched.length }
}

export function createEntry(key: string, values: Record<string, string>): ActionResult {
  const meta = moduleMeta(key)
  const missing = domainFor(key).validate(values)
  if (missing.length) {
    return { ok: false, message: `缺少必填字段：${missing.join('、')}` }
  }
  const rows = listRows(key)
  const id = Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
  const entry: EntryRow = {
    id,
    ...Object.fromEntries(meta.fields.map((field) => [field, values[field]?.trim() ?? ''])),
    status: meta.statuses[0],
    pending: true,
    abnormal: false,
  }
  saveRows(key, [...rows, entry])
  return { ok: true, message: `${meta.entity}已登记` }
}

export function runAction(key: string, id: number, action: string): ActionResult {
  const meta = moduleMeta(key)
  const target = domainFor(key).actionTarget(action)
  if (!target) {
    return { ok: false, message: `${meta.entity}没有登记「${action}」这个动作` }
  }
  const rows = listRows(key)
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) {
    return { ok: false, message: `没有找到编号为 ${id} 的${meta.entity}` }
  }
  const hold = meta.hold
  if (hold && action === hold.action) {
    const link = rows[index][hold.match_field]
    if (!link || listRows(hold.source).some(row => row[hold.match_field] === link && row.status === hold.source_status)) {
      return { ok: false, message: hold.message }
    }
  }
  const lastStatus = meta.statuses[meta.statuses.length - 1]
  const updated: EntryRow = {
    ...rows[index],
    status: target,
    pending: target !== lastStatus && target !== '已确认',
    abnormal: NEGATIVE_ACTIONS.some((verb) => action.startsWith(verb)),
  }
  const next = [...rows]
  next[index] = updated
  saveRows(key, next)
  return { ok: true, message: `${meta.entity}已${action}，当前状态「${target}」` }
}

export function resetModule(key: string): PageResult {
  resetRows(key)
  return listEntries(key)
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+@-]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

export function exportEntries(
  key: string,
  filters: Record<string, string> = {},
): { filename: string; content: string } {
  const meta = moduleMeta(key)
  const header = ['id', ...meta.fields, 'status']
  const lines = [header.map(csvCell).join(',')]
  for (const row of filterRows(listRows(key), filters)) {
    lines.push([row.id, ...meta.fields.map((field) => row[field] ?? ''), row.status].map(csvCell).join(','))
  }
  return { filename: `${meta.key}.csv`, content: `\uFEFF${lines.join('\n')}` }
}

export function downloadEntries(key: string, filters: Record<string, string> = {}): void {
  const { filename, content } = exportEntries(key, filters)
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

export function loadOverview(): OverviewResult {
  const rows = allRows()
  const modules = [...MODULE_BY_KEY.values()].map((meta) => {
    const entries = rows[meta.key] ?? []
    return {
      name: meta.name,
      created: entries.length,
      pending: entries.filter((row) => row.pending).length,
      abnormal: entries.filter((row) => row.abnormal).length,
    }
  })
  const cards = [
    { label: '业务模块', value: modules.length },
    { label: '登记总量', value: modules.reduce((sum, item) => sum + item.created, 0) },
    { label: '待处理', value: modules.reduce((sum, item) => sum + item.pending, 0) },
    { label: '异常量', value: modules.reduce((sum, item) => sum + item.abnormal, 0) },
  ]
  return { cards, modules }
}

// ============================================================
// 仪器补校复核 → 光时域测试复查工作台
//
// 数据流：仪器台账多选批量补校复核 → 仅实际通过的补校生成 OT 复查待办 →
// 原复核人员凭原测试登记号重开回执 → 读数核对 / 交回仪器台账核实补校时点 →
// 读数与有效时点齐备才能办结校准合格。所有数据落在独立的 recheck 存储里，
// 不改动 device/ot 既有读数与校准状态，重复提交按幂等键只生效一次。
// ============================================================

function nowStamp(): string {
  return new Date().toISOString()
}

function nextId(rows: { id: number }[]): number {
  return Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
}

function nextCaseNo(cases: RecheckCase[]): string {
  return `RC-${String(cases.length + 1).padStart(3, '0')}`
}

export interface BatchRecheckResult {
  result: ActionResult
  accepted: RecheckSubmission[]
  duplicates: RecheckSubmissionInput[]
  rejected: { input: RecheckSubmissionInput; reason: string }[]
}

/**
 * 仪器台账「批量补校复核」入口：一次提交多台仪器，逐台保存核查结论，
 * 不再要求逐台操作；重复提交（同仪器/同原登记号/同测量登记/同凭据组）只生效一次。
 * 只有全部补校凭据实际通过的提交，才在光时域测试工作台生成复查待办。
 */
export function submitCalibrationRecheck(inputs: RecheckSubmissionInput[]): BatchRecheckResult {
  if (inputs.length === 0) {
    return { result: fail('请先勾选需要补校复核的仪器'), accepted: [], duplicates: [], rejected: [] }
  }
  const rejected: BatchRecheckResult['rejected'] = []
  const duplicates: RecheckSubmissionInput[] = []
  const accepted: RecheckSubmission[] = []

  const store = recheckData()
  const existingKeys = new Set(store.submissions.map((item) => item.dedupeKey))
  const submissions = [...store.submissions]
  const cases = [...store.cases]
  const todos = [...store.todos]

  for (const input of inputs) {
    const missing = validateSubmissionInput(input)
    if (missing.length) {
      rejected.push({ input, reason: `缺少必填材料：${missing.join('、')}` })
      continue
    }
    const dedupeKey = buildDedupeKey(input)
    if (existingKeys.has(dedupeKey)) {
      duplicates.push(input)
      continue
    }
    const certificates: CalibrationCertificate[] = input.certificates.map((cert) => ({ ...cert }))
    const passed = submissionPassed(certificates)
    const conflict = hasTimeConflict(certificates)
    const submission: RecheckSubmission = {
      id: nextId(submissions),
      deviceId: input.deviceId,
      deviceNo: input.deviceNo.trim(),
      originalRegNo: input.originalRegNo.trim(),
      measurementRegNo: input.measurementRegNo.trim(),
      measurementReading: input.measurementReading.trim(),
      reviewer: input.reviewer.trim(),
      certificates,
      passed,
      conflict,
      createdAt: nowStamp(),
      dedupeKey,
    }
    submissions.push(submission)
    existingKeys.add(dedupeKey)
    accepted.push(submission)

    // 只有实际通过的补校才生成复查待办；未通过的补校停留在仪器台账侧。
    if (!passed) continue

    const recheckCase: RecheckCase = {
      id: nextId(cases),
      caseNo: nextCaseNo(cases),
      submissionId: submission.id,
      deviceNo: submission.deviceNo,
      originalRegNo: submission.originalRegNo,
      measurementRegNo: submission.measurementRegNo,
      measurementReading: submission.measurementReading,
      reviewer: submission.reviewer,
      certificates,
      status: '待领取',
      readingChecked: false,
      timeVerified: false,
      effectiveCertId: null,
      conflict,
      claimedAt: null,
      events: [
        {
          at: submission.createdAt,
          action: '补校复核提交',
          operator: submission.reviewer,
          detail: `仪器${submission.deviceNo}补校复核通过，凭原测试登记号${submission.originalRegNo}生成复查待办`,
        },
      ],
    }
    cases.push(recheckCase)
    const key = todoKey(recheckCase.deviceNo, recheckCase.originalRegNo)
    if (!todos.some((todo) => todo.key === key)) {
      todos.push({
        key,
        deviceNo: recheckCase.deviceNo,
        originalRegNo: recheckCase.originalRegNo,
        reviewer: recheckCase.reviewer,
        submissionId: submission.id,
        passedCertCount: certificates.length,
        createdAt: submission.createdAt,
      })
    }
  }

  saveRecheckData({ ...recheckData(), submissions, cases, todos })

  const parts: string[] = []
  if (accepted.length) parts.push(`受理${accepted.length}台，其中${accepted.filter((item) => item.passed).length}台实际通过并生成复查待办`)
  if (duplicates.length) parts.push(`${duplicates.length}台为重复提交，仅首次生效`)
  if (rejected.length) parts.push(`${rejected.length}台材料不齐被退回`)
  const message = parts.length ? parts.join('；') : '本次提交没有生效的补校复核'
  return {
    result: accepted.length ? ok(message) : fail(message),
    accepted,
    duplicates,
    rejected,
  }
}

/** 光时域测试工作台：读取复查待办（仅实际通过的补校会出现在这里）。 */
export function listReviewTodos(): ReviewTodo[] {
  return recheckData().todos
}

/** 光时域测试工作台：读取全部复查回执，兼容历史测试读数与校准状态。 */
export function listRecheckCases(): RecheckCase[] {
  return recheckData().cases
}

/** 仪器台账侧：读取补校时点核实待办。 */
export function listVerificationTodos(): VerificationTodo[] {
  return recheckData().verificationTodos
}

/** 已办结的 EQ-5 等回执可直接查复查凭据。 */
export function listRecheckSubmissions(): RecheckSubmission[] {
  return recheckData().submissions
}

function findCase(caseId: number): RecheckCase | undefined {
  return recheckData().cases.find((item) => item.id === caseId)
}

function persistCases(cases: RecheckCase[], extra: Partial<ReturnType<typeof recheckData>> = {}): void {
  saveRecheckData({ ...recheckData(), cases, ...extra })
}

/** 复查待办领取：待领取 → 待办理，记录领取人与领取时间。 */
export function claimReviewTodo(caseId: number, operator: string): ActionResult {
  const store = recheckData()
  const target = store.cases.find((item) => item.id === caseId)
  if (!target) return fail(`没有找到编号为 ${caseId} 的复查回执`)
  if (target.status !== '待领取') {
    return fail(`回执${target.caseNo}当前为「${target.status}」，不能重复领取`)
  }
  const cases = store.cases.map((item) =>
    item.id === caseId
      ? {
          ...item,
          status: '待办理' as const,
          claimedAt: nowStamp(),
          reviewer: item.reviewer || operator.trim(),
          events: [
            ...item.events,
            { at: nowStamp(), action: '领取复查待办', operator: operator.trim(), detail: `领取仪器${item.deviceNo}的OT复查（原登记号${item.originalRegNo}）` },
          ],
        }
      : item,
  )
  persistCases(cases)
  return ok(`已领取回执${target.caseNo}，可凭原测试登记号${target.originalRegNo}办理复查`)
}

/**
 * 凭已有的原测试登记号重新打开复核：已交回/读数核对已办/已办结的回执都能重开查看，
 * 光时域测试工作台据此恢复历史复查上下文。
 */
export function reopenRecheckByOriginalRegNo(originalRegNo: string): { result: ActionResult; cases: RecheckCase[] } {
  const matched = recheckData().cases.filter((item) => item.originalRegNo === originalRegNo.trim())
  if (!matched.length) {
    return { result: fail(`光时域测试工作台没有原登记号为 ${originalRegNo} 的复查回执`), cases: [] }
  }
  return { result: ok(`已凭原登记号${originalRegNo.trim()}重新打开${matched.length}笔复核`), cases: matched }
}

export interface MaterialSubmissionInput {
  caseId: number
  operator: string
  /** 本次实际补交的两份（或多份）补校证明，编号需与已挂材料对应可查 */
  certificateIds: string[]
  /** 当次测量登记 */
  measurementRegNo: string
  /** 当次测量读数 */
  measurementReading: string
  /** reading：先办成当次测量读数核对；return：交回仪器台账核实补校时点 */
  route: 'reading' | 'return'
}

/**
 * 原复核人员从原复查回执实际提交补校材料与当次测量登记。
 * - 必须是领取该回执的原复核人员本人；
 * - 两份时间不同的补校证明与当次测量登记都要可查，缺一份都不收；
 * - 读数核对路径：标记 readingChecked，未核实有效时点时另开仪器台账核实待办；
 * - 交回路径：生成仪器台账核实待办，由补校经办人在同笔回执继续复查。
 */
export function submitReviewMaterials(input: MaterialSubmissionInput): ActionResult {
  const target = findCase(input.caseId)
  if (!target) return fail(`没有找到编号为 ${input.caseId} 的复查回执`)
  const operator = input.operator.trim()
  if (!operator) return fail('请填写实际提交材料的复核人员')
  if (target.reviewer && operator !== target.reviewer) {
    return fail(`回执${target.caseNo}由原复核人员${target.reviewer}领取，仅本人能从原复查回执提交材料`)
  }
  if (!['待办理', '读数核对已办', '已交回'].includes(target.status)) {
    return fail(`回执${target.caseNo}当前为「${target.status}」，不能提交复查材料`)
  }
  const ids = input.certificateIds.map((id) => id.trim()).filter(Boolean)
  if (!ids.length) return fail('请至少提交一份补校证明材料')
  const known = new Set(target.certificates.map((cert) => cert.certId))
  const unknown = ids.filter((id) => !known.has(id))
  if (unknown.length) return fail(`补校证明${unknown.join('、')}在回执${target.caseNo}中查不到，无法提交`)
  if (!input.measurementRegNo.trim() || !input.measurementReading.trim()) {
    return fail('请同时提交当次测量登记与实际测量读数')
  }
  if (input.measurementRegNo.trim() !== target.measurementRegNo) {
    return fail(`当次测量登记应为${target.measurementRegNo}，与回执记载不一致`)
  }

  const store = recheckData()
  const submittedNames = target.certificates.filter((cert) => ids.includes(cert.certId)).map((cert) => cert.materialName || cert.certId)
  const routeLabel = input.route === 'reading' ? '当次测量读数核对' : '交回仪器台账核实补校时点'
  const nextStatus = statusAfterMaterials(input.route)

  const verificationTodos = [...store.verificationTodos]
  const events = [
    ...target.events,
    {
      at: nowStamp(),
      action: input.route === 'reading' ? '提交复查材料（读数核对）' : '提交复查材料（交回台账）',
      operator,
      detail: `实际提交补校证明${submittedNames.join('、')}与当次测量登记${input.measurementRegNo.trim()}，办理${routeLabel}`,
    },
  ]

  let readingChecked = target.readingChecked
  let timeVerified = target.timeVerified
  let effectiveCertId = target.effectiveCertId
  let conflict = target.conflict

  if (input.route === 'reading') {
    readingChecked = true
    // 有效时点未核实（含时间冲突未认定）时，仪器台账另开补校时点核实待办。
    if (!timeVerified) {
      const key = `verify∥${target.id}`
      if (!verificationTodos.some((todo) => todo.key === key)) {
        verificationTodos.push({
          key,
          caseId: target.id,
          caseNo: target.caseNo,
          deviceNo: target.deviceNo,
          reason: conflict
            ? `仪器${target.deviceNo}两份补校证明时间不同，需认定哪份对应当次测试`
            : `仪器${target.deviceNo}补校有效时点待核实`,
          status: '待核实',
          createdAt: nowStamp(),
        })
      }
    }
  } else {
    const key = `verify∥${target.id}`
    if (!verificationTodos.some((todo) => todo.key === key)) {
      verificationTodos.push({
        key,
        caseId: target.id,
        caseNo: target.caseNo,
        deviceNo: target.deviceNo,
        reason: conflict
          ? `仪器${target.deviceNo}复查已交回，两份补校证明时间冲突，需补校经办人认定有效时点`
          : `仪器${target.deviceNo}复查已交回，需补校经办人核实补校时点`,
        status: '待核实',
        createdAt: nowStamp(),
      })
    }
  }

  const cases = store.cases.map((item) =>
    item.id === target.id
      ? { ...item, status: nextStatus, readingChecked, timeVerified, effectiveCertId, conflict, events }
      : item,
  )
  persistCases(cases, { verificationTodos })

  const tail =
    input.route === 'reading'
      ? timeVerified
        ? '读数核对与有效时点均已齐备，可办理办结'
        : '读数核对已办成，补校时点核实待办已另开至仪器台账'
      : '原复查已交回仪器台账，由补校经办人核实后在同笔回执继续复查'
  return ok(`回执${target.caseNo}已实际办成${routeLabel}；${tail}`)
}

export interface VerificationInput {
  caseId: number
  operator: string
  /** 认定对应当次测试的有效凭据编号 */
  effectiveCertId: string
}

/**
 * 仪器台账（补校经办人）核实补校有效时点：
 * 认定哪份材料对应当次测试后，关闭核实待办并回到同笔回执继续复查。
 */
export function verifyCalibrationTime(input: VerificationInput): ActionResult {
  const target = findCase(input.caseId)
  if (!target) return fail(`没有找到编号为 ${input.caseId} 的复查回执`)
  const operator = input.operator.trim()
  if (!operator) return fail('请填写核实补校时点的经办人')
  const effectiveCertId = input.effectiveCertId.trim()
  if (!effectiveCertId) return fail('请指定对应当次测试的有效补校凭据编号')
  if (!target.certificates.some((cert) => cert.certId === effectiveCertId)) {
    return fail(`凭据${effectiveCertId}在回执${target.caseNo}的补校材料中查不到`)
  }

  const store = recheckData()
  const verificationTodos = store.verificationTodos.map((todo) =>
    todo.caseId === target.id ? { ...todo, status: '已核实' as const } : todo,
  )
  const nextStatus = statusAfterVerification(target.readingChecked)
  const cases = store.cases.map((item) =>
    item.id === target.id
      ? {
          ...item,
          timeVerified: true,
          effectiveCertId,
          conflict: false,
          status: nextStatus,
          events: [
            ...item.events,
            {
              at: nowStamp(),
              action: '核实补校有效时点',
              operator,
              detail: `认定凭据${effectiveCertId}的补校时间对应当次测试，同笔回执继续复查`,
            },
          ],
        }
      : item,
  )
  persistCases(cases, { verificationTodos })
  const tip = target.readingChecked ? '读数核对此前已办成，现可办结校准合格' : '有效时点已核实，待回光时域测试工作台办理读数核对'
  return ok(`回执${target.caseNo}补校有效时点已核实；${tip}`)
}

/**
 * 办结校准合格：读数核对、有效时点核实、无未解决时间冲突三项齐备才放行。
 * EQ-7 不得套用 EQ-5 的结果——每笔回执独立判定。
 */
export function closeRecheckCase(caseId: number, operator: string): ActionResult {
  const target = findCase(caseId)
  if (!target) return fail(`没有找到编号为 ${caseId} 的复查回执`)
  if (target.status === '已办结') return fail(`回执${target.caseNo}已办结，无需重复操作`)
  const reason = closeBlockReason(target)
  if (reason) return fail(reason)
  const cases = recheckData().cases.map((item) =>
    item.id === target.id
      ? {
          ...item,
          status: '已办结' as const,
          events: [
            ...item.events,
            { at: nowStamp(), action: '办结校准合格', operator: operator.trim(), detail: '读数核对与补校有效时点齐备，校准合格办结' },
          ],
        }
      : item,
  )
  persistCases(cases)
  return ok(`回执${target.caseNo}已办结校准合格，复查凭据可随时查询`)
}

/** 测试与重置入口：清空补校复核数据（不影响 18 个业务模块的既有读数）。 */
export function resetRecheck(): ActionResult {
  resetRecheckData()
  return ok('补校复核数据已清空')
}

export { canCloseCase }

