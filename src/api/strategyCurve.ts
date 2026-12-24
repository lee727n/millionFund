// [WHAT] 策略曲线详情页数据层：任意基金累计净值曲线 + R 移动分位策略净值曲线
// [WHY] 详情页需支持 1/3/5/10 年切换与自定义加基金曲线，故按「全历史累计净值 -> 窗口切片归一化」实现
// [SOURCE] 基金收益曲线用东财 pingzhongdata 的 Data_netWorthTrend.equityReturn（= 官方 JZZZL 日增长率，
//          分红再投资口径）累乘；**不能**直接用 Data_ACWorthTrend（累计净值=简单累加分红，不含再投资，
//          与回测口径不符，如 008163 2021-11 起 LJJZ +53% vs 官方 JZZZL 复利 +72.8%）。
//          R 序列复用 rStrategy.ts（2011 起种子 + 实时行情）
// [NOTE] 与 backtest 口径一致：周末最后交易日确认信号，下一交易日收盘执行，≤5% 全仓创业板、≥99% 全仓红利、
//        中间保持原仓位，每次换仓扣 0.15% 申购费。滚动分位分母 = 过去 1250 个交易日（不含当日）。

import { runPingzhongSerialized } from './fundFast'
import { fetchRStrategySeries } from './rStrategy'
import { STORAGE_KEYS } from '@/utils/storage'
import { getCalendarDateStr } from '@/utils/navDate'
import { getPrevWorkdaySync } from '@/utils/holiday'

export interface NavRecord {
  date: string      // YYYY-MM-DD
  nav: number       // 累计净值 / 归一化净值
}

export interface CurvePoint {
  date: string      // YYYY-MM-DD
  value: number     // 窗口归一化净值（起点 1.000）
}

export interface StrategySwitch {
  execDate: string
  sigDate: string
  r: number
  percentile: number
  from: 'cash' | 'cyb' | 'hl'
  to: 'cyb' | 'hl'
  nav: number       // 策略全历史净值（起点 1.000）
}

export interface CurveStats {
  totalReturn: number   // 小数，如 0.35 = +35%
  cagr: number          // 年化
  mdd: number           // 最大回撤（正数）
  years: number
}

export interface FundHistory {
  code: string
  name: string
  records: NavRecord[]
}

export interface StrategyHistory {
  records: NavRecord[]
  switches: StrategySwitch[]
  /** 每个交易日的 5 年滚动分位（0~1），供 tooltip 展示当日分位水平 */
  percentileByDate: Map<string, number>
}

export interface CurveBundle {
  endDate: string
  rSeries: [string, number][]
  funds: Map<string, FundHistory>   // 含 '008163' 与 '110026'
  strategy: StrategyHistory
}

const WIN = 1250
const FEE = 0.0015

/**
 * 拉取单只基金全历史分红再投资净值（pingzhongdata JSONP，串行避免覆盖全局变量）
 * [WHY] 用 Data_netWorthTrend.equityReturn（日增长率，=官方 JZZZL）逐日累乘，
 *      与近5年复测/改良版曲线的口径完全一致；仅在该字段缺失时用 Data_ACWorthTrend 兜底。
 */
