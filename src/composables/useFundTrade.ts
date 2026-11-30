// [WHY] 添加基金 / 加仓 / 减仓 / 截图导入 多处都在重复「决定用净值还是估值」+「创建交易记录」的逻辑，
//       且字段拼装极易不一致（漏 estimated / 漏 source / 漏 estimateAtTrade）。
// [WHAT] 本 composable 把这两块抽成唯一出口：
//       1. resolveAddValue(data) —— 根据 fetchFundAccurateData 的结论决定「用哪期的价格算份额」+ 是否估值
//       2. createBuyTrade(params) —— 统一创建买入交易记录（K线买点标记 + 晚上净值更新后自动重算份额）
// [SCOPE] 全部交易写入入口已统一：Holding.vue(单加+批量导入)、Detail.vue(加仓/减仓)、
//        Home.vue(加仓/减仓)、PanoramaDashboard.vue(加仓/减仓)、ScreenshotImport.vue(截图导入)、
//        holding.ts(自愈补齐买点) 均改调本 composable。
//        AITracking.vue 因数据模型(AITrackingRecord)与确认逻辑(日期匹配历史净值)不同，保持独立未合并。

import { addTrade, getTradesByCode, getPanoramaAccountCash, savePanoramaAccountCash } from '@/utils/storage'
import type { FundAccurateData } from '@/api/fundFast'
import type { TradeType } from '@/types/fund'

/**
 * [WHAT] 决定「今天添加/加仓时，用哪期的价格来算份额」
 * [WHY] 交易时间内（净值未公布）应该用盘中实时估值（gsz）算份额，等晚上净值公布后
 *       再由 updateTradesByCode 用正式净值重算；净值已公布的日子直接走净值。
 * @returns netValue 用来算份额的价格；estimated 是否用估值（决定晚上要不要重算）
 */
export function resolveAddValue(data: FundAccurateData): { netValue: number; estimated: boolean } {
  // [WHAT] 净值已更新（今天该拿到的那期净值已出）：直接用净值，不算估值
  if (data.navIsCurrent) {
    return { netValue: data.nav > 0 ? data.nav : 1, estimated: false }
  }

  // [WHAT] 净值未更新 + 有实时估值（盘中/午休/盘后公布前）：用估值，标记晚上重算
  if (data.estimate > 0) {
    return { netValue: data.estimate, estimated: true }
  }

  // [EDGE] 无估值（如 011062 这类没有 fundgz 的债基）：只能退回上一期净值。
  // [WHY] 与 Detail/Home/全景的加仓弹窗口径对齐：只要 navIsCurrent=false 就标 estimated，
  //       晚上/次日真净值出来后 updateTradesByCode + getTodayFirstBuyCorrection 会按当天净值重算份额。
  //       旧代码这里标 false，导致「无估值基金」永远拿昨日净值成交、再也不重算。
  return { netValue: data.nav > 0 ? data.nav : 1, estimated: true }
}

/**
 * [WHAT] 统一创建一笔交易记录（买入/卖出/分红/定投通用出口）
 * [WHY] 加仓/减仓/单加/批量导入/截图导入 多处都在拼装同一套 addTrade 字段，
 *       且极易漏 estimated / 漏 estimateAtTrade / 漏 source。本函数收敛成唯一出口。
 * [NOTE] estimated/estimateAtTrade 由调用方按 resolveAddValue 的结论传入，本函数只负责拼装 + 落盘。
 */
