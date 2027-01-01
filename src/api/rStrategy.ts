// [WHAT] R 策略（滚动分位版）信号计算：创业板指 399006 / 中证红利 000922
// [WHY] 供全景大屏「策略分析」模块展示当前 R 值、5 年滚动分位、应有持仓与规则
// [NOTE] 口径与回测一致：价格指数收盘比值 R；5 年滚动窗口=1250 个交易日；
//        周末确认信号（每周最后交易日），下一交易日收盘执行；≤5% 全仓创业板、≥99% 全仓红利、中间保持原仓位。
// [ARCH] 历史 R 序列内置种子（rStrategySeed.ts，2020 年起），运行时仅用项目已稳定的 qt.gtimg.cn
//        实时行情追加当日 R；不直连历史 K 线接口（腾讯 web.ifzq.gtimg.cn 偶发 WAF 501 且返回带跳转脚本的 HTML）。

import { STORAGE_KEYS } from '@/utils/storage'
import { R_SEED_SERIES } from './rStrategySeed'
import { isTradingTime } from './tiantianApi'
const CACHE_KEY = STORAGE_KEYS.R_STRATEGY_SIGNAL

export interface RStrategySwitch {
  execDate: string       // 执行日（收盘）
  sigDate: string        // 周末信号日
  r: number              // 信号日 R
  percentile: number     // 信号日 5 年滚动分位（0~1）
  from: 'cash' | 'cyb' | 'hl'
  to: 'cyb' | 'hl'
}

export interface RStrategySignal {
  date: string           // 最新数据日期
  r: number              // 当前 R = 创业板指 / 中证红利
  prevR?: number         // 上一交易日 R（用于 R 值涨跌箭头）
  cybClose: number       // 创业板指收盘点位
  hlClose: number        // 中证红利收盘点位
  cybPrevClose?: number  // 上一交易日创业板指收盘点位（用于涨跌箭头）
  hlPrevClose?: number   // 上一交易日中证红利收盘点位（用于涨跌箭头）
  percentile: number     // 当前 5 年滚动分位（0~1）
  prevPercentile?: number  // 上一交易日 5 年滚动分位（用于升降箭头）
  lessCount: number      // 窗口内严格小于当前 R 的天数（分位分子）
  windowSize: number     // 滚动窗口实际交易日数（分位分母）
  lowThreshold: number   // 窗口 5% 分位对应的 R 值
  highThreshold: number  // 窗口 99% 分位对应的 R 值
  position: 'cyb' | 'hl' | 'cash'   // 当前应有持仓（按规则回放）
  positionName: string   // 如 "创业板 110026" / "红利 008163"
  ratio: string          // 如 "100% 创业板 110026"
  inNeutral: boolean     // 是否处于中间带（保持原仓位）
  lastSwitch: RStrategySwitch | null
  updatedAt: number
}

interface CachedPayload {
  signal: RStrategySignal
  fetchedDay: string     // 拉取当天（自然日 YYYY-MM-DD）
  fetchedAt: number      // 拉取时刻（ms），用于判断是否已收盘定稿
  /** [WHAT] 该缓存是否为「收盘后的定稿行情」：盘中缓存绝不复用，避免 15:00 后仍显示 14:5x 的点位 */
  finalClose: boolean
}

const WIN = 1250  // 5 年 ≈ 1250 个交易日
/** 收盘后行情定稿时刻（15:05，留 5 分钟缓冲避开集合竞价数据落地延迟） */
const CLOSE_SETTLE_MINUTE = 15 * 60 + 5
const NAME_MAP = { cash: '空仓', cyb: '创业板 110026', hl: '红利 008163' } as const

/** 解析种子序列为 [YYYYMMDD, R][] */
function parseSeed(): [string, number][] {
  return R_SEED_SERIES.split('|').map(item => {
    const [d, r] = item.split(',')
    return [d, parseFloat(r)] as [string, number]
  }).filter(x => x[0] && isFinite(x[1]))
}