export function fetchFundCumulativeNav(code: string, forceRefresh = false): Promise<FundHistory> {
  return runPingzhongSerialized(() => new Promise((resolve) => {
    const cacheKey = `strategy_curve_nav_${code}`
    if (!forceRefresh) {
      try {
        const raw = localStorage.getItem(cacheKey)
        if (raw) {
          const cached = JSON.parse(raw) as FundHistory
          if (Array.isArray(cached.records) && cached.records.length > 30) {
            const latest = cached.records[cached.records.length - 1]?.date || ''
            const today = getCalendarDateStr()
            const prev = getPrevWorkdaySync(today)
            // 当天净值已出，或 18 点前缓存含上一交易日，均可复用
            const fresh = latest === today || (new Date().getHours() < 18 && latest === prev)
            if (fresh) return resolve(cached)
          }
        }
      } catch { /* ignore */ }
    }

    const scriptId = `strategy_curve_${code}_${Date.now()}`
    let done = false
    const cleanup = () => {
      clearTimeout(timer)
      const s = document.getElementById(scriptId)
      if (s && s.parentNode) s.parentNode.removeChild(s)
    }
    const finish = (val: FundHistory) => {
      if (done) return
      done = true
      cleanup()
      resolve(val)
    }
    const timer = setTimeout(() => finish({ code, name: '', records: [] }), 15000)

    const script = document.createElement('script')
    script.id = scriptId
    script.src = `https://fund.eastmoney.com/pingzhongdata/${code}.js?v=${Date.now()}`
    script.onload = () => {
      cleanup()
      try {
        const name = (window as any).fS_name || ''
        const trend = (window as any).Data_netWorthTrend
        const ac = (window as any).Data_ACWorthTrend
        let records: NavRecord[] = []
        if (Array.isArray(trend) && trend.length > 1) {
          let nav = 1
          records = trend
            .filter((it: any) => it && isFinite(+it.x))
            .map((it: any, idx: number) => {
              if (idx > 0) nav *= 1 + (+it.equityReturn || 0) / 100
              return { date: tsToDate(+it.x), nav }
            })
        } else if (Array.isArray(ac) && ac.length > 0) {
          records = ac
            .filter((it: any) => Array.isArray(it) && isFinite(+it[0]) && isFinite(+it[1]) && +it[1] > 0)
            .map((it: any) => ({
              date: tsToDate(+it[0]),
              nav: +it[1]
            }))
        }
        records.sort((a, b) => a.date.localeCompare(b.date))
        const result = { code, name, records }
        if (records.length > 0) {
          try { localStorage.setItem(cacheKey, JSON.stringify(result)) } catch { /* quota */ }
        }
        finish(result)
      } catch {
        finish({ code, name: '', records: [] })
      }
    }
    script.onerror = () => finish({ code, name: '', records: [] })
    document.body.appendChild(script)
  }))
}

