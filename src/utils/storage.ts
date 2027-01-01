// [WHY] 封装 localStorage 操作，提供类型安全的数据持久化
// [WHAT] 自选列表、持仓数据等需要在 APP 重启后保留

import { APP_VERSION } from '@/config/version'
import { cache } from '@/api/cache'

export const STORAGE_KEYS = {
  WATCHLIST: 'fund_watchlist',
  HOLDINGS: 'fund_holdings',
  APP_VERSION: 'app_version',
  FUND_NET_VALUES: 'fund_net_values',
  SOURCE_FILTER: 'source_filter',
  TRADES: 'fund_trades',
  T_TRADES: 'fund_t_trades',
  STARRED_FUNDS: 'fund_starred_funds',
  PANORAMA_COL_WIDTHS: 'panorama_col_widths',
  PANORAMA_ACCOUNT_ORDER: 'panorama_account_order',
  PANORAMA_ACCOUNT_HEIGHTS: 'panorama_account_heights',
  PANORAMA_ACCOUNT_CASH: 'panorama_account_cash',
  /** [WHAT] 全景大屏第3/4列内部各模块（量化观察/AI追踪/AI分析/交易记录）的高度比例。中性命名，版本清理不会误删 */
  PANORAMA_MODULE_HEIGHTS: 'panorama_module_heights',
  /** [WHAT] 定投（DCA）计划列表。中性命名、不带 fund_/api_/market_/estimate_ 前缀，版本清理不会误删 */
  DCA_PLANS: 'dca_plans',
  /** [WHAT] 备份/恢复时落地的「每账户每日定投额」（元/交易日），手机端无完整计划时用于展示 定投¥/天、可投天数。中性命名，版本清理不会误删 */
  DCA_DAILY_RATES: 'dca_daily_rates',
  // [WHAT] 每个账户「当日收益曲线」分钟级采样序列（中性命名，不带 fund_/api_/market_/estimate_ 前缀，版本清理不会误删）
  INTRADAY_RETURN_SERIES: 'intraday_return_series',
  /** [WHAT] R 策略（滚动分位版）信号缓存。中性命名，版本清理不会误删，避免升级后重拉 12 个 JSONP */
  R_STRATEGY_SIGNAL: 'r_strategy_percentile_v3',
  /** [WHAT] 策略曲线详情页用户自定义添加的基金曲线列表。中性命名，版本清理不会误删 */
  STRATEGY_CURVE_FUNDS: 'strategy_curve_funds_v1',
  // [WHAT] 需要在版本更新时清除的缓存 key 前缀
  CACHE_PREFIXES: ['fund_', 'api_', 'market_', 'estimate_']
  // [WHAT] 星标K线快照前缀（MiniKLineChart 用，存 canvas 截图）。
  //        [WHY] 故意用 `skp_` 中性前缀，命中不了上面的 CACHE_PREFIXES，版本清理不会误删；
  //              且 key 含 code+period+主题，深浅色快照互不覆盖。改 CACHE_PREFIXES 前务必确认不含 `skp_`。
} as const

/**
 * 检查版本并清除旧缓存
 * [WHY] APP 更新后需要清除旧缓存，确保使用最新数据
 * [WHAT] 比较存储的版本与当前版本，不同则清除 API 缓存
 */
export function checkVersionAndClearCache(): void {
  const storedVersion = localStorage.getItem(STORAGE_KEYS.APP_VERSION)

  if (storedVersion !== APP_VERSION) {
    console.log(`[版本更新] ${storedVersion || '首次安装'} -> ${APP_VERSION}，清除缓存`)

    // [WHAT] 清除内存缓存
    cache.clear()

    // [WHAT] 清除 localStorage 中的 API 缓存（保留用户数据）
    const keysToRemove: string[] = []
    // [FIX] 用户数据 key 白名单，版本更新时绝不能删除
    // [CRITICAL] 任何以 fund_ / api_ / market_ / estimate_ 开头的「用户数据」key 都必须登记在这里，
    //            否则会被下面的缓存清理逻辑误删。
    // [BUG] T_TRADES('fund_t_trades') 以 fund_ 开头会命中 CACHE_PREFIXES，
    //       之前漏登记导致每次版本更新做T记录被清空。新增存储 key 时务必同步此名单。
    const preservedKeys: string[] = [
      STORAGE_KEYS.WATCHLIST,
      STORAGE_KEYS.HOLDINGS,
      STORAGE_KEYS.TRADES,
      STORAGE_KEYS.T_TRADES,
      STORAGE_KEYS.FUND_NET_VALUES,
      STORAGE_KEYS.SOURCE_FILTER,
      STORAGE_KEYS.APP_VERSION,
      STORAGE_KEYS.STARRED_FUNDS,
      STORAGE_KEYS.PANORAMA_COL_WIDTHS,
      STORAGE_KEYS.PANORAMA_ACCOUNT_ORDER,
      STORAGE_KEYS.PANORAMA_ACCOUNT_HEIGHTS,
      STORAGE_KEYS.PANORAMA_ACCOUNT_CASH,
      STORAGE_KEYS.INTRADAY_RETURN_SERIES,
      STORAGE_KEYS.DCA_PLANS,
      STORAGE_KEYS.DCA_DAILY_RATES,
      STORAGE_KEYS.R_STRATEGY_SIGNAL,
      STORAGE_KEYS.STRATEGY_CURVE_FUNDS
    ]
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key && STORAGE_KEYS.CACHE_PREFIXES.some(prefix => key.startsWith(prefix))) {
        // [WHAT] 不清除用户数据
        if (!preservedKeys.includes(key)) {
          keysToRemove.push(key)
        }
      }
    }
    keysToRemove.forEach(key => localStorage.removeItem(key))

    // [WHAT] 更新版本号
    localStorage.setItem(STORAGE_KEYS.APP_VERSION, APP_VERSION)
  }
}

