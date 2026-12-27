/**
 * 节假日工具函数（中国 A 股 + 美国 NYSE/Nasdaq 两套市场日历）
 *
 * [WHY] 定投/净值/交易日判定都需要「这一天哪些市场开市」：
 *       - A 股基金跟随中国法定节假日（国务院办公厅每年公布，含调休上班日）；
 *       - QDII 基金跟踪境外市场，美股休市日（元旦/马丁路德金日/总统日/耶稣受难日/阵亡将士纪念日/
 *         六月节/独立日/劳动节/感恩节/圣诞节，按 NYSE 规则做周末顺延）不产生新净值，
 *         定投与净值判定都必须跳过这些日期。
 *
 * [DATA] 两套表策略不同，但都是「进入页面自动更新」，无需每年手动跑脚本/发版：
 *   - 中国表：国务院每年公布的放假+调休无数学规则，靠「内置表（离线兜底）+ 运行时联网刷新」
 *     （timor.tech 当年/次年，缓存到各自设备 localStorage）；每年 11 月可跑 `npm run update-holidays`
 *     更新源码内置表以便新发版设备离线可用，不跑也不影响已装 App 联网自动更新。
 *   - 美股表：NYSE 全年 10 个全天休市日是**确定性规则**（含复活节/第 N 个周几/周末顺延），
 *     由 `computeUSOffDays(year)` 在页面加载时直接按年生成任意年份，不依赖网络、不依赖脚本、
 *     不依赖发版；内置 US_HOLIDAY_TABLE 仅用于离线兜底与临时休市日（如国葬）补录。
 * [API] timor.tech 前置 Cloudflare，Node 脚本请求必须带浏览器 UA，否则返回挑战页；
 *       浏览器/WebView 直连会带真实 UA 且接口返回 Access-Control-Allow-Origin，可正常跨域拉取。
 */

export type Market = 'CN' | 'US'

/**
 * 中国法定节假日表（年度）。
 * off: 放假日期（含调休放假的周末）；work: 调休上班日（周末上班，不计为节假日）
 */
export interface ChinaYearTable {
  off: string[]
  work: string[]
}

/** 美国 NYSE/Nasdaq 全天休市日（年度），已按「遇周末顺延/提前」规则折算成实际休市日期 */
export interface USYearTable {
  off: string[]
}

// ============ 内置中国表 ============
// [WHAT] 来源：国务院办公厅《关于 20XX 年部分节假日安排的通知》+ timor.tech 年度数据交叉校验
//         （2024-2027 已逐条核对：元旦/春节/清明/劳动/端午/中秋/国庆 的放假与调休上班日）。
// [UPDATE] 每年 11 月运行 `npm run update-holidays`（scripts/update-holidays.mjs）自动刷新本区块。
// >>> CHINA_TABLE_START（由 scripts/update-holidays.mjs 生成，勿手改）
const CHINA_HOLIDAY_TABLE: Record<number, ChinaYearTable> = {
  2024: {
    off: ["2024-01-01", "2024-02-10", "2024-02-11", "2024-02-12", "2024-02-13", "2024-02-14", "2024-02-15", "2024-02-16", "2024-02-17", "2024-04-04", "2024-04-05", "2024-04-06", "2024-05-01", "2024-05-02", "2024-05-03", "2024-05-04", "2024-05-05", "2024-06-08", "2024-06-09", "2024-06-10", "2024-09-15", "2024-09-16", "2024-09-17", "2024-10-01", "2024-10-02", "2024-10-03", "2024-10-04", "2024-10-05", "2024-10-06", "2024-10-07"],
    work: ["2024-02-04", "2024-02-18", "2024-04-07", "2024-04-28", "2024-05-11", "2024-09-14", "2024-09-29", "2024-10-12"]
  },
  2025: {
    off: ["2025-01-01", "2025-01-28", "2025-01-29", "2025-01-30", "2025-01-31", "2025-02-01", "2025-02-02", "2025-02-03", "2025-02-04", "2025-04-04", "2025-04-05", "2025-04-06", "2025-05-01", "2025-05-02", "2025-05-03", "2025-05-04", "2025-05-05", "2025-05-31", "2025-06-01", "2025-06-02", "2025-10-01", "2025-10-02", "2025-10-03", "2025-10-04", "2025-10-05", "2025-10-06", "2025-10-07", "2025-10-08"],
    work: ["2025-01-26", "2025-02-08", "2025-04-27", "2025-09-28", "2025-10-11"]
  },
  2026: {
    off: ["2026-01-01", "2026-01-02", "2026-01-03", "2026-02-15", "2026-02-16", "2026-02-17", "2026-02-18", "2026-02-19", "2026-02-20", "2026-02-21", "2026-02-22", "2026-02-23", "2026-04-04", "2026-04-05", "2026-04-06", "2026-05-01", "2026-05-02", "2026-05-03", "2026-05-04", "2026-05-05", "2026-06-19", "2026-06-20", "2026-06-21", "2026-09-25", "2026-09-26", "2026-09-27", "2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04", "2026-10-05", "2026-10-06", "2026-10-07"],
    work: ["2026-01-04", "2026-02-14", "2026-02-28", "2026-05-09", "2026-09-20", "2026-10-10"]
  },
  2027: {
    off: ["2027-01-01", "2027-01-02", "2027-01-03", "2027-02-05", "2027-02-06", "2027-02-07", "2027-02-08", "2027-02-09", "2027-02-10", "2027-02-11", "2027-02-12", "2027-02-13", "2027-04-03", "2027-04-04", "2027-04-05", "2027-05-01", "2027-05-02", "2027-05-03", "2027-05-04", "2027-05-05", "2027-06-09", "2027-09-15", "2027-10-01", "2027-10-02", "2027-10-03", "2027-10-04", "2027-10-05", "2027-10-06", "2027-10-07"],
    work: ["2027-01-31", "2027-02-14", "2027-05-08", "2027-09-26", "2027-10-09"]
  },
}
// <<< CHINA_TABLE_END

