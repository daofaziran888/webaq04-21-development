// @vitest-environment jsdom
/**
 * 仪器补校复核 → 光时域测试复查工作台 全链路测试
 *
 * 按业务叙述覆盖：
 * - 仪器台账多选批量补校复核，一次提交逐台保存核查结论
 * - 只有实际通过的补校才在光时域测试工作台生成复查待办
 * - 重复提交只生效一次（幂等）
 * - EQ-5 凭据完整可办结；EQ-7 凭据时间冲突不能套用 EQ-5 结果放行
 * - 凭原测试登记号 OT-70 重新打开复核
 * - 原复核人员领取后，从原复查回执实际提交两份材料与测量登记
 * - 两条办理路径：读数核对（另开台账核实待办）/ 交回仪器台账（同笔回执继续）
 * - 有效时点未核实前不能办结校准合格
 * - 复查工作台兼容已有的历史测试读数和校准状态（独立存储）
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
import { mount } from '@vue/test-utils'

import {
  buildDedupeKey,
  canCloseCase,
  closeBlockReason,
  hasTimeConflict,
  isPassedConclusion,
  submissionPassed,
  validateSubmissionInput,
  type CalibrationCertificate,
  type RecheckSubmissionInput,
} from '@/domain/recheck'
import {
  claimReviewTodo,
  closeRecheckCase,
  listRecheckCases,
  listRecheckSubmissions,
  listReviewTodos,
  listVerificationTodos,
  reopenRecheckByOriginalRegNo,
  resetRecheck,
  submitCalibrationRecheck,
  submitReviewMaterials,
  verifyCalibrationTime,
} from '@/api/local-service'
import { invalidateCache, resetRows, saveRows, storageKey } from '@/data/local-store'
import { invalidateRecheckCache, recheckStorageKey } from '@/data/recheck-store'
import WorkbenchView from '@/views/WorkbenchView.vue'
import OtReviewPanel from '@/views/OtReviewPanel.vue'
import type { EntryRow } from '@/data/types'

function cert(id: string, calibratedAt: string, conclusion: string, materialName = '补校证明'): CalibrationCertificate {
  return { certId: id, materialName, calibratedAt, conclusion }
}

function input(overrides: Partial<RecheckSubmissionInput> = {}): RecheckSubmissionInput {
  return {
    deviceId: 1,
    deviceNo: 'EQ-5',
    originalRegNo: 'OT-50',
    measurementRegNo: 'MR-50',
    measurementReading: '0.21 dB/km',
    reviewer: '王复核',
    certificates: [cert('CERT-5A', '2026-10-01', '通过')],
    ...overrides,
  }
}

function caseByDevice(deviceNo: string) {
  const target = listRecheckCases().find((item) => item.deviceNo === deviceNo)
  if (!target) throw new Error(`缺少 ${deviceNo} 的复查回执`)
  return target
}

beforeEach(() => {
  window.localStorage.clear()
  invalidateCache()
  invalidateRecheckCache()
  resetRecheck()
  resetRows('device')
  resetRows('ot')
})

describe('领域规则 — 补校复核判定', () => {
  it('结论为「合格」或含「通过」（排除不通过）才算实际通过', () => {
    expect(isPassedConclusion('通过')).toBe(true)
    expect(isPassedConclusion('合格')).toBe(true)
    expect(isPassedConclusion('复查通过')).toBe(true)
    expect(isPassedConclusion('不通过')).toBe(false)
    expect(isPassedConclusion('校准未通过')).toBe(false)
    expect(isPassedConclusion('')).toBe(false)
  })

  it('一台仪器的补校必须全部凭据通过才算通过', () => {
    expect(submissionPassed([cert('A', '2026-10-01', '通过')])).toBe(true)
    expect(submissionPassed([cert('A', '2026-10-01', '通过'), cert('B', '2026-10-02', '不通过')])).toBe(false)
    expect(submissionPassed([])).toBe(false)
  })

  it('两份补校证明记载时间不同即时间冲突', () => {
    expect(hasTimeConflict([cert('A', '2026-10-01', '通过'), cert('B', '2026-10-02', '通过')])).toBe(true)
    expect(hasTimeConflict([cert('A', '2026-10-01', '通过'), cert('B', '2026-10-01', '通过')])).toBe(false)
    expect(hasTimeConflict([cert('A', '', '通过')])).toBe(false)
  })

  it('幂等键按仪器/原登记号/测量登记/凭据组生成，凭据顺序不影响', () => {
    const base = {
      deviceNo: 'EQ-7',
      originalRegNo: 'OT-70',
      measurementRegNo: 'MR-70',
      certificates: [cert('A', '2026-10-01', '通过'), cert('B', '2026-10-02', '通过')],
    }
    const reordered = { ...base, certificates: [...base.certificates].reverse() }
    expect(buildDedupeKey(base)).toBe(buildDedupeKey(reordered))
    const changed = { ...base, originalRegNo: 'OT-71' }
    expect(buildDedupeKey(base)).not.toBe(buildDedupeKey(changed))
  })

  it('录入缺材料时逐台给出缺失项', () => {
    const missing = validateSubmissionInput(input({ reviewer: '', certificates: [] }))
    expect(missing).toContain('复核人员')
    expect(missing).toContain('补校凭据')
    const certMissing = validateSubmissionInput(input({ certificates: [cert('', '', '通过')] }))
    expect(certMissing).toContain('凭据1编号')
    expect(certMissing).toContain('凭据1补校时间')
  })

  it('办结三条件齐备才放行，否则给出拦截原因', () => {
    expect(canCloseCase({ readingChecked: true, timeVerified: true, conflict: false })).toBe(true)
    const blocked = canCloseCase({ readingChecked: true, timeVerified: false, conflict: true })
    expect(blocked).toBe(false)
    expect(closeBlockReason({ readingChecked: false, timeVerified: false, conflict: true })).toContain('有效时点未核实前不能办结')
  })
})

describe('仪器台账 — 多选批量补校复核', () => {
  it('一次提交多台仪器，逐台保存核查结论，无需逐台提交', () => {
    const payload = submitCalibrationRecheck([
      input({ deviceId: 1, deviceNo: 'EQ-5', originalRegNo: 'OT-50' }),
      input({ deviceId: 2, deviceNo: 'EQ-7', originalRegNo: 'OT-70' }),
    ])
    expect(payload.result.ok).toBe(true)
    expect(payload.accepted).toHaveLength(2)
    expect(listRecheckSubmissions().map((item) => item.deviceNo)).toEqual(['EQ-5', 'EQ-7'])
  })

  it('只有实际通过的补校才在光时域测试工作台生成复查待办', () => {
    submitCalibrationRecheck([
      input({ deviceId: 1, deviceNo: 'EQ-5', originalRegNo: 'OT-50', certificates: [cert('CERT-5A', '2026-10-01', '通过')] }),
      input({
        deviceId: 2,
        deviceNo: 'EQ-7',
        originalRegNo: 'OT-70',
        certificates: [cert('CERT-7A', '2026-10-01', '通过'), cert('CERT-7B', '2026-10-02', '不通过')],
      }),
    ])
    const todos = listReviewTodos()
    expect(todos).toHaveLength(1)
    expect(todos[0].deviceNo).toBe('EQ-5')
    expect(listRecheckSubmissions().find((item) => item.deviceNo === 'EQ-7')?.passed).toBe(false)
  })

  it('材料不齐的仪器被退回且不生成待办，其余仪器照常受理', () => {
    const payload = submitCalibrationRecheck([
      input({ deviceId: 1, deviceNo: 'EQ-5' }),
      input({ deviceId: 2, deviceNo: 'EQ-7', originalRegNo: '' }),
    ])
    expect(payload.rejected).toHaveLength(1)
    expect(payload.rejected[0].input.deviceNo).toBe('EQ-7')
    expect(payload.rejected[0].reason).toContain('原测试登记号')
    expect(listReviewTodos()).toHaveLength(1)
  })

  it('重复提交只生效一次', () => {
    const first = submitCalibrationRecheck([input()])
    expect(first.accepted).toHaveLength(1)
    const second = submitCalibrationRecheck([input()])
    expect(second.accepted).toHaveLength(0)
    expect(second.duplicates).toHaveLength(1)
    expect(listRecheckSubmissions()).toHaveLength(1)
    expect(listReviewTodos()).toHaveLength(1)
  })

  it('未勾选任何仪器时拒绝提交', () => {
    const payload = submitCalibrationRecheck([])
    expect(payload.result.ok).toBe(false)
    expect(payload.result.message).toContain('勾选')
  })
})

describe('光时域测试复查工作台 — 领取与重开', () => {
  beforeEach(() => {
    submitCalibrationRecheck([
      input({ deviceId: 1, deviceNo: 'EQ-5', originalRegNo: 'OT-50', measurementRegNo: 'MR-50', reviewer: '王复核' }),
      input({
        deviceId: 2,
        deviceNo: 'EQ-7',
        originalRegNo: 'OT-70',
        measurementRegNo: 'MR-70',
        measurementReading: '0.30 dB/km',
        reviewer: '李复核',
        certificates: [
          cert('CERT-7A', '2026-09-01', '通过'),
          cert('CERT-7B', '2026-10-02', '通过'),
        ],
      }),
    ])
  })

  it('复查待办只列实际通过的补校，EQ-7 时间冲突仍可进入待办但带冲突标记', () => {
    const todos = listReviewTodos()
    expect(todos.map((todo) => todo.deviceNo).sort()).toEqual(['EQ-5', 'EQ-7'])
    expect(caseByDevice('EQ-7').conflict).toBe(true)
    expect(caseByDevice('EQ-5').conflict).toBe(false)
  })

  it('领取后回执变为待办理，重复领取被拒绝', () => {
    const eq7 = caseByDevice('EQ-7')
    expect(eq7.status).toBe('待领取')
    const claimed = claimReviewTodo(eq7.id, '李复核')
    expect(claimed.ok).toBe(true)
    expect(caseByDevice('EQ-7').status).toBe('待办理')
    const again = claimReviewTodo(eq7.id, '李复核')
    expect(again.ok).toBe(false)
    expect(again.message).toContain('不能重复领取')
  })

  it('凭已有的原测试登记号 OT-70 可重新打开复核', () => {
    const payload = reopenRecheckByOriginalRegNo('OT-70')
    expect(payload.result.ok).toBe(true)
    expect(payload.cases).toHaveLength(1)
    expect(payload.cases[0].deviceNo).toBe('EQ-7')
  })

  it('原登记号不存在时重开失败', () => {
    const payload = reopenRecheckByOriginalRegNo('OT-404')
    expect(payload.result.ok).toBe(false)
  })
})

describe('原复查回执 — 实际提交两份材料与测量登记', () => {
  beforeEach(() => {
    submitCalibrationRecheck([
      input({
        deviceId: 2,
        deviceNo: 'EQ-7',
        originalRegNo: 'OT-70',
        measurementRegNo: 'MR-70',
        measurementReading: '0.30 dB/km',
        reviewer: '李复核',
        certificates: [
          cert('CERT-7A', '2026-09-01', '通过'),
          cert('CERT-7B', '2026-10-02', '通过'),
        ],
      }),
    ])
    claimReviewTodo(caseByDevice('EQ-7').id, '李复核')
  })

  it('非原复核人员不能从原复查回执提交材料', () => {
    const eq7 = caseByDevice('EQ-7')
    const result = submitReviewMaterials({
      caseId: eq7.id,
      operator: '临时工',
      certificateIds: ['CERT-7A', 'CERT-7B'],
      measurementRegNo: 'MR-70',
      measurementReading: '0.30 dB/km',
      route: 'reading',
    })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('原复核人员')
  })

  it('未知补校材料与不一致的测量登记均被拒收', () => {
    const eq7 = caseByDevice('EQ-7')
    const unknown = submitReviewMaterials({
      caseId: eq7.id,
      operator: '李复核',
      certificateIds: ['CERT-7A', 'CERT-UNKNOWN'],
      measurementRegNo: 'MR-70',
      measurementReading: '0.30 dB/km',
      route: 'reading',
    })
    expect(unknown.ok).toBe(false)
    expect(unknown.message).toContain('查不到')
    const wrongReg = submitReviewMaterials({
      caseId: eq7.id,
      operator: '李复核',
      certificateIds: ['CERT-7A', 'CERT-7B'],
      measurementRegNo: 'MR-OTHER',
      measurementReading: '0.30 dB/km',
      route: 'reading',
    })
    expect(wrongReg.ok).toBe(false)
    expect(wrongReg.message).toContain('MR-70')
    const noCert = submitReviewMaterials({
      caseId: eq7.id,
      operator: '李复核',
      certificateIds: [],
      measurementRegNo: 'MR-70',
      measurementReading: '0.30 dB/km',
      route: 'reading',
    })
    expect(noCert.ok).toBe(false)
    expect(noCert.message).toContain('补校证明')
  })

  it('路径一：办成当次测量读数核对，并由仪器台账另开补校时点核实待办', () => {
    const eq7 = caseByDevice('EQ-7')
    const result = submitReviewMaterials({
      caseId: eq7.id,
      operator: '李复核',
      certificateIds: ['CERT-7A', 'CERT-7B'],
      measurementRegNo: 'MR-70',
      measurementReading: '0.30 dB/km',
      route: 'reading',
    })
    expect(result.ok).toBe(true)
    const updated = caseByDevice('EQ-7')
    expect(updated.status).toBe('读数核对已办')
    expect(updated.readingChecked).toBe(true)
    expect(updated.timeVerified).toBe(false)
    const todos = listVerificationTodos().filter((todo) => todo.caseId === eq7.id)
    expect(todos).toHaveLength(1)
    expect(todos[0].status).toBe('待核实')
    expect(todos[0].reason).toContain('时间不同')
  })

  it('路径二：交回仪器台账，补校经办人核实后在同笔回执继续复查', () => {
    const eq7 = caseByDevice('EQ-7')
    const result = submitReviewMaterials({
      caseId: eq7.id,
      operator: '李复核',
      certificateIds: ['CERT-7A', 'CERT-7B'],
      measurementRegNo: 'MR-70',
      measurementReading: '0.30 dB/km',
      route: 'return',
    })
    expect(result.ok).toBe(true)
    expect(caseByDevice('EQ-7').status).toBe('已交回')
    const todo = listVerificationTodos().find((item) => item.caseId === eq7.id)
    expect(todo).toBeTruthy()
    expect(todo?.reason).toContain('交回')

    const verify = verifyCalibrationTime({ caseId: eq7.id, operator: '赵经办', effectiveCertId: 'CERT-7B' })
    expect(verify.ok).toBe(true)
    const afterVerify = caseByDevice('EQ-7')
    expect(afterVerify.timeVerified).toBe(true)
    expect(afterVerify.effectiveCertId).toBe('CERT-7B')
    expect(afterVerify.conflict).toBe(false)
    // 读数尚未核对，回到待办理，由光时域测试工作台在同笔回执继续
    expect(afterVerify.status).toBe('待办理')
    expect(listVerificationTodos().find((item) => item.caseId === eq7.id)?.status).toBe('已核实')
  })

  it('每次提交都在回执留下可查事件轨迹', () => {
    const eq7 = caseByDevice('EQ-7')
    submitReviewMaterials({
      caseId: eq7.id,
      operator: '李复核',
      certificateIds: ['CERT-7A', 'CERT-7B'],
      measurementRegNo: 'MR-70',
      measurementReading: '0.30 dB/km',
      route: 'reading',
    })
    const actions = caseByDevice('EQ-7').events.map((event) => event.action)
    expect(actions).toContain('补校复核提交')
    expect(actions).toContain('领取复查待办')
    expect(actions.some((action) => action.includes('读数核对'))).toBe(true)
  })
})

describe('办结校准合格 — 硬拦截与跨仪器隔离', () => {
  beforeEach(() => {
    submitCalibrationRecheck([
      input({
        deviceId: 1,
        deviceNo: 'EQ-5',
        originalRegNo: 'OT-50',
        measurementRegNo: 'MR-50',
        measurementReading: '0.21 dB/km',
        reviewer: '王复核',
        certificates: [cert('CERT-5A', '2026-10-01', '通过')],
      }),
      input({
        deviceId: 2,
        deviceNo: 'EQ-7',
        originalRegNo: 'OT-70',
        measurementRegNo: 'MR-70',
        measurementReading: '0.30 dB/km',
        reviewer: '李复核',
        certificates: [
          cert('CERT-7A', '2026-09-01', '通过'),
          cert('CERT-7B', '2026-10-02', '通过'),
        ],
      }),
    ])
  })

  it('EQ-5 凭据完整：读数核对与时点核实齐备后可办结，凭据保持可查', () => {
    const eq5 = caseByDevice('EQ-5')
    claimReviewTodo(eq5.id, '王复核')
    submitReviewMaterials({
      caseId: eq5.id,
      operator: '王复核',
      certificateIds: ['CERT-5A'],
      measurementRegNo: 'MR-50',
      measurementReading: '0.21 dB/km',
      route: 'reading',
    })
    // 无冲突且读数已办，但有效时点仍需仪器台账核实
    expect(closeRecheckCase(eq5.id, '王复核').ok).toBe(false)
    verifyCalibrationTime({ caseId: eq5.id, operator: '赵经办', effectiveCertId: 'CERT-5A' })
    const closed = closeRecheckCase(eq5.id, '王复核')
    expect(closed.ok).toBe(true)
    const done = caseByDevice('EQ-5')
    expect(done.status).toBe('已办结')
    expect(done.certificates[0].certId).toBe('CERT-5A')
    expect(listRecheckSubmissions().find((item) => item.deviceNo === 'EQ-5')).toBeTruthy()
  })

  it('EQ-7 时间冲突未认定有效时点前不能办结，且不得套用 EQ-5 的结果放行', () => {
    const eq5 = caseByDevice('EQ-5')
    const eq7 = caseByDevice('EQ-7')
    claimReviewTodo(eq5.id, '王复核')
    submitReviewMaterials({
      caseId: eq5.id,
      operator: '王复核',
      certificateIds: ['CERT-5A'],
      measurementRegNo: 'MR-50',
      measurementReading: '0.21 dB/km',
      route: 'reading',
    })
    verifyCalibrationTime({ caseId: eq5.id, operator: '赵经办', effectiveCertId: 'CERT-5A' })
    closeRecheckCase(eq5.id, '王复核')
    expect(caseByDevice('EQ-5').status).toBe('已办结')

    // EQ-7 独立判定：即便 EQ-5 已办结，EQ-7 仍被拦截
    claimReviewTodo(eq7.id, '李复核')
    submitReviewMaterials({
      caseId: eq7.id,
      operator: '李复核',
      certificateIds: ['CERT-7A', 'CERT-7B'],
      measurementRegNo: 'MR-70',
      measurementReading: '0.30 dB/km',
      route: 'reading',
    })
    const blocked = closeRecheckCase(eq7.id, '李复核')
    expect(blocked.ok).toBe(false)
    expect(blocked.message).toMatch(/有效时点|时间冲突/)
    expect(caseByDevice('EQ-7').status).not.toBe('已办结')
  })

  it('EQ-7 认定哪份时间对应当次测试后，读数与时点齐备方可办结', () => {
    const eq7 = caseByDevice('EQ-7')
    claimReviewTodo(eq7.id, '李复核')
    submitReviewMaterials({
      caseId: eq7.id,
      operator: '李复核',
      certificateIds: ['CERT-7A', 'CERT-7B'],
      measurementRegNo: 'MR-70',
      measurementReading: '0.30 dB/km',
      route: 'return',
    })
    verifyCalibrationTime({ caseId: eq7.id, operator: '赵经办', effectiveCertId: 'CERT-7A' })
    // 交回路径下读数未办，仍不能办结
    expect(closeRecheckCase(eq7.id, '李复核').ok).toBe(false)
    submitReviewMaterials({
      caseId: eq7.id,
      operator: '李复核',
      certificateIds: ['CERT-7A', 'CERT-7B'],
      measurementRegNo: 'MR-70',
      measurementReading: '0.30 dB/km',
      route: 'reading',
    })
    const closed = closeRecheckCase(eq7.id, '李复核')
    expect(closed.ok).toBe(true)
    expect(caseByDevice('EQ-7').status).toBe('已办结')
  })

  it('已办结回执重复办结被拒绝', () => {
    const eq5 = caseByDevice('EQ-5')
    claimReviewTodo(eq5.id, '王复核')
    submitReviewMaterials({
      caseId: eq5.id,
      operator: '王复核',
      certificateIds: ['CERT-5A'],
      measurementRegNo: 'MR-50',
      measurementReading: '0.21 dB/km',
      route: 'reading',
    })
    verifyCalibrationTime({ caseId: eq5.id, operator: '赵经办', effectiveCertId: 'CERT-5A' })
    closeRecheckCase(eq5.id, '王复核')
    const again = closeRecheckCase(eq5.id, '王复核')
    expect(again.ok).toBe(false)
    expect(again.message).toContain('已办结')
  })
})

describe('存储隔离 — 兼容历史测试读数与校准状态', () => {
  it('补校复核写在独立存储键，不改动 device/ot 既有数据', () => {
    expect(recheckStorageKey()).not.toBe(storageKey())
    const deviceBefore = JSON.stringify(JSON.parse(window.localStorage.getItem(storageKey()) ?? '{}').device)
    const otBefore = JSON.stringify(JSON.parse(window.localStorage.getItem(storageKey()) ?? '{}').ot)
    submitCalibrationRecheck([input()])
    const storeAfter = JSON.parse(window.localStorage.getItem(storageKey()) ?? '{}')
    expect(JSON.stringify(storeAfter.device)).toBe(deviceBefore)
    expect(JSON.stringify(storeAfter.ot)).toBe(otBefore)
    const recheckRaw = window.localStorage.getItem(recheckStorageKey())
    expect(recheckRaw).toBeTruthy()
    expect(recheckRaw).toContain('EQ-5')
  })

  it('重置业务模块不影响补校复核回执，清空复核数据不影响业务模块', () => {
    submitCalibrationRecheck([input()])
    resetRows('device')
    expect(listRecheckSubmissions()).toHaveLength(1)
    const deviceRows = JSON.parse(window.localStorage.getItem(storageKey()) ?? '{}').device as EntryRow[]
    expect(deviceRows.length).toBeGreaterThan(0)
    resetRecheck()
    expect(listRecheckSubmissions()).toHaveLength(0)
    const stillThere = JSON.parse(window.localStorage.getItem(storageKey()) ?? '{}').device as EntryRow[]
    expect(stillThere.length).toBe(deviceRows.length)
  })

  it('57 条仪器台账下复核数据仍按仪器编号正确关联', () => {
    const rows: EntryRow[] = Array.from({ length: 57 }, (_, index) => ({
      id: index + 1,
      status: '已确认',
      pending: false,
      abnormal: false,
      仪器编号: `EQ-${index + 1}`,
      仪器型号: 'OTDR-X',
      校准日期: '2026-01-01',
    }))
    saveRows('device', rows)
    const eq57 = rows[56]
    const payload = submitCalibrationRecheck([
      input({ deviceId: Number(eq57.id), deviceNo: String(eq57['仪器编号']), originalRegNo: 'OT-570' }),
    ])
    expect(payload.result.ok).toBe(true)
    expect(listReviewTodos()[0].deviceNo).toBe('EQ-57')
    expect(reopenRecheckByOriginalRegNo('OT-570').cases[0].deviceNo).toBe('EQ-57')
  })
})

describe('视图组件 — 入口可达性与交互', () => {
  function seedDevices(count: number) {
    const rows: EntryRow[] = Array.from({ length: count }, (_, index) => ({
      id: index + 1,
      status: '已确认',
      pending: false,
      abnormal: false,
      仪器编号: `EQ-${index + 1}`,
      仪器型号: 'OTDR-X',
      校准日期: '2026-01-01',
    }))
    saveRows('device', rows)
  }

  it('仪器台账工作台提供多选与批量复核入口，初始已选为 0 且按钮禁用', async () => {
    seedDevices(57)
    const wrapper = mount(WorkbenchView, { props: { moduleKey: 'device' } })
    await nextTick()
    expect((wrapper.get('[data-testid="selected-count"]').element as HTMLElement).textContent).toContain('0')
    const button = wrapper.get('[data-testid="open-batch-recheck"]').element as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(wrapper.findAll('[data-testid^="device-select-"]')).toHaveLength(57)
  })

  it('勾选后已选数量更新且批量按钮可用，提交后实际通过的补校生成待办', async () => {
    seedDevices(2)
    const wrapper = mount(WorkbenchView, { props: { moduleKey: 'device' } })
    await nextTick()
    await wrapper.get('[data-testid="device-select-1"]').setValue(true)
    await nextTick()
    expect((wrapper.get('[data-testid="selected-count"]').element as HTMLElement).textContent).toContain('1')
    const button = wrapper.get('[data-testid="open-batch-recheck"]').element as HTMLButtonElement
    expect(button.disabled).toBe(false)
    await wrapper.get('[data-testid="open-batch-recheck"]').trigger('click')
    expect(wrapper.find('[data-testid="batch-recheck-modal"]').exists()).toBe(true)
    await wrapper.get('[data-testid="orig-1"]').setValue('OT-10')
    await wrapper.get('[data-testid="measure-reg-1"]').setValue('MR-10')
    await wrapper.get('[data-testid="measure-reading-1"]').setValue('0.20')
    await wrapper.get('[data-testid="reviewer-1"]').setValue('王复核')
    await wrapper.get('[data-testid="cert-id-1-0"]').setValue('CERT-1')
    await wrapper.get('[data-testid="cert-time-1-0"]').setValue('2026-10-01')
    await wrapper.get('[data-testid="cert-conclusion-1-0"]').setValue('通过')
    await wrapper.get('[data-testid="submit-batch-recheck"]').trigger('submit')
    expect(listReviewTodos()).toHaveLength(1)
    expect(listReviewTodos()[0].originalRegNo).toBe('OT-10')
  })

  it('粘性批量条位于工作台滚动根顶层，长列表下保持吸顶可达', async () => {
    seedDevices(57)
    const wrapper = mount(WorkbenchView, { props: { moduleKey: 'device' } })
    await nextTick()
    const bar = wrapper.get('[data-testid="recheck-batch-bar"]')
    expect(bar.classes()).toContain('recheck-batch-bar')
    // 粘性条是 section.page 的直接子级，不被面板包裹层限制包含块
    expect(bar.element.parentElement?.getAttribute('data-module')).toBe('device')
  })

  it('OT 复查面板显示待办、可凭 OT-70 重开并展示历史回执与凭据时间', async () => {
    submitCalibrationRecheck([
      input({
        deviceId: 2,
        deviceNo: 'EQ-7',
        originalRegNo: 'OT-70',
        measurementRegNo: 'MR-70',
        reviewer: '李复核',
        certificates: [
          cert('CERT-7A', '2026-09-01', '通过'),
          cert('CERT-7B', '2026-10-02', '通过'),
        ],
      }),
    ])
    const wrapper = mount(OtReviewPanel)
    await nextTick()
    expect(wrapper.find('[data-testid^="todo-row-"]').exists()).toBe(true)
    await wrapper.get('[data-testid="reopen-button"]').trigger('submit')
    expect((wrapper.get('[data-testid="reopen-message"]').element as HTMLElement).textContent).toContain('OT-70')
    const caseCard = wrapper.get('[data-testid^="case-"]')
    expect(caseCard.text()).toContain('2026-09-01')
    expect(caseCard.text()).toContain('2026-10-02')
    expect(caseCard.text()).toContain('凭据时间冲突')
  })
})
