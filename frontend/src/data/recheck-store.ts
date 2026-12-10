import type { RecheckCase, RecheckSubmission, ReviewTodo, VerificationTodo } from '@/domain/recheck'

/**
 * 补校复核独立持久化：与 18 个业务模块的 fiber-patrol-desk:entries 分开存放，
 * 保证复查工作台兼容已有的历史测试读数和校准状态，重置业务数据不会抹掉回执。
 */
const STORAGE_KEY = 'fiber-patrol-desk:recheck'

export interface RecheckStoreData {
  submissions: RecheckSubmission[]
  cases: RecheckCase[]
  todos: ReviewTodo[]
  verificationTodos: VerificationTodo[]
}

const EMPTY: RecheckStoreData = { submissions: [], cases: [], todos: [], verificationTodos: [] }

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function readStorage(): RecheckStoreData {
  if (typeof window === 'undefined' || !window.localStorage) {
    return clone(EMPTY)
  }
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) return clone(EMPTY)
  try {
    const parsed = JSON.parse(raw) as Partial<RecheckStoreData>
    return {
      submissions: parsed.submissions ?? [],
      cases: parsed.cases ?? [],
      todos: parsed.todos ?? [],
      verificationTodos: parsed.verificationTodos ?? [],
    }
  } catch {
    return clone(EMPTY)
  }
}

let cache: RecheckStoreData | null = null

export function recheckData(): RecheckStoreData {
  if (cache === null) {
    cache = readStorage()
  }
  return cache
}

export function saveRecheckData(data: RecheckStoreData): void {
  cache = data
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(data))
  }
}

/** 测试与「回到初始状态」使用：清空全部补校复核数据。 */
export function resetRecheckData(): RecheckStoreData {
  const empty = clone(EMPTY)
  saveRecheckData(empty)
  return empty
}

export function recheckStorageKey(): string {
  return STORAGE_KEY
}

/** 清空内存缓存（测试在直接清 localStorage 后调用）。 */
export function invalidateRecheckCache(): void {
  cache = null
}