// ============ 内置美股表 ============
// [WHAT] 来源：NYSE/Nasdaq 公布的 20XX 年交易日历（每年 11~12 月公布次年）。
// [RULE] 全年 10 个全天休市日：
//         1/1 元旦；1 月第 3 个周一 马丁路德金纪念日；2 月第 3 个周一 总统日；
//         复活节前的周五 耶稣受难日；5 月最后一个周一 阵亡将士纪念日；
//         6/19 六月节；7/4 独立日；9 月第 1 个周一 劳动节；
//         11 月第 4 个周四 感恩节；12/25 圣诞节。
//         [IMPORTANT] 6/19、7/4、12/25 若逢周末：周六 → 前一个周五休市；周日 → 后一个周一休市。
//         （与 A 股不同，美股没有「调休上班/补班」概念，也没有国庆/春节等长假。）
// [UPDATE] **不需要每年维护**：下方 computeUSOffDays(year) 会按 NYSE 规则自动算出任意年份。
//          本表仅作 2025–2027 的离线兜底/校验，以及临时休市日补录（如 2025-01-09 卡特国葬）。
const US_HOLIDAY_TABLE: Record<number, USYearTable> = {
  2025: {
    off: ["2025-01-01", "2025-01-20", "2025-02-17", "2025-04-18", "2025-05-26", "2025-06-19", "2025-07-04", "2025-09-01", "2025-11-27", "2025-12-25"]
  },
  2026: {
    off: ["2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25", "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25"]
  },
  2027: {
    off: ["2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31", "2027-06-18", "2027-07-05", "2027-09-06", "2027-11-25", "2027-12-24"]
  }
}

// ============ 美股休市日自动计算（任意年份，无需联网/脚本/发版） ============

/** 复活节（Anonymous Gregorian / Meeus 算法） */
function easterSunday(year: number): Date {
  const a = year % 19
  const b = Math.floor(year / 100)
  const c = year % 100
  const d = Math.floor(b / 4)
  const e = b % 4
  const f = Math.floor((b + 8) / 25)
  const g = Math.floor((b - f + 1) / 3)
  const h = (19 * a + b - d - g + 15) % 30
  const i = Math.floor(c / 4)
  const k = c % 4
  const l = (32 + 2 * e + 2 * i - h - k) % 7
  const m = Math.floor((a + 11 * h + 22 * l) / 451)
  const month = Math.floor((h + l - 7 * m + 114) / 31) // 3 或 4
  const day = ((h + l - 7 * m + 114) % 31) + 1
  return new Date(year, month - 1, day)
}

function nthWeekday(year: number, month: number, weekday: number, n: number): Date {
  const first = new Date(year, month, 1)
  return new Date(year, month, 1 + ((weekday - first.getDay() + 7) % 7) + 7 * (n - 1))
}

function lastWeekday(year: number, month: number, weekday: number): Date {
  const last = new Date(year, month + 1, 0)
  return new Date(last.getFullYear(), last.getMonth(), last.getDate() - ((last.getDay() - weekday + 7) % 7))
}