/** 从 R 序列计算信号：滚动分位 + 规则回放 */
function computeSignal(
  series: [string, number][],
  cybClose: number,
  hlClose: number,
  prevCloses?: { cyb?: number; hl?: number }
): RStrategySignal | null {
  const dates = series.map(x => x[0])
  const rArr = series.map(x => x[1])
  if (dates.length < 260) return null

  // 每个交易日的 5 年滚动分位（过去 WIN=1250 个交易日内严格小于当前 R 的占比，不含当日）
  const pctArr: number[] = new Array(dates.length).fill(NaN)
  for (let i = 0; i < dates.length; i++) {
    const lo = Math.max(0, i - WIN)
    const win = rArr.slice(lo, i)
    if (win.length < 250) continue
    let less = 0
    for (let j = 0; j < win.length; j++) if (win[j] < rArr[i]) less++
    pctArr[i] = less / win.length
  }

  // 周末信号日：ISO 周最后一个交易日（下一个交易日已进入下一周）
  const weekLast: number[] = []
  for (let i = 0; i < dates.length; i++) {
    const day = weekday(dates[i])
    const next = dates[i + 1]
    if (!next) { weekLast.push(i); continue }
    if (weekday(next) < day) weekLast.push(i)
  }

  // 回放规则：周末确认 → 下一交易日收盘执行；≤5% 全仓创业板，≥99% 全仓红利，中间保持原仓位
  let state: 'cash' | 'cyb' | 'hl' = 'cash'
  let lastSwitch: RStrategySwitch | null = null
  for (const i of weekLast) {
    const p = pctArr[i]
    if (!isFinite(p)) continue
    const raw = p <= 0.05 ? 'cyb' : (p >= 0.99 ? 'hl' : 'hold')
    const target = raw === 'hold' ? state : raw
    const nextIdx = i + 1
    if (nextIdx < dates.length && target !== state) {
      lastSwitch = {
        execDate: fmtDate(dates[nextIdx]),
        sigDate: fmtDate(dates[i]),
        r: rArr[i],
        percentile: p,
        from: state,
        to: target as 'cyb' | 'hl',
      }
      state = target as 'cyb' | 'hl'
    }
  }

  const last = dates.length - 1
  const lastPct = pctArr[last]
  const position = state
  const inNeutral = isFinite(lastPct) && lastPct > 0.05 && lastPct < 0.99
  const lo = Math.max(0, last - WIN)
  const lastWin = rArr.slice(lo, last)
  let lessCount = 0
  for (let j = 0; j < lastWin.length; j++) if (lastWin[j] < rArr[last]) lessCount++
  const sortedWin = [...lastWin].sort((a, b) => a - b)
  const lowThreshold = sortedWin[Math.floor(0.05 * sortedWin.length)] ?? rArr[last]
  const highThreshold = sortedWin[Math.floor(0.99 * sortedWin.length)] ?? rArr[last]

  return {
    date: fmtDate(dates[last]),
    r: rArr[last],
    prevR: last > 0 ? rArr[last - 1] : undefined,
    cybClose,
    hlClose,
    cybPrevClose: prevCloses?.cyb,
    hlPrevClose: prevCloses?.hl,
    percentile: isFinite(lastPct) ? lastPct : 0,
    prevPercentile: last > 0 && isFinite(pctArr[last - 1]) ? pctArr[last - 1] : undefined,
    lessCount,
    windowSize: lastWin.length,
    lowThreshold,
    highThreshold,
    position,
    positionName: NAME_MAP[position],
    ratio: position === 'cash' ? '空仓' : `100% ${NAME_MAP[position]}`,
    inNeutral,
    lastSwitch,
    updatedAt: Date.now(),
  }
}

