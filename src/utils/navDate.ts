// [WHY] 交易日 / 净值日期的公共判定
// [WHAT] 「这一期净值是不是当前该拿到的那一期」全项目只应有这一个实现
// [DEPS] 依赖 holiday 的节假日表

import { getPrevWorkdaySync, isMarketWorkday } from './holiday'
import type { Market } from './holiday'

/**
 * 该日期是否是交易日（非周末且非节假日）。用于「当前所处交易日」判定。
 * [WHY] 默认按中国 A 股日历；QDII 跟踪境外市场，可按 'US'（美股 NYSE）口径判断。
 */
export function isWorkday(dateStr: string, market: Market = 'CN'): boolean {
  return isMarketWorkday(dateStr, market)
}

/**
 * 获取本地日历日字符串（YYYY-MM-DD），不做任何交易日位移
 * [WHAT] 纯粹是「今天几号」，9 点前也不会变成昨天
 * [WHY] 有些问题必须按真实日期回答，例如「今天的交易能不能用这个净值确认」——
 *       用 getProgressDateStr() 会把上一交易日的净值当成今天的，导致份额算错
 */
export function getCalendarDateStr(date: Date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

/**
 * 【仅用于基金更新进度条】获取「当前所处交易日」字符串（本地时间 YYYY-MM-DD）
 * [WHAT] 早于 9:00 时归属上一工作日（跳过周末和节假日）；9:00 起即为当天
 * [WHY] 净值往往要到半夜/次日上午才更新完，盘前就要求「今天的净值」会让整个早上
 *       进度条都是空的。所以进度条允许一个宽限期：9 点前拿到上一交易日的净值即算已更新。
 *
 * [SCOPE] 这是**进度条专用**的口径。估值、交易确认、缓存新鲜度、节假日判断等
 *         一切其他场景都必须用 getCalendarDateStr()（自然日）。
 *         默认口径就是自然日（见 isNavUpToDate），要用这个宽限期必须显式传入。
 *
 * [FIX] 原先直接减 24h，周一 08:00 会返回「周日」——任何净值日期都不可能是周日，
 *       于是周一早上进度条反而永远不更新，与设计意图相反。改为取上一工作日。
 * @param date 基准时间，默认当前时间
 */
export function getProgressDateStr(date: Date = new Date()): string {
  const calendarDate = getCalendarDateStr(date)
  // [FIX 2026-10-17] 周末/节假日不是交易日，「当前所处交易日」应直接归属上一工作日，
  // 否则 getProgressDateStr 会返回当天（如周六），导致 isNavUpToDate 把「上一交易日净值」
  // 误判为「不是当前该拿到的那一期」——表现就是休息日基金名/进度条整片显示「未更新」（灰）。
  if (!isWorkday(calendarDate)) {
    return getPrevWorkdaySync(calendarDate)
  }
  // 交易日：9 点前归属上一工作日（净值半夜才更新完的宽限期），9 点起即为当天
  if (date.getHours() >= 9) return calendarDate
  return getPrevWorkdaySync(calendarDate)
}

export interface NavUpToDateInput {
  /** 净值（<= 0 视为无效） */
  nav: number
  /** 净值日期 YYYY-MM-DD */
  navDate: string
  /** 是否 QDII 基金（净值时差晚 1~2 天，允许用前一工作日的净值） */
  isQDII?: boolean
  /** 基准交易日，默认取当前交易日 */
  today?: string
}

/**
 * 判断「这一期净值是不是当前该拿到的那一期」
 * [WHAT] 普通基金：净值日期 == today；QDII：净值日期 == today 或 today 的前一工作日
 * [WHY] 这是 `holding.isUpdated` 和 `FundAccurateData.navIsCurrent` 的唯一真相来源。
 *       这两处曾经各写一遍同样的公式，改一处忘一处就会导致
 *       「进度条说已更新、交易确认却按未更新处理」这类口径不一致。
 *
 * [IMPORTANT] `today` 默认是**自然日** getCalendarDateStr()，也就是「今天几号」。
 *   只有一个例外要显式传入 getProgressDateStr()：
 *   - 基金更新进度条「我身处那个交易日的净值拿到了吗」—— 9 点前归属上一交易日，
 *     是刻意设计的宽限期（净值半夜才更新完，否则整个早上进度条是空的）。
 *   - 其余场景（估值取值、交易守卫、缓存新鲜度）一律用默认的自然日。
 *     若误用 getProgressDateStr()，09:00 前的「上一交易日净值」会被当成今天的，
 *     交易守卫失效，今天的交易被 T-1 的净值确认掉，份额算错。
 * @returns true = 这一期净值就是当前该拿到的那一期
 */
export function isNavUpToDate(input: NavUpToDateInput): boolean {
  const { nav, navDate, isQDII = false } = input
  if (!(nav > 0) || !navDate) return false

  const today = input.today ?? getCalendarDateStr()
  if (navDate === today) return true
  if (!isQDII) return false
  return navDate === getPrevWorkdaySync(today)
}

/**
 * [WHAT] QDII「已更新但 0.00%」的可疑持仓：净值有效、已判定为净值，但涨幅为 0。
 * [WHY] 东财 pingzhongdata 把新公布 QDII 净值的空 JZZZL 写成 equityReturn=0，
 *       holding.todayChange 一旦落成 '0.00'，holdingNavIsCurrent 会一直命中快路径，
 *       永远不再重新拉估值 → 即使修好了数据层，界面仍然停在 0%。
 * [HOW] 每个基金/自然日只放行一次重新拉取（用 localStorage 打标），
 *       真实 0% 的日子也只会多打一次接口，不会每 60s 重复拉。
 * [SCOPE] 只在「已更新快路径」的判定处调用；不影响 isNavUpToDate 本身的日期口径。
 */
export function shouldRecheckZeroChange(
  code: string,
  holding: { isQDII?: boolean; isNav?: boolean; currentValue?: number; todayChange?: string } | null | undefined
): boolean {
  if (!holding || holding.isQDII !== true || holding.isNav !== true || !(holding.currentValue > 0)) return false
  if (!(Math.abs(parseFloat(holding.todayChange || '')) === 0)) return false

  const key = `fund_qdii_zero_recheck_${code}_${getCalendarDateStr()}`
  try {
    if (typeof localStorage === 'undefined') return true
    if (localStorage.getItem(key)) return false
    localStorage.setItem(key, '1')
  } catch {
    // localStorage 不可用（隐私模式等）：放行一次，不影响主流程
  }
  return true
}
