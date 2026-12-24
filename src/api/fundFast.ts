// [WHY] 优化版基金API，参考多个开源项目的最佳实践
// [WHAT] 使用缓存、并发控制、简化数据结构
// [DEPS] 天天基金公开接口

import { cache, CACHE_TTL } from './cache'
import { fetchNetValueHistory } from './fund'
import { push2Fetch } from '@/utils/http'
import { isMobile } from '@/utils/platform'
import { isTradingTime, persistCache, fetchETFRank } from './tiantianApi'
import type { FundEstimate, NetValueRecord } from '@/types/fund'
import { getPrevWorkdaySync, getNextWorkdaySync, isHolidaySync, clearHolidayCache } from '../utils/holiday'
import { getFundNetValues } from '../utils/storage'
// [REFACTOR] isNavUpToDate 已抽到 utils/navDate.ts，与 holding.ts 共用同一份
// [NOTE] getProgressDateStr()（9 点前归属上一交易日）只服务于 holding.ts 的进度条，本文件一律用自然日
import { getCalendarDateStr, isNavUpToDate } from '../utils/navDate'

// [WHAT] 清除指定基金的缓存数据（不包括持仓缓存）
// [FIX] 持仓缓存保持持久化，只有手动刷新时才清除
export function clearFundCache(code: string): void {
  const prefixes = ['estimate', 'netvalue', 'kline', 'period', 'accurate', 'officialnav']

  // [FIX] 清除内存缓存中所有匹配的键
  prefixes.forEach(prefix => {
    cache.delete(`${prefix}_${code}`)
      ;[1, 2, 30, 60, 90, 180, 365, 400].forEach(days => {
        cache.delete(`${prefix}_${code}_${days}`)
      })
  })

  // [FIX] 遍历 localStorage 清除所有持久化缓存（包括 days=1, 2 等之前遗漏的键）
  if (typeof localStorage !== 'undefined') {
    const keysToRemove: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (!key) continue
      // 匹配 fund_estimate_020640, fund_netvalue_020640_2 等所有变体
      prefixes.forEach(prefix => {
        if (key === `fund_${prefix}_${code}` || key.startsWith(`fund_${prefix}_${code}_`)) {
          keysToRemove.push(key)
        }
      })
    }
    keysToRemove.forEach(key => localStorage.removeItem(key))
  }

  // [WHY] 同时清除沪深300缓存，防止之前加载到错误数据
  ;[30, 60, 90, 180, 365, 400].forEach(days => {
    cache.delete(`hs300_history_${days}`)
    persistCache.delete(`hs300_history_${days}`)
  })
}

// [WHAT] 持仓持久化缓存 key 带版本号；结构/解析规则变化后必须升版，
//       否则旧的残缺缓存（例如只有 3 只美股、或韩股/台股 market 为空）会一直命中。
const TOP_HOLDINGS_CACHE_VERSION = 'v3'
function topHoldingsPersistKey(code: string): string {
  return `topholdings_persist_${TOP_HOLDINGS_CACHE_VERSION}_${code}`
}

// [WHAT] 清除指定基金的持仓缓存
// [WHY] 只有用户手动刷新持仓页面时才调用此函数
export function clearHoldingsCache(code: string): void {
  cache.delete(`topholdings_${code}`)
  persistCache.delete(topHoldingsPersistKey(code))
  persistCache.delete(`topholdings_persist_v2_${code}`)
  persistCache.delete(`topholdings_persist_${code}`)
  // 同时从 localStorage 中删除（含旧版本 key，避免遗留脏数据）
  if (typeof localStorage !== 'undefined') {
    localStorage.removeItem(`fund_${topHoldingsPersistKey(code)}`)
    localStorage.removeItem(`fund_topholdings_persist_v2_${code}`)
    localStorage.removeItem(`fund_topholdings_persist_${code}`)
  }
  console.log(`[clearHoldingsCache] ${code} - 持仓缓存已清除`)
}

// [WHAT] 清除所有缓存
export function clearAllCache(): void {
  cache.clear()
}

// ========== 并发控制 ==========
const MAX_CONCURRENT = 5
let activeRequests = 0
const requestQueue: (() => void)[] = []

function executeNext() {
  if (requestQueue.length > 0 && activeRequests < MAX_CONCURRENT) {
    const next = requestQueue.shift()
    if (next) next()
  }
}

function withConcurrencyControl<T>(fn: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const execute = async () => {
      activeRequests++
      try {
        const result = await fn()
        resolve(result)
      } catch (err) {
        reject(err)
      } finally {
        activeRequests--
        executeNext()
      }
    }

    if (activeRequests < MAX_CONCURRENT) {
      execute()
    } else {
      requestQueue.push(execute)
    }
  })
}

// ========== pingzhongdata请求：真正串行队列 ==========
// [FIX] 旧版只做了速率限制但 fn 内部是异步 Promise，多个 script 会并发覆盖全局变量
// 新版：前一个 Promise resolve 后才调下一个，彻底隔离全局变量
let pingzhongChain: Promise<any> = Promise.resolve()

export function runPingzhongSerialized<T>(fn: () => Promise<T>): Promise<T> {
  const next = pingzhongChain.then(() => fn())
  pingzhongChain = next.catch(() => { }) // 吞掉错误不阻塞队列
  return next
}

// ========== JSONP请求队列 ==========
interface PendingRequest {
  code: string
  resolve: (data: FundEstimate) => void
  reject: (error: Error) => void
  timeout: ReturnType<typeof setTimeout>
}

let pendingRequests: PendingRequest[] = []
let pendingNetValueRequests: {
  code: string
  resolve: (data: { netValue: number; date: string; changeRate: number } | null) => void
  reject: (error: Error) => void
  timeout: ReturnType<typeof setTimeout>
}[] = []
let jsonpInitialized = false

function initJsonpCallback() {
  if (jsonpInitialized) return
  jsonpInitialized = true

    ; (window as any).jsonpgz = (data: any) => {
      // [WHY] 防御性检查：data 或 fundcode 可能为 undefined
      // [EDGE] 某些基金类型（ETF联接、期货）不支持估值，会返回 undefined
      if (!data || !data.fundcode) {
        return  // 静默忽略，不输出警告
      }
      const index = pendingRequests.findIndex(req => req.code === data.fundcode)
      if (index !== -1) {
        const req = pendingRequests[index]!
        clearTimeout(req.timeout)
        pendingRequests.splice(index, 1)
        req.resolve(data)
        return
      }

      // [WHAT] 处理净值请求
      const navIndex = pendingNetValueRequests.findIndex(req => req.code === data.fundcode)
      if (navIndex !== -1 && pendingNetValueRequests[navIndex]) {
        const req = pendingNetValueRequests[navIndex]!
        clearTimeout(req.timeout)
        pendingNetValueRequests.splice(navIndex, 1)

        // [WHY] 优先使用 dwjz（最新公布净值），而非 gsz（实时估值）
        // [WHY] 交易时间内账户显示的收益是基于昨日净值计算的，使用估值会导致成本净值和份额计算不准确
        const result = {
          netValue: parseFloat(data.dwjz || data.gsz || '0') || 0,
          date: data.jzrq || '',
          changeRate: parseFloat(data.gszzl || '0') || 0
        }
        req.resolve(result)
      }
      // [NOTE] 未匹配的响应静默忽略，可能是重复响应或超时后的响应
    }
}

function extractIndustryKeywords(fundName: string): string[] {
  const keywords: string[] = []

  const industryPatterns = [
    '半导体', '芯片', '集成电路', '电子设备', '电子制造', '电子元器件',
    '新能源', '光伏', '锂电', '电池', '储能', '风电', '氢能',
    '医药', '医疗', '生物', '健康', '创新药', '医疗器械',
    '消费', '食品', '饮料', '白酒', '零售', '家电',
    '科技', '互联网', '通信', '计算机', '软件', '云计算', 'AI', '人工智能',
    '金融', '银行', '证券', '保险', '券商',
    '军工', '国防', '航天', '航空',
    '地产', '房地产', '建筑', '建材',
    '汽车', '新能源汽车', '智能汽车',
    '环保', '碳中和', '碳达峰',
    '稀土', '有色', '钢铁', '煤炭', '石油', '化工',
    '农业', '种业', '养殖',
    '物流', '运输', '航空', '铁路',
    '传媒', '娱乐', '游戏', '教育',
    '银行', '证券', '保险', '金融科技',
    '黄金', '贵金属',
    '港股', '美股', '海外', '全球',
    '沪深300', '上证50', '创业板', '中证500', '中证1000', '科创',
    '红利', '价值', '成长', '质量', '低波',
    '基建', '央企', '国企',
    '消费电子', '面板', 'LED', 'OLED',
    '机械', '高端制造', '智能制造',
    '电力', '电网', '特高压',
    '元宇宙', 'NFT', '区块链',
    '半导体材料', '半导体设备',
    '物联网', '车联网',
    '大数据', '数据中心', 'IDC',
    '半导体芯片', '芯片设计', '芯片制造',
    '医药健康', '医疗健康',
    '食品饮料', '餐饮旅游',
    '文化传媒', '体育',
    '环保工程', '水务', '固废',
    '光伏设备', '光伏材料',
    '锂电池', '动力电池',
    '新能源发电', '新能源材料',
    '通信设备', '5G', '光通信',
    '计算机应用', '软件开发', '信息技术',
    '电子元件', 'PCB', '半导体封测',
    '仪器仪表', '检测服务',
    '汽车零部件', '汽车电子',
    '工程机械', '工业机械',
    '化工原料', '化工新材料',
    '煤炭开采', '有色金属', '钢铁行业',
    '银行板块', '证券板块', '保险板块',
    '房地产开发', '物业管理',
    '交通运输', '物流仓储',
    '商业贸易', '电商',
    '纺织服装', '服装家纺',
    '家用电器', '智能家居',
    '农林牧渔', '农产品',
    '国防军工', '军工电子',
    '公用事业', '电力热力',
    '综合', '其他'
  ]

  for (const pattern of industryPatterns) {
    if (fundName.includes(pattern)) {
      keywords.push(pattern)
    }
  }

  return keywords
}

function findMatchedETF(etfList: any[], keywords: string[]): any | null {
  let bestMatch: any = null
  let bestScore = 0

  for (const etf of etfList) {
    let score = 0
    for (const keyword of keywords) {
      if (etf.name.includes(keyword)) {
        score += keyword.length
      }
    }

    if (score > bestScore) {
      bestScore = score
      bestMatch = etf
    }
  }

  return bestMatch
}

// ========== 实时估值API（优化版） ==========

/**
 * 获取基金实时估值（带缓存）
 * [NOTE] 开盘前使用缓存数据，开盘后获取实时数据
 * [FIX] 非交易时间（收盘后/周末）直接返回持久化缓存的估值，不再拉重仓股价重新计算
 *       3:00 收盘后估值就固定了，每次重新拉重仓股价计算完全浪费
 * @param code 基金代码
 * @param forceRefresh 是否强制刷新（忽略缓存）
 */
export async function fetchFundEstimateFast(code: string, forceRefresh: boolean = false): Promise<FundEstimate> {
  const cacheKey = `estimate_${code}`

  const persisted = persistCache.get<FundEstimate>(cacheKey)

  // [FIX] 时间判定提到最外层，供「是否复用持久化估值」与「拉取失败回退」统一使用
  const now = new Date()
  const dayOfWeek = now.getDay()
  const today = getCalendarDateStr(now)
  const isWeekday = dayOfWeek >= 1 && dayOfWeek <= 5 && !isHolidaySync(today)
  const currentHour = now.getHours()
  const currentMinute = now.getMinutes()
  const isBeforeTrading = currentHour < 9 || (currentHour === 9 && currentMinute < 30)
  const isAfterTrading = currentHour >= 15
  const isNonTradingTime = !isWeekday || isBeforeTrading || isAfterTrading

  // [FIX] 只有「当天」的持久化估值才允许在非交易时间直接复用：
  // 盘前/周末估值本就不会被 fetchFundAccurateData 选用（走净值分支），直接复用省钱且无副作用；
  // 盘后（>=15:00）净值未公布前估值仍会被选用——若持久化估值是旧日期（如手机当天没打开过，
  // 落的是上一次打开时的旧估值），不能拿旧估值当今天涨跌，必须落到下方正常拉取流程重算当天估值。
  // 盘后还要求快照时间已到收盘(>=15:00)，否则（盘中快照）也要重抓，确保各端收敛到同一最终估值。
  const persistedIsToday = !!persisted && persisted.estimateDate === today
  const persistedHour = persisted?.gztime ? parseInt(persisted.gztime, 10) : NaN
  const persistedIsFinal = persistedIsToday && (!isAfterTrading || persistedHour >= 15)
  const canReusePersisted = persistedIsFinal || isBeforeTrading || !isWeekday

  try {
    // [FIX] 强制刷新先清除缓存；非交易时间且可复用持久化估值（当天收盘/盘前/周末）直接返回，省网络
    if (forceRefresh) {
      cache.delete(cacheKey)
      persistCache.delete(cacheKey)
    } else if (isNonTradingTime && persisted && canReusePersisted) {
      // console.log(`[fetchFundEstimateFast] ${code} 非交易时间，返回持久化缓存估值（${persisted?.estimateDate} ${persisted?.gztime}）`)
      return persisted
    }

    const holdings = await fetchTopHoldings(code, forceRefresh)

    if (holdings.length === 0) {
      // [FIX] 仅在持久化估值是「当天」时才回退到它；否则抛错让上层走净值 fallback，
      //       避免把旧日期的估值当今天涨跌返回（手机隔天未打开的典型事故）
      if (persistedIsToday) {
        return persisted
      }
      throw new Error('No holdings data and no valid today estimate')
    }

    const isQDII = await checkIsQDII(code)

    let totalWeight = 0
    let weightedChange = 0
    let validHoldingsCount = 0

    holdings.forEach(h => {
      const weight = parseFloat(h.weight.replace('%', '')) || 0
      const change = h.change || 0

      if (weight > 0 && change !== null && change !== undefined && !isNaN(change)) {
        totalWeight += weight
        weightedChange += weight * change
        validHoldingsCount++
      }
    })

    let estimatedChange: number
    if (totalWeight > 0) {
      estimatedChange = weightedChange / 100
    } else if (validHoldingsCount > 0) {
      const avgChange = weightedChange / validHoldingsCount / 10
      estimatedChange = avgChange
    } else {
      estimatedChange = 0
    }

    if (isQDII) {
      const fxAdjustment = await getFXAdjustment()
      estimatedChange = estimatedChange + fxAdjustment
    }

    const nameCacheKey = `fund_name_${code}`
    const cachedName = cache.get<string>(nameCacheKey)

    // [FIX] 传递 forceRefresh 确保获取最新净值作为计算基准
    const historyResult = await fetchNetValueHistoryFast(code, 2, forceRefresh)
    const latestRecord = historyResult.records.length > 0 ? historyResult.records[0] : null
    const prevNav = latestRecord ? latestRecord.netValue : 0
    const prevNavDate = latestRecord ? latestRecord.date : ''
    const fundName = cachedName || historyResult.fundName || ''

    // [FIX] 如果 prevNav=0（JSONP 获取净值历史失败），不要用 0 计算估值
    // [WHY] prevNav=0 会导致 estimatedNav=0，gsz="0.0000" 被写入 persistCache
    //       之后刷新时 fetchFundAccurateData 拿到 estimate=0，回退到旧净值，市值计算错误
    //       应该返回旧的 persisted 估值（如果有）或抛出错误，避免污染缓存
    if (prevNav <= 0) {
      // console.log(`[fetchFundEstimateFast] ${code} prevNav=0（JSONP失败），返回持久化缓存或抛错`)
      if (persisted) {
        return persisted
      }
      throw new Error('Failed to get net value history for estimate calculation')
    }

    if (/ETF/i.test(fundName)) {
      const validChanges = holdings
        .map(h => h.change)
        .filter(c => c !== null && c !== undefined && !isNaN(c))

      if (validChanges.length > 0) {
        const avgChange = validChanges.reduce((sum, c) => sum + c, 0) / validChanges.length
        estimatedChange = avgChange
      }
    }

    const estimatedNav = prevNav * (1 + estimatedChange / 100)

    // [DEBUG] 打印估值计算过程
    console.log('[fetchFundEstimateFast] 估值计算:', {
      code,
      prevNav,
      prevNavDate,
      estimatedChange: estimatedChange.toFixed(2) + '%',
      estimatedNav: estimatedNav.toFixed(4),
      forceRefresh
    })

    const estimateNow = new Date()
    const estimateTime = estimateNow.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })

    const result: FundEstimate = {
      fundcode: code,
      name: fundName,
      dwjz: prevNav.toFixed(4),
      gsz: estimatedNav.toFixed(4),
      gszzl: estimatedChange.toFixed(2),
      gztime: estimateTime
    }

    cache.set(cacheKey, result, CACHE_TTL.ESTIMATE)
    persistCache.set(cacheKey, result)

    return result
  } catch (err) {
    if (persisted) {
      return persisted
    }
    throw err
  }
}