/** 'YYYYMMDD' -> ISO 周几（1=周一 ... 7=周日） */
function weekday(yyyymmdd: string): number {
  const d = new Date(+yyyymmdd.slice(0, 4), +yyyymmdd.slice(4, 6) - 1, +yyyymmdd.slice(6, 8))
  return d.getDay() || 7
}
function fmtDate(yyyymmdd: string): string {
  return `${yyyymmdd.slice(0, 4)}-${yyyymmdd.slice(4, 6)}-${yyyymmdd.slice(6, 8)}`
}

// ========== 每日一次「种子补尾」：只补齐种子末日之后漏掉的交易日，绝不拉 5 年历史 ==========

/** 仅取最近 60 根日 K（约 3 个月，几 KB），足以覆盖种子末日到今天的缺口 */
const TAIL_KLINE_COUNT = 60
const TAIL_RETRY_MS = 5 * 60 * 1000
/** 本会话已成功补尾的自然日；失败不标记，按冷却时间重试 */
let tailBackfillDay = ''
let tailLastAttemptAt = 0

/** 拉取单只指数最近 N 根日 K 收盘价：腾讯日 K 格式 [YYYY-MM-DD, open, close, high, low, volume] */
async function fetchIndexDailyCloses(sym: string): Promise<Map<string, number> | null> {
  try {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 6000)
    try {
      const url = `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${sym},day,,,${TAIL_KLINE_COUNT},qfq`
      const resp = await fetch(url, { signal: ctrl.signal })
      if (!resp.ok) return null
      const json = await resp.json()
      const node = json?.data?.[sym]
      const bars = node?.day || node?.qfqday
      if (!Array.isArray(bars) || bars.length < 2) return null
      const out = new Map<string, number>()
      for (const bar of bars) {
        const d = String(bar[0] || '').replace(/-/g, '')
        const close = parseFloat(bar[2])
        if (/^\d{8}$/.test(d) && isFinite(close) && close > 0) out.set(d, close)
      }
      return out.size >= 2 ? out : null
    } finally {
      clearTimeout(timer)
    }
  } catch { return null }
}

/** 对齐两个指数的日 K，返回种子末日之后的 R 增量 + 两个指数的收盘价表（用于昨收兜底） */
async function fetchTailData(seedLastDate: string, today: string): Promise<{
  tail: [string, number][]
  cybCloses: Map<string, number> | null
  hlCloses: Map<string, number> | null
}> {
  const [cybCloses, hlCloses] = await Promise.all([
    fetchIndexDailyCloses('sz399006'),
    fetchIndexDailyCloses('sh000922')
  ])
  if (!cybCloses || !hlCloses) return { tail: [], cybCloses, hlCloses }
  const out: [string, number][] = []
  for (const [day, c] of cybCloses) {
    if (day <= seedLastDate || day > today) continue
    const h = hlCloses.get(day)
    if (h && h > 0) out.push([day, c / h])
  }
  return { tail: out.sort((a, b) => a[0].localeCompare(b[0])), cybCloses, hlCloses }
}

/** 从日 K 收盘表里取「当前交易日之前最近一个交易日」的收盘价（昨收兜底） */
function prevCloseFromMap(map: Map<string, number> | null, beforeDay: string): number | undefined {
  if (!map) return undefined
  const days = [...map.keys()].filter(d => d < beforeDay).sort()
  const last = days[days.length - 1]
  return last ? map.get(last) : undefined
}