/**
 * 通用存储读取函数
 * [WHY] 统一处理 JSON 解析和错误处理
 * [EDGE] 数据不存在或解析失败时返回默认值
 */
function getItem<T>(key: string, defaultValue: T): T {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return defaultValue
    return JSON.parse(raw) as T
  } catch {
    return defaultValue
  }
}

/**
 * 通用存储写入函数
 */
function setItem<T>(key: string, value: T): void {
  localStorage.setItem(key, JSON.stringify(value))
}

// ========== 自选列表 ==========

/**
 * 获取自选基金代码列表
 */
export function getWatchlist(): string[] {
  return getItem<string[]>(STORAGE_KEYS.WATCHLIST, [])
}

/**
 * 保存自选基金代码列表
 */
export function saveWatchlist(codes: string[]): void {
  setItem(STORAGE_KEYS.WATCHLIST, codes)
}

/**
 * 添加基金到自选
 * [EDGE] 已存在则不重复添加
 */
export function addToWatchlist(code: string): void {
  const list = getWatchlist()
  if (!list.includes(code)) {
    list.unshift(code) // 新添加的排在前面
    saveWatchlist(list)
  }
}

/**
 * 从自选中移除基金
 */
export function removeFromWatchlist(code: string): void {
  const list = getWatchlist()
  const index = list.indexOf(code)
  if (index > -1) {
    list.splice(index, 1)
    saveWatchlist(list)
  }
}

/**
 * 检查基金是否在自选中
 */
export function isInWatchlist(code: string): boolean {
  return getWatchlist().includes(code)
}

// ========== 持仓数据 ==========

import type { HoldingRecord } from '@/types/fund'

/**
 * 获取持仓列表
 */
export function getHoldings(): HoldingRecord[] {
  return getItem<HoldingRecord[]>(STORAGE_KEYS.HOLDINGS, [])
}

/**
 * 保存持仓列表
 */
// [市值排查] 调成本份额追踪日志开关。如需启用，把 COST_ADJUST_TRACE 改为 true（或让 WorkBuddy 打开"市值排查log"）
const COST_ADJUST_TRACE = false
const COST_ADJUST_TRACE_CODE = '017811'
export function saveHoldings(holdings: HoldingRecord[]): void {
  if (COST_ADJUST_TRACE) {
    const rec = (holdings as any[]).find((h) => h.code === COST_ADJUST_TRACE_CODE)
    if (rec) console.log('[COST-ADJUST][saveHoldings]', { code: rec.code, shares: rec.shares, marketValue: rec.marketValue, valueDate: rec.valueDate, isNav: rec.isNav, isUpdated: rec.isUpdated })
  }
  setItem(STORAGE_KEYS.HOLDINGS, holdings)
}

/**
 * 添加或更新持仓
 * [WHAT] 如果已存在同代码持仓，则更新；否则新增
 */
export function upsertHolding(holding: HoldingRecord): void {
  const list = getHoldings()
  const index = list.findIndex((h) => h.code === holding.code)
  if (index > -1) {
    list[index] = holding
  } else {
    list.push(holding)
  }
  saveHoldings(list)
}

/**
 * 删除持仓
 */
export function removeHolding(code: string): void {
  const list = getHoldings()
  const filtered = list.filter((h) => h.code !== code)
  saveHoldings(filtered)
}

/**
 * 获取单个持仓
 */
export function getHolding(code: string): HoldingRecord | undefined {
  return getHoldings().find((h) => h.code === code)
}

// ========== 基金净值存储 ==========

/**
 * 获取基金净值映射
 */
export function getFundNetValues(): Record<string, number> {
  return getItem<Record<string, number>>(STORAGE_KEYS.FUND_NET_VALUES, {})
}