async function checkIsQDII(code: string): Promise<boolean> {
  const cacheKey = `is_qdii_${code}`
  const cached = cache.get<boolean>(cacheKey)
  if (cached !== undefined) return cached

  const persistCached = persistCache.get<boolean>(cacheKey)
  if (persistCached !== null) {
    cache.set(cacheKey, persistCached, CACHE_TTL.FUND_INFO)
    return persistCached
  }

  return runPingzhongSerialized(() => new Promise((resolve) => {
    const scriptId = `qdii_check_${code}_${Date.now()}`
    const timeout = setTimeout(() => {
      cleanup()
      cache.set(cacheKey, false, CACHE_TTL.FUND_INFO)
      persistCache.set(cacheKey, false)
      resolve(false)
    }, 8000)

    const script = document.createElement('script')
    script.id = scriptId
    script.src = `https://fund.eastmoney.com/pingzhongdata/${code}.js?v=${Date.now()}`
    script.onload = () => {
      cleanup()
      try {
        const fundType = (window as any).Data_fundType || ''
        const isQDII = fundType.includes('QDII') ||
          fundType.includes('qdii') ||
          fundType.includes('海外') ||
          fundType.includes('全球')
        cache.set(cacheKey, isQDII, CACHE_TTL.FUND_INFO)
        persistCache.set(cacheKey, isQDII)
        resolve(isQDII)
      } catch {
        cache.set(cacheKey, false, CACHE_TTL.FUND_INFO)
        persistCache.set(cacheKey, false)
        resolve(false)
      }
    }
    script.onerror = () => {
      cleanup()
      cache.set(cacheKey, false, CACHE_TTL.FUND_INFO)
      persistCache.set(cacheKey, false)
      resolve(false)
    }

    function cleanup() {
      clearTimeout(timeout)
      const s = document.getElementById(scriptId)
      if (s) document.body.removeChild(s)
    }

    document.body.appendChild(script)
  }))
}

async function getFXAdjustment(): Promise<number> {
  const cacheKey = 'fx_adjustment'
  const cached = cache.get<{ value: number; timestamp: number }>(cacheKey)
  if (cached && Date.now() - cached.timestamp < 300000) {
    return cached.value
  }

  try {
    const indices = await fetchGlobalIndices()
    const usdIndex = indices.find(i => i.name === '纳斯达克' || i.name === '标普500')
    if (usdIndex) {
      const adjustment = usdIndex.changePercent * 0.15
      cache.set(cacheKey, { value: adjustment, timestamp: Date.now() }, 300000)
      return adjustment
    }
  } catch { /* ignore */ }

  cache.set(cacheKey, { value: 0, timestamp: Date.now() }, 300000)
  return 0
}

async function fetchOfficialFundEstimate(code: string): Promise<FundEstimate | null> {
  return new Promise((resolve) => {
    const callbackName = `fundgz_${Date.now()}`
    let resolved = false

    const timeout = setTimeout(() => {
      if (!resolved) {
        resolved = true
        try {
          delete (window as any)[callbackName]
          const s = document.getElementById(callbackName)
          if (s) document.body.removeChild(s)
        } catch { /* ignore */ }
        resolve(null)
      }
    }, 5000)

      ; (window as any)[callbackName] = (data: any) => {
        if (resolved) return
        resolved = true
        clearTimeout(timeout)
        try {
          delete (window as any)[callbackName]
          const script = document.getElementById(callbackName)
          if (script) document.body.removeChild(script)
          if (data && data.fundcode === code && data.gszzl !== undefined) {
            resolve({
              fundcode: data.fundcode,
              name: data.name || '',
              dwjz: data.dwjz || '0',
              gsz: data.gsz || '0',
              gszzl: data.gszzl || '0',
              gztime: data.gztime || ''
            })
          } else {
            resolve(null)
          }
        } catch {
          resolve(null)
        }
      }

    const script = document.createElement('script')
    script.id = callbackName
    script.src = `https://fundgz.1234567.com.cn/js/${code}.js?rt=${Date.now()}`
    script.onerror = () => {
      if (!resolved) {
        resolved = true
        clearTimeout(timeout)
        try {
          delete (window as any)[callbackName]
          const s = document.getElementById(callbackName)
          if (s) document.body.removeChild(s)
        } catch { /* ignore */ }
        resolve(null)
      }
    }
    document.body.appendChild(script)
  })
}

// ========== 历史净值API（使用JSONP避免跨域） ==========

/**
 * 获取历史净值（带缓存，使用pingzhongdata接口）
 * [WHY] 使用JSONP方式避免CORS问题
 * @param code 基金代码
 * @param days 获取最近N天的数据
 * @param forceRefresh 是否强制刷新（忽略缓存）
 */
type NetValueHistoryResult = { records: NetValueRecord[], fundName: string }

// [FIX] 同一基金、同一 days 的并发调用共享一个 Promise，避免估值函数与上层各下载一次 pingzhongdata
const netValuePending = new Map<string, Promise<NetValueHistoryResult>>()
// [FIX] 记录最近一次成功结果及其覆盖天数：18 点后当天净值未发布时，也不应每秒穿透日期校验重复下载
const NET_VALUE_RECENT_TTL = 90 * 1000

export async function fetchNetValueHistoryFast(code: string, days = 30, forceRefresh = false): Promise<NetValueHistoryResult> {
  const requestKey = `${code}_${days}`
  const recentKey = `netvalue_recent_${code}`

  if (!forceRefresh) {
    const recent = cache.get<{ days: number, result: NetValueHistoryResult }>(recentKey)
    if (recent && recent.days >= days) {
      return {
        records: recent.result.records.slice(0, days),
        fundName: recent.result.fundName
      }
    }
    const pending = netValuePending.get(requestKey)
    if (pending) return pending
  }

  const task = doFetchNetValueHistoryFast(code, days, forceRefresh).finally(() => {
    if (netValuePending.get(requestKey) === task) netValuePending.delete(requestKey)
  })
  netValuePending.set(requestKey, task)
  return task
}

async function doFetchNetValueHistoryFast(code: string, days = 30, forceRefresh = false): Promise<NetValueHistoryResult> {
  const cacheKey = `netvalue_${code}_${days}`

  // 如果强制刷新，直接跳过缓存
  if (!forceRefresh) {
    const cached = cache.get<{ records: NetValueRecord[], fundName: string }>(cacheKey)
    if (cached) {
      const tradingDate = getCalendarDateStr()
      const latestDate = cached.records[0]?.date
      if (latestDate === tradingDate) {
        return cached
      }
      // [FIX] 18:00 前，只有当缓存包含上一个交易日数据时才使用
      // [WHY] 今日净值要傍晚才发布，18:00 前最新可用的就是上一个交易日的净值
      //       如果缓存比上一个交易日还旧（如跨周末/节假日），必须重新获取
      //       [NOTE] 窗口从 9~18 点放宽到 0~18 点：0~9 点同样适用「上一交易日即最新」，
      //              否则早间会白白穿透缓存重新请求一次净值历史
      const hour = new Date().getHours()
      if (hour < 18) {
        const prevWorkday = getPrevWorkdaySync(tradingDate)
        if (latestDate === prevWorkday) {
          return cached
        }
      }
    }

    const persistCached = persistCache.get<{ records: NetValueRecord[], fundName: string }>(cacheKey)
    if (persistCached && persistCached.records.length > 0) {
      const tradingDate = getCalendarDateStr()
      const latestDate = persistCached.records[0]?.date
      if (latestDate === tradingDate) {
        cache.set(cacheKey, persistCached, CACHE_TTL.NET_VALUE)
        return persistCached
      }
      // [FIX] 18:00 前，只有当缓存包含上一个交易日数据时才使用持久化缓存
      // [WHY] 防止跨设备恢复后使用旧缓存导致市值计算错误
      //       [NOTE] 窗口从 9~18 点放宽到 0~18 点：0~9 点同样适用「上一交易日即最新」，
      //              否则早间会白白穿透缓存重新请求一次净值历史
      const hour = new Date().getHours()
      if (hour < 18) {
        const prevWorkday = getPrevWorkdaySync(tradingDate)
        if (latestDate === prevWorkday) {
          cache.set(cacheKey, persistCached, CACHE_TTL.NET_VALUE)
          return persistCached
        }
      }
    }
  }

  return runPingzhongSerialized(() => new Promise((resolve) => {
    ; (window as any).Data_netWorthTrend = []

    const scriptId = `netvalue_${code}_${Date.now()}`
    const timeout = setTimeout(() => {
      cleanup()
      resolve({ records: [], fundName: '' })
    }, 15000)

    const script = document.createElement('script')
    script.id = scriptId
    script.src = `https://fund.eastmoney.com/pingzhongdata/${code}.js?v=${Date.now()}`

    script.onload = () => {
      cleanup()
      try {
        const trend = (window as any).Data_netWorthTrend || []
        const fundName = (window as any).fS_name || ''

        if (trend.length === 0) {
          // [FIX] 如果API返回空数据，但有缓存数据，返回缓存
          const cached = cache.get<{ records: NetValueRecord[], fundName: string }>(cacheKey)
          if (cached && cached.records.length > 0) {
            resolve(cached)
            return
          }
          const persistCached = persistCache.get<{ records: NetValueRecord[], fundName: string }>(cacheKey)
          if (persistCached && persistCached.records.length > 0) {
            cache.set(cacheKey, persistCached, CACHE_TTL.NET_VALUE)
            resolve(persistCached)
            return
          }
          resolve({ records: [], fundName })
          return
        }

        const recentData = trend.slice(-days)

        const records: NetValueRecord[] = recentData.map((item: any) => {
          const date = new Date(item.x)
          const dateStr = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
          return {
            date: dateStr,
            netValue: item.y || 0,
            totalValue: item.y || 0,
            changeRate: item.equityReturn || 0
          }
        })

        records.reverse()

        const result = { records, fundName }
        cache.set(cacheKey, result, CACHE_TTL.NET_VALUE)
        persistCache.set(cacheKey, result)
        cache.set(`netvalue_recent_${code}`, { days, result }, NET_VALUE_RECENT_TTL)
        resolve(result)
      } catch (err) {
        resolve({ records: [], fundName: '' })
      }
    }

    script.onerror = () => {
      cleanup()
      resolve({ records: [], fundName: '' })
    }

    function cleanup() {
      clearTimeout(timeout)
      const s = document.getElementById(scriptId)
      if (s) document.body.removeChild(s)
    }

    document.body.appendChild(script)
  }))
}

/**
 * 获取基金当日分时估值数据
 * [WHY] 参考 fund-baby 实现，使用腾讯财经接口
 * [WHAT] 返回每分钟估值数据，用于绘制分时图
 */
export interface IntradayPoint {
  time: string
  value: number
  growth: number
}

export async function fetchIntradayData(code: string, forceRefresh = false): Promise<IntradayPoint[] | null> {
  // [WHY] 分时数据实时性要求高，交易时间不做缓存，非交易时间可短暂缓存
  const now = new Date()
  const hour = now.getHours()
  const minute = now.getMinutes()
  const isTradingTime = (hour === 9 && minute >= 30) ||
    (hour === 10) ||
    (hour === 11 && minute <= 30) ||
    (hour === 13) ||
    (hour === 14)

  const cacheKey = `intraday_${code}`
  // [WHY] 强制刷新时跳过缓存，确保获取最新数据
  if (!forceRefresh && !isTradingTime) {
    const cached = cache.get<IntradayPoint[]>(cacheKey)
    if (cached) return cached
  }

  try {
    // [WHY] 添加时间戳避免浏览器缓存，确保获取最新数据
    const url = `https://web.ifzq.gtimg.cn/fund/newfund/fundSsgz/getSsgz?app=web&symbol=jj${code}&_=${Date.now()}`
    const response = await fetch(url)
    if (!response.ok) return null

    const result = await response.json()
    if (result.code === 0 && result.data && Array.isArray(result.data.data)) {
      const { data: list, yesterdayDwjz } = result.data
      const yDwjz = parseFloat(yesterdayDwjz)
      if (!yDwjz) return null

      const points = list.map((item: any[]) => {
        const timeStr = item[0] as string
        const value = Number(item[1])
        const growth = ((value - yDwjz) / yDwjz * 100)

        return {
          time: `${timeStr.slice(0, 2)}:${timeStr.slice(2)}`,
          value,
          growth: parseFloat(growth.toFixed(2))
        }
      })

      // [WHY] 交易时间缓存30秒，非交易时间缓存5分钟
      cache.set(cacheKey, points, isTradingTime ? 30 : 300)
      return points
    }
    return null
  } catch (e) {

    return null
  }
}

// ========== 前十重仓股 ==========

export interface HoldingStock {
  code: string
  name: string
  weight: string
  change: number | null
  market?: string
}