/** [WHAT] 用项目已有的 qt.gtimg.cn 实时行情脚本注入，拿创业板指 + 中证红利最新点位及昨收 */
function fetchLatestIndexQuotes(): Promise<{
  cyb: number; hl: number; cybPrev: number; hlPrev: number; day: string
} | null> {
  return new Promise((resolve) => {
    const scriptId = '__r_strategy_quotes_' + Date.now()
    let done = false
    const cleanup = () => {
      clearTimeout(timer)
      delete (window as any).v_sz399006
      delete (window as any).v_sh000922
      const s = document.getElementById(scriptId)
      if (s && s.parentNode) s.parentNode.removeChild(s)
    }
    const finish = (val: { cyb: number; hl: number; cybPrev: number; hlPrev: number; day: string } | null) => {
      if (done) return
      done = true
      cleanup()
      resolve(val)
    }
    const timer = setTimeout(() => finish(null), 8000)
    const onLoad = () => {
      const parse = (varName: string) => {
        const raw = (window as any)[varName] as string | undefined
        if (!raw) return null
        const parts = raw.replace(/^.*?"/, '').replace(/";?\s*$/, '').split('~')
        const close = parseFloat(parts[3]) || 0
        const prevClose = parseFloat(parts[4]) || 0  // 昨收（上一交易日收盘）
        const ts = parts[30] || ''  // 如 20261223161412
        return close > 0 ? { close, prevClose, day: ts.slice(0, 8) } : null
      }
      const a = parse('v_sz399006')
      const b = parse('v_sh000922')
      if (!a || !b || !a.day || a.day !== b.day) { finish(null); return }
      finish({ cyb: a.close, hl: b.close, cybPrev: a.prevClose, hlPrev: b.prevClose, day: a.day })
    }
    const script = document.createElement('script')
    script.id = scriptId
    script.src = 'https://qt.gtimg.cn/q=sz399006,sh000922'
    script.onload = onLoad
    script.onerror = () => finish(null)
    document.head.appendChild(script)
  })
}

function todayCompact(): string {
  const d = new Date()
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
}

/** [WHAT] 判断拉到的行情是否为收盘定稿：非交易时段 + (行情日期早于今天 或 已过 15:05) */
function isSettledQuote(dayCompact: string): boolean {
  if (isTradingTime()) return false
  const now = new Date()
  if (dayCompact < todayCompact()) return true
  return now.getHours() * 60 + now.getMinutes() >= CLOSE_SETTLE_MINUTE
}

function readCache(): CachedPayload | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    if (!raw) return null
    const obj = JSON.parse(raw)
    // windowSize 变更（1251→1250）时旧缓存作废；旧格式缺 finalClose / prevPercentile（箭头数据）时重拉一次
    if (obj?.signal?.date && isFinite(obj.signal.r) && obj.signal.windowSize === WIN
      && typeof obj.finalClose === 'boolean' && typeof obj.signal.prevPercentile === 'number') {
      return obj as CachedPayload
    }
  } catch { /* ignore */ }
  return null
}

function writeCache(signal: RStrategySignal, finalClose: boolean) {
  try {
    const now = new Date()
    const fetchedDay = now.toLocaleDateString('sv-SE')  // YYYY-MM-DD 本地时区
    localStorage.setItem(CACHE_KEY, JSON.stringify({ signal, fetchedDay, fetchedAt: now.getTime(), finalClose } satisfies CachedPayload))
  } catch { /* ignore */ }
}

/**
 * 获取完整 R 序列（2011 起内置种子 + 实时点位增量追加），供信号计算与曲线详情页共用
 * [WHY] 策略曲线详情需要 10 年历史的完整 R 序列 + 1250 日滚动分位预热，避免重复写行情注入逻辑
 */