/**
 * 保存基金净值映射
 */
export function saveFundNetValues(netValues: Record<string, number>): void {
  setItem(STORAGE_KEYS.FUND_NET_VALUES, netValues)
}

/**
 * 保存来源筛选状态
 */
export function saveSourceFilter(filter: string): void {
  setItem(STORAGE_KEYS.SOURCE_FILTER, filter)
}

/**
 * 获取来源筛选状态
 */
export function getSourceFilter(): string {
  return getItem<string>(STORAGE_KEYS.SOURCE_FILTER, '')
}

/**
 * 更新单个基金净值
 */
export function updateFundNetValue(code: string, netValue: number): void {
  const netValues = getFundNetValues()
  netValues[code] = netValue
  saveFundNetValues(netValues)
  // console.log('保存基金净值到本地存储:', { code, netValue, netValues })
}

/**
 * 获取单个基金净值
 */
export function getFundNetValue(code: string): number | undefined {
  return getFundNetValues()[code]
}

// ========== 交易记录 ==========

import type { TradeRecord, TTradeRecord } from '@/types/fund'

function generateId(): string {
  return Date.now().toString(36) + Math.random().toString(36).substring(2, 8)
}

/**
 * 获取所有交易记录
 */
export function getTrades(): TradeRecord[] {
  return getItem<TradeRecord[]>(STORAGE_KEYS.TRADES, [])
}

/**
 * 保存交易记录列表
 */
export function saveTrades(trades: TradeRecord[]): void {
  setItem(STORAGE_KEYS.TRADES, trades)
}

/**
 * 按基金代码获取交易记录
 */
export function getTradesByCode(code: string): TradeRecord[] {
  return getTrades().filter(t => t.code === code)
}

/**
 * 添加交易记录
 */
export function addTrade(trade: TradeRecord): void {
  // [DEBUG] 打印添加的交易记录
  console.log('[addTrade] 添加交易:', {
    type: trade.type,
    date: trade.date,
    netValue: trade.netValue,
    estimated: trade.estimated,
    code: trade.code
  })
  const trades = getTrades()
  // [WHAT] 允许调用方传入确定性的 id（定投交易用 dca_<planId>_<date>，便于跨设备幂等合并）；
  //       传了空串/未传则自动生成随机 id（历史行为不变）。
  const id = trade.id && String(trade.id).length > 0 ? trade.id : generateId()
  trades.push({ ...trade, id, createdAt: trade.createdAt || Date.now() })
  saveTrades(trades)
}

/**
 * 删除交易记录
 */
export function removeTrade(id: string): void {
  const trades = getTrades().filter(t => t.id !== id)
  saveTrades(trades)
}

/**
 * 更新交易记录的净值（估值转正式净值）
 */
export function updateTradeNetValue(id: string, netValue: number): void {
  const trades = getTrades()
  const trade = trades.find(t => t.id === id)
  if (trade) {
    trade.netValue = netValue
    trade.shares = trade.amount / netValue
    trade.estimated = false
    saveTrades(trades)
  }
}

/**
 * 更新某基金所有交易记录的净值（估值转正式净值）
 * [WHY] 只要获取到了最新净值（nav > 0），就可以更新估值交易记录
 * [FIX] 更新条件（简化为两种场景，解决 QDII 基金净值日期滞后问题）：
 *   1. t.estimated === true：创建时用的估值，还没被正式净值覆盖 —— 只要有正式净值就更新，不再受日期限制
 *      （原来的 t.date <= navDate 条件对 QDII 基金失效，因为 navDate 是前一个工作日，
 *       而今天的交易记录日期 > navDate，但依然需要用最新净值更新）
 *   2. t.date === navDate：今天的交易，净值刚更新，可能之前用了错误的值（修复 bug 遗留）
 */
export function updateTradesByCode(code: string, netValue: number, navDate?: string, navIsCurrent: boolean = false): void {
  const trades = getTrades()
  let changed = false
  trades.forEach(t => {
    if (t.code === code && netValue > 0) {
      // [FIX] 只有「这期净值是今天该拿到的那一期（navIsCurrent）」才把估值交易确认成净值。
      // [WHY] 盘中/净值未更新时，fetchFundAccurateData 拿回来的是「上一期」净值（navDate 不是今天）。
      //       原逻辑 t.estimated || ... 会把今天用估值建的单误判成「净」并覆盖掉估值口径的净值，
      //       导致全景大屏交易记录标签错显为「净」、份额算错（fundFast.ts:1713 已记载此坑）。
      // [NOTE] navIsCurrent 由 isNavUpToDate 按自然日 + isQDII 判定，QDII 净值滞后也认；
      //       原 t.date === navDate 分支保留：按净值日期精确匹配当天的交易做兜底修复。
      const shouldUpdate = (navIsCurrent && t.estimated) || (navDate && t.date === navDate)

      if (shouldUpdate) {
        // 避免重复更新相同的值
        if (Math.abs(t.netValue - netValue) < 0.0001 && !t.estimated) {
          return
        }
        console.log('[updateTradesByCode] 更新交易:', {
          id: t.id,
          tradeDate: t.date,
          navDate: navDate,
          oldNetValue: t.netValue,
          newNetValue: netValue,
          wasEstimated: t.estimated
        })
        t.netValue = netValue
        t.shares = t.amount / netValue
        t.estimated = false
        changed = true
      }
    }
  })
  if (changed) {
    saveTrades(trades)
    console.log('[updateTradesByCode] 保存成功')
  }
}