/**
 * [WHAT] 根据东财市场号/代码形态推断行情市场。
 * [WHY] QDII 持仓里韩股 000660、台股 2308 也是纯数字，不能按 A 股规则猜成 sz，
 *       否则会拿到同名 A 股的错误涨跌幅。没有明确市场号时按位数归到 kr/tw，
 *       真正拉行情时再用东财返回的名称做校验，校验不过就保持 '--'。
 */
function resolveHoldingMarket(code: string, exchange: string): string {
  const ex = exchange && exchange !== '--' ? String(exchange).trim() : ''
  if (ex === '116') return 'hk'
  if (['105', '106', '107', '7'].includes(ex)) return 'us'
  if (ex === '1') return 'sh'
  if (ex === '0' || ex === '2') return 'sz'
  if (/^[A-Z]{1,6}$/.test(code)) return 'us'
  if (/^\d{5}$/.test(code)) return 'hk'
  if (/^\d{6}$/.test(code)) return 'kr'
  if (/^\d{4}$/.test(code)) return 'tw'
  return ''
}

/** 名称归一化：只用于行情返回的名称校验，避免空格/标点差异误判 */
function normalizeStockName(name: string): string {
  return String(name || '').replace(/[\s·.,()（）\-—]/g, '').toLowerCase()
}

// [FIX] 同一只基金的持仓解析做在途去重。
// [WHY] 估值刷新、自选页、全景页会同时问同一只基金的重仓股；旧代码每处各跑一整条
//       「JSONP→pingzhongdata→行情」链路，叠加下面的默认占比重试循环就成了请求风暴。
const topHoldingsPending = new Map<string, Promise<HoldingStock[]>>()

// [WHAT] 默认占比（15%/13.5%/12%…）只是拿不到真实权重时的降级值，重试要有冷却时间
const DEFAULT_HOLDINGS_RETRY_MS = 30 * 60 * 1000

export async function fetchTopHoldings(code: string, forceRefresh: boolean = false): Promise<HoldingStock[]> {
  if (!forceRefresh) {
    const pending = topHoldingsPending.get(code)
    if (pending) return pending
  }
  const task = doFetchTopHoldings(code, forceRefresh).finally(() => {
    if (topHoldingsPending.get(code) === task) topHoldingsPending.delete(code)
  })
  topHoldingsPending.set(code, task)
  return task
}

async function doFetchTopHoldings(code: string, forceRefresh: boolean = false): Promise<HoldingStock[]> {
  const cacheKey = `topholdings_${code}`

  // 如果强制刷新，只清除内存缓存，保留持久化缓存
  // [FIX] 持仓结构很少变化，只有用户手动刷新时才需要重新解析
  if (forceRefresh) {
    cache.delete(cacheKey)
    // 注意：不清除 persistCache，让持仓数据保持持久化
  }

  const persistCacheKey = topHoldingsPersistKey(code)
  const persisted = persistCache.get<HoldingStock[]>(persistCacheKey)
  if (!persisted) {
    // [MIGRATE] 旧 key 可能存着残缺的 3 只美股，或韩股/台股 market 为空的 v2 数据，直接丢弃
    persistCache.delete(`topholdings_persist_v2_${code}`)
    persistCache.delete(`topholdings_persist_${code}`)
  }
  if (persisted && persisted.length > 0) {
    const hasDefaultWeights = persisted.some(h => /^(15\.0|13\.5|12\.0|10\.5|9\.0|7\.5|6\.0|4\.5|3\.0|1\.5)%$/.test(h.weight))
    if (hasDefaultWeights) {
      // [FIX] 旧逻辑每次看到默认占比就删缓存重拉；真实权重接口一直失败时会
      //       「删→降级默认→写回→下次再删」无限循环，线上 30 秒跑了 231 个请求。
      //       改成 30 分钟冷却：冷却期内直接用缓存，收到真实权重立即清除标记。
      const retryMarkKey = `topholdings_default_at_${code}`
      const lastTry = Number(persistCache.get<number>(retryMarkKey) || 0)
      if (Date.now() - lastTry < DEFAULT_HOLDINGS_RETRY_MS) {
        console.log(`[fetchTopHoldings] ${code} - 默认占比未到重试时间，复用缓存（避免请求风暴）`)
        const holdings = persisted.map(h => ({ ...h, change: null }))
        const needQuotes = holdings.filter(h => h.market)
        if (needQuotes.length > 0) await fetchStockQuotes(needQuotes)
        return holdings
      }
      console.log(`[fetchTopHoldings] ${code} - 默认占比已冷却，重新从API获取...`)
      persistCache.set(retryMarkKey, Date.now())
      persistCache.delete(persistCacheKey)
    } else {
      console.log(`[fetchTopHoldings] ${code} - 使用缓存持仓数据，仅更新股票价格...`)
      const holdings = persisted.map(h => ({ ...h, change: null }))
      const needQuotes = holdings.filter(h => h.market)
      if (needQuotes.length > 0) {
        await fetchStockQuotes(needQuotes)
      }
      return holdings
    }
  }

  console.log(`[fetchTopHoldings] ${code} - 首次获取持仓数据，解析网页中...`)

  const holdingsFromApi = await fetchTopHoldingsFromApi(code)
  if (holdingsFromApi.length > 0) {
    console.log(`[fetchTopHoldings] ${code} - 从网页解析成功，获取${holdingsFromApi.length}只股票`)
    // [FIX] 拿到真实权重就撤销默认占比重试标记，恢复正常的持久缓存路径
    persistCache.delete(`topholdings_default_at_${code}`)
    const needQuotes = holdingsFromApi.filter(h => h.market)
    if (needQuotes.length > 0) {
      await fetchStockQuotes(needQuotes)
    }
    persistCache.set(persistCacheKey, holdingsFromApi.map(h => ({ ...h })))
    cache.set(cacheKey, holdingsFromApi, CACHE_TTL.NET_VALUE)
    return holdingsFromApi
  }

  console.log(`[fetchTopHoldings] ${code} - 网页解析失败，fallback到pingzhongdata...`)

  const pingzhongData = await runPingzhongSerialized(() => new Promise<{
    stockCodesNew: string[],
    stockCodes: string[],
    fundName: string,
    positions: { code: string; name: string; weight: number }[]
  }>((resolve) => {
    const scriptId = `topholdings_${code}_${Date.now()}`
    const script = document.createElement('script')
    script.id = scriptId
    script.src = `https://fund.eastmoney.com/pingzhongdata/${code}.js?v=${Date.now()}`
    script.onload = () => {
      const s = document.getElementById(scriptId)
      if (s) document.body.removeChild(s)

      const positions: { code: string; name: string; weight: number }[] = []
      const positionData = (window as any).Data_StockPosition

      if (positionData?.series?.[0]?.data) {
        positionData.series[0].data.forEach((item: any) => {
          const posCode = item.code || ''
          const posWeight = parseFloat(item.y || 0) || 0
          positions.push({
            code: posCode,
            name: item.name || '',
            weight: posWeight
          })
        })
      }

      resolve({
        stockCodesNew: (window as any).stockCodesNew || [],
        stockCodes: (window as any).stockCodes || [],
        fundName: (window as any).fS_name || '',
        positions
      })
    }
    script.onerror = () => {
      const s = document.getElementById(scriptId)
      if (s) document.body.removeChild(s)
      resolve({ stockCodesNew: [], stockCodes: [], fundName: '', positions: [] })
    }
    document.body.appendChild(script)
  }))

  const { stockCodesNew, stockCodes, fundName, positions } = pingzhongData

  console.log(`[fetchTopHoldings] ${code} - pingzhongdata返回: stockCodesNew=${stockCodesNew.length}, positions=${positions.length}`)
  if (positions.length > 0) {
    console.log(`[fetchTopHoldings] ${code} - pingzhongdata权重示例: ${positions.slice(0, 3).map(p => `${p.name}(${p.code}) ${p.weight}%`).join(', ')}`)
  }

  if (fundName) {
    const nameCacheKey = `fund_name_${code}`
    cache.set(nameCacheKey, fundName, CACHE_TTL.FUND_DETAIL)
  }

  const positionMap = new Map<string, { name: string; weight: number }>()
  positions.forEach(p => {
    if (p.code) {
      positionMap.set(p.code, { name: p.name, weight: p.weight })
    }
  })

  const holdings: HoldingStock[] = []

  for (let i = 0; i < stockCodesNew.length; i++) {
    const item = String(stockCodesNew[i] || '')
    if (!item) continue

    let cleanCode = ''
    let market = ''
    let mappedCode = ''

    if (item.startsWith('105.')) {
      market = 'us'
      cleanCode = item.substring(4)
      mappedCode = cleanCode
    } else if (item.startsWith('116.')) {
      market = 'hk'
      cleanCode = item.substring(4)
      mappedCode = cleanCode
    } else if (item.startsWith('1.')) {
      market = 'sh'
      cleanCode = item.substring(2)
      mappedCode = cleanCode
    } else if (item.startsWith('0.')) {
      market = 'sz'
      cleanCode = item.substring(2)
      mappedCode = cleanCode
    } else if (/^\d{7}$/.test(item)) {
      cleanCode = item.substring(0, 6)
      market = cleanCode.startsWith('6') || cleanCode.startsWith('9') ? 'sh' : ((cleanCode.startsWith('4') || cleanCode.startsWith('8')) ? 'bj' : 'sz')
      mappedCode = cleanCode
    } else if (/^\d{8}$/.test(item)) {
      const first5 = item.substring(0, 5)
      if (/^0\d{4}$/.test(first5)) {
        cleanCode = first5
        market = 'hk'
        mappedCode = first5
      } else {
        cleanCode = item.substring(0, 6)
        market = cleanCode.startsWith('6') || cleanCode.startsWith('9') ? 'sh' : ((cleanCode.startsWith('4') || cleanCode.startsWith('8')) ? 'bj' : 'sz')
        mappedCode = cleanCode
      }
    } else if (/^[A-Z]+(\d{3})$/.test(item)) {
      const match = item.match(/^([A-Z]+)(\d{3})$/)
      if (match) {
        cleanCode = match[1]
        market = 'us'
        mappedCode = match[1]
      }
    } else if (/^[A-Z]{1,6}$/.test(item)) {
      cleanCode = item
      market = 'us'
      mappedCode = item
    } else if (/^\d{5}$/.test(item)) {
      cleanCode = item
      market = 'hk'
      mappedCode = item
    } else if (/^\d{6}$/.test(item)) {
      cleanCode = item
      market = cleanCode.startsWith('6') || cleanCode.startsWith('9') ? 'sh' : ((cleanCode.startsWith('4') || cleanCode.startsWith('8')) ? 'bj' : 'sz')
      mappedCode = item
    }

    if (cleanCode && market) {
      let weight = ''
      let name = ''

      const positionInfo = positionMap.get(cleanCode)
      if (positionInfo) {
        weight = `${positionInfo.weight}%`
        name = positionInfo.name || ''
      } else if (i < 10) {
        const baseWeight = Math.max(1.5, 15 - i * 1.5)
        weight = `${baseWeight.toFixed(1)}%`
      } else {
        weight = '1.5%'
      }

      holdings.push({
        code: cleanCode,
        name,
        weight,
        change: null,
        market
      })
    }
  }

  if (holdings.length === 0 && stockCodes.length > 0) {
    for (let i = 0; i < stockCodes.length; i++) {
      const item = String(stockCodes[i] || '')
      if (!item) continue

      let cleanCode = item
      let market = ''
      let mappedCode = ''

      if (/^\d{7}$/.test(item)) {
        cleanCode = item.substring(0, 6)
        market = cleanCode.startsWith('6') || cleanCode.startsWith('9') ? 'sh' : ((cleanCode.startsWith('4') || cleanCode.startsWith('8')) ? 'bj' : 'sz')
        mappedCode = cleanCode
      } else if (/^\d{8}$/.test(item)) {
        const first5 = item.substring(0, 5)
        if (/^0\d{4}$/.test(first5)) {
          cleanCode = first5
          market = 'hk'
          mappedCode = first5
        } else {
          cleanCode = item.substring(0, 6)
          market = cleanCode.startsWith('6') || cleanCode.startsWith('9') ? 'sh' : ((cleanCode.startsWith('4') || cleanCode.startsWith('8')) ? 'bj' : 'sz')
          mappedCode = cleanCode
        }
      } else if (/^[A-Z]+(\d{3})$/.test(item)) {
        const match = item.match(/^([A-Z]+)(\d{3})$/)
        if (match) {
          cleanCode = match[1]
          market = 'us'
          mappedCode = match[1]
        }
      } else if (/1$/.test(item)) {
        cleanCode = item.replace(/1$/, '')
        if (/^\d{6}$/.test(cleanCode)) {
          market = cleanCode.startsWith('6') || cleanCode.startsWith('9') ? 'sh' : ((cleanCode.startsWith('4') || cleanCode.startsWith('8')) ? 'bj' : 'sz')
          mappedCode = cleanCode
        } else if (/^\d{5}$/.test(cleanCode)) {
          market = 'hk'
          mappedCode = cleanCode
        } else if (/^[A-Z]{1,6}$/.test(cleanCode)) {
          market = 'us'
          mappedCode = cleanCode
        }
      }

      if ((/^\d{6}$/.test(cleanCode) || /^\d{5}$/.test(cleanCode) || /^[A-Z]{1,6}$/.test(cleanCode)) && !market) {
        if (/^\d{6}$/.test(cleanCode)) {
          market = cleanCode.startsWith('6') || cleanCode.startsWith('9') ? 'sh' : ((cleanCode.startsWith('4') || cleanCode.startsWith('8')) ? 'bj' : 'sz')
        } else if (/^\d{5}$/.test(cleanCode)) {
          market = 'hk'
        } else if (/^[A-Z]{1,6}$/.test(cleanCode)) {
          market = 'us'
        }
        mappedCode = cleanCode
      }

      if ((/^\d{6}$/.test(cleanCode) || /^\d{5}$/.test(cleanCode) || /^[A-Z]{1,6}$/.test(cleanCode)) && market) {
        let weight = ''
        let name = ''

        const positionInfo = positionMap.get(cleanCode)
        if (positionInfo) {
          weight = `${positionInfo.weight}%`
          name = positionInfo.name || ''
        } else if (i < 10) {
          const baseWeight = Math.max(1.5, 15 - i * 1.5)
          weight = `${baseWeight.toFixed(1)}%`
        } else {
          weight = '1.5%'
        }

        holdings.push({
          code: cleanCode,
          name,
          weight,
          change: null,
          market
        })
      }
    }
  }

  const needQuotes = holdings.filter(h => h.market)

  if (needQuotes.length > 0) {
    await fetchStockQuotes(needQuotes)
  }

  persistCache.set(persistCacheKey, holdings.map(h => ({ ...h })))
  // [FIX] fallback 出来的递减占比是降级值，打上标记让下次调用走冷却，不再无限重拉
  persistCache.set(`topholdings_default_at_${code}`, Date.now())
  cache.set(cacheKey, holdings, CACHE_TTL.NET_VALUE)
  return holdings
}

