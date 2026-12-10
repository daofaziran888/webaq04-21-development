/**
 * 仪器补校复核 — 领域规则
 *
 * 链路：仪器台账(device) 批量补校复核 → 仅实际通过的补校生成
 * 光时域测试(ot) 复查待办 → 原复核人员领取复查回执 →
 * 读数核对 / 交回仪器台账核实补校时点 → 核实并核对齐备后才允许办结校准合格。
 *
 * 本文件只放纯计算与状态规则，不触碰持久化；读写由 api/local-service 统一编排。
 */

import type { ActionResult } from '@/data/types'

// ============================================================
// 类型
// ============================================================

/** 一份补校证明凭据（同一仪器可挂多份，时间可能互相冲突）。 */
export interface CalibrationCertificate {
  /** 凭据编号 */
  certId: string
  /** 材料名称，例如「补校证明」 */
  materialName: string
  /** 补校时间（有效时点，未核实前不得据此放行） */
  calibratedAt: string
  /** 核查结论文本，通过判定见 isPassedConclusion */
  conclusion: string
}

/** 仪器台账一次补校复核提交（一台仪器一条）。 */
export interface RecheckSubmission {
  id: number
  deviceId: number
  /** 仪器编号，例如 EQ-5 / EQ-7 */
  deviceNo: string
  /** 原测试登记号，例如 OT-70，光时域测试工作台凭它重新打开复核 */
  originalRegNo: string
  /** 当次测量所用凭据（测量登记号） */
  measurementRegNo: string
  /** 当次测量读数 */
  measurementReading: string
  /** 经办人，领取后即该回执的原复核人员 */
  reviewer: string
  certificates: CalibrationCertificate[]
  /** 全部补校凭据均实际通过才为 true，只有 true 才生成 OT 复查待办 */
  passed: boolean
  /** 多份凭据记载的补校时间不一致 */
  conflict: boolean
  createdAt: string
  /** 幂等键：重复提交只生效一次 */
  dedupeKey: string
}

/** 复查回执状态机。 */
export type RecheckCaseStatus = '待领取' | '待办理' | '读数核对已办' | '已交回' | '已办结'

export interface RecheckEvent {
  at: string
  action: string
  operator: string
  detail: string
}

/** 光时域测试工作台的复查回执（一台仪器一笔，可凭原登记号重开）。 */
export interface RecheckCase {
  id: number
  /** 回执编号 */
  caseNo: string
  submissionId: number
  deviceNo: string
  originalRegNo: string
  measurementRegNo: string
  measurementReading: string
  /** 原复核人员：只有本人能从原复查回执提交材料 */
  reviewer: string
  certificates: CalibrationCertificate[]
  status: RecheckCaseStatus
  /** 当次测量读数核对是否已办 */
  readingChecked: boolean
  /** 补校有效时点是否已由仪器台账核实 */
  timeVerified: boolean
  /** 核实后认定的有效凭据编号 */
  effectiveCertId: string | null
  /** 凭据时间冲突是否仍未解决 */
  conflict: boolean
  claimedAt: string | null
  events: RecheckEvent[]
}

/** 光时域测试工作台的复查待办。 */
export interface ReviewTodo {
  key: string
  deviceNo: string
  originalRegNo: string
  reviewer: string
  submissionId: number
  passedCertCount: number
  createdAt: string
}

/** 仪器台账侧的补校时点核实待办。 */
export interface VerificationTodo {
  key: string
  caseId: number
  caseNo: string
  deviceNo: string
  reason: string
  status: '待核实' | '已核实'
  createdAt: string
}

/** 批量提交时单台仪器的录入。 */
export interface RecheckSubmissionInput {
  deviceId: number
  deviceNo: string
  originalRegNo: string
  measurementRegNo: string
  measurementReading: string
  reviewer: string
  certificates: CalibrationCertificate[]
}

// ============================================================
// 纯规则
// ============================================================

/** 结论含「通过」（排除「不通过/未通过」）或明确「合格」才算实际通过。 */
export function isPassedConclusion(conclusion: string): boolean {
  const text = conclusion.trim()
  if (text === '合格') return true
  if (text.includes('不通过') || text.includes('未通过')) return false
  return text.includes('通过')
}