// ========== T交易归档 ==========

/**
 * 获取所有T交易归档记录
 */
export function getTTrades(): TTradeRecord[] {
  return getItem<TTradeRecord[]>(STORAGE_KEYS.T_TRADES, [])
}

/**
 * 保存T交易归档记录列表
 */
export function saveTTrades(tTrades: TTradeRecord[]): void {
  setItem(STORAGE_KEYS.T_TRADES, tTrades)
}

/**
 * 按基金代码获取T交易归档
 */
export function getTTradesByCode(code: string): TTradeRecord[] {
  return getTTrades().filter(t => t.fundCode === code)
}

/**
 * 归档T交易
 * [WHY] 将配对的买入+卖出记录从交易列表移除，移入T交易归档
 */
export function archiveTTrade(buyTrade: TradeRecord, sellTrade: TradeRecord): TTradeRecord {
  const buyShares = buyTrade.amount / buyTrade.netValue
  const sellShares = sellTrade.amount / sellTrade.netValue
  // [WHAT] 用较小份额计算实际做T的配对份额
  const tShares = Math.min(buyShares, sellShares)
  const profit = (sellTrade.netValue - buyTrade.netValue) * tShares - (buyTrade.fee + sellTrade.fee)
  const returnRate = ((sellTrade.netValue - buyTrade.netValue) / buyTrade.netValue) * 100

  const buyDate = new Date(buyTrade.date)
  const sellDate = new Date(sellTrade.date)
  const holdingDays = Math.floor((sellDate.getTime() - buyDate.getTime()) / (1000 * 60 * 60 * 24))

  // [WHAT] 配对金额 = 较小份额 × 对应净值
  const pairedBuyAmount = tShares * buyTrade.netValue
  const pairedSellAmount = tShares * sellTrade.netValue

  const tTrade: TTradeRecord = {
    id: generateId(),
    fundCode: buyTrade.code,
    fundName: buyTrade.name,
    buyTrade: { ...buyTrade },
    sellTrade: { ...sellTrade },
    buyDate: buyTrade.date,
    sellDate: sellTrade.date,
    buyAmount: pairedBuyAmount,
    sellAmount: pairedSellAmount,
    buyNetValue: buyTrade.netValue,
    sellNetValue: sellTrade.netValue,
    profit,
    returnRate,
    holdingDays,
    archivedAt: Date.now()
  }

  const trades = getTrades()

  if (tShares >= buyShares - 0.001) {
    // [WHAT] 买入全部配对，移除买入记录
    const buyIdx = trades.findIndex(t => t.id === buyTrade.id)
    if (buyIdx !== -1) trades.splice(buyIdx, 1)
  } else {
    // [WHAT] 买入部分配对，保留剩余
    const buyIdx = trades.findIndex(t => t.id === buyTrade.id)
    if (buyIdx !== -1) {
      const remainingShares = buyShares - tShares
      trades[buyIdx] = {
        ...trades[buyIdx],
        shares: remainingShares,
        amount: remainingShares * buyTrade.netValue
      }
    }
  }

  if (tShares >= sellShares - 0.001) {
    // [WHAT] 卖出全部配对，移除卖出记录
    const sellIdx = trades.findIndex(t => t.id === sellTrade.id)
    if (sellIdx !== -1) trades.splice(sellIdx, 1)
  } else {
    // [WHAT] 卖出部分配对，保留剩余（如卖出7万只配对2万，保留5万）
    const sellIdx = trades.findIndex(t => t.id === sellTrade.id)
    if (sellIdx !== -1) {
      const remainingShares = sellShares - tShares
      trades[sellIdx] = {
        ...trades[sellIdx],
        shares: remainingShares,
        amount: remainingShares * sellTrade.netValue
      }
    }
  }

  saveTrades(trades)

  // 添加到T交易归档
  const tTrades = getTTrades()
  tTrades.push(tTrade)
  saveTTrades(tTrades)

  return tTrade
}

/**
 * 删除T交易归档记录（恢复交易记录）
 * [WHY] 恢复时只将配对部分的买卖记录放回交易列表
 * 如果原记录还有剩余部分（部分配对），不会重复恢复
 */