/** 固定日期逢周末按 NYSE 规则顺延：周六→前一个周五，周日→后一个周一（元旦可跨年） */
function observedFixed(year: number, month: number, day: number): string {
  const d = new Date(year, month, day)
  if (d.getDay() === 6) d.setDate(d.getDate() - 1)
  else if (d.getDay() === 0) d.setDate(d.getDate() + 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * [WHAT] 按 NYSE 规则生成某年（含元旦顺延跨到上一年 12/31 的情况）的 10 个全天休市日。
 * [NOTE] 平安夜/感恩节次日只是提前收盘，不算全天休市；美股无调休补班。
 */
export function computeUSOffDays(year: number): string[] {
  const days = [
    observedFixed(year, 0, 1), // 元旦
    fmt(nthWeekday(year, 0, 1, 3)), // MLK：1 月第 3 个周一
    fmt(nthWeekday(year, 1, 1, 3)), // 总统日：2 月第 3 个周一
    fmt(new Date(easterSunday(year).getTime() - 2 * 86400000)), // 耶稣受难日
    fmt(lastWeekday(year, 4, 1)), // 阵亡将士纪念日：5 月最后一个周一
    observedFixed(year, 5, 19), // 六月节
    observedFixed(year, 6, 4), // 独立日
    fmt(nthWeekday(year, 8, 1, 1)), // 劳动节：9 月第 1 个周一
    fmt(nthWeekday(year, 10, 4, 4)), // 感恩节：11 月第 4 个周四
    observedFixed(year, 11, 25) // 圣诞节
  ]
  return days.sort()
}

/** 将内置表 + 当前/前后若干年的规则结果合并进 usOff（首屏同步即可用） */
function initUSCalendar(): void {
  for (const y of yearsOf(US_HOLIDAY_TABLE)) {
    for (const d of US_HOLIDAY_TABLE[y].off || []) usOff.add(d)
  }
  const year = new Date().getFullYear()
  for (let y = year - 1; y <= year + 2; y++) {
    for (const d of computeUSOffDays(y)) usOff.add(d)
  }
}

// ============ 内存索引（表 → Set，O(1) 查询） ============

function yearsOf(table: Record<number, unknown>): number[] {
  return Object.keys(table).map(Number).sort((a, b) => a - b)
}

const cnOff = new Set<string>()
const cnWork = new Set<string>()
function indexChina(table: Record<number, ChinaYearTable>): void {
  for (const y of yearsOf(table)) {
    const t = table[y]
    if (!t) continue
    for (const d of t.off || []) cnOff.add(d)
    for (const d of t.work || []) cnWork.add(d)
  }
}
indexChina(CHINA_HOLIDAY_TABLE)

const usOff = new Set<string>()
initUSCalendar()

// ============ localStorage 缓存（运行时拉取的新数据） ============
// [WHAT] 中性 key，不带 fund_/api_/market_/estimate_ 前缀，版本更新清理不会误删。
// [WHY] 内置表覆盖到发布时已知的年份，次年 11 月国务院公布新安排后，页面无需发版即可拿到。
const CN_CACHE_KEY = 'holiday_cn_cache_v2'
const CN_CACHE_UPDATE_KEY = 'holiday_cn_cache_update_v2'
const UPDATE_INTERVAL_DAYS = 1

interface ChinaCachePayload {
  pulledAt: number
  byYear: Record<string, ChinaYearTable>
}

function loadChinaCache(): void {
  try {
    if (typeof localStorage === 'undefined') return
    const raw = localStorage.getItem(CN_CACHE_KEY)
    if (!raw) return
    const data = JSON.parse(raw) as ChinaCachePayload
    if (!data || typeof data !== 'object' || !data.byYear) return
    indexChina(data.byYear)
  } catch (err) {
    console.warn('[节假日缓存] 读取失败', err)
  }
}
loadChinaCache()

function saveChinaCache(pulledAt: number, byYear: Record<string, ChinaYearTable>): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(CN_CACHE_KEY, JSON.stringify({ pulledAt, byYear }))
  } catch (err) {
    console.warn('[节假日缓存] 保存失败', err)
  }
}

function shouldPullToday(): boolean {
  try {
    if (typeof localStorage === 'undefined') return true
    const last = localStorage.getItem(CN_CACHE_UPDATE_KEY)
    if (last) {
      const interval = UPDATE_INTERVAL_DAYS * 24 * 60 * 60 * 1000
      if (Date.now() - parseInt(last, 10) < interval) return false
    }
    return true
  } catch {
    return true
  }
}

// [WHY] timor.tech 前置 Cloudflare：默认 UA（如 Node、部分 WebView）会收到挑战页，
//       必须带浏览器 UA 才能拿到 JSON。失败时保留内置表，不阻塞主流程。
const HOLIDAY_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