export async function fetchRStrategySeries(): Promise<{
  series: [string, number][]
  cybClose: number
  hlClose: number
  cybPrevClose?: number
  hlPrevClose?: number
  live: boolean   // 实时行情是否成功（false 表示仅用内置种子末值兜底）
  finalClose: boolean  // 行情是否已收盘定稿（用于缓存复用判定）
}> {
  const seed = parseSeed()
  const quote = await fetchLatestIndexQuotes()
  let series = seed
  const today = todayCompact()
  const seedLast = seed[seed.length - 1]

  // [WHAT] 每日一次补尾：种子末日早于今天时，补齐中间漏掉的交易日 R（2 个轻量日 K 请求，仅此一次）
  // [WHY] 种子是静态 .ts，运行时只追加当天实时点位；若某天没打开过 App，中间交易日会永久缺失。
  //       这里只拉最近 60 根日 K 按日期对齐补缺口，不拉 5 年历史、不写 localStorage，失败静默回退。
  let cybCloses: Map<string, number> | null = null
  let hlCloses: Map<string, number> | null = null
  if (seedLast && seedLast[0] < today && tailBackfillDay !== today && Date.now() - tailLastAttemptAt >= TAIL_RETRY_MS) {
    tailLastAttemptAt = Date.now()
    const { tail, cybCloses: cm, hlCloses: hm } = await fetchTailData(seedLast[0], today)
    cybCloses = cm
    hlCloses = hm
    if (tail.length) {
      const byDate = new Map<string, number>()
      for (const [d, r] of seed) byDate.set(d, r)
      for (const [d, r] of tail) byDate.set(d, r)
      series = [...byDate.entries()].sort((a, b) => a[0].localeCompare(b[0]))
      tailBackfillDay = today
    }
  }

  if (quote) {
    const last = series[series.length - 1]
    const r = quote.cyb / quote.hl
    if (quote.day > last[0]) {
      series = [...series, [quote.day, r]]          // 新交易日：追加
    } else if (quote.day === last[0]) {
      series = [...series.slice(0, -1), [quote.day, r]]  // 同日：用最新点位刷新末值
    }
  }
  const beforeDay = quote?.day || today
  return {
    series,
    cybClose: quote?.cyb ?? 2227.33,
    hlClose: quote?.hl ?? 5593.15,
    cybPrevClose: quote?.cybPrev || prevCloseFromMap(cybCloses, beforeDay),
    hlPrevClose: quote?.hlPrev || prevCloseFromMap(hlCloses, beforeDay),
    live: !!quote,
    finalClose: quote ? isSettledQuote(quote.day) : false,
  }
}

/**
 * 获取 R 策略（滚动分位版）当前信号
 * [WHY] 基于内置历史 R 种子 + 实时点位增量追加；
 *       [刷新策略] 交易时段每次刷新都重拉实时指数；收盘后首次刷新必须重拉取当日定稿收盘价，
 *       只有「已收盘定稿」的同日缓存才复用，避免 15:00 后仍停在 14:5x 的盘中快照；
 *       手动强制刷新（forceRefresh=true）总是重拉；实时行情失败时降级到缓存，再兜底种子信号。
 */
export async function fetchRStrategySignal(forceRefresh = false): Promise<RStrategySignal | null> {
  const cached = readCache()
  const today = new Date().toLocaleDateString('sv-SE')
  // 仅「非交易时段 + 已收盘定稿 + 同日拉取」的缓存可复用；盘中缓存绝不复用
  if (!forceRefresh && !isTradingTime() && cached && cached.finalClose && cached.fetchedDay === today) {
    return cached.signal
  }

  const { series, cybClose, hlClose, cybPrevClose, hlPrevClose, live, finalClose } = await fetchRStrategySeries()
  const signal = computeSignal(series, cybClose, hlClose, { cyb: cybPrevClose, hl: hlPrevClose })
  if (signal) {
    // 实时行情失败时不要用它覆盖已有更可信的当日缓存（避免盘中 R 被种子末值回退）
    if (live || !cached) {
      // 点位未变但 finalClose 从 false→true 时也要写回，否则收盘后每次刷新都会重拉
      if (!cached || cached.signal.date !== signal.date || Math.abs(cached.signal.r - signal.r) > 1e-6 || cached.finalClose !== finalClose) {
        writeCache(signal, finalClose)
      }
    }
    return live ? signal : (cached?.signal ?? signal)
  }
  return cached?.signal ?? null
}

/** 清除 R 策略缓存（供手动刷新调用） */
export function clearRStrategyCache() {
  try { localStorage.removeItem(CACHE_KEY) } catch { /* ignore */ }
}