export function removeTTrade(tTradeId: string): void {
  const tTrades = getTTrades()
  const tTrade = tTrades.find(t => t.id === tTradeId)
  if (!tTrade) return

  // [WHAT] 恢复配对部分的交易记录（使用归档时保存的配对金额）
  const buyShares = tTrade.buyAmount / tTrade.buyNetValue
  const sellShares = tTrade.sellAmount / tTrade.sellNetValue

  const trades = getTrades()
  trades.push(
    {
      ...tTrade.buyTrade,
      id: generateId(),
      shares: buyShares,
      amount: tTrade.buyAmount
    },
    {
      ...tTrade.sellTrade,
      id: generateId(),
      shares: sellShares,
      amount: tTrade.sellAmount
    }
  )
  saveTrades(trades)

  // 从T交易归档中移除
  saveTTrades(tTrades.filter(t => t.id !== tTradeId))
}

// ========== 星标K线列表 ==========
// [WHAT] 星标记录从「纯代码数组」升级为对象，额外冗余一份「展示用快照」
// [WHY] 用户清仓并删除持仓后，星标K线仍想继续看这只基金（名称 / 累计涨跌幅 / 成本线）。
//       这些字段原本只从 holdingStore 推导，持仓一删就全空。把持仓派生的最关键展示字段
//       冗余进星标记录，删除持仓后还能靠快照继续显示；只有「在星标里删除」才真正不显示。
// [MIGRATION] 旧数据是直接 string[]，读取时自动迁移成 { code }，对外 getStarredFunds() 仍返回 string[]
export interface StarredFundMeta {
  code: string
  /** 基金名称（冗余，删除持仓后仍能显示） */
  name?: string
  /** 账户来源 ali/TX/JD/observe，用于分组排序 */
  source?: string
  /** 是否 QDII（冗余，独立拉估值时口径正确） */
  isQDII?: boolean
  /** 累计涨跌幅（买入至今真 ROI = addedGain），删除持仓后仍能显示 */
  addedGain?: number
  /** 成本净值（画成本线用），删除持仓后仍能显示 */
  buyNetValue?: number
  /** 当前净值日期（冗余） */
  valueDate?: string
  /** 当前净值/估值（冗余） */
  currentValue?: number
  /** 当日涨跌幅（字符串，排序用） */
  todayChange?: string
}

type StarredRaw = string | StarredFundMeta

/** [WHAT] 读取原始星标记录并迁移旧 string[] 格式 */
function readStarredRaw(): StarredFundMeta[] {
  const raw = getItem<StarredRaw[]>(STORAGE_KEYS.STARRED_FUNDS, [])
  if (!Array.isArray(raw)) return []
  return raw.map(x => (typeof x === 'string' ? { code: x } : { ...x }))
}

/** 读取单只星标基金的展示快照（含 name / 累计涨跌幅 等） */
export function getStarredFundMeta(code: string): StarredFundMeta | undefined {
  return readStarredRaw().find(m => m.code === code)
}

/** 读取全部星标快照（含 name/累计涨跌幅 等展示字段），用于备份 */
export function getAllStarredFundMeta(): StarredFundMeta[] {
  return readStarredRaw()
}

/**
 * [WHAT] 从持仓/基金对象里抽出「星标快照」字段
 * [WHY] 点星标时顺手把持仓派生字段写进快照，删除持仓后立刻有数据可显示
 */
export function starMetaFromFund(fund: any): Partial<StarredFundMeta> {
  if (!fund) return {}
  return {
    name: fund.name || fund.code,
    source: fund.source,
    isQDII: fund.isQDII === true,
    addedGain: typeof fund.addedGain === 'number' ? fund.addedGain : undefined,
    buyNetValue: typeof fund.buyNetValue === 'number' ? fund.buyNetValue : undefined,
    valueDate: fund.valueDate,
    currentValue: typeof fund.currentValue === 'number' ? fund.currentValue : undefined,
    todayChange: fund.todayChange != null ? String(fund.todayChange) : undefined,
  } as Partial<StarredFundMeta>
}

/**
 * 获取星标K线的基金代码列表
 * [WHAT] 对外仍返回 string[]，保持与历史调用方（备份 / 首页计数 / 排序）兼容
 */
export function getStarredFunds(): string[] {
  return readStarredRaw().map(m => m.code)
}

/** [WHAT] 写回原始星标记录并广播变更 */
function writeStarredRaw(list: StarredFundMeta[]): void {
  setItem(STORAGE_KEYS.STARRED_FUNDS, list)
  notifyStarredFundsChanged()
}