/** 把 timor 年度接口返回转成与内置表一致的结构 */
function parseTimorYear(raw: any, year: number): ChinaYearTable | null {
  const map = raw?.holiday
  if (!map || typeof map !== 'object') return null
  const off: string[] = []
  const work: string[] = []
  for (const [k, v] of Object.entries(map)) {
    let date = typeof (v as any)?.date === 'string' ? (v as any).date : ''
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      const m = /^(\d{2})-(\d{2})$/.exec(k)
      if (m) date = `${year}-${m[1]}-${m[2]}`
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
    if ((v as any)?.holiday === true) off.push(date)
    else if ((v as any)?.holiday === false) work.push(date)
  }
  if (!off.length) return null
  off.sort()
  work.sort()
  return { off, work }
}

async function fetchTimorYear(year: number): Promise<ChinaYearTable | null> {
  try {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 8000)
    const res = await fetch(`https://timor.tech/api/holiday/year/${year}`, {
      signal: controller.signal,
      headers: { 'User-Agent': HOLIDAY_UA, Accept: 'application/json' }
    })
    clearTimeout(timeout)
    if (!res.ok) return null
    const data = await res.json()
    return parseTimorYear(data, year)
  } catch {
    return null
  }
}

let isPulling = false

/**
 * [WHAT] 页面加载时自动更新两套日历：
 *       1) 美股表：按 NYSE 规则本地重算当年±若干年（瞬时、离线可用、任意年份，无需联网/脚本）；
 *       2) 中国表：拉取「当年 + 次年」安排并合并进内存表 / localStorage 缓存。
 * [WHY] 国务院办公厅每年 11 月公布次年安排；首次发布可能晚于 11 月初，每天最多拉一次，
 *       失败静默（内置表兜底）。
 */
export async function refreshHolidayTable(): Promise<void> {
  if (isPulling) return
  if (!shouldPullToday()) return
  isPulling = true
  try {
    // 美股表按规则即时刷新（零网络依赖，跨年自动覆盖）
    initUSCalendar()
    const currentYear = new Date().getFullYear()
    const years = [currentYear, currentYear + 1]
    const byYear: Record<string, ChinaYearTable> = {}
    let ok = 0
    for (const y of years) {
      const t = await fetchTimorYear(y)
      if (t) {
        byYear[String(y)] = t
        ok++
      }
    }
    if (ok > 0) {
      indexChina(byYear)
      const now = Date.now()
      saveChinaCache(now, byYear)
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(CN_CACHE_UPDATE_KEY, String(now))
        }
      } catch {
        /* 忽略 */
      }
    }
  } finally {
    isPulling = false
  }
}

// [WHAT] 页面加载后异步补拉（不阻塞首屏）。已有内置表，首屏同步查询不受影响。
if (typeof window !== 'undefined') {
  setTimeout(() => {
    refreshHolidayTable().catch(() => {
      /* 静默：内置表兜底 */
    })
  }, 1000)
}

// ============ 查询 API ============

function yearOf(dateStr: string): number {
  return parseInt(dateStr.slice(0, 4), 10)
}

/** 内置中国表是否覆盖该年（用于区分「表里明确没有」与「该年还没数据」） */
export function hasChinaTableForYear(year: number): boolean {
  return year in CHINA_HOLIDAY_TABLE
}

/** 内置美股表是否覆盖该年（仅反映离线兜底表；实际任意年份都由 computeUSOffDays 自动计算覆盖） */
export function hasUSTableForYear(year: number): boolean {
  return year in US_HOLIDAY_TABLE
}

/**
 * [WHAT] 同步判断某日期在指定市场是否是「节假日（休市日）」（使用内置表 + 已拉取的缓存）。
 * [WHY] 用于同步代码：查不到表时按「非节假日」处理（fail-open，保持旧行为不误伤）。
 * [NOTE] 中国口径：周末不在此函数判断（isWorkday 统一处理）；调休上班日（work）不算节假日。
 *        美国口径：off 已是折算后的实际休市日（含遇周末顺延），不判断调休。
 * @param date 日期字符串 'YYYY-MM-DD'
 * @param market 'CN'（默认，A 股）| 'US'（美股）
 */
const usComputedCache = new Map<number, string[]>()
function usOffDaysOf(year: number): string[] {
  let days = usComputedCache.get(year)
  if (!days) {
    days = computeUSOffDays(year)
    usComputedCache.set(year, days)
  }
  return days
}