// [WHAT] 通过 fetch 请求基金持仓页面，解析 HTML 获取重仓股真实占比
// [WHY] pingzhongdata 的 Data_StockPosition 不存在，FundArchivesDatas.aspx 被CORS拦截
//       只能通过 fetch + DOMParser 解析页面 HTML 获取真实占比
// [FIX] 线上为纯静态部署、没有 vite 代理，直接 fetch 东财页面必被 CORS 拦截，
//       会一路回退到 pingzhongdata 的默认递减占比（15%/13.5%/12%…），估值严重失真。
//       非 DEV（线上/App）改走允许跨域的东财移动端持仓接口。

/**
 * [WHAT] 非 DEV 环境通过东财移动端公开接口获取真实重仓权重。
 * [WHY] FundArchivesDatas.aspx 会校验 Referer，第三方站点（含 no-referrer）均返回 404；
 *       该移动端接口明确返回 Access-Control-Allow-Origin: *，静态站点可直接 fetch。
 */
async function fetchHoldingsFromMobileApi(code: string): Promise<HoldingStock[]> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 10000)
  try {
    const url = `https://fundmobapi.eastmoney.com/FundMNewApi/FundMNInverstPosition?FCODE=${code}&deviceid=1&plat=Web&product=EFund&version=6.2.8`
    const response = await fetch(url, { signal: controller.signal })
    if (!response.ok) return []
    const data = await response.json()
    const stocks = data?.Datas?.fundStocks
    if (!Array.isArray(stocks)) return []

    return stocks.slice(0, 10).map((item: any) => {
      const stockCode = String(item.GPDM || '')
      // [FIX] 韩股/台股的 NEWTEXCH 是 '--'，旧逻辑按 6 位数字猜成 A 股，
      //       会把 000660 显示成 A 股超声电子的涨跌幅。无明确市场号时不猜 A 股。
      const newExchange = String(item.NEWTEXCH ?? '').trim()
      const exchange = newExchange && newExchange !== '--'
        ? newExchange
        : String(item.TEXCH ?? '').trim()
      const market = resolveHoldingMarket(stockCode, exchange)
      return {
        code: stockCode,
        name: String(item.GPJC || ''),
        weight: `${item.JZBL || 0}%`,
        change: null,
        market
      }
    }).filter((item: HoldingStock) => item.code && item.name && Number(item.weight.replace('%', '')) > 0)
  } catch {
    return []
  } finally {
    clearTimeout(timer)
  }
}

async function fetchTopHoldingsFromApi(code: string): Promise<HoldingStock[]> {
  try {
    // [FIX] 线上无代理且 FundArchivesDatas 会拒绝第三方 Referer，改用允许 CORS 的移动端接口
    if (!import.meta.env.DEV) {
      const parsed = await fetchHoldingsFromMobileApi(code)
      console.log(`[fetchTopHoldingsFromApi] ${code} - 移动端接口解析结果: ${parsed.length}只股票`, parsed.map(h => `${h.name}(${h.code}) ${h.weight}`).join(', '))
      return parsed
    }

    console.log(`[fetchTopHoldingsFromApi] ${code} - 通过fetch获取持仓页面...`)

    const fetchUrl = `/fund-detail/${code}.html`

    console.log(`[fetchTopHoldingsFromApi] ${code} - 请求URL: ${fetchUrl}`)

    const response = await fetch(fetchUrl, {
      headers: {
        'Accept': 'text/html',
        'Referer': 'https://fund.eastmoney.com/',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
      }
    })
    if (!response.ok) {
      console.log(`[fetchTopHoldingsFromApi] ${code} - fetch失败: ${response.status}`)
      return []
    }
    const html = await response.text()

    console.log(`[fetchTopHoldingsFromApi] ${code} - HTML长度: ${html.length}`)

    if (!html || html.length < 100) {
      console.log(`[fetchTopHoldingsFromApi] ${code} - HTML为空`)
      return []
    }

    const stockHoldingsIndex = html.indexOf('股票持仓')
    if (stockHoldingsIndex === -1) {
      console.log(`[fetchTopHoldingsFromApi] ${code} - 未找到股票持仓部分`)
      return []
    }

    const stockHoldingsSection = html.substring(stockHoldingsIndex, stockHoldingsIndex + 8000)
    const positionSharesIndex = stockHoldingsSection.indexOf('position_shares')
    if (positionSharesIndex === -1) {
      console.log(`[fetchTopHoldingsFromApi] ${code} - 未找到position_shares`)
      return []
    }

    const tableSection = stockHoldingsSection.substring(positionSharesIndex)
    const tableStart = tableSection.indexOf('<table')
    const tableEnd = tableSection.indexOf('</table>')
    if (tableStart === -1 || tableEnd === -1) {
      console.log(`[fetchTopHoldingsFromApi] ${code} - 未找到表格`)
      return []
    }

    const tableHtml = tableSection.substring(tableStart, tableEnd + 8)
    const cleanTableHtml = tableHtml.replace(/[\r\n\t]+/g, ' ')

    const parser = new DOMParser()
    const doc = parser.parseFromString(cleanTableHtml, 'text/html')
    const table = doc.querySelector('table')
    if (!table) {
      console.log(`[fetchTopHoldingsFromApi] ${code} - 解析表格失败`)
      return []
    }

    const rows = table.querySelectorAll('tr')
    const holdings: HoldingStock[] = []

    for (let i = 1; i < rows.length; i++) {
      const row = rows[i]
      const cells = row.querySelectorAll('td')
      if (cells.length < 2) continue

      const firstCell = cells[0]
      const link = firstCell.querySelector('a[href]')
      const titleEl = firstCell.querySelector('[title]')

      // [FIX] QDII 的韩股/台股在东财页面里是 <div title="...">，没有 <a href>；
      //       旧代码只认 <a>，所以 021662 只解析出 TSM/ASML/AMD 三只美股。
      const stockName = (
        link?.getAttribute('title') ||
        titleEl?.getAttribute('title') ||
        link?.textContent ||
        firstCell.textContent ||
        ''
      ).trim()

      let stockCode = ''
      let exchange = ''
      const href = link?.getAttribute('href') || ''
      const hrefMatch = href.match(/\/r\/([^/?]+)/)
      if (hrefMatch) {
        const rawCode = hrefMatch[1]
        const dotIndex = rawCode.lastIndexOf('.')
        if (dotIndex > 0) {
          exchange = rawCode.substring(0, dotIndex)
          stockCode = rawCode.substring(dotIndex + 1)
        } else {
          stockCode = rawCode
        }
      }
      if (!stockCode) {
        const stockAttr = row.getAttribute('stockcode')
          || row.querySelector('[stockcode]')?.getAttribute('stockcode')
          || ''
        const attrMatch = stockAttr.match(/^stock_(.+)$/)
        if (attrMatch) stockCode = attrMatch[1]
      }

      // 无明确市场号时不猜 A 股：韩股 000660、台股 2308 都是纯数字，猜错会显示错涨跌幅
      const market = resolveHoldingMarket(stockCode, exchange)

      const weightText = cells[1].textContent?.trim() || ''
      const weightMatch = weightText.match(/([\d.]+)%/)
      const stockWeight = weightMatch ? `${weightMatch[1]}%` : ''

      if (stockCode && stockName && stockWeight) {
        holdings.push({ code: stockCode, name: stockName, weight: stockWeight, change: null, market })
      }
    }

    console.log(`[fetchTopHoldingsFromApi] ${code} - 解析结果: ${holdings.length}只股票`, holdings.map(h => `${h.name}(${h.code}) ${h.weight}`).join(', '))
    return holdings.slice(0, 10)
  } catch (err: any) {
    console.log(`[fetchTopHoldingsFromApi] ${code} - fetch异常: ${err.message || err}`)
    return []
  }
}

// [FIX] 重仓股行情短缓存：同一只股票会同时出现在多只基金的十大重仓里，
//       旧代码每次估值刷新都给每只基金重新请求一遍全部股票，请求量按基金数翻倍。
const stockQuoteCache = new Map<string, { change: number | null; name: string; ts: number }>()
const STOCK_QUOTE_TTL = 30_000

/** 命中短缓存则回填行情，返回 true 表示无需再发请求 */
function fillQuoteFromCache(h: HoldingStock): boolean {
  const cached = stockQuoteCache.get(`${h.market}:${h.code}`)
  if (!cached || Date.now() - cached.ts > STOCK_QUOTE_TTL) return false
  if (cached.name && !h.name) h.name = cached.name
  if (cached.change !== null) h.change = cached.change
  return true
}

function rememberQuote(h: HoldingStock): void {
  if (h.change === null || h.change === undefined || isNaN(h.change)) return
  stockQuoteCache.set(`${h.market}:${h.code}`, { change: h.change, name: h.name, ts: Date.now() })
}

async function fetchStockQuotes(holdings: HoldingStock[]) {
  const pending = holdings.filter(h => !fillQuoteFromCache(h))
  const cnHoldings = pending.filter(h => ['sh', 'sz', 'bj'].includes(h.market || ''))
  const hkHoldings = pending.filter(h => h.market === 'hk')
  const usHoldings = pending.filter(h => h.market === 'us')
  const krHoldings = pending.filter(h => h.market === 'kr')
  const twHoldings = pending.filter(h => h.market === 'tw')

  await Promise.all([
    fetchCNStockQuotes(cnHoldings),
    fetchHKStockQuotes(hkHoldings),
    fetchUSStockQuotes(usHoldings),
    fetchEastmoneyGlobalQuotes(krHoldings, '177'),
    fetchEastmoneyGlobalQuotes(twHoldings, '178')
  ])
}

/**
 * [WHAT] 通过东财单只行情接口补韩股(177)/台股(178)涨跌幅。
 * [WHY] 批量 ulist.np 不支持这两个市场；单只 stock/get 免费、支持 CORS/JSONP，
 *       项目已有 push2Fetch 可直接复用。用 f58 名称校验防止 2330 之类代码撞到日股。
 */
async function fetchEastmoneyGlobalQuotes(holdings: HoldingStock[], marketCode: '177' | '178') {
  if (holdings.length === 0) return

  await Promise.all(holdings.map(async h => {
    try {
      const url = `https://push2.eastmoney.com/api/qt/stock/get?secid=${marketCode}.${h.code}&fields=f43,f57,f58,f59,f169,f170`
      const data = await push2Fetch<any>(url, { timeout: 8000, retries: 1 })
      const info = data?.data
      if (!info || String(info.f57 || '') !== String(h.code)) return

      const expectedName = normalizeStockName(h.name)
      const actualName = normalizeStockName(String(info.f58 || ''))
      if (expectedName && actualName && expectedName !== actualName) return

      const change = Number(info.f170)
      if (!Number.isFinite(change)) return
      h.change = change / 100
      rememberQuote(h)
    } catch { /* 行情失败就保持 '--'，不影响持仓展示 */ }
  }))
}

async function fetchCNStockQuotes(holdings: HoldingStock[]) {
  if (holdings.length === 0) return

  const tencentCodes = holdings.map(h => {
    const cd = String(h.code || '')
    if (h.market === 'sh') return `s_sh${cd}`
    if (h.market === 'sz') return `s_sz${cd}`
    if (h.market === 'bj') return `s_bj${cd}`
    return null
  }).filter(Boolean).join(',')

  if (!tencentCodes) return

  await new Promise<void>((resolve) => {
    const script = document.createElement('script')
    script.src = `https://qt.gtimg.cn/q=${tencentCodes}`
    script.onload = () => {
      holdings.forEach(h => {
        const cd = String(h.code || '')
        let varName = ''
        if (h.market === 'sh') varName = `v_s_sh${cd}`
        else if (h.market === 'sz') varName = `v_s_sz${cd}`
        else if (h.market === 'bj') varName = `v_s_bj${cd}`
        else return

        const dataStr = (window as any)[varName]
        if (dataStr) {
          const parts = dataStr.split('~')
          if (parts.length > 1 && !h.name) {
            h.name = parts[1]
          }
          if (parts.length > 5) {
            h.change = parseFloat(parts[5])
            rememberQuote(h)
          }
        }
      })
      if (document.body.contains(script)) document.body.removeChild(script)
      resolve()
    }
    script.onerror = () => {
      if (document.body.contains(script)) document.body.removeChild(script)
      resolve()
    }
    document.body.appendChild(script)
  })
}

async function fetchHKStockQuotes(holdings: HoldingStock[]) {
  if (holdings.length === 0) return

  const tencentCodes = holdings.map(h => `s_hk${h.code}`).join(',')

  await new Promise<void>((resolve) => {
    const script = document.createElement('script')
    script.src = `https://qt.gtimg.cn/q=${tencentCodes}`
    script.onload = () => {
      holdings.forEach(h => {
        const varName = `v_s_hk${h.code}`
        const dataStr = (window as any)[varName]
        if (dataStr) {
          const parts = dataStr.split('~')
          if (parts.length > 1 && !h.name) {
            h.name = parts[1]
          }
          if (parts.length > 5) {
            h.change = parseFloat(parts[5])
            rememberQuote(h)
          }
        }
      })
      if (document.body.contains(script)) document.body.removeChild(script)
      resolve()
    }
    script.onerror = () => {
      if (document.body.contains(script)) document.body.removeChild(script)
      resolve()
    }
    document.body.appendChild(script)
  })

  const missingHk = holdings.filter(h => !h.change)
  if (missingHk.length > 0) {
    await fetchHKQuotesViaEastmoney(missingHk)
  }
}

async function fetchHKQuotesViaEastmoney(holdings: HoldingStock[]) {
  try {
    const secids = holdings.map(h => `116.${h.code}`).join(',')
    const url = `https://push2delay.eastmoney.com/api/qt/ulist.np/get?secids=${secids}&fields=f2,f3,f4,f12,f14`
    const data = await push2Fetch<any>(url, { timeout: 8000 })

    if (data?.data?.diff) {
      data.data.diff.forEach((item: any) => {
        const h = holdings.find(h => h.code === item.f12)
        if (h) {
          if (!h.name) h.name = item.f14
          h.change = item.f3 || 0
          rememberQuote(h)
        }
      })
    }
  } catch { /* ignore */ }
}

async function fetchUSStockQuotes(holdings: HoldingStock[]) {
  if (holdings.length === 0) return

  const tencentCodes = holdings.map(h => `s_us${h.code}`).join(',')

  await new Promise<void>((resolve) => {
    const script = document.createElement('script')
    script.src = `https://qt.gtimg.cn/q=${tencentCodes}`
    script.onload = () => {
      holdings.forEach(h => {
        const varName = `v_s_us${h.code}`
        const dataStr = (window as any)[varName]
        if (dataStr) {
          const parts = dataStr.split('~')
          if (parts.length > 1 && !h.name) {
            h.name = parts[1]
          }
          if (parts.length > 5) {
            h.change = parseFloat(parts[5])
            rememberQuote(h)
          }
        }
      })
      if (document.body.contains(script)) document.body.removeChild(script)
      resolve()
    }
    script.onerror = () => {
      if (document.body.contains(script)) document.body.removeChild(script)
      resolve()
    }
    document.body.appendChild(script)
  })

  const missingUs = holdings.filter(h => !h.change)
  if (missingUs.length > 0) {
    await fetchUSQuotesViaEastmoney(missingUs)
  }
}