/**
 * 保存星标K线列表（备份恢复 / 外部写入）
 * [WHAT] 入参是「代码或带快照的对象」数组；直接以备份内容为准写入（authoritative），
 *       不跟本地已有快照合并——恢复本就该用备份的数据覆盖当前设备。
 * [WHY] 这样跨设备恢复「已删持仓但仍星标」的基金时，名称/累计涨跌幅/成本线快照能跟着备份走，
 *       不会在目标设备上变空白。老备份里是纯 string[] 也没问题（归一化成 { code }）。
 */
export function saveStarredFunds(entries: Array<string | StarredFundMeta>): void {
  const list = entries.map(e => (typeof e === 'string' ? { code: e } : { ...e }))
  writeStarredRaw(list)
}

/**
 * 添加基金到星标K线列表（可附带展示快照）
 */
export function addStarredFund(code: string, meta?: Partial<StarredFundMeta>): void {
  const list = readStarredRaw()
  const idx = list.findIndex(m => m.code === code)
  if (idx >= 0) {
    list[idx] = { ...list[idx], ...meta }
  } else {
    list.unshift({ code, ...meta })
  }
  writeStarredRaw(list)
}

/**
 * [WHAT] 合并更新某只星标基金的展示快照（不触发 starred-funds-changed 广播）
 * [WHY] 只在持仓数据变化时静默刷新快照，避免触发面板 onStarredChanged → 再写快照 的死循环
 */
export function updateStarredFundMeta(code: string, patch: Partial<StarredFundMeta>): void {
  const list = readStarredRaw()
  const idx = list.findIndex(m => m.code === code)
  if (idx >= 0) list[idx] = { ...list[idx], ...patch }
  else list.unshift({ code, ...patch })
  setItem(STORAGE_KEYS.STARRED_FUNDS, list) // [NOTE] 静默：不广播
}

/** 从星标K线列表移除基金（连带快照一起删，真正不再显示） */
export function removeStarredFund(code: string): void {
  const list = readStarredRaw().filter(m => m.code !== code)
  writeStarredRaw(list)
}

/**
 * [WHAT] 星标列表变更广播
 * [WHY] 星标K线面板（独立页 + 全景大屏第二列）都挂在内存里，
 *       长按卡片改星标后要让它们立刻重读，否则得等下次刷新才出现
 */
function notifyStarredFundsChanged(): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent('starred-funds-changed'))
}

/**
 * 检查基金是否在星标K线列表中
 */
export function isStarredFund(code: string): boolean {
  return getStarredFunds().includes(code)
}

// ========== 全景大屏列宽 ==========

/** 全景大屏 4 列：Portfolio / K线全景 / 量化观察+AI追踪 / 交易记录+AI分析 */
export type PanoramaColWidths = [number, number, number, number]

/**
 * 默认列宽比例（百分比）: Portfolio 30%, K线 25%, 中列 22%, 右列 23%
 */
const DEFAULT_COL_WIDTHS: PanoramaColWidths = [30, 25, 22, 23]

/** [WHAT] 旧版只有 3 列，迁移时给新增的 K线列预留的比例 */
const MIGRATE_KLINE_WIDTH = 25

/**
 * [WHAT] 列宽归一化：非法值回退默认；旧 3 列迁移为 4 列；总量归一到 100%
 * [WHY] 拖拽逻辑假设总和恒为 100%，存进去的旧数据（3 列）或脏数据会破坏这个前提
 */
function normalizeColWidths(raw: unknown): PanoramaColWidths {
  if (!Array.isArray(raw) || raw.length === 0) return [...DEFAULT_COL_WIDTHS]
  if (!raw.every(n => typeof n === 'number' && isFinite(n))) return [...DEFAULT_COL_WIDTHS]
  const nums = raw as number[]
  const sum = nums.reduce((a, b) => a + b, 0)
  if (sum <= 0) return [...DEFAULT_COL_WIDTHS]

  if (nums.length === 4) {
    return nums.map(n => +(n * 100 / sum).toFixed(2)) as PanoramaColWidths
  }
  if (nums.length === 3) {
    // 旧版 [持仓, 中, 右] → [持仓, K线, 中, 右]，K线列占 MIGRATE_KLINE_WIDTH，其余按比例缩放
    const [a, b, c] = nums
    const scale = (100 - MIGRATE_KLINE_WIDTH) / sum
    return [
      +(a * scale).toFixed(2),
      MIGRATE_KLINE_WIDTH,
      +(b * scale).toFixed(2),
      +(c * scale).toFixed(2),
    ]
  }
  return [...DEFAULT_COL_WIDTHS]
}

/**
 * 获取全景大屏列宽
 */
export function getPanoramaColWidths(): PanoramaColWidths {
  return normalizeColWidths(getItem<number[]>(STORAGE_KEYS.PANORAMA_COL_WIDTHS, DEFAULT_COL_WIDTHS))
}

/**
 * 保存全景大屏列宽
 */
export function savePanoramaColWidths(widths: PanoramaColWidths): void {
  setItem(STORAGE_KEYS.PANORAMA_COL_WIDTHS, normalizeColWidths(widths))
}