/** 一台仪器的补校只有全部凭据实际通过，才生成复查待办。 */
export function submissionPassed(certificates: CalibrationCertificate[]): boolean {
  return certificates.length > 0 && certificates.every((cert) => isPassedConclusion(cert.conclusion))
}

/** 两份及以上非空补校时间且互不相同，即时间冲突。 */
export function hasTimeConflict(certificates: CalibrationCertificate[]): boolean {
  const times = new Set<string>()
  for (const cert of certificates) {
    const at = cert.calibratedAt.trim()
    if (at) times.add(at)
  }
  return times.size > 1
}

/** 幂等键：同一仪器、同一原登记号、同一测量登记、同一组凭据只生效一次。 */
export function buildDedupeKey(input: {
  deviceNo: string
  originalRegNo: string
  measurementRegNo: string
  certificates: CalibrationCertificate[]
}): string {
  const certPart = input.certificates
    .map((cert) => `${cert.certId.trim()}@${cert.calibratedAt.trim()}`)
    .sort()
    .join('|')
  return [input.deviceNo.trim(), input.originalRegNo.trim(), input.measurementRegNo.trim(), certPart].join('∥')
}

export function todoKey(deviceNo: string, originalRegNo: string): string {
  return `${deviceNo.trim()}∥${originalRegNo.trim()}`
}

/** 批量录入校验：返回缺失/不合法项说明，空数组表示通过。 */
export function validateSubmissionInput(input: RecheckSubmissionInput): string[] {
  const missing: string[] = []
  if (!input.deviceNo.trim()) missing.push('仪器编号')
  if (!input.originalRegNo.trim()) missing.push('原测试登记号')
  if (!input.measurementRegNo.trim()) missing.push('当次测量登记号')
  if (!input.measurementReading.trim()) missing.push('当次测量读数')
  if (!input.reviewer.trim()) missing.push('复核人员')
  if (input.certificates.length === 0) {
    missing.push('补校凭据')
  } else {
    input.certificates.forEach((cert, index) => {
      if (!cert.certId.trim()) missing.push(`凭据${index + 1}编号`)
      if (!cert.calibratedAt.trim()) missing.push(`凭据${index + 1}补校时间`)
      if (!cert.conclusion.trim()) missing.push(`凭据${index + 1}核查结论`)
    })
  }
  return missing
}

/**
 * 办结校准合格的硬条件：
 * 1. 当次测量读数已核对；
 * 2. 补校有效时点已核实；
 * 3. 不存在未解决的凭据时间冲突。
 * 任一不满足都不得办结（EQ-7 不能套用 EQ-5 的结果，各回执各自判定）。
 */
export function canCloseCase(recheckCase: Pick<RecheckCase, 'readingChecked' | 'timeVerified' | 'conflict'>): boolean {
  return recheckCase.readingChecked && recheckCase.timeVerified && !recheckCase.conflict
}

/** 办结被拦截时给出明确原因。 */
export function closeBlockReason(recheckCase: Pick<RecheckCase, 'readingChecked' | 'timeVerified' | 'conflict'>): string {
  const reasons: string[] = []
  if (!recheckCase.readingChecked) reasons.push('当次测量读数尚未核对')
  if (!recheckCase.timeVerified) reasons.push('补校有效时点尚未核实')
  if (recheckCase.conflict) reasons.push('补校凭据时间冲突尚未认定有效时点')
  return reasons.length ? `有效时点未核实前不能办结校准合格：${reasons.join('；')}` : ''
}

/** 提交补校材料后回执落到哪个状态：办成读数核对，或交回仪器台账。 */
export function statusAfterMaterials(route: 'reading' | 'return'): RecheckCaseStatus {
  return route === 'reading' ? '读数核对已办' : '已交回'
}

/** 仪器台账核实有效时点后，同笔回执继续复查时的状态。 */
export function statusAfterVerification(readingChecked: boolean): RecheckCaseStatus {
  return readingChecked ? '读数核对已办' : '待办理'
}

/** 统一的失败回执构造，便于服务层少写样板。 */
export function fail(message: string): ActionResult {
  return { ok: false, message }
}

export function ok(message: string): ActionResult {
  return { ok: true, message }
}