function tsToDate(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** 由累计净值序列生成 date -> 当日涨跌幅 的映射 */
function dailyReturnMap(records: NavRecord[]): Map<string, number> {
  const map = new Map<string, number>()
  for (let i = 1; i < records.length; i++) {
    const prev = records[i - 1].nav
    if (prev > 0) map.set(records[i].date, records[i].nav / prev - 1)
  }
  return map
}

/**
 * 回放 R 移动分位策略全历史净值曲线 + 切换点
 * [NOTE] 5 年滚动分位按 rStrategy.ts 同口径（过去 1250 个交易日不含当日）；
 *        周末信号、次交易日执行；现金期间净值不变；每次买入扣 0.15% 申购费。
 */
export function buildStrategyCurve(
  rSeries: [string, number][],
  fund008: FundHistory,
  fund110: FundHistory
): StrategyHistory {
  const dates = rSeries.map(x => fmtDate(x[0]))
  const rArr = rSeries.map(x => x[1])
  if (dates.length < WIN + 50) return { records: [], switches: [], percentileByDate: new Map() }

  // 滚动分位
  const pctArr: number[] = new Array(dates.length).fill(NaN)
  for (let i = 0; i < dates.length; i++) {
    const lo = Math.max(0, i - WIN)
    const win = rArr.slice(lo, i)
    if (win.length < 250) continue
    let less = 0
    for (let j = 0; j < win.length; j++) if (win[j] < rArr[i]) less++
    pctArr[i] = less / win.length
  }

  // 每周最后交易日
  const weekLast: number[] = []
  for (let i = 0; i < dates.length; i++) {
    const day = weekday(dates[i])
    const next = dates[i + 1]
    if (!next) { weekLast.push(i); continue }
    if (weekday(next) < day) weekLast.push(i)
  }

  // 信号回放 -> 执行日与持仓状态
  let state: 'cash' | 'cyb' | 'hl' = 'cash'
  const switches: StrategySwitch[] = []
  const execMap = new Map<string, { from: 'cash' | 'cyb' | 'hl', to: 'cyb' | 'hl' }>()
  for (const i of weekLast) {
    const p = pctArr[i]
    if (!isFinite(p)) continue
    const raw = p <= 0.05 ? 'cyb' : (p >= 0.99 ? 'hl' : 'hold')
    const target = raw === 'hold' ? state : raw
    const nextIdx = i + 1
    if (nextIdx < dates.length && target !== state) {
      const d = fmtDate(dates[nextIdx])
      execMap.set(d, { from: state, to: target as 'cyb' | 'hl' })
      switches.push({
        execDate: d,
        sigDate: fmtDate(dates[i]),
        r: rArr[i],
        percentile: p,
        from: state,
        to: target as 'cyb' | 'hl',
        nav: 1
      })
      state = target as 'cyb' | 'hl'
    }
  }

  // 逐日净值
  const ret008 = dailyReturnMap(fund008.records)
  const ret110 = dailyReturnMap(fund110.records)
  const switchByDate = new Map(switches.map(s => [s.execDate, s]))
  let pos: 'cash' | 'cyb' | 'hl' = 'cash'
  let nav = 1
  const records: NavRecord[] = [{ date: dates[0], nav: 1 }]
  for (let i = 1; i < dates.length; i++) {
    const d = dates[i]
    const exec = execMap.get(d)
    if (exec) pos = exec.to
    const ret = pos === 'cyb' ? (ret110.get(d) || 0) : (pos === 'hl' ? (ret008.get(d) || 0) : 0)
    nav *= (1 + ret) * (exec ? (1 - FEE) : 1)
    records.push({ date: d, nav })
    const sw = switchByDate.get(d)
    if (sw) sw.nav = nav
  }
  const percentileByDate = new Map<string, number>()
  for (let i = 0; i < dates.length; i++) {
    if (isFinite(pctArr[i])) percentileByDate.set(dates[i], pctArr[i])
  }
  return { records, switches, percentileByDate }
}

/** 一次性加载默认 3 条曲线所需数据（两只基准基金 + 策略曲线） */
export async function loadCurveBundle(forceRefresh = false): Promise<CurveBundle> {
  const [{ series: rSeries }, f008, f110] = await Promise.all([
    fetchRStrategySeries(),
    fetchFundCumulativeNav('008163', forceRefresh),
    fetchFundCumulativeNav('110026', forceRefresh)
  ])
  const funds = new Map<string, FundHistory>([['008163', f008], ['110026', f110]])
  const strategy = buildStrategyCurve(rSeries, f008, f110)
  const endDate = fmtDate(rSeries[rSeries.length - 1][0])
  return { endDate, rSeries, funds, strategy }
}

/** 按起止日期切片并归一化（起点 = 1.000） */
export function sliceAndNormalize(records: NavRecord[], startDate: string, endDate?: string): CurvePoint[] {
  const inRange = records.filter(r => r.date >= startDate && (!endDate || r.date <= endDate))
  if (inRange.length === 0) return []
  const base = inRange[0].nav
  if (base <= 0) return []
  return inRange.map(r => ({ date: r.date, value: r.nav / base }))
}

/** 由年数反推窗口起始日（含当天） */
export function windowStartDate(endDate: string, years: number): string {
  const d = new Date(endDate + 'T00:00:00')
  d.setFullYear(d.getFullYear() - years)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** 计算窗口收益统计（累计、年化、最大回撤） */
export function computeStats(points: CurvePoint[]): CurveStats {
  if (points.length < 2) return { totalReturn: 0, cagr: 0, mdd: 0, years: 0 }
  const first = points[0].value
  const last = points[points.length - 1].value
  const totalReturn = last / first - 1
  const days = (new Date(points[points.length - 1].date + 'T00:00:00').getTime() -
    new Date(points[0].date + 'T00:00:00').getTime()) / 86400000
  const years = Math.max(days / 365.25, 1 / 365.25)
  const cagr = last > 0 && first > 0 ? Math.pow(last / first, 1 / years) - 1 : 0
  let peak = first, mdd = 0
  for (const p of points) {
    peak = Math.max(peak, p.value)
    mdd = Math.max(mdd, (peak - p.value) / peak)
  }
  return { totalReturn, cagr, mdd, years }
}

/** 预设默认 3 条曲线 */
export const DEFAULT_CURVES = [
  { key: 'strategy', name: 'R移动分位策略', color: '#f5a623' },
  { key: '008163', name: '红利低波 008163', color: '#0f9d8a' },
  { key: '110026', name: '创业板联接 110026', color: '#6b56b8' }
] as const

export const EXTRA_COLORS = ['#3b82f6', '#e879a9', '#22c55e', '#ef4444', '#14b8a6', '#a855f7']

export const CURVE_FUNDS_KEY = STORAGE_KEYS.STRATEGY_CURVE_FUNDS

function weekday(dateStr: string): number {
  const s = dateStr.replace(/\D/g, '')
  const d = new Date(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8))
  return d.getDay() || 7
}
function fmtDate(dateStr: string): string {
  const s = dateStr.replace(/\D/g, '')
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`
}