async function fetchUSQuotesViaEastmoney(holdings: HoldingStock[]) {
  try {
    const secids = holdings.map(h => `105.${h.code}`).join(',')
    const url = `https://push2delay.eastmoney.com/api/qt/ulist.np/get?secids=${secids}&fields=f2,f3,f4,f12,f14`
    const data = await push2Fetch<any>(url, { timeout: 8000 })

    if (data?.data?.diff) {
      data.data.diff.forEach((item: any) => {
        const code = item.f12 || ''
        const h = holdings.find(h => h.code.toUpperCase() === code.toUpperCase())
        if (h) {
          if (!h.name) h.name = item.f14
          h.change = item.f3 || 0
          rememberQuote(h)
        }
      })
    }
  } catch { /* ignore */ }
}

// ========== 沪深300指数历史数据 ==========

/**
 * 获取沪深300指数历史净值数据
 * [WHY] 用于与基金走势对比分析
 * [WHAT] 沪深300指数基金代码 000300，使用与普通基金相同的接口
 * @param days 获取天数，默认90天
 */
/**
 * [WHAT] 同一份 HS300 历史的「在途请求」，按 cacheKey 去重
 * [WHY] 全景大屏一列十几个 MiniKLineChart 同时挂载，会并发请求同一份数据；
 *       每次都新建 script 标签既浪费又被串行队列拖慢，先到的请求还没回来时
 *       后到的应该复用同一个 Promise，而不是各拉一遍
 */
const hs300Inflight = new Map<string, Promise<NetValueRecord[]>>()

export async function fetchHS300History(days = 90): Promise<NetValueRecord[]> {
  const cacheKey = `hs300_history_${days}`
  const cached = cache.get<NetValueRecord[]>(cacheKey)
  if (cached) return cached

  const inflight = hs300Inflight.get(cacheKey)
  if (inflight) return inflight

  const task = loadHS300History(days, cacheKey)
  hs300Inflight.set(cacheKey, task)
  try {
    return await task
  } finally {
    hs300Inflight.delete(cacheKey)
  }
}

async function loadHS300History(days: number, cacheKey: string): Promise<NetValueRecord[]> {
  // [WHY] 使用沪深300ETF基金代码 510300（华泰柏瑞沪深300ETF）
  // 指数代码 000300 在 pingzhongdata API 上不支持，会读到上一个基金的全局变量
  const hs300Code = '510300'

  return runPingzhongSerialized(() => new Promise((resolve) => {
    // [WHY] 加载前清空全局变量，防止读到上一个基金的数据
    ; (window as any).Data_netWorthTrend = []

    const scriptId = `hs300_${Date.now()}`
    const timeout = setTimeout(() => {
      cleanup()
      console.warn('[fetchHS300History] 加载超时')
      resolve([])
    }, 15000)

    const script = document.createElement('script')
    script.id = scriptId
    script.src = `https://fund.eastmoney.com/pingzhongdata/${hs300Code}.js?v=${Date.now()}`

    script.onload = () => {
      cleanup()
      try {
        const trend = (window as any).Data_netWorthTrend || []

        if (trend.length === 0) {
          resolve([])
          return
        }

        const recentData = trend.slice(-days)

        const records: NetValueRecord[] = recentData.map((item: any) => {
          const date = new Date(item.x)
          const dateStr = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
          return {
            date: dateStr,
            netValue: item.y || 0,
            totalValue: item.y || 0,
            changeRate: item.equityReturn || 0
          }
        })

        records.reverse()

        cache.set(cacheKey, records, CACHE_TTL.NET_VALUE)
        resolve(records)
      } catch (err) {
        resolve([])
      }
    }

    script.onerror = () => {
      cleanup()
      console.warn('[fetchHS300History] 脚本加载失败')
      resolve([])
    }

    function cleanup() {
      clearTimeout(timeout)
      const s = document.getElementById(scriptId)
      if (s) document.body.removeChild(s)
    }

    document.body.appendChild(script)
  }))
}

/**
 * 获取基金基本信息（备用方案）
 * [WHY] 当天天基金API超时时，使用东方财富API获取基金名称和净值
 * [WHAT] 使用东方财富的基金详情接口
 */
export async function fetchFundBasicInfo(code: string): Promise<{
  name: string
  netValue: number
  changeRate: number
  updateTime: string
} | null> {
  const cacheKey = `basic_info_${code}`
  const cached = cache.get<{ name: string; netValue: number; changeRate: number; updateTime: string }>(cacheKey)
  if (cached) return cached

  return new Promise((resolve) => {
    const callbackName = `fbinfo_${Date.now()}_${Math.random().toString(36).slice(2)}`
    const timeout = setTimeout(() => {
      cleanup()
      resolve(null)
    }, 8000)

      ; (window as any)[callbackName] = (data: any) => {
        cleanup()
        if (!data || !data.Datas) {
          resolve(null)
          return
        }

        const d = data.Datas
        const result = {
          name: d.SHORTNAME || d.FSHORTNAME || '',
          netValue: parseFloat(d.DWJZ) || 0,
          changeRate: parseFloat(d.RZDF) || 0,
          updateTime: d.FSRQ || ''
        }

        if (result.name) {
          cache.set(cacheKey, result, CACHE_TTL.FUND_DETAIL)
        }
        resolve(result)
      }

    function cleanup() {
      clearTimeout(timeout)
      delete (window as any)[callbackName]
      const script = document.getElementById(callbackName)
      if (script) document.body.removeChild(script)
    }

    const script = document.createElement('script')
    script.id = callbackName
    // [DEPS] 东方财富基金详情接口
    script.src = `https://fundmobapi.eastmoney.com/FundMNewApi/FundMNFInfo?callback=${callbackName}&FCODE=${code}&deviceid=wap&plat=Wap&product=EFund&version=2.0.0&_=${Date.now()}`
    script.onerror = () => {
      cleanup()
      resolve(null)
    }
    document.body.appendChild(script)
  })
}

/**
 * 获取基金最新公布净值（非估值）
 * [WHY] 估值接口返回的是预估值，这个接口返回基金公司实际公布的净值
 * [HOW] 使用天天基金估值接口获取实时数据
 */
export async function fetchLatestNetValue(code: string): Promise<{
  netValue: number
  date: string
  changeRate: number
} | null> {
  // 主源：fundgz 估值接口（有实时估值 + 最新公布净值）
  initJsonpCallback()
  const result = await new Promise<{ netValue: number; date: string; changeRate: number } | null>((resolve) => {
    const scriptId = `nav_${code}_${Date.now()}`
    const timeout = setTimeout(() => {
      cleanup()
      const index = pendingNetValueRequests.findIndex(req => req.code === code)
      if (index !== -1) pendingNetValueRequests.splice(index, 1)
      resolve(null)
    }, 8000)

    pendingNetValueRequests.push({ code, resolve, reject: () => { }, timeout })

    function cleanup() {
      const script = document.getElementById(scriptId)
      if (script) document.body.removeChild(script)
    }

    const script = document.createElement('script')
    script.id = scriptId
    script.src = `https://fundgz.1234567.com.cn/js/${code}.js?rt=${Date.now()}`
    script.onerror = () => {
      cleanup()
      const index = pendingNetValueRequests.findIndex(req => req.code === code)
      if (index !== -1 && pendingNetValueRequests[index]) {
        clearTimeout(pendingNetValueRequests[index]!.timeout)
        pendingNetValueRequests.splice(index, 1)
      }
      resolve(null)
    }
    script.onload = () => {
      setTimeout(cleanup, 500)
    }
    document.body.appendChild(script)
  })

  if (result && result.netValue > 0) return result

  // Fallback：pingzhongdata 的 Data_netWorthTrend 取最新净值
  try {
    const history = await fetchNetValueHistoryFast(code, 2, true)
    const latest = history.records[0]
    if (latest && latest.netValue > 0) {
      const prev = history.records[1]
      const changeRate = prev ? ((latest.netValue - prev.netValue) / prev.netValue) * 100 : 0
      console.log(`[fetchLatestNetValue] fundgz失败，pingzhongdata fallback成功: nav=${latest.netValue}, date=${latest.date}`)
      return { netValue: latest.netValue, date: latest.date, changeRate }
    }
  } catch (e) {
    console.warn('[fetchLatestNetValue] pingzhongdata fallback也失败', e)
  }

  return null
}

// ========== 综合数据获取（多源验证） ==========

/**
 * 基金综合数据（多源验证后的准确数据）
 */
export interface FundAccurateData {
  code: string
  name: string
  // 公布净值（基金公司官方，最准确）
  nav: number
  navDate: string
  navChange: number
  // 估算净值（交易时间内参考）
  estimate: number
  estimateTime: string
  estimateChange: number
  // 推荐使用值（自动选择最准确的）
  currentValue: number
  dayChange: number
  // [WHAT] currentValue 里装的到底是净值还是估值
  // [WHY] 不能由 dataSource 反推 —— dataSource 是四值枚举，'fallback' / 'local_cache'
  //       两个分支塞进 currentValue 的其实是净值（dwjz / 本地净值映射），按
  //       `dataSource === 'nav'` 推导会得到 false，导致 UI 把净值显示成「估值」、
  //       交易弹窗把成交价标成 isEstimate。
  //       所以 isNav 必须在每个 currentValue 赋值点显式设置，与值绑定。
  // [USAGE] UI 的「净 / 估」文案、交易弹窗基准类型一律读这个字段，不要读 dataSource。
  isNav: boolean
  // 数据源状态
  // [DEPRECATED] 仅用于日志排查，禁止参与任何判断。要看「是不是净值」读 isNav，
  //              要看「净值是不是今天的」读 navIsCurrent。
  dataSource: 'nav' | 'estimate' | 'fallback' | 'local_cache'
  // [WHAT] navDate 是否就是「当前应该拿到的那一期净值」（今天，或 QDII 的前一工作日）
  // [WHY] dataSource 表示「currentValue 用的是哪类数据」，不能反过来推断净值是否已更新：
  //       盘前/非交易日回退到旧净值时 dataSource 也是 'nav'，但那一期净值并不属于今天。
  //       调用方要用「今天的交易能不能用这个净值确认」就必须看这个字段。
  navIsCurrent: boolean
  updateTime: string
}

// ========== 最新净值「已更新但 0%」复核 ==========
// [WHAT] 东财 pingzhongdata 的 Data_netWorthTrend 有两个已知缺陷：
//   1) x 时间戳系统性比官方净值日期早一个交易日（实测 016702 最新点 x=2026-11-26，
//      官方 f10/lsjz 的 FSRQ=2026-11-27，两条记录的净值完全相同）；
//   2) QDII 新净值刚公布时官方 JZZZL 为空，pingzhongdata 把 equityReturn 写成 0，
//      于是持仓页出现「基金名已变黄（isUpdated=true）但当日涨幅 0.00%」。
//      实测 2026-11-30 晚：016702/016701/018147/539002 最新一期 JZZZL 均为空。
// [WHY] 先从 pingzhongdata 自己相邻两期净值反算涨幅（零依赖，手机局域网 IP / 已部署域名同样生效）；
//       再尽力用官方 f10/lsjz JSONP 复核净值日期与 JZZZL。该接口按 Referer 放行，
//       只在 localhost / capacitor://localhost / 东财域名有效，局域网 IP 或部署域名会被拒，
//       因此它只能作为「额外校正」——失败时必须保留本地反算结果，绝不能回退回 0%。
// [SCOPE] 不改 pingzhongdata 主链路；官方接口失败/超时时使用本地反算结果。
const OFFICIAL_NAV_TTL = 10 * 60 * 1000
const officialNavPending = new Map<string, Promise<NetValueRecord[]>>()

function fetchOfficialNavRecords(code: string): Promise<NetValueRecord[]> {
  const cacheKey = `officialnav_${code}`
  const cached = cache.get<NetValueRecord[]>(cacheKey)
  if (cached) return Promise.resolve(cached)

  const pending = officialNavPending.get(code)
  if (pending) return pending

  const task = fetchNetValueHistory(code, 5).then(records => {
    if (records.length > 0) cache.set(cacheKey, records, OFFICIAL_NAV_TTL)
    return records
  }).finally(() => {
    officialNavPending.delete(code)
  })
  officialNavPending.set(code, task)
  return task
}

async function reconcileSuspiciousNavChange(code: string, history: NetValueHistoryResult, isQDII: boolean): Promise<NetValueHistoryResult> {
  const records = history.records
  if (records.length === 0 || !(records[0].netValue > 0)) return history
  const latest = records[0]
  const prev = records[1]
  if (!prev || !(prev.netValue > 0)) return history

  const signedDelta = (latest.netValue - prev.netValue) / prev.netValue * 100
  // [核心修复] 涨幅为 0 但净值明显变化 = 东财把空 JZZZL 写成了 equityReturn=0。
  // 先用主链路自己的两期净值反算，不依赖任何额外接口。
  const suspicious = !(Math.abs(latest.changeRate) > 0) && Math.abs(signedDelta) > 0.01
  const localFixed: NetValueHistoryResult = suspicious
    ? { ...history, records: [{ ...latest, changeRate: Math.round(signedDelta * 100) / 100 }, ...records.slice(1)] }
    : history

  // [FIX] 官方接口不可用时（手机局域网 IP / 部署域名会被 Referer 拒），
  // 对「可疑的新 QDII 净值」把早一天的主链路日期顺延一个工作日，
  // 否则 isNavUpToDate 会判未更新 → 名字由黄变灰，且快路径反复重拉。
  const fallbackFixed: NetValueHistoryResult = (isQDII && suspicious && !isNavUpToDate({
    nav: latest.netValue,
    navDate: latest.date,
    isQDII: true
  }))
    ? { ...localFixed, records: [{ ...localFixed.records[0], date: getNextWorkdaySync(latest.date) }, ...localFixed.records.slice(1)] }
    : localFixed

  // QDII 一律再尝试官方复核（顺带修正早一天的净值日期）；普通基金只在可疑情形复核。
  if (!isQDII && !suspicious) return fallbackFixed

  try {
    const official = await fetchOfficialNavRecords(code)
    if (official.length === 0 || !(official[0].netValue > 0)) return fallbackFixed
    // 官方日期反而更旧时不覆盖，避免把更新的净值回退成旧一期
    if (official[0].date < latest.date) return fallbackFixed

    const fixed = official.map((record, i) => {
      const next = official[i + 1]
      let changeRate = record.changeRate
      if (!(Math.abs(changeRate) > 0) && next && next.netValue > 0 && record.netValue > 0) {
        const computed = (record.netValue - next.netValue) / next.netValue * 100
        // [WHY] 只补「明显变化」的缺失涨幅；净值未变（或分红导致的小数误差）保持 0，
        //       不拿反算值伪造涨幅
        if (Math.abs(computed) > 0.005) changeRate = Math.round(computed * 100) / 100
      }
      return { ...record, changeRate }
    })
    return { records: fixed, fundName: history.fundName }
  } catch {
    // [关键] 官方接口被 Referer 拒绝 / 超时：保留本地反算 + 日期顺延结果，
    // 绝不能 return history 把 0% 放回去
    return fallbackFixed
  }
}

