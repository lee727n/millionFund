// [WHY] 「批量录入」和「单个添加」过去各自拼装持仓+交易记录，
//       批量录入还错用了「调整持仓成本」的口径（昨日净值 + 买点画昨日），
//       与加仓/加减仓（今天买点 + 盘中估值 + 晚上净值重算）不一致。
// [WHAT] 把「一次新买入」的取价、份额计算、持仓写回、交易落盘收敛成组合式函数：
//       1. quoteFundPurchase —— 取今天该用的价格（净值未更新用估值并标 estimated）
//       2. commitFundPurchase —— 按加仓语义写持仓 + 建今日 buy 交易（含晚上重算所需字段）
// [SCOPE] 调成本（Detail / 全景 / Home 长按「调成本」）是另一条独立口径，不在这里，也不要改它。

import { fetchFundAccurateData } from '@/api/fundFast'
import { getCalendarDateStr } from '@/utils/navDate'
import { resolveAddValue, createBuyTrade } from '@/composables/useFundTrade'
import { getTradesByCode, removeTrade } from '@/utils/storage'
import { useHoldingStore } from '@/stores/holding'
import type { HoldingRecord } from '@/types/fund'

export interface FundPurchaseQuote {
  code: string
  name: string
  /** 用来算份额的价格：盘中估值 / 当期净值 / 无估值时上一期净值（仍标 estimated） */
  netValue: number
  /** true = 今天净值未出，交易记录标估值，等晚上/次日净值公布后重算份额 */
  estimated: boolean
  /** 买点固定画在自然日「今天」，跟加仓/加减仓一致 */
  buyDate: string
}

export interface FundPurchaseInput {
  code: string
  amount: number
  name?: string
  source?: string
  isQDII?: boolean
  sectors?: string
  /** 已有报价时直接复用（单个添加表单已经取过一次）；不传则内部重新取价 */
  quote?: FundPurchaseQuote
}

/** 非「今天买入」：前几天买的基金今天才录入，属于存量持仓成本迁移 */
export interface HistoricalHoldingInput {
  code: string
  /** 实盘账户里的持仓市值 */
  amount: number
  /** 持有收益（元），可为 0；用来反推真实成本净值 */
  profit: number
  name?: string
  source?: string
  isQDII?: boolean
  sectors?: string
}

/**
 * [WHAT] 取「今天新买入」的报价：统一走 resolveAddValue，不允许调用方自己拼 dwjz/gsz。
 * [WHY] 净值未更新时用盘中估值并标 estimated；无估值（债基等）退回上一期净值，
 *       但依然标 estimated，等当天净值公布后重算，避免永远按昨日净值成交。
 */
export async function quoteFundPurchase(
  code: string,
  isQDII: boolean = false,
  forceRefresh: boolean = true
): Promise<FundPurchaseQuote> {
  const data = await fetchFundAccurateData(code, isQDII, forceRefresh)
  const { netValue, estimated } = resolveAddValue(data)
  if (!(data.nav > 0) && !(data.estimate > 0)) {
    throw new Error('未获取到有效净值/估值')
  }
  return {
    code,
    name: data.name || code,
    netValue,
    estimated,
    buyDate: getCalendarDateStr()
  }
}

/**
 * [WHAT] 提交一笔新买入：持仓写回 + 交易记录落盘，全程复用加仓语义。
 * [WHY] 单独封装是为了让「单个添加 / 批量录入」共用同一套口径，避免以后又漂移回昨日净值。
 *
 * - 全新基金：建持仓，买入净值/份额按报价算，买点=今天；清掉删除残留的孤儿 buy/定投交易。
 * - 已有基金：按加仓累加份额，保留原 buyNetValue/buyDate；额外建一笔今日 buy 交易。
 * - 交易的 estimated/estimateAtTrade 由 createBuyTrade 写入，净值公布后自动转正并重算份额。
 */