export function createTrade(params: {
  code: string
  name: string
  type: TradeType
  date: string
  amount: number
  netValue: number
  shares: number
  fee?: number
  estimated: boolean
  source?: string
  /** [WHAT] 是否联动对应账户的现金余额（买入扣减 / 卖出加回）。历史/批量/自愈类建交易传 false，避免把存量持仓成本误当新支出 */
  adjustCash?: boolean
  /** [WHAT] 显式交易 id（定投用确定性 id dca_<planId>_<date> 以便跨设备幂等合并）；不传则自动生成 */
  id?: string
}): void {
  addTrade({
    id: params.id ?? '',
    code: params.code,
    name: params.name,
    type: params.type,
    date: params.date,
    amount: params.amount,
    netValue: params.netValue,
    shares: params.shares,
    fee: params.fee ?? 0,
    estimated: params.estimated,
    // [WHAT] 估值快照：保存交易时用的估值，便于后续按涨跌幅口径计算
    estimateAtTrade: params.estimated ? params.netValue : undefined,
    source: params.source,
    createdAt: Date.now()
  })

  // [WHAT] 交易联动现金余额：买入扣减、卖出加回对应账户现金
  // [WHY] 用户希望「加仓/新增基金」自动从对应账户现金扣款、「减仓/清仓」自动回款，形成实时可用资金视图
  // [GUARD] 仅对 支付宝/腾讯/京东 三账户维护现金；adjustCash:false 跳过历史/截图/自愈类建交易
  if (params.adjustCash !== false && params.source) {
    const CASH_ACCOUNTS = ['ali', 'TX', 'JD'] as const
    if ((CASH_ACCOUNTS as readonly string[]).includes(params.source) && params.amount > 0) {
      // [WHAT] 买入(buy)与定投(auto_invest)都扣减账户现金；卖出(sell)回款；其余(分红)不动
      const delta = params.type === 'buy' || params.type === 'auto_invest'
        ? -params.amount
        : params.type === 'sell'
          ? params.amount
          : 0
      if (delta !== 0) {
        const cash = getPanoramaAccountCash()
        cash[params.source] = (cash[params.source] || 0) + delta
        savePanoramaAccountCash(cash)
      }
    }
  }
}

/**
 * [WHAT] 创建一笔「买入」交易记录（单加 / 批量导入 / 截图导入 走这里）
 * [WHY] 这笔记录是 K线买点标记的数据源（MiniKLineChart 直接读 getTradesByCode），
 *       同时也是晚上净值更新后自动重算份额的载体（estimated: true 的交易会被 updateTradesByCode 覆盖成净值）。
 */
export function createBuyTrade(params: {
  code: string
  name: string
  date: string
  amount: number
  netValue: number
  shares: number
  estimated: boolean
  source?: string
  adjustCash?: boolean
}): void {
  createTrade({ ...params, type: 'buy' })
}

/**
 * [WHAT] 净值公布后，计算「今天首次添加（单笔买入、无减仓）」持仓应用正式净值后的份额/买入净值
 * [WHY] 交易时间内添加用的是盘中估值算份额；晚上净值公布后，交易记录已被 updateTradesByCode
 *       改成净值，但持仓的 shares/buyNetValue 还是估值口径 → 若不改，市值会凭空差一个估值误差。
 *       这里给出纠正值，由调用方（useFundValuation / holdingStore）写回各自的持仓状态。
 * [RETURNS] null = 不适用（非今天买入 / 多笔买入=加仓过 / 有减仓 / 金额无效 / 非估值单=批量导入），
 *           调用方不动该持仓。
 */
export function getTodayFirstBuyCorrection(
  code: string,
  nav: number,
  buyDate: string,
  today: string
): { shares: number; buyNetValue: number } | null {
  if (!(nav > 0)) return null
  if (buyDate !== today) return null
  const trades = getTradesByCode(code)
  const buys = trades.filter(t => t.type === 'buy')
  if (buys.length !== 1) return null                 // 多笔买入（加仓过）的不动
  if (trades.some(t => t.type === 'sell')) return null // 减仓过的不动
  // [FIX] 当天有定投(auto_invest) 时必须放弃纠正。
  //       本函数返回的 shares 会**整体覆盖** holding.shares（只按那唯一一笔 buy 的金额重算），
  //       而定投的份额是执行时单独累加上去的 → 不挡住的话，晚上净值公布后定投份额被抹掉，
  //       表现为「定投记录还在、份额却回到没定投之前」。
  if (trades.some(t => t.type === 'auto_invest')) return null
  const buy = buys[0]
  if (!buy.amount) return null
  // [WHAT] 只有「今天用非当期价格建的单」才需要晚上重算（estimateAtTrade 在 createTrade 里仅 estimated 时写入）。
  //       调成本走独立入口、不建交易，自然没有 estimateAtTrade → 永不重算，实盘昨日净值口径得以保留。
  //       批量录入已改为「今天新买」口径，同样走估值/estimated，晚上按当天净值重算。
  if (!buy.estimateAtTrade) return null
  // [WHAT] 白天用估值算的份额，晚上净值公布后：把「投入金额(buy.amount)」拿出来，
  //       用正式净值重算 份额 = 投入金额 / 净值、买入净值 = 净值。
  // [WHY] 实盘账户就是拿今天更新的净值去算份额，不需要参考白天买入价做等比例缩放——
  //       那个价格因子缩放反而把带历史盈亏的批量导入算错（用户 2026-09-22 否决）。
  return { shares: buy.amount / nav, buyNetValue: nav }
}