/**
 * 获取基金准确数据（多源验证）
 * [WHY] 同时从估值和净值接口获取，交叉验证确保准确
 * [WHAT] 优先使用公布净值（收盘后），交易时间内使用估值
 * [NOTE] 估值接口和净值接口是同一个 URL，只请求一次
 * @param code 基金代码
 * @param isQDII 是否是QDII基金
 * @param forceRefresh 是否强制刷新（忽略缓存）
 */
export async function fetchFundAccurateData(code: string, isQDII: boolean = false, forceRefresh: boolean = false): Promise<FundAccurateData> {
  // [WHY] 这里不做整体缓存：result 的 currentValue / dataSource 依赖「当前是否盘中、
  //       净值是否已发布」这类实时判断，整体缓存会把过期的判定结果返回给调用方
  //       （例如 15:00 前后跨越收盘、或净值刚发布的那 30 秒）。
  //       真正的缓存命中由下面两个子函数各自负责。

  // [WHAT] 获取估值数据和历史净值数据
  const [estimateData, historyResult] = await Promise.all([
    fetchFundEstimateFast(code, forceRefresh).catch(() => null),
    fetchNetValueHistoryFast(code, 2, forceRefresh).catch(() => ({ records: [], fundName: '' }))  // 只获取最近 2 天的净值
  ])

  // [FIX 2026-11-30] 若最新一期涨幅为 0 但净值明显变化（QDII 新净值刚公布时 JZZZL 为空），
  // 用官方 lsjz 复核净值日期与涨幅，修掉「黄色已更新 + 0.00%」
  const accurateHistory = await reconcileSuspiciousNavChange(code, historyResult, isQDII)

  // [DEBUG] 打印获取到的数据
  // console.log('基金数据:', {
  //   code,
  //   isQDII,
  //   estimateData,
  //   historyResult
  // })

  const now = new Date()
  // [WHAT] 自然日。本文件所有日期判断都用自然日；
  //        「9 点前归属上一交易日」那个宽限期是进度条专属的（getProgressDateStr），不在这里用。
  const today = getCalendarDateStr(now)
  const currentHour = now.getHours()
  const currentMinute = now.getMinutes()

  // [WHAT] 判断是否在交易时间
  const dayOfWeek = now.getDay()
  // [WHAT] 判断是否是交易日：周一到周五且不是节假日
  const isWeekday = dayOfWeek >= 1 && dayOfWeek <= 5 && !isHolidaySync(today)
  const isTradingHours = (currentHour === 9 && currentMinute >= 30) ||
    (currentHour > 9 && currentHour < 11) ||
    (currentHour === 11 && currentMinute <= 30) ||
    (currentHour >= 13 && currentHour < 15)
  const inTradingTime = isWeekday && isTradingHours

  // [WHAT] 估值可用窗口：交易日且已过开盘（>= 9:30）
  // [WHY] 估值（fundgz）从开盘起就代表「当天」净值：盘中、午休、盘后净值公布前都属于当天，都应取估值；
  //       只有盘前（< 9:30，含凌晨/清晨）还没有「当天」估值，此时缓存里的 estimate 是上一交易日的盘中快照，
  //       必须回退上一期净值（否则复现 Request 7 凌晨 -0.08% 盖掉 -3.77% 真净值的事故）。
  //       净值公布后由上面 isNavUpdated 分支优先用净值，本窗口只在「净值未更新」时生效。
  const estimateWindow = isWeekday && (currentHour > 9 || (currentHour === 9 && currentMinute >= 30))

  // console.log(`[交易时间判断] ${code}: dayOfWeek=${dayOfWeek}, isWeekday=${isWeekday}, currentHour=${currentHour}, currentMinute=${currentMinute}, isTradingHours=${isTradingHours}, inTradingTime=${inTradingTime}`)

  // [WHAT] 从历史净值中提取最新净值（第一个点是最新的）
  const historyData = accurateHistory.records || []
  const latestNav = historyData.length > 0 ? historyData[0] : null
  const navData = latestNav ? {
    netValue: latestNav.netValue,
    date: latestNav.date,
    changeRate: latestNav.changeRate
  } : null

  // [WHAT] 构建结果，优先使用历史净值中的基金名称
  const result: FundAccurateData = {
    code,
    name: estimateData?.name || accurateHistory.fundName || '',
    nav: navData?.netValue || 0,
    navDate: navData?.date || '',
    navChange: navData?.changeRate || 0,
    estimate: parseFloat(estimateData?.gsz || '0') || 0,
    estimateTime: estimateData?.gztime || '',
    estimateChange: parseFloat(estimateData?.gszzl || '0') || 0,
    currentValue: 0,
    dayChange: 0,
    isNav: false,
    dataSource: 'fallback',
    navIsCurrent: false,
    updateTime: now.toISOString()
  }

  // [WHAT] 智能选择最准确的数据
  // 统一使用历史净值，确保导入和刷新使用相同的数据源和日期

  // console.log('日期判断:', {
  //   code,
  //   today,
  //   navDate: navData?.date,
  //   nav: result.nav,
  //   navChange: result.navChange,
  //   estimate: result.estimate,
  //   estimateChange: result.estimateChange
  // })

  // [WHAT] 判断净值是否已更新
  // [WHY] 与 holding.ts 的 isUpdated 共用 utils/navDate.ts 的 isNavUpToDate，避免两份公式各自漂移
  // [WHAT] 自然日口径：今天的净值出来了吗
  const isNavUpdated = isNavUpToDate({ nav: result.nav, navDate: result.navDate, isQDII, today })
  // [WHAT] 交易守卫口径，同样是自然日
  // [WHY] 上游 Detail.vue / TradeCenter.vue 靠 navIsCurrent 决定「要不要把今天的交易恢复成 estimated」。
  //       这里若误用进度条口径（9 点前归属上一交易日），早上 navIsCurrent 会恒为 true，
  //       守卫被跳过，而 updateTradesByCode 对 estimated 交易无条件确认 →
  //       今天 08:00 的单被 T-1 的净值确认掉，份额算错。
  result.navIsCurrent = isNavUpToDate({ nav: result.nav, navDate: result.navDate, isQDII, today })

  // console.log(`[数据源判断] ${code}: isWeekday=${isWeekday}, isNavUpdated=${isNavUpdated}, navDate=${result.navDate}, today=${today}, isQDII=${isQDII}`)
  // console.log(`[数据源判断] ${code}: estimate=${result.estimate}, estimateChange=${result.estimateChange}, estimateTime=${result.estimateTime}`)

  // [FIX] 根据是否是交易日和净值是否已更新来决定使用估值还是净值
  // [WHY] 交易日：净值已更新用净值，净值未更新用估值
  //       非交易日：使用最新净值
  if (isWeekday && isNavUpdated) {
    // [WHAT] 交易日 + 净值已更新，使用净值
    result.currentValue = result.nav
    result.dayChange = result.navChange
    result.isNav = true
    result.dataSource = 'nav'
  } else if (isWeekday && estimateWindow && result.estimate > 0) {
    // [WHAT] 交易日 + 已过开盘（>= 9:30，含午休/盘后净值公布前）+ 净值未更新，使用实时估值
    // [FIX] 估值窗口 = 交易日且 >= 9:30（市场开盘），覆盖盘中、午休、盘后净值公布前；
    //       只有盘前（< 9:30，含凌晨/清晨）才回退上一期净值——因为那时还没有「当天」估值，
    //       缓存里的 estimate 是上一交易日的盘中快照，拿它当今日涨跌幅会盖掉最新公布的净值。
    //       典型事故：2026-09-16 凌晨 024239 最新真净值 -3.77%（QDII 延迟发布、9/14 那期），
    //       曾被上一交易日盘中估算 -0.08% 覆盖，全景持仓错显。净值一旦公布，上面 isNavUpdated 分支优先用净值。
    result.currentValue = result.estimate
    // [FIX] 使用最新净值作为基准计算涨跌幅，而不是依赖API的estimateChange
    if (result.nav > 0) {
      result.dayChange = ((result.estimate - result.nav) / result.nav) * 100
    } else {
      result.dayChange = result.estimateChange
    }
    result.isNav = false
    result.dataSource = 'estimate'
  } else if (isWeekday && !isNavUpdated && result.nav > 0) {
    // [FIX] 交易日 + 净值未更新 + 无估值
    // [WHY] 交易时间内估值获取失败时，不能用旧净值覆盖 currentValue
    //       否则会导致市值从 21.6W 变成 17W（用旧净值 2.62 代替估值 3.19）
    //       设置 currentValue=0 让 updateHoldingWithAccurateData 跳过更新，保持之前的数据
    if (inTradingTime) {
      console.log(`[fetchFundAccurateData] ${code} 交易时间内估值失败，跳过更新保持之前数据`)
      result.currentValue = 0
      result.dayChange = 0
      result.isNav = false
      result.dataSource = 'fallback'
    } else {
      // 非交易时间（如盘前），使用上一个净值
      result.currentValue = result.nav
      result.dayChange = result.navChange
      result.isNav = true
      // [FIX] 这里用的是净值，dataSource 必须标 'nav' 而不是 'estimate'
      // [WHY] 下游靠 dataSource 决定 UI 文案（Detail「净值/估值涨幅」、全景页「净/估」角标）
      //       和交易弹窗的成交价基准类型。标成 'estimate' 会让净值被当成估值显示和参与判断。
      //       [NOTE] 新代码请读 isNav，这里保留 dataSource 只为兼容旧调用方。
      result.dataSource = 'nav'
    }
  } else if (result.nav > 0) {
    // [WHAT] 非交易日，使用最新净值
    result.currentValue = result.nav
    result.dayChange = result.navChange
    result.isNav = true
    result.dataSource = 'nav'
  } else if (result.estimate > 0) {
    // [EDGE] 无净值但有估值，使用估值
    result.currentValue = result.estimate
    result.dayChange = result.estimateChange
    result.isNav = false
    result.dataSource = 'estimate'
  } else {
    // [EDGE] 无数据可用，按优先级尝试多个fallback
    // 1. 使用estimateData中的dwjz（当前净值）
    const dwjz = parseFloat(estimateData?.dwjz || '0')
    if (dwjz > 0) {
      result.currentValue = dwjz
      result.dayChange = 0
      // [FIX] dwjz 是「单位净值」，是净值不是估值。
      //       dataSource 这里是 'fallback'，若按 `dataSource === 'nav'` 推 isNav 会错标成估值。
      result.isNav = true
      result.dataSource = 'fallback'
    } else {
      // [FIX] 2. 使用localStorage中保存的净值映射（用于跨设备恢复）
      // [WHY] 走 getFundNetValues() 而不是硬编码 'fund_net_values'，
      //       避免 key 与 STORAGE_KEYS 漂移（fund_t_trades 就是因为 key 不在白名单被误删的）
      try {
        const netValues = getFundNetValues()
        if (netValues[code] && netValues[code] > 0) {
          result.currentValue = netValues[code]
          result.dayChange = 0
          // [FIX] 本地存的也是净值，同理必须显式标 isNav = true
          result.isNav = true
          result.dataSource = 'local_cache'
        }
      } catch (e) {
        // 静默失败
      }
    }
  }

  return result
}

/**
 * 批量获取准确数据
 */
export async function fetchFundAccurateBatch(codes: string[]): Promise<Map<string, FundAccurateData>> {
  const results = new Map<string, FundAccurateData>()

  await Promise.all(codes.map(async code => {
    try {
      const data = await fetchFundAccurateData(code)
      results.set(code, data)
    } catch {
      // 静默失败
    }
  }))

  return results
}

// ========== K线数据（简化版，不需要复杂的OHLC模拟） ==========

export interface SimpleKLineData {
  time: string
  value: number
  change: number
  volume?: number  // 可选的成交量字段
}

/**
 * 获取简化K线数据（直接使用净值，不模拟OHLC）
 */
export async function fetchSimpleKLineData(code: string, days = 60): Promise<SimpleKLineData[]> {
  const cacheKey = `kline_${code}_${days}`
  const cached = cache.get<SimpleKLineData[]>(cacheKey)
  if (cached) return cached

  const historyResult = await fetchNetValueHistoryFast(code, days)
  const history = historyResult.records || []

  // 转换为K线格式（按时间正序）
  const klineData = history
    .map(item => ({
      time: item.date,
      value: item.netValue,
      change: item.changeRate
    }))
    .reverse()

  cache.set(cacheKey, klineData, CACHE_TTL.NET_VALUE)
  return klineData
}

// ========== 阶段涨幅（直接计算，不依赖外部API） ==========

export interface PeriodReturn {
  period: string
  label: string
  days: number
  change: number
}

/**
 * 计算阶段涨幅（从历史净值直接计算）
 */
export async function calculatePeriodReturns(code: string): Promise<PeriodReturn[]> {
  const cacheKey = `period_${code}`
  const cached = cache.get<PeriodReturn[]>(cacheKey)
  if (cached) return cached

  // 获取足够长的历史数据
  const historyResult = await fetchNetValueHistoryFast(code, 400)
  const history = historyResult.records || []
  if (history.length < 2) return []

  const latest = history[0]!

  // [EDGE] 如果最新净值为0或无效，跳过计算
  if (!latest || latest.netValue <= 0) {
    return []
  }

  const results: PeriodReturn[] = []

  const periods = [
    { period: 'Z', label: '近1周', days: 7 },
    { period: 'Y', label: '近1月', days: 30 },
    { period: '3Y', label: '近3月', days: 90 },
    { period: '6Y', label: '近6月', days: 180 },
    { period: '1N', label: '近1年', days: 365 },
  ]

  for (const p of periods) {
    // 找到对应日期的净值
    const targetDate = new Date()
    targetDate.setDate(targetDate.getDate() - p.days)

    // 找最接近的历史记录
    let found: NetValueRecord | null = null
    for (const record of history) {
      const recordDate = new Date(record.date)
      if (recordDate <= targetDate) {
        found = record
        break
      }
    }

    if (found && found.netValue > 0) {
      const change = ((latest.netValue - found.netValue) / found.netValue) * 100
      results.push({
        period: p.period,
        label: p.label,
        days: p.days,
        change: parseFloat(change.toFixed(2))
      })
    }
  }

  cache.set(cacheKey, results, CACHE_TTL.NET_VALUE)
  return results
}

// ========== 大盘指数（简化版） ==========

export interface MarketIndexSimple {
  code: string
  name: string
  current: number
  change: number
  changePercent: number
}