export async function commitFundPurchase(
  input: FundPurchaseInput
): Promise<{ shares: number; quote: FundPurchaseQuote }> {
  const q = input.quote ?? await quoteFundPurchase(input.code, input.isQDII === true)
  const amount = input.amount
  if (!(amount > 0)) throw new Error('买入金额必须大于 0')
  if (!(q.netValue > 0)) throw new Error('买入净值必须大于 0')

  const shares = amount / q.netValue
  const holdingStore = useHoldingStore()
  const existing = holdingStore.getHoldingByCode(q.code)

  if (existing) {
    // [WHAT] 与 Detail/Home/全景的「加仓」一致：只加份额，不覆盖基础成本与首买日。
    await holdingStore.addOrUpdateHolding({
      ...existing,
      shares: (existing.shares || 0) + shares,
      source: input.source || existing.source,
      isQDII: input.isQDII ?? existing.isQDII
    })
  } else {
    // [WHY] 删除持仓后重加时，旧 buy / 定投记录可能残留；不清会出现重复买点。
    getTradesByCode(q.code)
      .filter(t => t.type === 'buy' || t.type === 'auto_invest')
      .forEach(t => removeTrade(t.id))

    const record: HoldingRecord = {
      code: q.code,
      name: q.name || input.name || q.code,
      buyNetValue: q.netValue,
      shares,
      buyDate: q.buyDate,
      holdingDays: 0,
      industrySectors: input.sectors?.trim() || undefined,
      source: input.source,
      isQDII: input.isQDII,
      createdAt: Date.now()
    }
    await holdingStore.addOrUpdateHolding(record)
  }

  createBuyTrade({
    code: q.code,
    name: q.name || input.name || q.code,
    date: q.buyDate,
    amount,
    netValue: q.netValue,
    shares,
    estimated: q.estimated,
    source: input.source
    // adjustCash 不传 → 默认 true，与加仓/减仓一致（买入扣对应账户现金）
  })

  return { shares, quote: q }
}

/**
 * [WHAT] 非「今天买入」的旧批量录入口径：实盘账户前几天已买，今天才补录持仓。
 * [WHY] 这类录入的金额/收益是平台按「已公布净值（通常昨日）」展示的，必须：
 *       - 份额 = 持仓市值 / nav（不是今天估值）
 *       - 买点 = navDate（净值对应交易日）
 *       - 成本净值 = (持仓市值 - 持有收益) / 份额
 *       - 不动现金、不标 estimated（存量迁移，不是今天的新支出）
 *       这正是调成本/实盘对齐口径，和「今天新买入」严格二选一。
 */
export async function commitHistoricalHolding(input: HistoricalHoldingInput): Promise<{
  shares: number
  buyNetValue: number
  navDate: string
  name: string
}> {
  const amount = input.amount
  const profit = input.profit || 0
  if (!(amount > 0)) throw new Error('持仓金额必须大于 0')

  const holdingStore = useHoldingStore()
  if (holdingStore.getHoldingByCode(input.code)) {
    throw new Error('该基金已存在，无需重复添加')
  }

  const data = await fetchFundAccurateData(input.code, input.isQDII === true)
  const buyPrice = data.nav > 0 ? data.nav : 1
  const navDate = data.navDate || ''
  const shares = amount / buyPrice
  const buyNetValue = profit !== 0 && shares > 0 ? (amount - profit) / shares : buyPrice
  const name = data.name || input.name || input.code

  const record: HoldingRecord = {
    code: input.code,
    name,
    buyNetValue,
    shares,
    buyDate: navDate,
    holdingDays: 0,
    industrySectors: input.sectors?.trim() || undefined,
    source: input.source,
    isQDII: input.isQDII,
    createdAt: Date.now()
  }
  await holdingStore.addOrUpdateHolding(record)

  // [WHAT] 买点画在净值对应交易日；amount 用真实成本（市值-收益），不动现金。
  createBuyTrade({
    code: input.code,
    name,
    date: navDate,
    amount: amount - profit,
    netValue: buyNetValue,
    shares,
    estimated: false,
    source: input.source,
    adjustCash: false
  })

  return { shares, buyNetValue, navDate, name }
}