// ========== 全景大屏持仓列：账户区块顺序 + 高度 ==========

/**
 * [WHAT] 持仓列（第一列）里的账户区块 key
 * [WHY] 区块顺序和每个区块的高度都能拖拽调整，需要一套稳定的 key 做持久化
 */
export const PANORAMA_ACCOUNT_KEYS = ['ali', 'TX', 'JD', 'other'] as const

/** [WHAT] 每个账户区块内基金网格的默认最大高度（px） */
export const DEFAULT_ACCOUNT_HEIGHTS: Record<string, number> = {
  ali: 220,
  TX: 300,
  JD: 130,
  other: 160
}

/** [WHAT] 区块最小高度，防止拖拽时被拖没 */
export const MIN_ACCOUNT_HEIGHT = 80

/**
 * [WHAT] 顺序归一化：过滤非法 key、去重，并把缺失的 key 补到末尾
 * [WHY] 以后新增账户时旧数据里没有它，不补齐会导致这个账户永远不渲染
 */
function normalizeAccountOrder(raw: unknown): string[] {
  const known = PANORAMA_ACCOUNT_KEYS as readonly string[]
  const out: string[] = []
  if (Array.isArray(raw)) {
    for (const k of raw) {
      if (typeof k === 'string' && known.includes(k) && !out.includes(k)) out.push(k)
    }
  }
  for (const k of known) {
    if (!out.includes(k)) out.push(k)
  }
  return out
}

/** 获取持仓列账户区块顺序 */
export function getPanoramaAccountOrder(): string[] {
  const fallback = [...PANORAMA_ACCOUNT_KEYS] as string[]
  return normalizeAccountOrder(getItem<string[]>(STORAGE_KEYS.PANORAMA_ACCOUNT_ORDER, fallback))
}

/** 保存持仓列账户区块顺序 */
export function savePanoramaAccountOrder(order: string[]): void {
  setItem(STORAGE_KEYS.PANORAMA_ACCOUNT_ORDER, normalizeAccountOrder(order))
}

function normalizeAccountHeights(raw: unknown): Record<string, number> {
  const out: Record<string, number> = { ...DEFAULT_ACCOUNT_HEIGHTS }
  if (raw && typeof raw === 'object') {
    const src = raw as Record<string, unknown>
    for (const k of PANORAMA_ACCOUNT_KEYS) {
      const v = src[k]
      if (typeof v === 'number' && isFinite(v)) {
        out[k] = Math.max(MIN_ACCOUNT_HEIGHT, Math.round(v))
      }
    }
  }
  return out
}

/** 获取持仓列各账户区块的网格最大高度 */
export function getPanoramaAccountHeights(): Record<string, number> {
  return normalizeAccountHeights(
    getItem<Record<string, number>>(STORAGE_KEYS.PANORAMA_ACCOUNT_HEIGHTS, DEFAULT_ACCOUNT_HEIGHTS)
  )
}

/** 保存持仓列各账户区块的网格最大高度 */
export function savePanoramaAccountHeights(heights: Record<string, number>): void {
  setItem(STORAGE_KEYS.PANORAMA_ACCOUNT_HEIGHTS, normalizeAccountHeights(heights))
}

// ========== 全景大屏持仓列：各账户现金余额 ==========
// [WHAT] 支付宝/腾讯/京东 三个账户各自的现金余额，可在全景持仓列点击编辑
// [WHY] 用户想在大屏直接看到每个账户「持仓市值 + 现金」的全局资金视图，并手动维护现金数

/** 获取各账户现金余额（缺省为 0） */
export function getPanoramaAccountCash(): Record<string, number> {
  const raw = getItem<Record<string, number>>(STORAGE_KEYS.PANORAMA_ACCOUNT_CASH, {})
  const out: Record<string, number> = {}
  if (raw && typeof raw === 'object') {
    for (const k of PANORAMA_ACCOUNT_KEYS) {
      const v = raw[k]
      out[k] = typeof v === 'number' && isFinite(v) ? v : 0
    }
  }
  return out
}

/** 保存各账户现金余额 */
export function savePanoramaAccountCash(cash: Record<string, number>): void {
  const out: Record<string, number> = {}
  for (const k of PANORAMA_ACCOUNT_KEYS) {
    const v = cash[k]
    out[k] = typeof v === 'number' && isFinite(v) ? v : 0
  }
  setItem(STORAGE_KEYS.PANORAMA_ACCOUNT_CASH, out)
}

// ========== 全景大屏第3/4列：内部模块高度比例 ==========
// [WHAT] 第3列=策略分析+北美产业+量化观察（3 模块），
//        第4列=AI追踪+交易记录（2 模块，AI交易分析暂隐藏），
//        列内模块可上下拖拽调高度，需要持久化用户设置，避免每次重拖。
export interface PanoramaModuleHeights {
  col3: number[]  // 默认 [48, 24, 28]
  col4: number[]  // 默认 [44, 56]
}