/**
 * 获取大盘指数
 * [WHAT] 上证指数、深证成指、创业板指、沪深300
 */
export async function fetchMarketIndicesFast(): Promise<MarketIndexSimple[]> {
  const cacheKey = 'market_indices'
  const cached = cache.get<MarketIndexSimple[]>(cacheKey)
  if (cached) return cached

  // [WHAT] 腾讯行情代码
  const tencentCodes = [
    { code: 'sh000001', name: '上证指数' },
    { code: 'sz399001', name: '深证成指' },
    { code: 'sz399006', name: '创业板指' },
    { code: 'sh000300', name: '沪深300' },
  ]

  try {
    const results = await new Promise<MarketIndexSimple[]>((resolve, reject) => {
      const scriptId = '__market_indices_fast_' + Date.now()
      const codes = tencentCodes.map(i => i.code).join(',')
      const url = 'https://qt.gtimg.cn/q=' + codes
      const script = document.createElement('script')
      script.id = scriptId
      script.src = url
      script.async = true

      const timeout = setTimeout(() => {
        cleanup()
        reject(new Error('超时'))
      }, 8000)

      const cleanup = () => {
        clearTimeout(timeout)
        const s = document.getElementById(scriptId)
        if (s) {
          s.removeEventListener('load', onLoad)
          s.removeEventListener('error', onError)
          if (s.parentNode) s.parentNode.removeChild(s)
        }
      }

      const onLoad = () => {
        cleanup()
        const list: MarketIndexSimple[] = []
        tencentCodes.forEach(({ code, name }) => {
          const varName = 'v_' + code
          const data = (window as any)[varName]
          if (!data) { delete (window as any)[varName]; return }
          delete (window as any)[varName]

          const parts = data.replace(/^.*?"/, '').replace(/";?\s*$/, '').split('~')
          if (parts.length < 5) return

          const current = parseFloat(parts[3]) || 0
          const prevClose = parseFloat(parts[4]) || 0
          const change = current > 0 && prevClose > 0 ? current - prevClose : 0
          const changePercent = prevClose > 0 ? (change / prevClose) * 100 : 0

          if (current <= 0) return

          list.push({
            code: code.slice(2),
            name,
            current,
            change,
            changePercent
          })
        })
        resolve(list)
      }

      const onError = () => {
        cleanup()
        reject(new Error('加载失败'))
      }

      script.addEventListener('load', onLoad)
      script.addEventListener('error', onError)
      document.head.appendChild(script)
    })

    cache.set(cacheKey, results, CACHE_TTL.MARKET_INDEX)
    return results
  } catch {
    return []
  }
}

// ========== 指数分时数据 API ==========
// [WHY] 全景大屏顶部指数块点击展开后需展示当天分时曲线。基金分时接口(fundgz)只适用基金，
//       不适用指数；改用东方财富 trends2(push2his) 接口，支持 cb JSONP（规避跨域），
//       单次请求即可拿到 时间/开/收/高/低/量/额/均价。昨收基准线由调用方用 当前价/(1+涨跌幅) 推算。
// [WHAT] 仅 A 股指数有分时数据，这里维护 指数代码(去市场前缀) -> 东方财富 secid 映射。

export interface IndexTimeSharePoint {
  time: string      // "09:30"
  price: number     // 收盘价（分时主线）
  avgPrice: number  // 均价（均价线）
}

export interface IndexTimeShare {
  code: string
  name: string
  preClose: number
  points: IndexTimeSharePoint[]
}

const INDEX_SECID_MAP: Record<string, string> = {
  '000001': '1.000001', // 上证指数
  '000300': '1.000300', // 沪深300
  '399006': '0.399006', // 创业板指
  '399001': '0.399001', // 深证成指
  '000688': '1.000688', // 科创50
}

/** 指数代码(去市场前缀) -> 东方财富 secid；非 A 股指数返回 null（无分时数据） */
export function getIndexSecid(code: string): string | null {
  return INDEX_SECID_MAP[code] ?? null
}

const indexTimeShareCache: Map<string, { data: IndexTimeShare; ts: number }> = new Map()
const indexTimeShareInflight: Map<string, Promise<IndexTimeShare>> = new Map()

/**
 * 单次 JSONP 请求（东方财富 trends2）。失败/无数据返回空 points。
 */
function requestIndexTimeShare(secid: string, code: string, name: string, preClose: number): Promise<IndexTimeShare> {
  const empty: IndexTimeShare = { code, name, preClose, points: [] }
  return new Promise((resolve) => {
    const callbackName = `idx_ts_${Date.now()}_${Math.random().toString(36).slice(2)}`
    const timeout = setTimeout(() => { cleanup(); resolve(empty) }, 10000)

    const cleanup = () => {
      clearTimeout(timeout)
      delete (window as any)[callbackName]
      const s = document.getElementById(callbackName)
      if (s && s.parentNode) s.parentNode.removeChild(s)
    }

    ;(window as any)[callbackName] = (data: any) => {
      cleanup()
      const trends: string[] | undefined = data?.data?.trends
      if (!Array.isArray(trends)) { resolve(empty); return }
      // 字段顺序(fields2)：时间,开,收,高,低,成交量,成交额,均价
      const points: IndexTimeSharePoint[] = trends.map((row: string) => {
        const parts = row.split(',')
        const ts = parts[0] ?? ''                  // "2026-10-19 09:30"
        const t = ts.length >= 16 ? ts.slice(11, 16) : ''  // "09:30"
        return {
          time: t,
          price: parseFloat(parts[2]) || 0,        // f53 收盘
          avgPrice: parseFloat(parts[7]) || 0      // f58 均价
        }
      }).filter(p => p.price > 0)
      resolve({ code, name, preClose, points })
    }

    const script = document.createElement('script')
    script.id = callbackName
    // [DEPS] 东方财富分时接口（push2his），cb 参数走 JSONP，规避跨域
    script.src = `https://push2his.eastmoney.com/api/qt/stock/trends2/get?secid=${secid}&fields1=f1,f2,f3,f7&fields2=f51,f52,f53,f54,f55,f56,f57,f58&iscr=0&ndays=1&cb=${callbackName}`
    script.onerror = () => { cleanup(); resolve(empty) }
    document.head.appendChild(script)
  })
}

/**
 * 获取指数当日分时数据（带 15s 缓存 + 失败重试 + 并发去重）
 * [WHY] 东方财富接口偶发失败；并发去重避免刷新与点击同时发请求，重试抵消瞬时失败，
 *       调用方在刷新时「保留旧曲线、仅在拿到非空数据才更新」，从而避免空白闪烁。
 * @param code 指数代码（如 000001）
 * @param name 指数名称
 * @param preClose 昨收价（用于分时图基准线；调用方用 当前价/(1+涨跌幅) 推算）
 */
export async function fetchIndexTimeShare(
  code: string,
  name: string,
  preClose: number
): Promise<IndexTimeShare> {
  const secid = getIndexSecid(code)
  const empty: IndexTimeShare = { code, name, preClose, points: [] }
  if (!secid) return empty

  const cached = indexTimeShareCache.get(secid)
  if (cached && Date.now() - cached.ts < 15000) return cached.data

  // 同一 secid 同时只发一次请求，其余调用复用该 Promise
  const inflight = indexTimeShareInflight.get(secid)
  if (inflight) return inflight

  const run = async (): Promise<IndexTimeShare> => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await requestIndexTimeShare(secid, code, name, preClose)
      if (res.points.length > 0) {
        indexTimeShareCache.set(secid, { data: res, ts: Date.now() })
        return res
      }
      if (attempt < 2) await new Promise(r => setTimeout(r, 700)) // 失败重试
    }
    return empty
  }

  const p = run()
  indexTimeShareInflight.set(secid, p)
  try {
    return await p
  } finally {
    indexTimeShareInflight.delete(secid)
  }
}

// ========== 基金排行榜（新接口） ==========

export interface FundRankItemSimple {
  code: string
  name: string
  netValue: number
  dayChange: number
}

/**
 * 获取基金排行榜（使用push2接口）
 * @param order 排序方向：1（降序/涨幅榜）、0（升序/跌幅榜）
 * @param pageSize 返回数量
 */
// ========== 基金经理信息 ==========

export interface FundManagerInfo {
  name: string           // 经理姓名
  photo: string          // 头像URL
  workTime: string       // 从业时间
  fundSize: string       // 管理规模
  bestReturn: string     // 最佳回报
  experience: string     // 简介
  funds: {               // 管理的基金
    code: string
    name: string
    type: string
    size: string
    returnRate: string   // 任职回报
    startDate: string    // 任职日期
  }[]
}

/**
 * 获取基金经理信息
 * [WHY] 从天天基金 pingzhongdata 提取经理数据
 */
export async function fetchFundManagerInfo(fundCode: string): Promise<FundManagerInfo | null> {
  const cacheKey = `manager_${fundCode}`
  const cached = cache.get<FundManagerInfo>(cacheKey)
  if (cached) return cached

  return new Promise((resolve) => {
    const scriptId = `manager_${fundCode}_${Date.now()}`
    const timeout = setTimeout(() => {
      cleanup()
      resolve(null)
    }, 15000)

    const script = document.createElement('script')
    script.id = scriptId
    script.src = `https://fund.eastmoney.com/pingzhongdata/${fundCode}.js?v=${Date.now()}`

    script.onload = () => {
      cleanup()
      try {
        // [WHAT] 解析经理数据
        const managerData = (window as any).Data_currentFundManager || []

        if (managerData.length === 0) {
          resolve(null)
          return
        }

        // [WHY] 通常取第一个经理（主要管理人）
        const main = managerData[0]

        // [WHAT] 安全提取最佳回报
        // [EDGE] profit 是复杂对象: { series: [{ data: [{ y: 99.13 }] }] }
        // 其中 data[0].y 是任期收益
        let bestReturn = '--'
        if (main.profit && typeof main.profit === 'object') {
          try {
            const val = main.profit.series?.[0]?.data?.[0]?.y
            if (val !== undefined && val !== null) {
              bestReturn = `${val.toFixed(2)}%`
            }
          } catch {
            bestReturn = '--'
          }
        }

        // [WHAT] 提取经理能力评估信息
        // [EDGE] power 包含能力雷达图数据
        let experience = ''
        if (main.power?.categories && main.power?.data) {
          // 组合能力评估为简要说明
          const abilities = main.power.categories.map((cat: string, i: number) =>
            `${cat}: ${main.power.data[i]?.toFixed?.(1) || main.power.data[i] || '--'}分`
          ).join('、')
          experience = `综合能力评分 ${main.power.avr || '--'}。${abilities}`
        }

        const manager: FundManagerInfo = {
          name: main.name || '未知',
          photo: main.pic || '',
          workTime: main.workTime || '--',
          fundSize: main.fundSize || '--',
          bestReturn,
          experience,
          // [EDGE] pingzhongdata 不包含基金列表，受 CORS 限制暂无法获取
          funds: []
        }

        cache.set(cacheKey, manager, CACHE_TTL.FUND_INFO)
        resolve(manager)
      } catch (err) {
        resolve(null)
      }
    }

    script.onerror = () => {
      cleanup()
      resolve(null)
    }

    function cleanup() {
      clearTimeout(timeout)
      const s = document.getElementById(scriptId)
      if (s) document.body.removeChild(s)
    }

    document.body.appendChild(script)
  })
}

export async function fetchFundRankingFast(
  order: 1 | 0 = 1,
  pageSize = 30
): Promise<FundRankItemSimple[]> {
  const cacheKey = `ranking_${order}_${pageSize}`
  const cached = cache.get<FundRankItemSimple[]>(cacheKey)
  if (cached) return cached

  // [WHAT] 使用 fund.eastmoney.com JSONP 接口（非 push2）
  return new Promise((resolve) => {
    const callbackName = `rank_fast_${Date.now()}_${Math.random().toString(36).slice(2)}`
    const sortType = 'r'
    const orderStr = order === 1 ? 'desc' : 'asc'
    const url = `https://fund.eastmoney.com/data/rankhandler.aspx?op=ph&dt=kf&ft=all&rs=&gs=0&sc=${sortType}&st=${orderStr}&pi=1&pn=${pageSize}&dx=1&callback=${callbackName}&_=${Date.now()}`

    const timeout = setTimeout(() => {
      cleanup()
      resolve([])
    }, 15000)

      ; (window as any)[callbackName] = (data: any) => {
        cleanup()
        if (!data || !data.Data) {
          resolve([])
          return
        }

        const items: FundRankItemSimple[] = data.Data.map((item: string) => {
          const parts = item.split(',')
          return {
            code: parts[0] || '',
            name: parts[1] || '',
            netValue: parseFloat(parts[4] ?? '0') || 0,
            dayChange: parseFloat(parts[6] ?? '0') || 0
          }
        })

        cache.set(cacheKey, items, 30000)
        resolve(items)
      }

    function cleanup() {
      clearTimeout(timeout)
      delete (window as any)[callbackName]
      const script = document.getElementById(callbackName)
      if (script) document.body.removeChild(script)
    }

    const script = document.createElement('script')
    script.id = callbackName
    script.src = url
    script.onerror = () => {
      cleanup()
      resolve([])
    }
    document.body.appendChild(script)
  })
}

// ========== 经理业绩走势 ==========

export interface ManagerProfitPoint {
  date: string      // 日期 YYYY-MM-DD
  profit: number    // 累计收益率%
}

/**
 * 获取经理任职期间业绩走势
 * [WHY] 展示经理管理该基金的累计收益曲线
 * [HOW] 从 pingzhongdata.js 获取 Data_grandTotal（累计收益走势）
 */
export async function fetchManagerProfit(fundCode: string): Promise<ManagerProfitPoint[]> {
  const cacheKey = `manager_profit_${fundCode}`
  const cached = cache.get<ManagerProfitPoint[]>(cacheKey)
  if (cached) return cached

  return new Promise((resolve) => {
    const scriptId = `mprofit_${fundCode}_${Date.now()}`
    const timeout = setTimeout(() => {
      cleanup()
      resolve([])
    }, 10000)

    const script = document.createElement('script')
    script.id = scriptId
    script.src = `https://fund.eastmoney.com/pingzhongdata/${fundCode}.js?v=${Date.now()}`

    script.onload = () => {
      cleanup()

      try {
        // [WHAT] Data_grandTotal 格式: [[timestamp, value], ...]
        // 表示累计收益率走势
        const grandTotal = (window as any).Data_grandTotal || []

        if (!Array.isArray(grandTotal) || grandTotal.length === 0) {
          resolve([])
          return
        }

        // [WHAT] 转换为日期-收益率格式
        // [EDGE] 数据量可能很大，采样到最多200个点
        const step = Math.max(1, Math.floor(grandTotal.length / 200))
        const result: ManagerProfitPoint[] = []

        for (let i = 0; i < grandTotal.length; i += step) {
          const item = grandTotal[i]
          if (Array.isArray(item) && item.length >= 2) {
            const date = new Date(item[0])
            result.push({
              date: `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`,
              profit: item[1] || 0
            })
          }
        }

        // [EDGE] 确保包含最后一个点
        const last = grandTotal[grandTotal.length - 1]
        const lastResult = result[result.length - 1]
        if (last && lastResult && lastResult.date !== new Date(last[0]).toISOString().split('T')[0]) {
          const date = new Date(last[0])
          result.push({
            date: `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`,
            profit: last[1] || 0
          })
        }

        cache.set(cacheKey, result, CACHE_TTL.NET_VALUE)
        resolve(result)
      } catch {
        resolve([])
      }
    }

    script.onerror = () => {
      cleanup()
      resolve([])
    }

    function cleanup() {
      clearTimeout(timeout)
      const s = document.getElementById(scriptId)
      if (s) document.body.removeChild(s)
    }

    document.body.appendChild(script)
  })
}