export function isHolidaySync(date: string, market: Market = 'CN'): boolean {
  if (market === 'US') {
    // 内置表/临时休市日先命中；否则按规则实时算当年与次年（元旦逢周六会顺延到上一年 12/31）
    if (usOff.has(date)) return true
    const y = parseInt(date.slice(0, 4), 10)
    if (!Number.isFinite(y)) return false
    return usOffDaysOf(y).includes(date) || usOffDaysOf(y + 1).includes(date)
  }
  return cnOff.has(date)
}

/** 该日期是否是调休上班日（仅中国）：周末上班，应视为工作日 */
export function isMakeupWorkday(date: string): boolean {
  return cnWork.has(date)
}

/**
 * [WHAT] 判断某日期是否是「交易日 / 工作日」（周末与节假日休市）。支持按市场口径查询。
 * [WHY] 中国基金净值与定投看 A 股日历；QDII 基金跟踪境外市场，要按美股日历跳过美股休市日。
 * [NOTE] 中国口径保留调休补班：国务院把周末调成上班的日期（如 2026-02-14）虽为周六，
 *        但原本就非交易日，但旧实现「周末一律非交易日」——保持一致避免影响净值/进度条口径。
 * @param date 'YYYY-MM-DD'
 * @param market 'CN'（默认）| 'US'
 */
export function isMarketWorkday(date: string, market: Market = 'CN'): boolean {
  const d = new Date(date + 'T00:00:00')
  const day = d.getDay()
  if (day === 0 || day === 6) return false
  return !isHolidaySync(date, market)
}

/**
 * 获取前一个工作日（跳过周末和节假日）
 * @param date 当前日期 'YYYY-MM-DD'
 * @param market 'CN'（默认）| 'US'
 */
export function getPrevWorkdaySync(date: string, market: Market = 'CN'): string {
  const dateObj = new Date(date)
  const prevDate = new Date(dateObj)
  prevDate.setDate(prevDate.getDate() - 1)

  // [NOTE] toISOString 会按 UTC 输出，在东八区可能差一天；用本地日期拼接更稳
  let prevDateStr = fmt(prevDate)
  let maxAttempts = 30
  while (maxAttempts > 0) {
    if (isMarketWorkday(prevDateStr, market)) return prevDateStr
    prevDate.setDate(prevDate.getDate() - 1)
    prevDateStr = fmt(prevDate)
    maxAttempts--
  }
  console.warn('[获取前一个工作日失败]', date, '已往前推 30 天仍非工作日')
  return prevDateStr
}

/**
 * 获取后一个工作日（跳过周末和节假日）
 * [WHY] 东财 pingzhongdata 的净值日期系统性比官方 FSRQ 早一个交易日；
 *       官方 lsjz 接口不可用时（手机局域网 IP / 已部署域名会被 Referer 拒绝），
 *       需要把可疑的新净值日期顺延一个工作日，否则 QDII 会被判定「未更新」。
 * @param date 当前日期
 * @param market 'CN'（默认）| 'US'
 */
export function getNextWorkdaySync(date: string, market: Market = 'CN'): string {
  const dateObj = new Date(date)
  const nextDate = new Date(dateObj)
  nextDate.setDate(nextDate.getDate() + 1)

  let nextDateStr = fmt(nextDate)
  let maxAttempts = 30
  while (maxAttempts > 0 && !isMarketWorkday(nextDateStr, market)) {
    nextDate.setDate(nextDate.getDate() + 1)
    nextDateStr = fmt(nextDate)
    maxAttempts--
  }
  return nextDateStr
}

function fmt(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * 查询某个日期是否是节假日（异步版本，与 isHolidaySync 同口径，仅保留兼容调用方）
 * @param date 'YYYY-MM-DD'
 * @param market 'CN' | 'US'
 */
export async function isHoliday(date: string, market: Market = 'CN'): Promise<boolean> {
  return isHolidaySync(date, market)
}

/**
 * 获取前一个工作日（跳过周末和节假日）- 异步版本
 * @param date 当前日期
 * @param market 'CN'（默认）| 'US'
 */
export async function getPrevWorkday(date: string, market: Market = 'CN'): Promise<string> {
  return getPrevWorkdaySync(date, market)
}

/**
 * 清空节假日缓存
 */
export function clearHolidayCache(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(CN_CACHE_KEY)
      localStorage.removeItem(CN_CACHE_UPDATE_KEY)
      localStorage.removeItem('holiday_cache')
      localStorage.removeItem('holiday_cache_expire')
      localStorage.removeItem('holiday_last_update')
    }
  } catch {
    /* 忽略 */
  }
}