const DEFAULT_MODULE_HEIGHTS: PanoramaModuleHeights = {
  col3: [48, 24, 28],
  col4: [44, 56]
}

/** [WHAT] 模块高度归一化：非法/长度不符回退默认，并保证每列比例之和 ≈ 100% */
function normalizeModuleHeights(raw: unknown): PanoramaModuleHeights {
  const out: PanoramaModuleHeights = {
    col3: [...DEFAULT_MODULE_HEIGHTS.col3],
    col4: [...DEFAULT_MODULE_HEIGHTS.col4]
  }
  if (!raw || typeof raw !== 'object') return out
  const obj = raw as Record<string, unknown>
  const fix = (arr: unknown, def: number[]): number[] => {
    if (!Array.isArray(arr) || arr.length !== def.length) return [...def]
    const nums = arr.map(n => (typeof n === 'number' && isFinite(n) ? n : NaN))
    if (nums.some(n => isNaN(n))) return [...def]
    const sum = nums.reduce((a, b) => a + b, 0)
    if (sum <= 0) return [...def]
    return nums.map(n => +(n * 100 / sum).toFixed(2))
  }
  // [MIGRATION] 旧版 col3 只有 2 段（北美产业 + AI追踪），新增「策略分析」置顶后升 3 段：
  //            策略分析占 48%，其余 52% 按用户原两块比例分配，保留自定义拖拽结果
  if (Array.isArray(obj.col3) && obj.col3.length === 2) {
    const old = obj.col3.map(n => (typeof n === 'number' && isFinite(n) ? n : 50))
    const sum = old[0] + old[1] || 100
    out.col3 = [48, +(old[0] / sum * 52).toFixed(2), +(old[1] / sum * 52).toFixed(2)]
  } else {
    out.col3 = fix(obj.col3, DEFAULT_MODULE_HEIGHTS.col3)
  }
  // [MIGRATION] 旧版 col4 有 3 段（量化观察 + AI交易分析 + 交易记录），
  //            AI交易分析隐藏后缩为 2 段（AI追踪 + 交易记录）：
  //            把被移除的中间段高度平分给两侧，保留用户拖拽习惯
  if (Array.isArray(obj.col4) && obj.col4.length === 3) {
    const old = obj.col4.map(n => (typeof n === 'number' && isFinite(n) ? n : 0))
    const sum = old.reduce((a, b) => a + b, 0) || 100
    out.col4 = [+((old[0] + old[1] / 2) / sum * 100).toFixed(2), +((old[2] + old[1] / 2) / sum * 100).toFixed(2)]
  } else {
    out.col4 = fix(obj.col4, DEFAULT_MODULE_HEIGHTS.col4)
  }
  return out
}

/** 获取第3/4列内部模块高度比例 */
export function getPanoramaModuleHeights(): PanoramaModuleHeights {
  return normalizeModuleHeights(getItem<PanoramaModuleHeights>(STORAGE_KEYS.PANORAMA_MODULE_HEIGHTS, DEFAULT_MODULE_HEIGHTS))
}

/** 保存第3/4列内部模块高度比例 */
export function savePanoramaModuleHeights(h: PanoramaModuleHeights): void {
  setItem(STORAGE_KEYS.PANORAMA_MODULE_HEIGHTS, normalizeModuleHeights(h))
}

// ========== 定投：每账户每日定投额（备份/恢复落地用） ==========
// [WHY] 定投完整计划只在网页端编辑/执行，手机端无需（也无法）同步整套计划。
//       备份时只落「每个账户每天定投多少钱」，恢复后手机端即可展示 定投¥/天 与 可投天数；
//       QD占比、可投天数等其余数据都能由持仓/现金现算，不必备份。

/** 读取「每账户每日定投额」（元/交易日），缺省为 {} */
export function getDCADailyRates(): Record<string, number> {
  const raw = getItem<Record<string, number>>(STORAGE_KEYS.DCA_DAILY_RATES, {})
  const out: Record<string, number> = {}
  if (raw && typeof raw === 'object') {
    for (const k of ['ali', 'TX', 'JD']) {
      const v = raw[k]
      out[k] = typeof v === 'number' && isFinite(v) ? v : 0
    }
  }
  return out
}

/** 写入「每账户每日定投额」 */
export function saveDCADailyRates(rates: Record<string, number>): void {
  const out: Record<string, number> = {}
  for (const k of ['ali', 'TX', 'JD']) {
    const v = rates[k]
    out[k] = typeof v === 'number' && isFinite(v) ? v : 0
  }
  setItem(STORAGE_KEYS.DCA_DAILY_RATES, out)
}