// ========== 全球指数 ==========

/**
 * 全球指数数据结构
 */
export interface GlobalIndex {
  name: string
  code: string
  price: number
  change: number
  changePercent: number
  region: 'cn' | 'hk' | 'us' | 'eu' | 'asia'
}

/**
 * 获取全球主要指数行情（腾讯行情接口）
 * [WHY] push2.eastmoney.com 不稳定，改用 qt.gtimg.cn 接口
 * [DEPS] 通过动态 script 标签加载 JSONP 响应
 */
export async function fetchGlobalIndices(): Promise<GlobalIndex[]> {
  const cacheKey = 'global_indices'
  const cached = cache.get<GlobalIndex[]>(cacheKey)
  if (cached) return cached

  // [WHAT] 腾讯行情代码映射
  // PC 端显示日经指数（通过 push2delay 获取），移动端显示国企指数
  const mobile = isMobile()
  const tencentIndices = [
    { code: 'sh000001', name: '上证指数', region: 'cn' as const },
    { code: 'sz399001', name: '深证成指', region: 'cn' as const },
    { code: 'sz399006', name: '创业板指', region: 'cn' as const },
    { code: 'hkHSI', name: '恒生指数', region: 'hk' as const },
    ...(mobile
      ? [{ code: 'hkHSCEI', name: '国企指数', region: 'hk' as const }]
      : []),
    { code: 'hkHSTECH', name: '恒生科技', region: 'hk' as const },
    { code: 'usDJI', name: '道琼斯', region: 'us' as const },
    { code: 'usIXIC', name: '纳斯达克', region: 'us' as const },
    { code: 'usINX', name: '标普500', region: 'us' as const },
  ]

  try {
    const results = await new Promise<GlobalIndex[]>((resolve, reject) => {
      const scriptId = '__global_index_' + Date.now()
      const codes = tencentIndices.map(i => i.code).join(',')
      const url = 'https://qt.gtimg.cn/q=' + codes
      const script = document.createElement('script')
      script.id = scriptId
      script.src = url
      script.async = true

      const timeout = setTimeout(() => {
        cleanup()
        reject(new Error('腾讯行情接口超时'))
      }, 8000)

      const cleanup = () => {
        clearTimeout(timeout)
        const s = document.getElementById(scriptId)
        if (s) {
          s.removeEventListener('load', onLoad)
          s.removeEventListener('error', onError)
          if (s.parentNode) s.parentNode.removeChild(s)
        }
      }

      const onLoad = () => {
        cleanup()
        const list: GlobalIndex[] = []
        tencentIndices.forEach(({ code, name, region }) => {
          const varName = 'v_' + code
          const data = (window as any)[varName]
          if (!data) { delete (window as any)[varName]; return }
          delete (window as any)[varName]

          const parts = data.replace(/^.*?"/, '').replace(/";?\s*$/, '').split('~')
          if (parts.length < 50) return

          const current = parseFloat(parts[3]) || 0
          const prevClose = parseFloat(parts[4]) || 0
          // [WHAT] 用当前价和昨收价计算涨跌额和涨跌幅，避免不同市场字段位置差异
          const change = current > 0 && prevClose > 0 ? current - prevClose : 0
          const changeRate = prevClose > 0 ? (change / prevClose) * 100 : 0

          if (current <= 0) return

          list.push({
            name,
            code,
            price: current,
            change,
            changePercent: changeRate,
            region
          })
        })
        resolve(list)
      }

      const onError = () => {
        cleanup()
        reject(new Error('腾讯行情接口加载失败'))
      }

      script.addEventListener('load', onLoad)
      script.addEventListener('error', onError)
      document.head.appendChild(script)
    })

    // PC 端：通过 push2delay 获取日经225指数并追加
    if (!mobile) {
      try {
        const nikkeiUrl = 'https://push2delay.eastmoney.com/api/qt/stock/get?secid=100.N225&fields=f43,f44,f45,f169,f170,f57,f58'
        const nikkeiData = await push2Fetch<any>(nikkeiUrl, { timeout: 8000 })
        if (nikkeiData?.data?.f43) {
          const current = nikkeiData.data.f43 / 100
          // [WHAT] f169=涨跌额, f170=涨跌幅（已乘100），直接使用，不用昨收盘算
          const change = (nikkeiData.data.f169 || 0) / 100
          const changeRate = (nikkeiData.data.f170 || 0) / 100
          results.push({
            name: '日经225',
            code: 'N225',
            price: current,
            change,
            changePercent: changeRate,
            region: 'asia'
          })
        }
      } catch { /* 忽略日经获取失败 */
      }
    }

    if (results.length === 0) return getDefaultGlobalIndices()

    cache.set(cacheKey, results, CACHE_TTL.MARKET_INDEX)
    return results
  } catch {
    return getDefaultGlobalIndices()
  }
}

function getDefaultGlobalIndices(): GlobalIndex[] {
  return [
    { name: '上证指数', code: 's_sh000001', price: 0, change: 0, changePercent: 0, region: 'cn' },
    { name: '深证成指', code: 's_sz399001', price: 0, change: 0, changePercent: 0, region: 'cn' },
    { name: '恒生指数', code: 'rt_hkHSI', price: 0, change: 0, changePercent: 0, region: 'hk' },
    { name: '道琼斯', code: 'gb_$dji', price: 0, change: 0, changePercent: 0, region: 'us' },
    { name: '纳斯达克', code: 'gb_$ixic', price: 0, change: 0, changePercent: 0, region: 'us' },
    { name: '日经225', code: 'int_nikkei', price: 0, change: 0, changePercent: 0, region: 'asia' },
  ]
}

// ========== 行业配置 ==========

/**
 * 行业配置数据
 */
export interface IndustryAllocation {
  name: string      // 行业名称
  ratio: number     // 占比 %
  color: string     // 饼图颜色
}

/**
 * 资产配置数据
 */
export interface AssetAllocation {
  stock: number     // 股票占比 %
  bond: number      // 债券占比 %
  cash: number      // 现金占比 %
  other: number     // 其他占比 %
}

/**
 * 基金评级数据
 */
export interface FundRating {
  rating: number           // 综合评级 1-5
  riskLevel: string        // 风险等级
  sharpeRatio: number      // 夏普比率
  maxDrawdown: number      // 最大回撤 %
  volatility: number       // 波动率 %
  rankInSimilar: string    // 同类排名
}

// [WHAT] 饼图颜色列表
const CHART_COLORS = [
  '#3b82f6', '#ef4444', '#22c55e', '#f59e0b', '#8b5cf6',
  '#ec4899', '#06b6d4', '#84cc16', '#f97316', '#6366f1'
]

/**
 * 获取基金行业配置
 * [WHY] 展示基金持仓的行业分布
 * [DEPS] pingzhongdata 接口返回 Data_IndustryAllocation
 */
export async function fetchIndustryAllocation(code: string): Promise<IndustryAllocation[]> {
  const cacheKey = `industry_${code}`
  const cached = cache.get<IndustryAllocation[]>(cacheKey)
  if (cached) return cached

  return new Promise((resolve) => {
    const scriptId = `industry_${code}_${Date.now()}`
    const timeout = setTimeout(() => { cleanup(); resolve([]) }, 10000)

    const script = document.createElement('script')
    script.id = scriptId
    script.src = `https://fund.eastmoney.com/pingzhongdata/${code}.js?v=${Date.now()}`

    script.onload = () => {
      cleanup()
      try {
        // [WHAT] Data_IndustryAllocation 格式: { series: [{ data: [{name, y}] }] }
        const data = (window as any).Data_IndustryAllocation
        if (!data?.series?.[0]?.data) {
          resolve([])
          return
        }

        const industries: IndustryAllocation[] = data.series[0].data
          .filter((item: any) => item.y > 0)
          .slice(0, 10)
          .map((item: any, idx: number) => ({
            name: item.name || '其他',
            ratio: parseFloat(item.y?.toFixed(2)) || 0,
            color: CHART_COLORS[idx % CHART_COLORS.length]
          }))

        cache.set(cacheKey, industries, CACHE_TTL.FUND_INFO)
        resolve(industries)
      } catch {
        resolve([])
      }
    }

    script.onerror = () => { cleanup(); resolve([]) }

    function cleanup() {
      clearTimeout(timeout)
      const s = document.getElementById(scriptId)
      if (s) document.body.removeChild(s)
    }

    document.body.appendChild(script)
  })
}

/**
 * 获取基金资产配置
 * [WHY] 展示股票/债券/现金比例
 */
export async function fetchAssetAllocation(code: string): Promise<AssetAllocation | null> {
  const cacheKey = `asset_${code}`
  const cached = cache.get<AssetAllocation>(cacheKey)
  if (cached) return cached

  return new Promise((resolve) => {
    const scriptId = `asset_${code}_${Date.now()}`
    const timeout = setTimeout(() => { cleanup(); resolve(null) }, 10000)

    const script = document.createElement('script')
    script.id = scriptId
    script.src = `https://fund.eastmoney.com/pingzhongdata/${code}.js?v=${Date.now()}`

    script.onload = () => {
      cleanup()
      try {
        // [WHAT] Data_assetAllocation 格式: { series: [{name, data:[...]}, ...] }
        const data = (window as any).Data_assetAllocation
        if (!data?.series) {
          resolve(null)
          return
        }

        // [WHAT] 提取最新一期的配置（data数组最后一个元素）
        const getSeries = (name: string) => {
          const s = data.series.find((item: any) => item.name === name)
          if (!s?.data?.length) return 0
          return s.data[s.data.length - 1] || 0
        }

        const asset: AssetAllocation = {
          stock: parseFloat(getSeries('股票占净比').toFixed(2)),
          bond: parseFloat(getSeries('债券占净比').toFixed(2)),
          cash: parseFloat(getSeries('现金占净比').toFixed(2)),
          other: parseFloat(getSeries('其他占净比').toFixed(2))
        }

        cache.set(cacheKey, asset, CACHE_TTL.FUND_INFO)
        resolve(asset)
      } catch {
        resolve(null)
      }
    }

    script.onerror = () => { cleanup(); resolve(null) }

    function cleanup() {
      clearTimeout(timeout)
      const s = document.getElementById(scriptId)
      if (s) document.body.removeChild(s)
    }

    document.body.appendChild(script)
  })
}

/**
 * 获取基金评级和风险指标
 * [WHY] 帮助用户评估基金质量和风险
 */
export async function fetchFundRating(code: string): Promise<FundRating | null> {
  const cacheKey = `rating_${code}`
  const cached = cache.get<FundRating>(cacheKey)
  if (cached) return cached

  return new Promise((resolve) => {
    const scriptId = `rating_${code}_${Date.now()}`
    const timeout = setTimeout(() => { cleanup(); resolve(null) }, 10000)

    const script = document.createElement('script')
    script.id = scriptId
    script.src = `https://fund.eastmoney.com/pingzhongdata/${code}.js?v=${Date.now()}`

    script.onload = () => {
      cleanup()
      try {
        // [WHAT] 从多个全局变量提取评级数据
        const rateInSimilar = (window as any).Data_rateInSimilarType || []
        const performanceData = (window as any).Data_rateInSimilarPers498 || []
        const fluctuation = (window as any).Data_fluctuationScale || {}

        // [WHAT] 计算综合评级（基于同类排名）
        let rating = 3
        if (rateInSimilar.length > 0) {
          const latestRank = rateInSimilar[rateInSimilar.length - 1]
          if (latestRank) {
            // [HOW] 排名百分比转评级：前20%=5星，前40%=4星...
            const rankPercent = (latestRank.rank / latestRank.total) * 100
            if (rankPercent <= 20) rating = 5
            else if (rankPercent <= 40) rating = 4
            else if (rankPercent <= 60) rating = 3
            else if (rankPercent <= 80) rating = 2
            else rating = 1
          }
        }

        // [WHAT] 提取风险指标
        let sharpeRatio = 0, maxDrawdown = 0, volatility = 0
        if (fluctuation?.series) {
          // 夏普比率
          const sharpe = fluctuation.series.find((s: any) => s.name?.includes('夏普'))
          if (sharpe?.data?.length) sharpeRatio = sharpe.data[sharpe.data.length - 1] || 0

          // 波动率
          const vol = fluctuation.series.find((s: any) => s.name?.includes('标准差') || s.name?.includes('波动'))
          if (vol?.data?.length) volatility = vol.data[vol.data.length - 1] || 0
        }

        // [WHAT] 从业绩数据提取最大回撤
        if (performanceData.length > 0) {
          const values = performanceData.map((d: any) => d.y || d)
          const max = Math.max(...values)
          const min = Math.min(...values)
          maxDrawdown = max > 0 ? ((max - min) / max) * 100 : 0
        }

        // [WHAT] 风险等级判断
        let riskLevel = '中风险'
        if (volatility < 10) riskLevel = '低风险'
        else if (volatility < 20) riskLevel = '中低风险'
        else if (volatility < 30) riskLevel = '中风险'
        else if (volatility < 40) riskLevel = '中高风险'
        else riskLevel = '高风险'

        // [WHAT] 同类排名
        let rankInSimilar = '--'
        if (rateInSimilar.length > 0) {
          const latest = rateInSimilar[rateInSimilar.length - 1]
          // [EDGE] 确保 rank 和 total 都存在且有效
          if (latest && latest.rank !== undefined && latest.total !== undefined) {
            rankInSimilar = `${latest.rank}/${latest.total}`
          }
        }

        const result: FundRating = {
          rating,
          riskLevel,
          sharpeRatio: parseFloat(sharpeRatio.toFixed(2)),
          maxDrawdown: parseFloat(maxDrawdown.toFixed(2)),
          volatility: parseFloat(volatility.toFixed(2)),
          rankInSimilar
        }

        cache.set(cacheKey, result, CACHE_TTL.FUND_INFO)
        resolve(result)
      } catch {
        resolve(null)
      }
    }

    script.onerror = () => { cleanup(); resolve(null) }

    function cleanup() {
      clearTimeout(timeout)
      const s = document.getElementById(scriptId)
      if (s) document.body.removeChild(s)
    }

    document.body.appendChild(script)
  })
}
