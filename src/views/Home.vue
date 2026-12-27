<script lang="ts">
export default {
  name: 'home'
}
</script>

<script setup lang="ts">
// [WHY] 首页 - 展示自选基金列表、市场概览和快捷入口
// [WHAT] 支持下拉刷新、左滑删除、点击跳转搜索添加、设置提醒

import { ref, onMounted, watch, computed, onUnmounted, nextTick, onActivated, onDeactivated } from 'vue'
import { useRouter } from 'vue-router'
import { useFundStore } from '@/stores/fund'
import { useHoldingStore } from '@/stores/holding'
import { useAITrackingStore } from '@/stores/aiTracking'
import { fetchMarketIndicesFast, fetchGlobalIndices, type MarketIndexSimple, type GlobalIndex, fetchTopHoldings, type HoldingStock, fetchIntradayData, type IntradayPoint, fetchFundAccurateData, fetchNetValueHistoryFast, fetchSimpleKLineData } from '@/api/fundFast'
import { fetchUsSectorOverview, type UsSectorOverview, type UsSectorData } from '@/api/usSector'
import { fetchFinanceNews, type NewsItem, getTradingSession, type TradingSession } from '@/api/tiantianApi'
import { showConfirmDialog, showToast, showLoadingToast, closeToast } from 'vant'
import { addStarredFund, removeStarredFund, isStarredFund, getStarredFunds, starMetaFromFund, getPanoramaAccountCash } from '@/utils/storage'
import { getAccountDailyRateMap, executeDueDCAsCloud } from '@/utils/dca'
import { createTrade } from '@/composables/useFundTrade'
import type { TradeType } from '@/types/fund'
import { tradeTypeLabel } from '@/types/fund'
import { resolveFundValue, type FundValueResult } from '@/utils/fundValue'
import { getCalendarDateStr } from '@/utils/navDate'
import FundCard from '@/components/FundCard.vue'
import FundGridItem from '@/components/FundGridItem.vue'
import StrategyAnalysisPanel from '@/components/StrategyAnalysisPanel.vue'
import riseW from '@/assets/riseW.jpg'
import downW from '@/assets/downW.jpg'
import aliIcon from '@/assets/ali.jpg'
import txIcon from '@/assets/TX.jpg'
import jdIcon from '@/assets/JD.jpg'
import eyeIcon from '@/assets/eye.png'

const router = useRouter()
const fundStore = useFundStore()
const holdingStore = useHoldingStore()
const aiTrackingStore = useAITrackingStore()

const topHoldingsModal = ref<{ open: boolean; fund: any; stocks: HoldingStock[]; loading: boolean }>({
  open: false,
  fund: null,
  stocks: [],
  loading: false
})

async function openTopHoldings(fund: any, event: Event) {
  event.stopPropagation()
  topHoldingsModal.value = { open: true, fund, stocks: [], loading: true }
  try {
    const stocks = await fetchTopHoldings(fund.code)
    topHoldingsModal.value.stocks = stocks
  } catch (err) {
    console.error('获取重仓股失败:', err)
  } finally {
    topHoldingsModal.value.loading = false
  }
}

function closeTopHoldings() {
  topHoldingsModal.value.open = false
}

// [WHAT] 长按事件处理
function handleFundLongpress(fund: any, position: { top: number; left: number; width: number; height: number }) {
  console.log('Home received longpress for fund:', fund?.code, fund?.name, 'position:', position)
  selectedFundForAction.value = fund

  // 调整横条位置，确保不超出屏幕边界
  // 横条宽度约: 5个按钮(70px*5) = 350px
  // 横条高度约: 36px
  const actionBarWidth = 350
  const actionBarHeight = 36
  const gap = 8 // 与卡片的间隙

  let adjustedLeft = position.left
  let adjustedTop = position.top + gap

  // 如果横条会超出屏幕右边，调整位置
  if (adjustedLeft + actionBarWidth > window.innerWidth) {
    adjustedLeft = window.innerWidth - actionBarWidth - 16
  }

  // 如果横条会超出屏幕左边，调整位置
  if (adjustedLeft < 16) {
    adjustedLeft = 16
  }

  // 如果横条会超出屏幕底部，调整位置到卡片上方
  if (adjustedTop + actionBarHeight > window.innerHeight) {
    // 显示在卡片上方
    // 卡片顶部位置 = 卡片底部位置 - 卡片高度
    adjustedTop = position.top - position.height - actionBarHeight - gap
  }

  actionBarPosition.value = {
    top: adjustedTop,
    left: adjustedLeft,
    width: actionBarWidth
  }

  showFundActionBar.value = true
}

// [WHAT] 关闭操作横条
function closeActionBar() {
  showFundActionBar.value = false
}

// [WHAT] AI追踪添加相关函数
function resetNewRecord() {
  newRecord.value = {
    date: '',
    sellCode: '',
    sellName: '',
    buyCode: '',
    buyName: ''
  }
}

async function fetchFundInfo(type: 'sell' | 'buy') {
  const code = type === 'sell' ? newRecord.value.sellCode : newRecord.value.buyCode
  if (!code) return

  try {
    const fundInfo = await fetchFundAccurateData(code)
    if (fundInfo) {
      if (type === 'sell') {
        newRecord.value.sellName = fundInfo.name
      } else {
        newRecord.value.buyName = fundInfo.name
      }
    }
  } catch (e) {
    console.error('Failed to fetch fund info:', e)
  }
}

function getSnapshotDate(info: { isNav?: boolean; navDate?: string; estimateTime?: string }, fallback: string): string {
  if (info.isNav && info.navDate) return info.navDate
  const estimateDate = info.estimateTime?.slice(0, 10)
  return estimateDate || fallback
}

async function confirmAddRecord() {
  if (!newRecord.value.sellCode || !newRecord.value.buyCode) {
    showToast({ message: '请填写基金代码', duration: 2000 })
    return
  }

  showLoadingToast('添加中...')

  try {
    let sellName = newRecord.value.sellName
    let buyName = newRecord.value.buyName
    let sellNav = 0
    let buyNav = 0
    let sellNavEstimated = false
    let buyNavEstimated = false
    let sellNavDate = ''
    let buyNavDate = ''
    const targetDate = newRecord.value.date || getCalendarDateStr() // 本地时间

    if (newRecord.value.date) {
      const historyDays = Math.ceil((new Date().getTime() - new Date(newRecord.value.date).getTime()) / (1000 * 60 * 60 * 24)) + 10

      const [sellHistory, buyHistory] = await Promise.all([
        fetchNetValueHistoryFast(newRecord.value.sellCode, historyDays),
        fetchNetValueHistoryFast(newRecord.value.buyCode, historyDays)
      ])

      const sellRecord = sellHistory.records?.find(r => r.date === newRecord.value.date)
      const buyRecord = buyHistory.records?.find(r => r.date === newRecord.value.date)

      if (sellRecord && buyRecord) {
        sellName = sellName || newRecord.value.sellCode
        buyName = buyName || newRecord.value.buyCode
        sellNav = sellRecord.netValue
        buyNav = buyRecord.netValue
        sellNavDate = newRecord.value.date
        buyNavDate = newRecord.value.date
      } else {
        const [sellInfo, buyInfo] = await Promise.all([
          // [FIX] 使用 forceRefresh 强制获取最新数据
          fetchFundAccurateData(newRecord.value.sellCode, false, true),
          fetchFundAccurateData(newRecord.value.buyCode, false, true)
        ])
        if (sellInfo && sellInfo.currentValue > 0) {
          sellName = sellInfo.name
          sellNav = sellInfo.currentValue
          sellNavEstimated = !sellInfo.isNav
          sellNavDate = getSnapshotDate(sellInfo, newRecord.value.date)
        } else {
          showToast({ message: '获取卖出基金信息失败', duration: 2000 })
          closeToast()
          return
        }
        if (buyInfo && buyInfo.currentValue > 0) {
          buyName = buyInfo.name
          buyNav = buyInfo.currentValue
          buyNavEstimated = !buyInfo.isNav
          buyNavDate = getSnapshotDate(buyInfo, newRecord.value.date)
        } else {
          showToast({ message: '获取买入基金信息失败', duration: 2000 })
          closeToast()
          return
        }
      }
    } else {
      const [sellInfo, buyInfo] = await Promise.all([
        fetchFundAccurateData(newRecord.value.sellCode),
        fetchFundAccurateData(newRecord.value.buyCode)
      ])
      if (sellInfo && sellInfo.currentValue > 0) {
        sellName = sellInfo.name
        sellNav = sellInfo.currentValue
        sellNavEstimated = !sellInfo.isNav
        sellNavDate = getSnapshotDate(sellInfo, targetDate)
      } else {
        showToast({ message: '获取卖出基金信息失败或无估值数据', duration: 2000 })
        closeToast()
        return
      }
      if (buyInfo && buyInfo.currentValue > 0) {
        buyName = buyInfo.name
        buyNav = buyInfo.currentValue
        buyNavEstimated = !buyInfo.isNav
        buyNavDate = getSnapshotDate(buyInfo, targetDate)
      } else {
        showToast({ message: '获取买入基金信息失败或无估值数据', duration: 2000 })
        closeToast()
        return
      }
    }

    aiTrackingStore.addRecord({
      sellCode: newRecord.value.sellCode,
      sellName: sellName,
      sellNav: sellNav,
      sellNavEstimated: sellNavEstimated,
      sellNavDate: sellNavDate,
      buyCode: newRecord.value.buyCode,
      buyName: buyName,
      buyNav: buyNav,
      buyNavEstimated: buyNavEstimated,
      buyNavDate: buyNavDate,
      date: targetDate
    })

    showToast({ message: '添加成功', duration: 2000 })
    resetNewRecord()
    showAddModal.value = false
  } catch (e) {
    showToast({ message: '添加失败', duration: 2000 })
    console.error(e)
  }
}

// [WHAT] 调整成本相关函数
function editHolding() {
  const holding = selectedFundForAction.value
  if (!holding) {
    showToast('暂未持有该基金')
    return
  }

  // 填充当前持仓数据（优先使用保存的市值和收益）
  costFormData.value = {
    code: holding.code,
    name: holding.name,
    amount: (holding.marketValue || holding.shares * holding.currentValue || 0).toString(),
    profit: (holding.profit !== undefined ? holding.profit : (holding.currentValue && holding.buyNetValue ? (holding.currentValue - holding.buyNetValue) * holding.shares : 0)).toString()
  }
  showCostDialog.value = true
}

async function submitCostAdjust() {
  const marketValue = parseFloat(costFormData.value.amount)
  const profit = parseFloat(costFormData.value.profit)

  console.log('[调整成本] 开始处理', { marketValue, profit })

  if (!marketValue || marketValue <= 0) {
    showToast('请输入有效的持仓市值')
    return
  }
  if (isNaN(profit)) {
    showToast('请输入有效的持仓收益')
    return
  }

  const holding = selectedFundForAction.value
  if (!holding) {
    console.log('[调整成本] 未找到持仓记录')
    return
  }
  // 从 store 拿最新状态，避免快照陈旧（用户先改来源再调成本会覆盖回旧 source）
  const cur = holdingStore.holdings.find((h) => h.code === holding.code)
  const base = cur || holding as any

  console.log('[调整成本] 当前持仓', base)
  showLoadingToast('正在获取最新净值...')

  try {
    // 从网络获取最新净值（直接使用fetchFundAccurateData，JSONP接口已废弃）
    console.log('[调整成本] 开始获取最新净值，基金代码:', base.code)
    let latestNetValue: { netValue: number; date: string; changeRate: number } | null = null
    try {
      const accurateData = await fetchFundAccurateData(base.code, base.isQDII, true)
      if (accurateData && accurateData.nav > 0) {
        latestNetValue = {
          netValue: accurateData.nav,
          date: accurateData.navDate,
          changeRate: accurateData.navChange
        }
        console.log('[调整成本] 获取成功:', `净值: ${accurateData.nav}, 日期: ${accurateData.navDate}`)
      }
    } catch (e) {
      console.log('[调整成本] 获取净值失败:', e)
    }

    if (!latestNetValue || latestNetValue.netValue <= 0) {
      console.log('[调整成本] 获取净值失败', latestNetValue)
      showToast('获取最新净值失败，请稍后重试')
      return
    }

    const currentNetValue = latestNetValue.netValue

    // 计算份额
    const newShares = marketValue / currentNetValue

    // 根据持仓市值和持仓收益反推成本净值
    // 成本市值 = 持仓市值 - 持仓收益
    // 成本净值 = 成本市值 / 份额 = (持仓市值 - 持仓收益) / (持仓市值 / 当前净值) = 当前净值 - 持仓收益 / 份额
    const costMarketValue = marketValue - profit
    const costNetValue = newShares > 0 ? costMarketValue / newShares : currentNetValue

    // 累计涨幅 = (当前净值 - 成本净值) / 成本净值 * 100%
    const addedGain = ((currentNetValue - costNetValue) / costNetValue) * 100

    console.log('[调整成本] 计算结果:', {
      用户输入市值: marketValue,
      用户输入收益: profit,
      当前净值: currentNetValue,
      计算份额: newShares.toFixed(2),
      成本市值: costMarketValue.toFixed(2),
      成本净值: costNetValue.toFixed(4),
      累计涨幅: addedGain.toFixed(2) + '%'
    })

    const record = {
      code: base.code,
      name: base.name,
      buyNetValue: costNetValue,
      shares: newShares,
      buyDate: base.buyDate,
      holdingDays: base.holdingDays,
      industrySectors: base.industrySectors,
      source: base.source,
      isQDII: base.isQDII,
      createdAt: base.createdAt,
      currentValue: currentNetValue,
      addedGain: addedGain,
      marketValue: marketValue,
      profit: profit
    }

    console.log('[调整成本] 更新持仓记录', {
      code: record.code,
      name: record.name,
      buyNetValue: record.buyNetValue,
      shares: record.shares,
      currentValue: record.currentValue,
      addedGain: record.addedGain.toFixed(2) + '%'
    })
    holdingStore.addOrUpdateHolding(record)
    showToast('成本调整成功')
  } catch (error) {
    console.error('[调整成本] 成本调整失败:', error)
    showToast('成本调整失败')
  } finally {
    closeToast()
    showCostDialog.value = false
  }
}

// [WHAT] 来源管理相关函数
function getSourceLabel(value: string) {
  const option = sourceOptions.find(opt => opt.value === value)
  return option ? option.text : value
}

function manageSource() {
  const holding = selectedFundForAction.value
  if (!holding) {
    showToast('暂未持有该基金')
    return
  }

  // 填充当前来源数据
  sourceFormData.value.source = holding.source || ''
  sourceFormData.value.isQDII = holding.isQDII || false
  showSourceDialog.value = true
}

async function submitSourceAdjust() {
  const source = sourceFormData.value.source.trim()
  const isQDII = sourceFormData.value.isQDII

  const holding = selectedFundForAction.value
  if (!holding) return

  // 更新持仓记录
  const record = {
    ...holding,
    source: source,
    isQDII: isQDII
  }

  await holdingStore.addOrUpdateHolding(record)
  showToast('来源更新成功')
  showSourceDialog.value = false
}

// [WHAT] 操作横条按钮点击处理
function handleActionConvert() {
  // 转换：打开AI追踪添加弹窗，并自动填充卖出基金code和日期
  closeActionBar()

  // 重置表单
  resetNewRecord()

  // 自动填充卖出基金代码和名称
  if (selectedFundForAction.value) {
    newRecord.value.sellCode = selectedFundForAction.value.code
    newRecord.value.sellName = selectedFundForAction.value.name
    // 自动填充今日日期
    newRecord.value.date = getCalendarDateStr() // 本地时间
  }

  // 打开弹窗
  showAddModal.value = true
}

function handleActionAdjust() {
  // 调仓：直接打开调整成本弹窗
  closeActionBar()
  editHolding()
}

function handleActionSource() {
  // 来源：直接打开来源管理弹窗
  closeActionBar()
  manageSource()
}

function handleActionDelete() {
  // 删除：调用删除持仓功能
  closeActionBar()
  if (selectedFundForAction.value) {
    showConfirmDialog({
      title: '确认删除',
      message: `确认删除 ${selectedFundForAction.value.name} (${selectedFundForAction.value.code})？`,
    })
      .then(() => {
        // 确认删除
        holdingStore.removeHolding(selectedFundForAction.value.code)
        showToast('已删除')
      })
      .catch(() => {
        // 取消删除
      })
  }
}

function handleActionStar() {
  // 星标：切换基金的星标状态
  closeActionBar()
  if (selectedFundForAction.value) {
    const code = selectedFundForAction.value.code
    if (isStarredFund(code)) {
      removeStarredFund(code)
      showToast('已取消星标')
    } else {
      addStarredFund(code, starMetaFromFund(selectedFundForAction.value))
      showToast('已加入星标K线')
    }
  }
}

// [WHAT] 交易相关
const showTradeDialog = ref(false)
const tradeFormData = ref({
  type: 'buy' as TradeType,
  amount: '',
  netValue: '',
  date: '',
  isEstimate: false,
  isClear: false,
  clearRatio: 1 // [WHAT] 清仓比例：1=全清, 0.5=1/2, 1/3, 0.25=1/4
})
const tradeNetValueHistory = ref<{ time: string; value: number }[]>([])
let tradeHistoryFund = ''
// [WHAT] 交易弹窗的实时值：resolveFundValue 的结果，供 lookupNetValue / onTradeDateChange 复用
// [WHY] 原来是 value + isEstimate 两个独立变量，必须手写保持同步，漏改一处就会
//       「显示净值却标成估值」。合并成一个结果对象，isEstimate 由 isConfirmed 推导。
let tradeRealtimeValue: FundValueResult | null = null

// [WHAT] 把实时值写进交易表单
function applyRealtimeValue() {
  if (!tradeRealtimeValue) return
  const r = tradeRealtimeValue
  // [WHAT] value === 0 是「本次没取到值」的信号（盘中估值失败时特意置 0，
  //        为的是让 updateHoldingWithAccurateData 跳过更新、保持旧市值）。
  //        但交易弹窗不能空着，此时退回上一期净值，并保持 estimated。
  const v = r.hasValue ? r.value : r.nav
  if (!(v > 0)) return
  tradeFormData.value.netValue = v.toFixed(4)
  tradeFormData.value.isEstimate = !r.isConfirmed
}

async function handleActionTrade() {
  closeActionBar()
  const holding = selectedFundForAction.value
  if (!holding) {
    showToast('未选择基金')
    return
  }

  // 立即填充基础数据并显示弹窗
  tradeFormData.value = {
    type: 'buy',
    amount: '',
    netValue: holding.currentValue ? holding.currentValue.toFixed(4) : '',
    date: getCalendarDateStr(), // 本地时间
    isEstimate: true,
    isClear: false,
    clearRatio: 1
  }
  showTradeDialog.value = true

  // 等待弹窗DOM渲染完成
  await nextTick()

  // 并行加载：净值历史 + 最新估值
  const tasks: Promise<void>[] = []

  if (tradeHistoryFund !== holding.code) {
    tasks.push(
      fetchSimpleKLineData(holding.code, 400).then(data => {
        tradeNetValueHistory.value = data.map(d => ({ time: d.time, value: d.value }))
        tradeHistoryFund = holding.code
        lookupNetValue(tradeFormData.value.date)
      }).catch(() => {})
    )
  } else {
    // 同一基金，直接用已有历史数据查找
    lookupNetValue(tradeFormData.value.date)
  }

  tasks.push(
    // [FIX] 使用 forceRefresh 强制获取最新数据
    // [WHAT] 判断「用净值还是估值 / 净值是不是今天的」全部交给 resolveFundValue，
    //        这里只消费结果，不再自己写 dataSource 分支 + 日期兜底
    resolveFundValue(holding.code, holding.isQDII, true).then(result => {
      tradeRealtimeValue = result
      const today = getCalendarDateStr() // 本地时间 YYYY-MM-DD

      if (tradeHistoryFund !== holding.code || tradeFormData.value.date >= today) {
        applyRealtimeValue()
      }
    }).catch(() => {})
  )

  await Promise.all(tasks)
}

// [WHAT] 根据日期从历史净值中查找；今天/未来日期使用实时估值或净值
function lookupNetValue(date: string) {
  if (!date) return
  const today = getCalendarDateStr() // 本地时间 YYYY-MM-DD

  // 今天或未来日期 → 使用实时数据（可能是估值或净值）
  if (date >= today) {
    applyRealtimeValue()
    return
  }

  // 过去日期 → 查历史
  if (tradeNetValueHistory.value.length === 0) return
  const record = tradeNetValueHistory.value.find(d => d.time === date)
  if (record) {
    tradeFormData.value.netValue = record.value.toFixed(4)
    tradeFormData.value.isEstimate = false
  } else {
    const nearby = findNearestNetValue(date)
    if (nearby) {
      tradeFormData.value.netValue = nearby.value.toFixed(4)
      tradeFormData.value.isEstimate = true
    }
  }
}

// [WHAT] 查找最近的交易日净值
function findNearestNetValue(date: string) {
  const history = tradeNetValueHistory.value
  if (history.length === 0) return null
  const dateTs = new Date(date).getTime()
  let nearest = history[0]
  let minDiff = Math.abs(dateTs - new Date(history[0].time).getTime())
  for (const item of history) {
    const diff = Math.abs(dateTs - new Date(item.time).getTime())
    if (diff < minDiff) {
      minDiff = diff
      nearest = item
    }
  }
  return nearest
}

// [WHAT] 交易日期变化时自动查找历史净值
function onTradeDateChange(newDate: string) {
  if (newDate && tradeNetValueHistory.value.length > 0) {
    lookupNetValue(newDate)
  }
  // 即使历史没加载，也用实时数据处理今天/未来
  const today = getCalendarDateStr() // 本地时间
  if (newDate >= today) {
    applyRealtimeValue()
  }
}

// 保留watch作为backup
watch(() => tradeFormData.value.date, (newDate) => {
  if (showTradeDialog.value && newDate && tradeNetValueHistory.value.length > 0) {
    lookupNetValue(newDate)
  }
})

// [WHAT] 清仓：切换交易类型时联动设置 isClear；清仓 = 按比例卖出持仓份额
type TradeTab = 'buy' | 'sell' | 'clear'
function setTradeType(t: TradeTab) {
  if (t === 'clear') {
    tradeFormData.value.type = 'sell'
    tradeFormData.value.isClear = true
    tradeFormData.value.clearRatio = 1 // 默认全清
    fillClearAmount()
  } else {
    tradeFormData.value.type = t
    tradeFormData.value.isClear = false
  }
}

// [WHAT] 清仓比例切换：更新带出的份额/金额
function setClearRatio(r: number) {
  tradeFormData.value.clearRatio = r
  fillClearAmount()
}

// [WHAT] 清仓模式下，按「当前持仓份额 × 清仓比例 × 成交净值」自动带出卖出金额（无需用户手算）
function fillClearAmount() {
  const code = selectedFundForAction.value?.code
  const h = code ? holdingStore.holdings.find(x => x.code === code) : null
  const totalShares = h?.shares || 0
  const ratio = tradeFormData.value.clearRatio || 1
  const shares = ratio >= 1 ? totalShares : Math.round(totalShares * ratio * 100) / 100
  const nv = parseFloat(tradeFormData.value.netValue)
  if (shares > 0 && nv > 0) {
    tradeFormData.value.amount = (shares * nv).toFixed(2)
  } else {
    tradeFormData.value.amount = ''
  }
}

// 清仓模式下：净值到位（实时估值/历史查找）或比例变化时，自动刷新带出的金额
watch(
  () => [tradeFormData.value.isClear, tradeFormData.value.clearRatio, tradeFormData.value.netValue],
  () => { if (tradeFormData.value.isClear) fillClearAmount() }
)

// [WHAT] 清仓比例选项（全清 / 1/2 / 1/3 / 1/4），供按钮渲染与文案统一
const CLEAR_RATIOS = [
  { value: 1, label: '全清' },
  { value: 0.5, label: '1/2' },
  { value: 1 / 3, label: '1/3' },
  { value: 0.25, label: '1/4' }
]
function clearRatioLabel(): string {
  const r = tradeFormData.value.clearRatio
  const found = CLEAR_RATIOS.find(x => Math.abs(x.value - r) < 1e-6)
  return found ? found.label : (r >= 1 ? '全清' : r.toString())
}
function isClearRatioActive(v: number): boolean {
  return Math.abs(tradeFormData.value.clearRatio - v) < 1e-6
}

async function submitTrade() {
  const holding = selectedFundForAction.value
  if (!holding) return

  const netValue = parseFloat(tradeFormData.value.netValue)
  const date = tradeFormData.value.date || getCalendarDateStr() // 本地时间
  const isEstimate = tradeFormData.value.isEstimate
  const isClear = tradeFormData.value.isClear

  // [WHAT] 清仓：按「当前持仓份额」自动带出份额与金额，无需用户手填
  let type: TradeType = tradeFormData.value.type
  let shares: number
  let amount: number
  if (isClear) {
    const currentHolding = holdingStore.holdings.find(h => h.code === holding.code)
    const totalShares = currentHolding?.shares || 0
    const ratio = tradeFormData.value.clearRatio || 1
    if (totalShares <= 0) {
      showToast('当前无持仓份额可清仓')
      return
    }
    if (!netValue || netValue <= 0) {
      showToast('请输入有效的净值')
      return
    }
    type = 'sell'
    // 全清(ratio>=1)直接卖光；按比例则四舍五入保留 2 位份额
    const sellShares = ratio >= 1 ? totalShares : Math.round(totalShares * ratio * 100) / 100
    shares = sellShares
    amount = sellShares * netValue
    tradeFormData.value.amount = amount.toFixed(2)
  } else {
    amount = parseFloat(tradeFormData.value.amount)
    if (!amount || amount <= 0) {
      showToast('请输入有效的交易金额')
      return
    }
    if (!netValue || netValue <= 0) {
      showToast('请输入有效的净值')
      return
    }
    shares = amount / netValue
  }

  // [FIX] 减仓前先校验份额不超过持仓，避免「已写入交易记录/已调整现金」后又回退导致数据不一致
  const currentHolding = holdingStore.holdings.find(h => h.code === holding.code)
  if (type === 'sell' && !isClear && currentHolding && shares > (currentHolding.shares || 0)) {
    return showToast(`减仓份额超过持仓份额(当前${(currentHolding.shares || 0).toFixed(2)}份)`)
  }

  const loadingToast = showLoadingToast('提交中...')
  try {
    // [WHAT] 统一走 useFundTrade.createTrade（买入/卖出共用出口，避免漏 estimated/source）
    createTrade({
      code: holding.code,
      name: holding.name,
      type,
      date,
      amount,
      netValue,
      shares,
      fee: 0,
      estimated: isEstimate,
      source: holding.source
    })

    if (currentHolding) {
      if (type === 'buy') {
        currentHolding.shares = (currentHolding.shares || 0) + shares
      } else if (type === 'sell') {
        // 清仓/减仓：剩余 = 当前份额 - 卖出份额；全清(ratio>=1)后归 0，交易记录自动标记「已清仓」
        currentHolding.shares = Math.max(0, (currentHolding.shares || 0) - shares)
      }
      currentHolding.currentValue = netValue
      holdingStore.addOrUpdateHolding(currentHolding)
    }

    closeToast()
    showToast({
      message: `${isClear ? '清仓' : tradeTypeLabel(type)}成功`,
      duration: 2000
    })
    showTradeDialog.value = false
  } catch (error) {
    console.error('交易提交失败:', error)
    closeToast()
    showToast('交易提交失败')
  }
}

// 分时估值弹窗管理
const intradayModal = ref<{ open: boolean; fund: any; data: IntradayPoint[]; loading: boolean }>({
  open: false,
  fund: null,
  data: [],
  loading: false
})
const intradayCanvasRef = ref<HTMLCanvasElement | null>(null)

function drawIntradayChartOnCanvas(canvas: HTMLCanvasElement, data: IntradayPoint[]) {
  if (!data || data.length === 0) return

  const ctx = canvas.getContext('2d')
  if (!ctx) return

  // 设置 canvas 尺寸
  const dpr = window.devicePixelRatio || 1
  const rect = canvas.getBoundingClientRect()
  canvas.width = rect.width * dpr
  canvas.height = rect.height * dpr
  ctx.scale(dpr, dpr)

  const width = rect.width
  const height = rect.height
  const padding = { top: 10, right: 10, bottom: 20, left: 45 }
  const chartWidth = width - padding.left - padding.right
  const chartHeight = height - padding.top - padding.bottom

  // 计算数据范围
  const values = data.map(d => d.value)
  const minVal = Math.min(...values)
  const maxVal = Math.max(...values)
  const startVal = data[0].value
  const endVal = data[data.length - 1].value
  const color = endVal >= startVal ? '#ff4d4f' : '#52c41a'

  // 清空画布
  ctx.clearRect(0, 0, width, height)

  // 绘制网格线
  ctx.strokeStyle = 'rgba(128,128,128,0.1)'
  ctx.lineWidth = 0.5
  for (let i = 0; i <= 4; i++) {
    const y = padding.top + (chartHeight / 4) * i
    ctx.beginPath()
    ctx.moveTo(padding.left, y)
    ctx.lineTo(width - padding.right, y)
    ctx.stroke()
  }

  // 绘制Y轴标签
  ctx.fillStyle = '#999'
  ctx.font = '10px sans-serif'
  ctx.textAlign = 'right'
  for (let i = 0; i <= 4; i++) {
    const val = maxVal - ((maxVal - minVal) / 4) * i
    const y = padding.top + (chartHeight / 4) * i
    ctx.fillText(val.toFixed(3), padding.left - 5, y + 3)
  }

  // 绘制X轴标签（时间）
  ctx.textAlign = 'center'
  const timeStep = Math.ceil(data.length / 5)
  for (let i = 0; i < data.length; i += timeStep) {
    const x = padding.left + (i / (data.length - 1)) * chartWidth
    ctx.fillText(data[i].time, x, height - 5)
  }

  // 绘制折线
  ctx.strokeStyle = color
  ctx.lineWidth = 1.5
  ctx.beginPath()
  data.forEach((point, index) => {
    const x = padding.left + (index / (data.length - 1)) * chartWidth
    const y = padding.top + ((maxVal - point.value) / (maxVal - minVal)) * chartHeight
    if (index === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  })
  ctx.stroke()

  // 绘制渐变填充
  const gradient = ctx.createLinearGradient(0, padding.top, 0, height - padding.bottom)
  gradient.addColorStop(0, color + '20')
  gradient.addColorStop(1, color + '00')
  ctx.fillStyle = gradient
  ctx.beginPath()
  data.forEach((point, index) => {
    const x = padding.left + (index / (data.length - 1)) * chartWidth
    const y = padding.top + ((maxVal - point.value) / (maxVal - minVal)) * chartHeight
    if (index === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  })
  ctx.lineTo(padding.left + chartWidth, height - padding.bottom)
  ctx.lineTo(padding.left, height - padding.bottom)
  ctx.closePath()
  ctx.fill()
}

async function openIntradayModal(fund: any, event: Event) {
  event.stopPropagation()
  // [WHY] 每次打开弹窗时清空旧数据，强制重新加载最新数据
  intradayModal.value = { open: true, fund, data: [], loading: true }
  try {
    // [WHY] 传入 forceRefresh=true 跳过缓存，确保获取最新分时数据
    const data = await fetchIntradayData(fund.code, true)
    if (data && data.length > 0) {
      intradayModal.value.data = data
    }
  } catch (err) {
    console.error('获取分时估值失败:', err)
  } finally {
    intradayModal.value.loading = false
  }
}

function closeIntradayModal() {
  intradayModal.value.open = false
}

// [WHY] 弹窗打开且数据就绪后绘制图表，需要多次尝试确保canvas已渲染
function tryDrawIntradayChart(attempts = 0) {
  if (!intradayCanvasRef.value || !intradayModal.value.data.length) {
    if (attempts < 10) {
      setTimeout(() => tryDrawIntradayChart(attempts + 1), 50)
    }
    return
  }
  drawIntradayChartOnCanvas(intradayCanvasRef.value, intradayModal.value.data)
}

// 监听弹窗打开，数据准备好后绘制图表
watch(() => intradayModal.value.open, (open) => {
  if (open && intradayModal.value.data.length > 0) {
    nextTick(() => tryDrawIntradayChart())
  }
})

// 监听数据变化，弹窗已打开时绘制图表
watch(() => intradayModal.value.data, (data) => {
  if (intradayModal.value.open && data.length > 0) {
    nextTick(() => tryDrawIntradayChart())
  }
}, { deep: true })

// 自动刷新开关状态
const autoRefreshEnabled = ref(true)
// 自动刷新定时器
let autoRefreshInterval: number | undefined
// 交易状态更新定时器
let tradingSessionInterval: number | undefined

// 监听自动刷新状态变化
watch(autoRefreshEnabled, (newValue) => {
  if (newValue) {
    // 启动自动刷新，每1分钟执行一次
    autoRefreshInterval = window.setInterval(() => refreshData(false), 60000)
    showToast('自动刷新已开启')
  } else {
    // 关闭自动刷新
    if (autoRefreshInterval) {
      clearInterval(autoRefreshInterval)
      autoRefreshInterval = undefined
    }
    showToast('自动刷新已关闭')
  }
})

// [WHAT] 大盘指数
const indices = ref<MarketIndexSimple[]>([])

// [WHAT] 交易状态
const tradingSession = ref<TradingSession>('closed')
// [WHAT] 当前时间，用于实时更新时分秒
const currentTime = ref(new Date())

// [WHAT] 是否为周末
const isWeekend = computed(() => {
  const day = currentTime.value.getDay()
  return day === 0 || day === 6
})

// [WHAT] 交易状态文本和样式
const tradingStatus = computed(() => {
  const session = tradingSession.value
  const now = currentTime.value
  const hour = now.getHours()
  const minute = now.getMinutes()
  const second = now.getSeconds()
  const timeStr = `${hour.toString().padStart(2, '0')}:${minute.toString().padStart(2, '0')}:${second.toString().padStart(2, '0')}`
  
  switch (session) {
    case 'morning':
      return { text: '交易中', subText: `上午盘 ${timeStr}`, class: 'trading', icon: 'live' }
    case 'noon_break':
      return { text: '午休中', subText: `13:00 开盘`, class: 'break', icon: 'pause' }
    case 'afternoon':
      return { text: '交易中', subText: `下午盘 ${timeStr}`, class: 'trading', icon: 'live' }
    default:
      return { text: '已收盘', subText: '09:30 开盘', class: 'closed', icon: 'clock' }
  }
})

// [WHAT] 全球指数
const globalIndices = ref<GlobalIndex[]>([])
const showGlobalIndices = ref(false)

// [WHAT] 策略分析面板刷新信号：自动刷新自增走缓存；手动刷新自增 forceRefreshTick 强制重拉收盘定稿
const strategyRefreshTick = ref(0)
const strategyForceRefreshTick = ref(0)

// [WHAT] 北美产业板块（移动端首页展示，数据复用 usSector）
const usSectorOverview = ref<UsSectorOverview | null>(null)
const usSectorDetailModal = ref<{ open: boolean; sector: UsSectorData | null }>({ open: false, sector: null })

function openUsSectorDetail(sector: UsSectorData) {
  usSectorDetailModal.value = { open: true, sector }
}

async function loadUsSector() {
  try {
    usSectorOverview.value = await fetchUsSectorOverview()
  } catch {
    // 静默失败
  }
}

// [WHAT] 长按操作横条状态
const showFundActionBar = ref(false)
const selectedFundForAction = ref<any>(null)
const actionBarPosition = ref({ top: 0, left: 0, width: 0 })

// [WHAT] AI追踪添加弹窗状态
const showAddModal = ref(false)

interface NewRecord {
  date: string
  sellCode: string
  sellName: string
  buyCode: string
  buyName: string
}

const newRecord = ref<NewRecord>({
  date: '',
  sellCode: '',
  sellName: '',
  buyCode: '',
  buyName: ''
})

// [WHAT] 调整成本弹窗状态
const showCostDialog = ref(false)
const costFormData = ref({
  code: '',
  name: '',
  amount: '',
  profit: ''
})

// [WHAT] 来源管理弹窗状态
const showSourceDialog = ref(false)
const sourceFormData = ref({
  source: '',
  isQDII: false
})

// [WHAT] 来源选项配置
const sourceOptions = [
  { text: '支付宝', value: 'ali' },
  { text: '腾讯', value: 'TX' },
  { text: '京东', value: 'JD' },
  { text: '观察', value: 'observe' }
]

// [WHAT] 顶部展示指数（上证指数、创业板指、纳斯达克）
const topIndices = computed(() => {
  const result: MarketIndexSimple[] = []
  // 上证指数
  const shIndex = indices.value.find(idx => idx.code === '000001')
  // 创业板指
  const cyIndex = indices.value.find(idx => idx.code === '399006')
  // 纳斯达克（从全球指数中查找）
  const nasdaqIndex = globalIndices.value.find(idx => idx.name.includes('纳斯达克'))
  
  if (shIndex) result.push(shIndex)
  if (cyIndex) result.push(cyIndex)
  if (nasdaqIndex) {
    result.push({
      code: nasdaqIndex.code,
      name: '纳斯达克',
      current: nasdaqIndex.price,
      change: nasdaqIndex.price * nasdaqIndex.changePercent / 100,
      changePercent: nasdaqIndex.changePercent
    })
  }
  
  return result
})

// [WHAT] 合并后的指数列表（大盘指数 + 全球指数）
const combinedIndices = computed(() => {
  // 使用Set存储已添加的指数名称，确保去重
  const addedIndexNames = new Set(indices.value.map(idx => idx.name))
  
  // 先添加大盘指数
  const result: MarketIndexSimple[] = [...indices.value]
  
  // 从全球指数中添加额外的指数，避免重复
  globalIndices.value.forEach(gidx => {
    // 检查是否已经添加过同名指数
    if (!addedIndexNames.has(gidx.name)) {
      // 添加到已添加列表
      addedIndexNames.add(gidx.name)
      // 转换为 MarketIndexSimple 类型
      result.push({
        code: gidx.code,
        name: gidx.name,
        current: gidx.price,
        change: gidx.price * gidx.changePercent / 100,
        changePercent: gidx.changePercent
      })
    }
  })
  
  return result
})

// [WHAT] 移动端专用指数列表 - 只显示6个主要指数，按指定顺序排列
const mobileIndices = computed(() => {
  const targetIndices = ['上证指数', '恒生指数', '日经225', '道琼斯', '标普500', '纳斯达克']
  return targetIndices.map(name => combinedIndices.value.find(idx => idx.name === name)).filter(Boolean) as MarketIndexSimple[]
})

// [WHAT] 计算当日盈亏总和（只计算非观察账户）
const totalTodayProfit = computed(() => {
  return normalHoldings.value.reduce((total, fund) => {
    if (fund.todayProfit) {
      return total + (typeof fund.todayProfit === 'string' ? parseFloat(fund.todayProfit) : fund.todayProfit)
    }
    return total
  }, 0)
})

// [WHAT] 计算当日收益百分比（只计算非观察账户）
// [FIX] 使用昨日市值作为分母，这样账户利润率才能和基金涨跌幅一致
// 原公式: todayProfit / currentMarketValue = (prevNav * dayChange%) / currentValue = (prevNav/currentValue) * dayChange%
// 修正后: todayProfit / (currentMarketValue - todayProfit) = dayChange%
const totalTodayProfitPercent = computed(() => {
  const totalMarketValue = normalHoldings.value.reduce((total, fund) => {
    return total + (fund.marketValue || 0)
  }, 0)
  
  if (totalMarketValue === 0) return 0
  
  // 昨日市值 = 当前市值 - 今日盈亏
  const totalPrevMarketValue = totalMarketValue - totalTodayProfit.value
  
  if (totalPrevMarketValue === 0) return 0
  
  return (totalTodayProfit.value / totalPrevMarketValue) * 100
})

// [WHAT] 计算观察账户当日收益
const observeTodayProfit = computed(() => {
  return observeHoldings.value.reduce((total, fund) => {
    if (fund.todayProfit) {
      return total + (typeof fund.todayProfit === 'string' ? parseFloat(fund.todayProfit) : fund.todayProfit)
    }
    return total
  }, 0)
})

// [WHAT] 计算观察账户当日收益率
const observeTodayProfitPercent = computed(() => {
  const totalMarketValue = observeHoldings.value.reduce((total, fund) => {
    return total + (fund.marketValue || 0)
  }, 0)
  
  if (totalMarketValue === 0) return 0
  
  return (observeTodayProfit.value / totalMarketValue) * 100
})

// [WHAT] 排序方向
const sortDirection = ref<'up' | 'down' | 'none'>('down')

// [WHAT] UI模式：simple=简洁 / full=全功能
const uiMode = ref<'simple' | 'full'>('simple')

// [WHAT] 当前筛选来源
const currentSourceFilter = ref<string>('')

// [WHAT] 排序函数
function sortFunds(funds: any[]) {
  if (sortDirection.value === 'up') {
    return [...funds].sort((a, b) => {
      const changeA = parseFloat(a.todayChange || '0')
      const changeB = parseFloat(b.todayChange || '0')
      return changeA - changeB
    })
  } else if (sortDirection.value === 'down') {
    return [...funds].sort((a, b) => {
      const changeA = parseFloat(a.todayChange || '0')
      const changeB = parseFloat(b.todayChange || '0')
      return changeB - changeA
    })
  }
  return [...funds]
}

// [WHAT] 正常账户基金（非观察），受来源筛选影响
const normalHoldings = computed(() => {
  let funds = holdingStore.holdings.filter(fund => fund.source !== 'observe')
  if (currentSourceFilter.value) {
    funds = funds.filter(fund => fund.source === currentSourceFilter.value)
  }
  
  // 计算总市值（用于占比计算）
  const totalValue = funds.reduce((total, fund) => {
    const currentValue = fund.currentValue || 0
    const shares = fund.shares || 0
    return total + (currentValue * shares)
  }, 0)
  
  // 为每个基金添加占比
  return sortFunds(funds).map(fund => {
    const currentValue = fund.currentValue || 0
    const shares = fund.shares || 0
    const marketValue = currentValue * shares
    const ratio = totalValue > 0 ? (marketValue / totalValue) * 100 : 0
    
    return {
      ...fund,
      ratio: ratio
    }
  })
})

// [WHAT] 观察账户基金，始终显示，不受来源筛选影响
const observeHoldings = computed(() => {
  const funds = holdingStore.holdings.filter(fund => fund.source === 'observe')

  // 计算总市值（用于占比计算）
  const totalValue = funds.reduce((total, fund) => {
    const currentValue = fund.currentValue || 0
    const shares = fund.shares || 0
    return total + (currentValue * shares)
  }, 0)

  // 为每个基金添加占比（marketValue 一并带上：手机首页金额模式 badge 用）
  return sortFunds(funds).map(fund => {
    const currentValue = fund.currentValue || 0
    const shares = fund.shares || 0
    const marketValue = currentValue * shares
    const ratio = totalValue > 0 ? (marketValue / totalValue) * 100 : 0

    return {
      ...fund,
      marketValue,
      ratio: ratio
    }
  })
})

// [WHAT] 京东账户更新状态
const jdUpdateStatus = computed(() => {
  const allHoldings = holdingStore.holdings
  if (allHoldings.length === 0) return null

  const totalCount = allHoldings.length
  const updatedCount = allHoldings.filter(fund => fund.isUpdated).length
  const isInTrading = tradingSession.value === 'morning' || tradingSession.value === 'afternoon'

  // 交易时间内：显示未更新
  if (isInTrading) {
    return { text: '未更新', class: 'not-updated' }
  }
  // 非交易时间：根据更新状态判断
  if (updatedCount === 0) {
    return { text: '未更新', class: 'not-updated' }
  }
  if (updatedCount < totalCount) {
    return { text: `更新中${updatedCount}/${totalCount}`, class: 'updating' }
  }
  return { text: '已更新', class: 'updated' }
})

// [WHAT] 手机版首页：按 3 个账户（支付宝/腾讯/京东）从上到下分块展示，参考全景大屏持仓布局
// [WHY] 用户希望首页持仓区直接照全景的账户分块来排；原有的 3 个账户过滤按钮不再需要。
const mobileAccountCash = ref<Record<string, number>>(getPanoramaAccountCash())

const MOBILE_ACCOUNT_ORDER = ['ali', 'TX', 'JD'] as const
const mobileAccountMeta: Record<string, { label: string; icon: string }> = {
  ali: { label: '支付宝', icon: aliIcon },
  TX: { label: '腾讯', icon: txIcon },
  JD: { label: '京东', icon: jdIcon }
}

// [WHAT] 按账户归集基金，按「累计收益」(addedGain) 从高到低排序
// [WHY] 用户要求改为按累计收益降序，原来按当天估值(todayChange)排
function buildMobileAccountFunds(source: string) {
  const funds = holdingStore.holdings.filter(f => f.source === source)
  const totalValue = funds.reduce((t, f) => t + (f.currentValue || 0) * (f.shares || 0), 0)
  return [...funds].sort((a, b) => {
    const ga = typeof a.addedGain === 'number' ? a.addedGain : -Infinity
    const gb = typeof b.addedGain === 'number' ? b.addedGain : -Infinity
    return gb - ga
  }).map(f => {
    const marketValue = (f.currentValue || 0) * (f.shares || 0)
    return {
      ...f,
      marketValue,
      ratio: totalValue > 0 ? (marketValue / totalValue) * 100 : 0
    }
  })
}

function calcMobileAccountStats(funds: any[]) {
  const marketValue = funds.reduce((t, f) => t + (f.marketValue || (f.currentValue || 0) * (f.shares || 0)), 0)
  const todayProfit = funds.reduce((t, f) => t + (typeof f.todayProfit === 'number' ? f.todayProfit : parseFloat(f.todayProfit || '0')), 0)
  const prevValue = marketValue - todayProfit
  const profitPercent = prevValue > 0 ? (todayProfit / prevValue) * 100 : 0
  return { marketValue, todayProfit, profitPercent, count: funds.length }
}

// [WHAT] 基金「更新进度」：每天展示更新了多少只基金（与全景大屏 updateProgress 同口径）
//        isUpdated = 该基金今天该拿到的那期净值是否已出；交易中显示呼吸绿点；
//        仅「更新中」(0<已更新<总数) 显示进度条，已更新/未更新只显示文字
function calcUpdateProgress(funds: any[]) {
  const total = funds.length
  if (total === 0) return { updated: 0, total: 0, text: '无数据', cls: 'closed', percent: 0, bar: false }
  const updated = funds.filter(f => f.isUpdated).length
  const inTrading = tradingSession.value === 'morning' || tradingSession.value === 'afternoon'
  if (inTrading) return { updated, total, text: '交易中', cls: 'updating', percent: (updated / total) * 100, bar: false }
  if (updated === 0) return { updated, total, text: '未更新', cls: 'not-updated', percent: 0, bar: false }
  if (updated < total) return { updated, total, text: `更新中 ${updated}/${total}`, cls: 'updating', percent: (updated / total) * 100, bar: true }
  return { updated, total, text: '已更新', cls: 'updated', percent: 100, bar: false }
}

// [WHAT] 全局更新进度：所有持仓（含量化观察）今天更新了多少只
const globalUpdateProgress = computed(() => calcUpdateProgress(holdingStore.holdings))

// [WHAT] 每个账户区块：基金列表 + 统计 + 现金 + 持仓市值占比（轨道=总仓位，填充=持仓市值）
const mobileAccountSections = computed(() =>
  MOBILE_ACCOUNT_ORDER.map(key => {
    const funds = buildMobileAccountFunds(key)
    if (funds.length === 0) return null
    const stats = calcMobileAccountStats(funds)
    const cash = mobileAccountCash.value[key] || 0
    const totalPosition = cash + stats.marketValue
    const posPct = totalPosition > 0 ? Math.min(100, (stats.marketValue / totalPosition) * 100) : 0
    // [WHAT] 第二行展示：QD占比 / 每日定投额 / 可投天数（与全景大屏 QD定投概览同口径）
    const qdMv = funds.reduce((t: number, f: any) => t + (f.isQDII ? (f.marketValue || 0) : 0), 0)
    const qdPct = stats.marketValue > 0 ? (qdMv / stats.marketValue) * 100 : 0
    const dailyRate = getAccountDailyRateMap()[key] || 0
    const daysRemaining = dailyRate > 0 ? Math.floor(cash / dailyRate) : Infinity
    // [WHAT] 账户持仓收益率（真ROI）：总盈亏 / 总成本，总成本 = Σ(份额 × 买入净值)
    const totalCost = funds.reduce((t: number, f: any) => t + (f.shares || 0) * (f.buyNetValue || 0), 0)
    const holdingReturnRate = totalCost > 0 ? ((stats.marketValue - totalCost) / totalCost) * 100 : 0
    return {
      key,
      label: mobileAccountMeta[key].label,
      icon: mobileAccountMeta[key].icon,
      funds,
      stats,
      cash,
      totalPosition,
      posPct,
      holdingReturnRate,
      dca: { qdPct, dailyRate, daysRemaining }
    }
  }).filter(Boolean) as any[]
)

// [WHAT] 量化观察单独成块（无现金/占比/更新进度）
const mobileObserveSection = computed(() => {
  const funds = observeHoldings.value
  if (funds.length === 0) return null
  const stats = calcMobileAccountStats(funds)
  const totalCost = funds.reduce((t: number, f: any) => t + (f.shares || 0) * (f.buyNetValue || 0), 0)
  const holdingReturnRate = totalCost > 0 ? ((stats.marketValue - totalCost) / totalCost) * 100 : 0
  return { label: '量化观察', icon: eyeIcon, funds, stats, holdingReturnRate }
})

// [WHAT] 手机首页第二行：支付宝/腾讯/京东 三个账户的总市值（与全景大屏「总市值」同口径，不含量化观察/other）。
const threeAccountMarketValue = computed(() =>
  mobileAccountSections.value.reduce((t: number, acc: any) => t + (acc?.stats?.marketValue || 0), 0)
)

function fmtMoney(v: number) {
  if (Math.abs(v) >= 10000) return (v / 10000).toFixed(2) + '万'
  return Math.round(v).toString()
}
function fmtPctValue(v: number) {
  return (v >= 0 ? '+' : '') + v.toFixed(2) + '%'
}
// [WHAT] 占比专用：无正负号，一位小数（QD占比等）
function fmtRatio(v: number) {
  return v.toFixed(1) + '%'
}

// [WHAT] 排序持仓基金（兼容旧代码）
const sortedHoldings = computed(() => {
  return [...normalHoldings.value, ...observeHoldings.value]
})

// [WHAT] 沪深300实时涨跌幅
const hs300ChangePercent = computed(() => {
  const hs300 = indices.value.find(idx => idx.code === '000300')
  return hs300 ? hs300.changePercent : 0
})

// [WHAT] 排序持仓基金
function handleSort(direction: 'up' | 'down') {
  sortDirection.value = direction
}

// [WHAT] 按来源筛选基金
function filterBySource(source: string) {
  if (currentSourceFilter.value === source) {
    currentSourceFilter.value = ''
    showToast('已取消来源筛选')
  } else {
    currentSourceFilter.value = source
    const sourceName = source === 'ali' ? '支付宝' : source === 'TX' ? '腾讯' : source === 'JD' ? '京东' : source
    showToast(`已筛选 ${sourceName} 来源的基金`)
  }
}

// [WHAT] 重置排序
function resetSort() {
  sortDirection.value = 'none'
}

// [WHAT] 打开全景大屏（新标签页）
function openPortfolio() {
  const url = router.resolve({ name: 'panorama' }).href
  window.open(url, '_blank')
}

// [WHAT] 打开星标K线页面（网页版，/star-kline）
function openStarKline() {
  router.push('/star-kline')
}

// [WHAT] 手机版星标K线页（/m/star-kline）
// [WHY] 手机版没有网页版那排筛选按钮，得在趋势持仓第一行单独给个入口
function openMobileStarKline() {
  router.push('/m/star-kline')
}

// [WHAT] 星标数量：入口图标上带个小角标，0 时图标置灰
// [WHY] 星标可能在别处（详情页 / 星标页）增删，靠自定义事件同步，不能只在挂载时读一次
const starredCount = ref(getStarredFunds().length)
function refreshStarredCount() {
  starredCount.value = getStarredFunds().length
}
function onStarredFundsChanged() {
  refreshStarredCount()
}
// [WHAT] 恢复备份（本地/云）后，各账户现金余额已写回 localStorage，这里重新读取，
//        保证首页「持仓市值占比进度条」用的现金数是最新的（首页是 keep-alive，不会重挂载）
function refreshMobileAccountCash() {
  mobileAccountCash.value = getPanoramaAccountCash()
}
function onBackupRestored() {
  refreshMobileAccountCash()
}
onMounted(() => {
  refreshStarredCount()
  window.addEventListener('starred-funds-changed', onStarredFundsChanged)
  window.addEventListener('backup-restored', onBackupRestored)
})
onUnmounted(() => {
  window.removeEventListener('starred-funds-changed', onStarredFundsChanged)
  window.removeEventListener('backup-restored', onBackupRestored)
})

// [WHAT] 手机版 vConsole 调试开关：默认关闭，需要看日志时再点开
// [WHY] 项目已在 index.html 通过 CDN 引入全局 VConsole（挂到 window.VConsole），这里只控制它的显隐，
//       不再自己 new 第二个实例——VConsole 是单例，重复 new 会抛 "already exists"，
//       表现为「显示面板加载失败」但原来的面板还在（之前就是这么翻车的）。
// [HOW] 关闭 = destroy() 移除面板；打开 = new window.VConsole() 显示面板。默认 index.html 不自动实例化，所以初始隐藏。
let vConsoleInstance: any = null
const vConsoleEnabled = ref(false)
function toggleVConsole() {
  const VC = (window as any).VConsole
  if (!VC) {
    showToast('调试面板加载失败')
    return
  }
  if (vConsoleEnabled.value) {
    vConsoleInstance?.destroy()
    vConsoleInstance = null
    vConsoleEnabled.value = false
  } else {
    vConsoleInstance = new VC()
    vConsoleEnabled.value = true
  }
}
onUnmounted(() => {
  vConsoleInstance?.destroy()
  vConsoleInstance = null
})

// [WHAT] 公告列表（默认 + 远程）
const defaultNotices = [
  '基金投资有风险，入市需谨慎',
  '交易时间：工作日 9:30-15:00'
]
const notices = ref<string[]>([...defaultNotices])

// [WHAT] 财经资讯
const newsList = ref<NewsItem[]>([])
const newsLoading = ref(false)
const showNewsDetail = ref(false)
const currentNews = ref<NewsItem | null>(null)

// [WHAT] 页面挂载时初始化数据（只执行一次）
onMounted(async () => {
  fundStore.initWatchlist()
  holdingStore.initHoldings()
  loadIndices()
  loadGlobalIndices()
  loadUsSector()
  updateTradingSession()
  tradingSessionInterval = window.setInterval(updateTradingSession, 1000)
})

onActivated(() => {
  // [WHY] 首页被 keep-alive 缓存，从「持仓」页恢复备份后切回来时不会重挂载，
  //       这里主动重新读取各账户现金余额，确保占比进度条用的是恢复后的最新值
  refreshMobileAccountCash()
  if (autoRefreshEnabled.value) {
    autoRefreshInterval = window.setInterval(() => refreshData(false), 60000)
  }
})

onDeactivated(() => {
  if (autoRefreshInterval) {
    clearInterval(autoRefreshInterval)
    autoRefreshInterval = undefined
  }
})

onUnmounted(() => {
  if (autoRefreshInterval) {
    clearInterval(autoRefreshInterval)
  }
  if (tradingSessionInterval) {
    clearInterval(tradingSessionInterval)
  }
})

// [WHAT] 更新交易状态
function updateTradingSession() {
  tradingSession.value = getTradingSession()
  // 更新当前时间，确保时分秒实时跳动
  currentTime.value = new Date()
}

// [WHAT] 刷新数据（force=true 为手动刷新：策略面板绕过同日缓存重拉实时指数）
async function refreshData(force = false) {
  try {
    // 刷新全球主要指数
    await Promise.all([
      loadIndices(),
      loadGlobalIndices(),
      loadUsSector()
    ])
    
    // 刷新持仓趋势中的基金数据
    await holdingStore.refreshEstimates()

    // [WHAT] 策略分析模块跟着首页刷新：手动强制重拉，自动刷新复用已收盘定稿的同日缓存
    if (force) strategyForceRefreshTick.value++
    else strategyRefreshTick.value++

    // [WHAT] 手机端也执行「今天到期」的定投（云端协调，与电脑端共用同一份去重台账，不会重复扣款）
    // [WHY] 用户要求：在外面只用手机扣费；回来电脑端从云端恢复即可完全恢复数据。
    //       放在持仓估值刷新之后，保证买入价用的是最新净值/估值。
    const dcaRes = await executeDueDCAsCloud(getCalendarDateStr())
    if (dcaRes.executed.length) {
      showToast(`已执行 ${dcaRes.executed.length} 笔定投${dcaRes.cloudCoordinated ? '（云端）' : '（本地·未配置Token）'}`)
    } else if (dcaRes.recovered > 0) {
      showToast(`已从云端恢复 ${dcaRes.recovered} 笔定投`)
    } else if (dcaRes.deferred > 0) {
      showToast('云端正在执行，本机暂不扣款')
    } else {
      showToast('刷新成功')
    }
  } catch {
    showToast('刷新失败，请重试')
  }
}

// [WHAT] 加载大盘指数
async function loadIndices() {
  try {
    indices.value = await fetchMarketIndicesFast()
  } catch {
    // 静默失败
  }
}

// [WHAT] 加载全球指数
async function loadGlobalIndices() {
  try {
    globalIndices.value = await fetchGlobalIndices()
  } catch {
    // 静默失败
  }
}

// [WHAT] 加载财经资讯
async function loadNews() {
  newsLoading.value = true
  try {
    newsList.value = await fetchFinanceNews(6)
  } catch {
    // 静默失败
  } finally {
    newsLoading.value = false
  }
}

// [WHAT] 监听数据变化，检查提醒条件
watch(
  () => fundStore.watchlist,
  (watchlist) => {
    for (const fund of watchlist) {
      if (fund.estimateValue && fund.estimateChange) {
        const value = parseFloat(fund.estimateValue)
        const change = parseFloat(fund.estimateChange)
        if (!isNaN(value) && !isNaN(change)) {
          // 提醒功能已移除
        }
      }
    }
  },
  { deep: true }
)

// [WHAT] 下拉刷新处理
async function onRefresh() {
  await Promise.all([
    fundStore.refreshEstimates(),
    // [WHAT] 补上持仓仓位的估值刷新：定投要以最新净值/估值为买入价，
    //        且下拉刷新原本只刷自选/指数/资讯，不刷持仓 → 定投会拿到昨天的价格。
    holdingStore.refreshEstimates(),
    loadIndices(),
    loadGlobalIndices(),
    loadUsSector(),
    loadNews()
  ])
  // [WHAT] 下拉刷新同样执行「今天到期」的定投（云端协调，与电脑端去重）。
  //       手动下拉 = 用户主动要同步，强制跑一次（绕过「今日已处理」的 60s 轮询停用标记）。
  const dcaRes = await executeDueDCAsCloud(getCalendarDateStr(), { force: true })
  if (dcaRes.executed.length) {
    showToast(`已执行 ${dcaRes.executed.length} 笔定投${dcaRes.cloudCoordinated ? '（云端）' : '（本地·未配置Token）'}`)
  } else if (dcaRes.recovered > 0) {
    showToast(`已从云端恢复 ${dcaRes.recovered} 笔定投`)
  } else {
    showToast('刷新成功')
  }
}

// [WHAT] 删除自选基金
async function handleDelete(code: string) {
  try {
    await showConfirmDialog({
      title: '确认删除',
      message: '确定要从自选中删除该基金吗？'
    })
    fundStore.removeFund(code)
    showToast('已删除')
  } catch {
    // 用户取消
  }
}

// [WHAT] 跳转到搜索页
function goToSearch() {
  router.push('/search')
}

// [WHAT] 打开资讯详情
function openNews(news: NewsItem) {
  currentNews.value = news
  showNewsDetail.value = true
}

// [WHAT] 跳转到外部链接
function openNewsUrl() {
  if (currentNews.value?.url) {
    window.open(currentNews.value.url, '_blank')
  } else {
    showToast('暂无详情链接')
  }
}

// [WHAT] 跳转到基金详情页
function goToDetail(code: string) {
  router.push(`/detail/${code}`)
}

// [WHAT] 点击基金名称显示重仓股弹窗
function handleNameClick(code: string, name: string) {
  const fund = { code, name }
  openTopHoldings(fund, { stopPropagation: () => {} } as Event)
}

</script>

<template>
  <div class="home-page">
    <!-- 顶部搜索栏 -->
    <div class="top-header">
      <!-- 第一行：标题 / 指数 / 设置（桌面+移动共用，靠 web-only/mobile-only 切换） -->
      <div class="top-header-main-row">
        <div class="header-left">
          <span class="app-title web-only">AI 百万实盘</span>
          <span class="app-title mobile-only">AI实盘</span>
          <!-- 网页端：参考均线和指数横向显示 -->
          <div class="web-only">
            <div class="reference-ma-badge header-ma-badge">
              <span class="reference-ma-label">参考均线</span>
              <span class="reference-ma-value" :class="hs300ChangePercent >= 0 ? 'up' : 'down'">
                {{ hs300ChangePercent >= 0 ? '+' : '' }}{{ hs300ChangePercent.toFixed(2) }}%
              </span>
            </div>
            <div class="top-indices-bar" v-if="topIndices.length > 0">
              <div 
                v-for="index in topIndices" 
                :key="index.code"
                class="top-index-item"
                :class="[index.changePercent >= 0 ? 'up' : 'down']"
                @click="router.push('/market')"
              >
                <span class="top-index-name">{{ index.name }}</span>
                <span class="top-index-change">
                  {{ index.changePercent >= 0 ? '+' : '' }}{{ index.changePercent.toFixed(2) }}%
                </span>
              </div>
            </div>
          </div>
          <!-- 移动端：参考均线和指数横向排列，每个都是上下布局 -->
          <div class="mobile-indices-container mobile-only">
            <!-- 参考均线 - 保持蓝色，不受涨跌影响 -->
            <div class="mobile-ma-item">
              <span class="mobile-ma-name">参考均线</span>
              <span class="mobile-ma-value">
                {{ hs300ChangePercent >= 0 ? '+' : '' }}{{ hs300ChangePercent.toFixed(2) }}%
              </span>
            </div>
            <!-- 指数 - 根据涨跌变化配色 -->
            <div 
              v-for="index in topIndices" 
              :key="index.code"
              class="mobile-index-item"
              :class="[index.changePercent >= 0 ? 'up' : 'down']"
              @click="router.push('/market')"
            >
              <span class="mobile-index-name">{{ index.name }}</span>
              <span class="mobile-index-change">
                {{ index.changePercent >= 0 ? '+' : '' }}{{ index.changePercent.toFixed(2) }}%
              </span>
            </div>
          </div>
        </div>
        <div class="header-right">
          <!-- 网页端：显示设置按钮 -->
          <div class="web-only">
            <div class="auto-refresh-label">
              <span>{{ autoRefreshEnabled ? '自动刷新开' : '自动刷新关' }}</span>
            </div>
            <van-switch v-model="autoRefreshEnabled" size="20" />
            <van-icon name="replay" size="22" @click="() => refreshData(true)" />
            <van-icon name="setting-o" size="22" @click="router.push('/alerts')" />
          </div>
          <!-- 移动端：只显示自动刷新开关和刷新按钮 -->
          <div class="mobile-only">
            <button
              class="auto-refresh-toggle"
              :class="{ 'is-on': autoRefreshEnabled }"
              @click="autoRefreshEnabled = !autoRefreshEnabled"
              :title="autoRefreshEnabled ? '关闭自动刷新' : '开启自动刷新'"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                <polyline points="21 3 21 9 15 9" />
              </svg>
            </button>
            <van-icon name="replay" size="22" @click="() => refreshData(true)" />
          </div>
        </div>
      </div>
      <!-- 手机端第二行：原 m-holding-bar（持仓盈亏 / 星标K线 / 更新进度），从首页持仓区搬到顶部 -->
      <div class="top-header-second-row mobile-only">
        <div class="m-holding-bar">
          <!-- 基金更新进度条（含 交易中/更新中/已更新/未更新）：移到最左侧，替代原呼吸点位置 -->
          <span class="m-update-progress" :class="[globalUpdateProgress.cls, { 'in-trading': tradingSession === 'morning' || tradingSession === 'afternoon' }]">
            <template v-if="tradingSession === 'morning' || tradingSession === 'afternoon'">
              <span class="m-up-live-dot"></span>
            </template>
            <span class="m-update-text">{{ globalUpdateProgress.text }}</span>
          </span>
          <span class="m-bar-mv" :class="isWeekend ? 'closed' : (totalTodayProfit >= 0 ? 'up' : 'down')" :title="`支付宝/腾讯/京东 总市值 ${fmtMoney(threeAccountMarketValue)}`">{{ fmtMoney(threeAccountMarketValue) }}</span>
          <span class="m-bar-profit" v-if="!(globalUpdateProgress.cls === 'updating' && globalUpdateProgress.bar)" :class="isWeekend ? 'closed' : (totalTodayProfit >= 0 ? 'up' : 'down')">
            {{ isWeekend ? '' : (totalTodayProfit >= 0 ? '+' : '') + Math.round(totalTodayProfit) }}
          </span>
          <span class="m-bar-profit m-bar-pct" :class="isWeekend ? 'closed' : (totalTodayProfitPercent >= 0 ? 'up' : 'down')">
            {{ isWeekend ? '休市' : ((totalTodayProfitPercent >= 0 ? '+' : '') + totalTodayProfitPercent.toFixed(2) + '%') }}
          </span>
          <span
            class="mobile-star-entry"
            :class="{ 'is-empty': starredCount === 0 }"
            role="button"
            aria-label="星标K线"
            @click="openMobileStarKline"
          >
            <svg class="mobile-star-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 2.6l2.9 5.9 6.5.95-4.7 4.58 1.11 6.47L12 17.45l-5.81 3.05 1.1-6.47-4.69-4.58 6.5-.95z" />
            </svg>
            <em v-if="starredCount > 0" class="mobile-star-badge">{{ starredCount }}</em>
          </span>
        </div>
      </div>
    </div>
    
    <!-- 公告栏（已隐藏） -->
    <!-- <div class="notice-bar">
      <van-icon name="volume-o" class="notice-icon" />
      <van-swipe 
        class="notice-swipe" 
        vertical 
        :autoplay="3000" 
        :show-indicators="false"
        :touchable="false"
      >
        <van-swipe-item v-for="(notice, idx) in notices" :key="idx">
          {{ notice }}
        </van-swipe-item>
      </van-swipe>
    </div> -->

    <!-- 下拉刷新列表 -->
    <van-pull-refresh 
      v-model="fundStore.isRefreshing" 
      @refresh="onRefresh"
      class="fund-list-container"
    >

      
      <!-- 持仓趋势（桌面/移动双版本：桌面=改版前原版布局，移动=账户分块改版；见 .home-holdings-desktop/.home-holdings-mobile 切换） -->
      <div class="market-overview" v-if="holdingStore.holdings.length > 0">
        <!-- ===== 桌面端：恢复改版前原版布局（排序/简全/账户筛选/全景面板/星标K线入口 + 利润率/今日盈亏/交易状态 + 原基金网格） ===== -->
        <div class="home-holdings-desktop">
          <div class="overview-title">
            <div class="title-left">
              <span class="live-dot" :class="tradingStatus.class"></span>
              <span>持仓趋势</span>
              <!-- 网页端：按钮在第一行 -->
              <div class="sort-buttons web-only">
                <img
                  :src="riseW"
                  class="sort-web-icon"
                  :class="{ active: sortDirection === 'up' }"
                  @click="handleSort('up')"
                  alt="升序"
                />
                <img
                  :src="downW"
                  class="sort-web-icon"
                  :class="{ active: sortDirection === 'down' }"
                  @click="handleSort('down')"
                  alt="降序"
                />
              </div>
              <div class="source-buttons web-only">
                <div class="ui-mode-toggle">
                  <span
                    class="ui-mode-btn"
                    :class="{ active: uiMode === 'simple' }"
                    @click="uiMode = 'simple'"
                  >简</span>
                  <span
                    class="ui-mode-btn"
                    :class="{ active: uiMode === 'full' }"
                    @click="uiMode = 'full'"
                  >全</span>
                </div>
                <van-button
                  size="small"
                  class="source-button"
                  :class="{ active: currentSourceFilter === 'ali' }"
                  @click="filterBySource('ali')"
                >
                  <img src="@/assets/ali.jpg" class="source-icon" alt="支付宝" />
                </van-button>
                <van-button
                  size="small"
                  class="source-button"
                  :class="{ active: currentSourceFilter === 'TX' }"
                  @click="filterBySource('TX')"
                >
                  <img src="@/assets/TX.jpg" class="source-icon" alt="腾讯" />
                </van-button>
                <van-button
                  size="small"
                  class="source-button"
                  :class="{ active: currentSourceFilter === 'JD' }"
                  @click="filterBySource('JD')"
                >
                  <img src="@/assets/JD.jpg" class="source-icon" alt="京东" />
                </van-button>
                <span v-if="jdUpdateStatus" class="jd-update-status" :class="jdUpdateStatus.class">
                  {{ jdUpdateStatus.text }}
                </span>
                <van-button
                  size="small"
                  class="source-button portfolio-btn"
                  @click="openPortfolio"
                >
                  <span class="panorama-text">全景面板</span>
                </van-button>
                <van-button
                  size="small"
                  class="source-button portfolio-btn"
                  @click="openStarKline"
                >
                  <span class="panorama-text">★星标K线</span>
                </van-button>
              </div>
            </div>
            <div class="holding-stats">
              <div class="profit-section">
                <div class="profit-item" :class="isWeekend ? 'closed' : (totalTodayProfitPercent >= 0 ? 'up' : 'down')">
                  <span class="profit-label">利润率</span>
                  <span class="profit-percent" :class="isWeekend ? 'closed' : (totalTodayProfitPercent >= 0 ? 'up' : 'down')">
                    {{ isWeekend ? '休市' : ((totalTodayProfitPercent >= 0 ? '+' : '') + totalTodayProfitPercent.toFixed(2) + '%') }}
                  </span>
                </div>
                <div class="profit-divider"></div>
                <div class="profit-item" :class="isWeekend ? 'closed' : (totalTodayProfit >= 0 ? 'up' : 'down')">
                  <span class="profit-label">今日盈亏</span>
                  <span class="profit-value">{{ isWeekend ? '休市' : ((totalTodayProfit >= 0 ? '+' : '') + totalTodayProfit.toFixed(2) + '元') }}</span>
                </div>
              </div>
              <div class="trading-status" :class="tradingStatus.class">
                <span class="status-text">{{ tradingStatus.text }}</span>
                <span class="status-time">{{ tradingStatus.subText }}</span>
              </div>
            </div>
          </div>
          <div class="index-grid">
            <FundGridItem
              v-for="fund in normalHoldings"
              :key="fund.code"
              :fund="fund"
              :ui-mode="uiMode"
              :trading-session="tradingSession"
              @click="router.push(`/detail/${fund.code}`)"
              @open-top-holdings="openTopHoldings(fund, $event)"
              @open-intraday-modal="openIntradayModal(fund, $event)"
              @longpress="handleFundLongpress"
            />
            <div v-if="observeHoldings.length > 0" class="observe-divider">
              <div class="observe-divider-line"></div>
              <span class="observe-divider-text">量化观察</span>
              <span
                class="observe-profit-badge"
                :class="isWeekend ? 'closed' : (observeTodayProfitPercent >= 0 ? 'up' : 'down')"
                v-if="observeHoldings.length > 0"
              >
                {{ isWeekend ? '休市' : ((observeTodayProfitPercent >= 0 ? '+' : '') + observeTodayProfitPercent.toFixed(2) + '%') }}
              </span>
              <div class="observe-divider-line"></div>
            </div>
            <FundGridItem
              v-for="fund in observeHoldings"
              :key="fund.code"
              :fund="fund"
              :ui-mode="uiMode"
              :trading-session="tradingSession"
              @click="router.push(`/detail/${fund.code}`)"
              @open-top-holdings="openTopHoldings(fund, $event)"
              @open-intraday-modal="openIntradayModal(fund, $event)"
              @longpress="handleFundLongpress"
            />
          </div>
        </div>

        <!-- ===== 手机端：账户分块改版（按账户从上到下分块） ===== -->
        <!-- 顶部持仓盈亏/星标/更新进度已搬到 top-header 第二行（mobile-only） -->
        <div class="home-holdings-mobile">
        <!-- 3 个账户分块：支付宝 / 腾讯 / 京东 -->
        <template v-for="acc in mobileAccountSections" :key="acc.key">
          <div class="m-account-block">
            <div class="m-account-header">
              <img :src="acc.icon" class="m-account-icon" />
              <!-- 中间两行：数量 + 现金(💰) + 持仓占比 / QD·定投·可投 -->
              <div class="m-account-meta">
                <div class="m-account-meta-top">
                  <span class="m-account-count">{{ acc.stats.count }} 只</span>
                  <span class="m-account-cash">
                    <span class="m-cash-icon">💰</span>{{ fmtMoney(acc.cash) }}
                  </span>
                  <div
                    v-if="acc.totalPosition > 0"
                    class="m-account-position"
                    :title="`持仓占比 ${Math.round(acc.posPct)}% · 市值 ${fmtMoney(acc.stats.marketValue)} / 总仓位 ${fmtMoney(acc.totalPosition)}（含现金 ${fmtMoney(acc.cash)}）`"
                  >
                    <div class="m-pos-track">
                      <div class="m-pos-fill" :style="{ width: acc.posPct + '%' }"></div>
                    </div>
                    <span class="m-pos-label">{{ Math.round(acc.posPct) + '%' }}</span>
                  </div>
                  <span v-else class="m-account-position-empty">—</span>
                  <!-- QD占比：移到第一行，与现金/持仓占比进度条同为蓝色调 -->
                  <span class="m-dca-item m-qd-tag" :title="`QDII 占比 ${fmtRatio(acc.dca.qdPct)}`">
                    <span class="m-dca-label">QD</span>
                    <span class="m-dca-value">{{ fmtRatio(acc.dca.qdPct) }}</span>
                  </span>
                </div>
                <div class="m-account-dca-row">
                  <!-- 定投 + 可投 作为整体，点击跳转手机版定投页 -->
                  <div class="m-dca-group" @click="router.push('/m/dca')" title="查看定投计划">
                    <span class="m-dca-item">
                      <span class="m-dca-label">定投</span>
                      <span class="m-dca-value">{{ Math.round(acc.dca.dailyRate) }}/天</span>
                    </span>
                    <span class="m-dca-sep">·</span>
                    <span class="m-dca-item">
                      <span class="m-dca-label">可投</span>
                      <span class="m-dca-value">{{ acc.dca.daysRemaining === Infinity ? '∞' : acc.dca.daysRemaining }}天</span>
                    </span>
                  </div>
                  <span class="m-dca-sep">·</span>
                  <span class="m-dca-item">
                    <span class="m-dca-value m-dca-profit" :class="acc.stats.todayProfit >= 0 ? 'up' : 'down'">
                      {{ acc.stats.todayProfit >= 0 ? '+' : '-' }}{{ fmtMoney(Math.abs(acc.stats.todayProfit)) }}
                    </span>
                  </span>
                  <span class="m-dca-sep">·</span>
                  <span class="m-dca-item">
                    <span class="m-dca-value m-dca-pl" :class="acc.stats.profitPercent >= 0 ? 'up' : 'down'">
                      {{ (acc.stats.profitPercent >= 0 ? '+' : '') + acc.stats.profitPercent.toFixed(2) + '%' }}
                    </span>
                  </span>
                </div>
              </div>
              <!-- 市值：单拉到最右侧，与两行同高、垂直居中；上行=总市值(随当日涨跌配色)，下行=账户持仓收益率(单独配色)；两行整体居中 -->
              <div
                class="m-account-mv-card"
                :class="acc.stats.profitPercent >= 0 ? 'up' : 'down'"
                :title="`今日盈亏 ${fmtMoney(acc.stats.todayProfit)}（${fmtPctValue(acc.stats.profitPercent)}）· 持仓收益率 ${fmtPctValue(acc.holdingReturnRate)}`"
              >
                <span class="m-mv-amount">{{ fmtMoney(acc.stats.marketValue) }}</span>
                <span class="m-mv-rate" :class="acc.holdingReturnRate >= 0 ? 'up' : 'down'">{{ (acc.holdingReturnRate >= 0 ? '+' : '') + acc.holdingReturnRate.toFixed(2) + '%' }}</span>
              </div>
            </div>
            <div class="index-grid">
              <FundGridItem
                v-for="fund in acc.funds"
                :key="fund.code"
                :fund="fund"
                :ui-mode="uiMode"
                :trading-session="tradingSession"
                value-display="amount"
                account-grouped
                @click="router.push(`/detail/${fund.code}`)"
                @open-top-holdings="openTopHoldings(fund, $event)"
                @open-intraday-modal="openIntradayModal(fund, $event)"
                @longpress="handleFundLongpress"
              />
            </div>
          </div>
        </template>

        <!-- 量化观察 -->
        <div class="m-account-block" v-if="mobileObserveSection">
          <div class="m-account-header">
            <img v-if="mobileObserveSection.icon" :src="mobileObserveSection.icon" class="m-account-icon" />
            <div class="m-account-meta">
              <div class="m-account-meta-top">
                <span class="m-account-count">{{ mobileObserveSection.stats.count }} 只</span>
              </div>
            </div>
            <div
              class="m-account-mv-card"
              :class="mobileObserveSection.stats.profitPercent >= 0 ? 'up' : 'down'"
              :title="`今日盈亏 ${fmtMoney(mobileObserveSection.stats.todayProfit)}（${fmtPctValue(mobileObserveSection.stats.profitPercent)}）· 持仓收益率 ${fmtPctValue(mobileObserveSection.holdingReturnRate)}`"
            >
              <span class="m-mv-amount">{{ fmtMoney(mobileObserveSection.stats.marketValue) }}</span>
              <span class="m-mv-rate" :class="mobileObserveSection.holdingReturnRate >= 0 ? 'up' : 'down'">{{ (mobileObserveSection.holdingReturnRate >= 0 ? '+' : '') + mobileObserveSection.holdingReturnRate.toFixed(2) + '%' }}</span>
            </div>
          </div>
          <div class="index-grid">
            <FundGridItem
              v-for="fund in mobileObserveSection.funds"
              :key="fund.code"
              :fund="fund"
              :ui-mode="uiMode"
              :trading-session="tradingSession"
              value-display="amount"
              account-grouped
              @click="router.push(`/detail/${fund.code}`)"
              @open-top-holdings="openTopHoldings(fund, $event)"
              @open-intraday-modal="openIntradayModal(fund, $event)"
              @longpress="handleFundLongpress"
            />
          </div>
        </div>
        </div><!-- /.home-holdings-mobile -->
      </div>
      <!-- 📊 R移动分位策略（移动端首页，复用全景策略分析面板，位于北美产业上方） -->
      <div class="strategy-home-wrap mobile-only">
        <StrategyAnalysisPanel :refresh-tick="strategyRefreshTick" :force-refresh-tick="strategyForceRefreshTick" />
      </div>
            <!-- 北美产业（移动端首页，框架同全球主要指数，内部样式参考全景大屏北美产业） -->
      <div class="us-sector-overview mobile-only" v-if="usSectorOverview && usSectorOverview.sectors.length > 0">
        <div class="overview-title">
          <div class="title-left">
            <span class="live-dot"></span>
            <span>🌎 北美产业</span>
            <span class="us-sector-update" v-if="usSectorOverview.updateTime">{{ usSectorOverview.updateTime }}</span>
          </div>
        </div>
        <div class="us-sector-grid">
          <div
            v-for="sector in usSectorOverview.sectors"
            :key="sector.key"
            class="us-sector-item"
            @click="openUsSectorDetail(sector)"
          >
            <div class="us-sector-item-name">
              <span class="us-sector-item-icon" :style="{ color: sector.color }">{{ sector.icon }}</span>
              {{ sector.name }}
            </div>
            <div
              class="us-sector-item-change"
              :class="sector.changePercent >= 0 ? 'up' : 'down'"
            >{{ sector.changePercent >= 0 ? '+' : '' }}{{ sector.changePercent.toFixed(2) }}%</div>
          </div>
        </div>
      </div>

            <!-- 大盘指数概览 - 交易终端风格 -->
      <div class="market-overview" v-if="combinedIndices.length > 0">
        <div class="overview-title">
          <div class="title-left">
            <span class="live-dot" :class="tradingStatus.class"></span>
            <span>全球主要指数</span>
          </div>
          <div class="trading-status" :class="tradingStatus.class">
            <span class="status-text">{{ tradingStatus.text }}</span>
            <span class="status-time">{{ tradingStatus.subText }}</span>
          </div>
        </div>
        <!-- 网页端：显示所有指数 -->
        <div class="index-grid market-index-grid web-only">
          <div 
            v-for="index in combinedIndices" 
            :key="index.code" 
            class="index-item market-index-item"
            :class="[index.changePercent >= 0 ? 'up' : 'down']"
            @click="router.push('/market')"
          >
            <div class="market-index-content">
              <div class="market-index-left">
                <div class="market-index-name">{{ index.name }}</div>
                <div class="market-index-value">
                  <span class="market-index-value-num">{{ index.current.toFixed(2) }}</span>
                </div>
              </div>
              <div class="market-index-right">
                <div class="market-index-change">
                <van-icon :name="index.changePercent >= 0 ? 'arrow-up' : 'arrow-down'" size="14" />
                <span>{{ index.changePercent >= 0 ? '+' : '' }}{{ Math.abs(index.changePercent).toFixed(2) }}%</span>
              </div>
              </div>
            </div>
            <div class="market-index-bar"></div>
          </div>
        </div>
        
        <!-- 移动端：只显示6个主要指数 -->
        <div class="index-grid market-index-grid mobile-only">
          <div 
            v-for="index in mobileIndices" 
            :key="index.code" 
            class="index-item market-index-item"
            :class="[index.changePercent >= 0 ? 'up' : 'down']"
            @click="router.push('/market')"
          >
            <div class="mobile-market-layout">
              <!-- 第一行：指数名称 -->
              <div class="mobile-market-row mobile-market-row-1">
                <div class="market-index-name">{{ index.name }}</div>
              </div>
              
              <!-- 第二行：涨跌幅度 -->
              <div class="mobile-market-row mobile-market-row-2">
                <div class="market-index-change">
                  <van-icon :name="index.changePercent >= 0 ? 'arrow-up' : 'arrow-down'" size="14" />
                  <span>{{ index.changePercent >= 0 ? '+' : '' }}{{ Math.abs(index.changePercent).toFixed(2) }}%</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
      
      <!-- 快捷入口 -->
      <div class="quick-actions" style="display: none;">
        <div class="action-item" @click="router.push('/search')">
          <div class="action-icon">
            <van-icon name="search" size="22" />
          </div>
          <span>搜索</span>
        </div>
        <div class="action-item" @click="router.push('/compare')">
          <div class="action-icon">
            <van-icon name="balance-o" size="22" />
          </div>
          <span>对比</span>
        </div>
        <div class="action-item" @click="router.push('/calculator')">
          <div class="action-icon">
            <van-icon name="gold-coin-o" size="22" />
          </div>
          <span>定投</span>
        </div>
        <div class="action-item" @click="router.push('/manager-rank')">
          <div class="action-icon">
            <van-icon name="friends-o" size="22" />
          </div>
          <span>经理</span>
        </div>
        <div class="action-item" @click="router.push('/backtest')">
          <div class="action-icon">
            <van-icon name="chart-trending-o" size="22" />
          </div>
          <span>回测</span>
        </div>
        <div class="action-item" @click="router.push('/report')">
          <div class="action-icon">
            <van-icon name="description-o" size="22" />
          </div>
          <span>报告</span>
        </div>
        <div class="action-item" @click="router.push('/calendar')">
          <div class="action-icon">
            <van-icon name="calendar-o" size="22" />
          </div>
          <span>日历</span>
        </div>
        <div class="action-item" @click="router.push('/alerts')">
          <div class="action-icon">
            <van-icon name="bell" size="22" />
          </div>
          <span>提醒</span>
        </div>
      </div>
      
      <!-- 财经资讯 -->
      <!-- <div class="news-section">
        <div class="section-header">
          <span class="section-title">财经资讯</span>
          <span class="view-more">更多 ></span>
        </div>
        <div class="news-list" v-if="!newsLoading && newsList.length > 0">
          <div 
            v-for="news in newsList" 
            :key="news.id" 
            class="news-item"
            @click="openNews(news)"
          >
            <div class="news-content">
              <div class="news-title">{{ news.title }}</div>
              <div class="news-meta">
                <span class="news-source">{{ news.source }}</span>
                <span class="news-time">{{ news.time }}</span>
              </div>
            </div>
          </div>
        </div>
        <van-loading v-else-if="newsLoading" class="news-loading" />
      </div> -->
      
      <!-- 自选基金标题 -->
      <div class="section-header" v-if="fundStore.watchlist.length > 0">
        <span class="section-title">自选基金</span>
        <span class="fund-count">{{ fundStore.watchlist.length }}只</span>
      </div>
      
      <!-- 有自选基金时显示列表 -->
      <template v-if="fundStore.watchlist.length > 0">
        <!-- 刷新时间提示 -->
        <div v-if="fundStore.lastRefreshTime" class="refresh-time">
          <span>最后刷新：{{ fundStore.lastRefreshTime }}</span>
        </div>
        
        <!-- 基金列表 -->
        <FundCard
          v-for="fund in fundStore.watchlist"
          :key="fund.code"
          :fund="fund"
          @delete="handleDelete"
          @click="goToDetail"
          @name-click="handleNameClick"
        />
      </template>

      <!-- 空状态 - 移动端和网页端都隐藏 -->
      <van-empty
        v-if="fundStore.watchlist.length === 0"
        image="search"
        description="暂无自选基金"
        class="hidden"
      >
        <van-button round type="primary" @click="goToSearch">
          添加基金
        </van-button>
      </van-empty>
      
      <!-- 底部占位 -->
      <div class="bottom-spacer"></div>
    </van-pull-refresh>

    <!-- 资讯详情弹窗 -->
    <van-popup 
      v-model:show="showNewsDetail" 
      position="bottom" 
      round
      :style="{ height: '70%' }"
    >
      <div class="news-detail" v-if="currentNews">
        <div class="news-detail-header">
          <span>资讯详情</span>
          <van-icon name="cross" @click="showNewsDetail = false" />
        </div>
        <div class="news-detail-content">
          <h3 class="news-detail-title">{{ currentNews.title }}</h3>
          <div class="news-detail-meta">
            <span>{{ currentNews.source }}</span>
            <span>{{ currentNews.time }}</span>
          </div>
          <div class="news-detail-summary">
            {{ currentNews.summary || '暂无摘要内容' }}
          </div>
        </div>
        <div class="news-detail-footer" v-if="currentNews.url">
          <van-button block type="primary" @click="openNewsUrl">
            查看原文
          </van-button>
        </div>
        <div class="news-detail-footer" v-else>
          <van-button block plain @click="showNewsDetail = false">
            知道了
          </van-button>
        </div>
      </div>
    </van-popup>

    <!-- 前10大重仓股弹窗 -->
    <van-popup 
      v-model:show="topHoldingsModal.open" 
      position="center" 
      round 
      :style="{ width: '88%', maxWidth: '420px', background: 'var(--bg-secondary)' }"
    >
      <div class="top-holdings-popup">
        <div class="top-holdings-header">
          <div class="top-holdings-title-row">
            <span class="top-holdings-icon">📈</span>
            <span class="top-holdings-title">前10重仓股票</span>
          </div>
        </div>
        <div class="top-holdings-fund-info">
          <span class="top-holdings-fund-name">{{ topHoldingsModal.fund?.name }}</span>
          <span class="top-holdings-fund-code">#{{ topHoldingsModal.fund?.code }}</span>
        </div>
        <div class="top-holdings-grid" v-if="!topHoldingsModal.loading">
          <div 
            v-for="(stock, idx) in topHoldingsModal.stocks" 
            :key="stock.code || idx" 
            class="top-holdings-card"
          >
            <span class="thc-name">{{ stock.name }}</span>
            <div class="thc-bottom">
              <span 
                v-if="stock.change !== null" 
                class="thc-change" 
                :class="stock.change > 0 ? 'up' : stock.change < 0 ? 'down' : ''"
              >
                {{ stock.change > 0 ? '+' : '' }}{{ stock.change.toFixed(2) }}%
              </span>
              <span v-else class="thc-change">--</span>
              <span class="thc-weight">{{ stock.weight }}</span>
            </div>
          </div>
          <div v-if="topHoldingsModal.stocks.length === 0" class="top-holdings-empty">
            暂无重仓股数据
          </div>
        </div>
        <div class="top-holdings-loading" v-else>
          <van-loading size="24px">加载中...</van-loading>
        </div>
        <button class="top-holdings-close-btn" @click="topHoldingsModal.open = false">关闭</button>
      </div>
    </van-popup>

    <!-- 北美产业板块详情弹窗（样式参考前10大重仓股弹窗） -->
    <van-popup
      v-model:show="usSectorDetailModal.open"
      position="center"
      round
      :style="{ width: '88%', maxWidth: '420px', background: 'var(--bg-secondary)' }"
    >
      <div class="us-sector-detail" v-if="usSectorDetailModal.sector">
        <div class="us-sd-header">
          <span class="us-sd-icon" :style="{ color: usSectorDetailModal.sector.color }">{{ usSectorDetailModal.sector.icon }}</span>
          <span class="us-sd-name">{{ usSectorDetailModal.sector.name }}</span>
          <span
            class="us-sd-change"
            :class="usSectorDetailModal.sector.changePercent >= 0 ? 'up' : 'down'"
          >{{ usSectorDetailModal.sector.changePercent >= 0 ? '+' : '' }}{{ usSectorDetailModal.sector.changePercent.toFixed(2) }}%</span>
        </div>
        <div class="us-sd-sub">板块平均涨跌幅 · 共 {{ usSectorDetailModal.sector.quotes.length }} 只代表标的</div>
        <div class="us-sd-grid">
          <div
            v-for="quote in [...usSectorDetailModal.sector.quotes].sort((a, b) => b.changePercent - a.changePercent)"
            :key="quote.code"
            class="us-sd-card"
          >
            <span class="us-sdc-name">{{ quote.name }}</span>
            <div class="us-sdc-bottom">
              <span class="us-sdc-code">{{ quote.code }}</span>
              <span
                class="us-sdc-change"
                :class="quote.changePercent >= 0 ? 'up' : 'down'"
              >{{ quote.changePercent >= 0 ? '+' : '' }}{{ quote.changePercent.toFixed(2) }}%</span>
            </div>
          </div>
          <div v-if="usSectorDetailModal.sector.quotes.length === 0" class="us-sd-empty">该板块暂无代表标的行情</div>
        </div>
        <button class="us-sd-close" @click="usSectorDetailModal.open = false">关闭</button>
      </div>
    </van-popup>

    <!-- 当日分时估值弹窗 -->
    <van-popup 
      v-model:show="intradayModal.open" 
      position="center" 
      round 
      :style="{ width: '92%', maxWidth: '480px', background: 'var(--bg-secondary)' }"
    >
      <div class="intraday-popup">
        <div class="intraday-popup-header">
          <div class="intraday-popup-title-row">
            <van-icon name="chart-trending-o" size="20" class="intraday-popup-icon" />
            <span class="intraday-popup-title">当日分时估值</span>
          </div>
        </div>
        <div class="intraday-popup-fund-info">
          <span class="intraday-popup-fund-name">{{ intradayModal.fund?.name }}</span>
          <span class="intraday-popup-fund-code">#{{ intradayModal.fund?.code }}</span>
        </div>
        <div class="intraday-popup-chart" v-if="!intradayModal.loading">
          <div v-if="intradayModal.data && intradayModal.data.length > 0" class="intraday-popup-chart-wrapper">
            <div class="intraday-popup-summary">
              <span class="intraday-popup-latest" :class="intradayModal.data[intradayModal.data.length - 1].growth >= 0 ? 'up' : 'down'">
                {{ intradayModal.data[intradayModal.data.length - 1].value }}
                ({{ intradayModal.data[intradayModal.data.length - 1].growth >= 0 ? '+' : '' }}{{ intradayModal.data[intradayModal.data.length - 1].growth }}%)
              </span>
              <span class="intraday-popup-time">{{ intradayModal.data[intradayModal.data.length - 1].time }}</span>
            </div>
            <canvas ref="intradayCanvasRef" class="intraday-popup-canvas"></canvas>
          </div>
          <div v-else class="intraday-popup-empty">
            暂无估值数据
          </div>
        </div>
        <div class="intraday-popup-loading" v-else>
          <van-loading size="24px">加载中...</van-loading>
        </div>
        <button class="intraday-popup-close-btn" @click="closeIntradayModal">关闭</button>
      </div>
    </van-popup>

    <!-- 长按操作横条 -->
    <div
      v-if="showFundActionBar"
      class="fund-action-bar"
      :style="{
        top: actionBarPosition.top + 'px',
        left: actionBarPosition.left + 'px'
      }"
      @click.stop
    >
      <button class="action-bar-btn" @click="handleActionTrade">交易</button>
      <button class="action-bar-btn" @click="handleActionConvert">转换</button>
      <button class="action-bar-btn" @click="handleActionAdjust">调仓</button>
      <button class="action-bar-btn" @click="handleActionSource">来源</button>
      <button class="action-bar-btn" @click="handleActionStar">{{ selectedFundForAction && isStarredFund(selectedFundForAction.code) ? '取消星标' : '星标' }}</button>
      <button class="action-bar-btn delete" @click="handleActionDelete">删除</button>
    </div>

    <!-- 点击其他区域关闭横条 -->
    <div
      v-if="showFundActionBar"
      class="action-bar-overlay"
      @click="closeActionBar"
    ></div>

    <!-- AI追踪添加弹窗 -->
    <van-dialog
      v-model:show="showAddModal"
      title="添加调仓记录"
      show-cancel-button
      @confirm="confirmAddRecord"
    >
      <div class="add-form">
        <div class="form-item">
          <label>调仓日期（可选）</label>
          <van-field
            v-model="newRecord.date"
            type="date"
            placeholder="不填则使用今日最新净值"
          />
        </div>
        <div class="form-item">
          <label>卖出基金代码</label>
          <van-field
            v-model="newRecord.sellCode"
            placeholder="请输入基金代码"
            @blur="fetchFundInfo('sell')"
          />
          <div class="fund-name-preview" v-if="newRecord.sellName">
            {{ newRecord.sellName }}
          </div>
        </div>
        <div class="form-item">
          <label>买入基金代码</label>
          <van-field
            v-model="newRecord.buyCode"
            placeholder="请输入基金代码"
            @blur="fetchFundInfo('buy')"
          />
          <div class="fund-name-preview" v-if="newRecord.buyName">
            {{ newRecord.buyName }}
          </div>
        </div>
      </div>
    </van-dialog>

    <!-- 调整成本弹窗 -->
    <van-popup
      v-model:show="showCostDialog"
      position="center"
      round
      :style="{ width: '85%', maxWidth: '360px' }"
    >
      <div class="cost-dialog">
        <div class="dialog-header">
          <span>调整持仓成本</span>
          <van-icon name="cross" @click="showCostDialog = false" />
        </div>

        <div class="dialog-content">
          <van-field
            :model-value="`${costFormData.name} (${costFormData.code})`"
            label="基金"
            readonly
          />
          <van-field
            v-model="costFormData.amount"
            type="number"
            inputmode="decimal"
            label="持仓金额"
            placeholder="调整后的持仓金额（元）"
          />
          <van-field
            v-model="costFormData.profit"
            type="number"
            inputmode="decimal"
            label="持仓收益"
            placeholder="调整后的持仓收益（元）"
          />
          <div class="cost-tip">
            <van-icon name="info-o" />
            <span>用于分红再投、补仓摊薄等场景</span>
          </div>
        </div>

        <div class="dialog-footer">
          <van-button @click="showCostDialog = false">取消</van-button>
          <van-button type="primary" @click="submitCostAdjust">确定</van-button>
        </div>
      </div>
    </van-popup>

    <!-- 来源管理弹窗 -->
    <van-popup
      v-model:show="showSourceDialog"
      position="center"
      round
      :style="{ width: '85%', maxWidth: '360px' }"
    >
      <div class="cost-dialog">
        <div class="dialog-header">
          <span>管理来源</span>
          <van-icon name="cross" @click="showSourceDialog = false" />
        </div>

        <div class="dialog-content">
          <van-field
            :model-value="`${selectedFundForAction?.name} (${selectedFundForAction?.code})`"
            label="基金"
            readonly
          />
          <div class="form-item">
            <label class="form-label">来源</label>
            <van-radio-group v-model="sourceFormData.source" class="source-radio-group">
              <van-radio
                v-for="option in sourceOptions"
                :key="option.value"
                :name="option.value"
                class="source-radio"
              >
                {{ option.text }}
              </van-radio>
            </van-radio-group>
          </div>
          <div class="form-item">
            <div class="qdii-toggle">
              <span class="qdii-label">是否为QDII</span>
              <van-switch v-model="sourceFormData.isQDII" size="24" />
            </div>
          </div>
          <div class="cost-tip">
            <van-icon name="info-o" />
            <span>记录基金的购买渠道，便于管理</span>
          </div>
        </div>

        <div class="dialog-footer">
          <van-button @click="showSourceDialog = false">取消</van-button>
          <van-button type="primary" @click="submitSourceAdjust">确定</van-button>
        </div>
      </div>
    </van-popup>

    <!-- 交易弹窗 -->
    <van-popup
      v-model:show="showTradeDialog"
      position="center"
      round
      :style="{ width: '88%', maxWidth: '380px' }"
    >
      <div class="cost-dialog">
        <div class="dialog-header">
          <span>交易操作</span>
          <van-icon name="cross" @click="showTradeDialog = false" />
        </div>

        <div class="dialog-content">
          <div class="trade-type-group">
            <span 
              class="trade-type-tab" 
              :class="{ active: tradeFormData.type === 'buy' && !tradeFormData.isClear, buy: tradeFormData.type === 'buy' && !tradeFormData.isClear }"
              @click="setTradeType('buy')"
            >
              加仓
            </span>
            <span 
              class="trade-type-tab" 
              :class="{ active: tradeFormData.type === 'sell' && !tradeFormData.isClear, sell: tradeFormData.type === 'sell' && !tradeFormData.isClear }"
              @click="setTradeType('sell')"
            >
              减仓
            </span>
            <span 
              class="trade-type-tab" 
              :class="{ active: tradeFormData.isClear, sell: tradeFormData.isClear }"
              @click="setTradeType('clear')"
            >
              清仓
            </span>
          </div>

          <van-field
            :model-value="`${selectedFundForAction?.name} (${selectedFundForAction?.code})`"
            label="基金"
            readonly
          />

          <van-field
            v-model="tradeFormData.amount"
            label="交易金额"
            type="number"
            :readonly="tradeFormData.isClear"
            :placeholder="tradeFormData.isClear ? '清仓金额自动带出' : '请输入金额'"
          />

          <div class="clear-ratio-row" v-if="tradeFormData.isClear">
            <span class="clear-ratio-label">清仓比例</span>
            <div class="clear-ratio-btns">
              <button
                type="button"
                v-for="r in CLEAR_RATIOS"
                :key="r.value"
                class="clear-ratio-btn"
                :class="{ active: isClearRatioActive(r.value) }"
                @click="setClearRatio(r.value)"
              >{{ r.label }}</button>
            </div>
          </div>

          <van-field
            v-model="tradeFormData.netValue"
            label="成交净值"
            type="number"
            placeholder="请输入净值"
          >
            <template #left-icon>
              <span v-if="tradeFormData.isEstimate" class="net-value-tag estimate-tag">估值</span>
              <span v-else class="net-value-tag nav-tag">净值</span>
            </template>
          </van-field>

          <div class="net-value-info" v-if="tradeFormData.isEstimate">
            <span>使用实时估值，晚上净值更新后自动重算份额</span>
          </div>

          <van-field
            v-model="tradeFormData.date"
            label="交易日期"
            type="date"
            @update:model-value="onTradeDateChange"
          />

          <div class="trade-preview">
            <span v-if="tradeFormData.isClear">
              清仓份额: {{ 
                (() => {
                  const h = holdingStore.holdings.find(x => x.code === selectedFundForAction?.code)
                  const total = h?.shares || 0
                  const ratio = tradeFormData.clearRatio || 1
                  const s = ratio >= 1 ? total : Math.round(total * ratio * 100) / 100
                  return s.toFixed(2)
                })()
              }} 份（{{ clearRatioLabel() }}）
            </span>
            <span v-else>预计份额: {{ 
              tradeFormData.netValue && tradeFormData.amount 
                ? (parseFloat(tradeFormData.amount) / parseFloat(tradeFormData.netValue)).toFixed(2) 
                : '--' 
            }} 份</span>
          </div>
        </div>

        <div class="dialog-footer">
          <van-button @click="showTradeDialog = false">取消</van-button>
          <van-button type="primary" @click="submitTrade">确认{{ tradeFormData.isClear ? '清仓' : tradeTypeLabel(tradeFormData.type) }}</van-button>
        </div>
      </div>
    </van-popup>
  </div>
</template>

<style scoped>
.hidden {
  display: none !important;
}

.home-page {
  /* [WHY] 使用 100% 高度适配 flex 布局 */
  height: 100%;
  background: var(--bg-primary);
  transition: background-color 0.3s;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

/* 顶部搜索栏 - 交易终端风格 */
.top-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 16px;
  padding-top: calc(10px + env(safe-area-inset-top, 0px));
  background: var(--bg-secondary);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  position: sticky;
  top: 0;
  z-index: 100;
  border-bottom: 1px solid var(--border-color);
}

/* [WHAT] 顶部第一行容器：包裹 header-left + header-right，桌面/移动共用；
   [WHY] 让第二行（手机端持仓盈亏条）作为兄弟节点换行到下方，而不破坏第一行 space-between 布局 */
.top-header-main-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
}

/* [WHAT] 顶部第二行（手机端 m-holding-bar），仅 mobile-only 显示；默认占满整行 */
.top-header-second-row {
  width: 100%;
}

.header-left {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: flex-start;
}

.header-ma-badge {
  margin-left: 50px;
}

.app-title {
  font-size: 20px;
  font-weight: 700;
  background: linear-gradient(135deg, var(--color-primary) 0%, #ffca28 100%);
  -webkit-background-clip: text;
  -webkit-text-fill-color: transparent;
  background-clip: text;
  letter-spacing: -0.5px;
}

.search-bar {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  background: var(--bg-tertiary);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-md);
  color: var(--text-muted);
  font-size: 14px;
  cursor: pointer;
  transition: all 0.2s;
}

.search-bar:active {
  background: var(--bg-active);
  border-color: var(--color-primary);
}

/* 顶部指数样式 - 网页端横向方框 */
.top-indices-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-left: 20px;
  flex: 1;
}

.top-index-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  background: var(--bg-primary);
  border: 1px solid var(--border-light);
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: all 0.2s;
  font-size: 13px;
}

.top-index-item:hover {
  background: var(--bg-tertiary);
  border-color: var(--border-color);
}

.top-index-item.up {
  border-color: rgba(255, 107, 107, 0.3);
  background: linear-gradient(135deg, var(--bg-primary) 0%, rgba(255, 107, 107, 0.08) 100%);
}

.top-index-item.down {
  border-color: rgba(81, 207, 102, 0.3);
  background: linear-gradient(135deg, var(--bg-primary) 0%, rgba(81, 207, 102, 0.08) 100%);
}

.top-index-name {
  color: var(--text-secondary);
  font-weight: 500;
  white-space: nowrap;
}

.top-index-change {
  font-weight: 700;
  font-family: var(--font-number);
  white-space: nowrap;
}

.top-index-item.up .top-index-change {
  color: var(--color-up);
}

.top-index-item.down .top-index-change {
  color: var(--color-down);
}

.header-right {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-shrink: 0;
}

.auto-refresh-label {
  font-size: 14px;
  color: var(--text-secondary);
  white-space: nowrap;
}

.header-right .van-icon {
  width: 36px;
  height: 36px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bg-tertiary);
  border-radius: var(--radius-sm);
  color: var(--text-secondary);
  transition: all 0.2s;
}

.header-right .van-icon:active {
  background: var(--bg-active);
  color: var(--color-primary);
}

/* 公告栏 */       
.notice-bar {
  display: flex;
  align-items: center;
  padding: 8px 16px;
  background: var(--bg-secondary);
  font-size: 13px;
  color: var(--text-secondary);
  border-bottom: 1px solid var(--border-color);
}

.notice-icon {
  color: var(--text-secondary);
  margin-right: 8px;
  flex-shrink: 0;
}

.notice-swipe {
  flex: 1;
  height: 20px;
  line-height: 20px;
}

.fund-list-container {
  /* [WHY] 使用 flex: 1 自动撑满剩余空间 */
  flex: 1;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  /* [WHY] 下拉刷新需要这个属性 */
  overscroll-behavior-y: contain;
  /* [WHY] Android WebView 需要明确的触摸行为 */
  touch-action: pan-y;
}

/* 大盘指数概览 - 交易终端风格 */
.market-overview {
  padding: 16px;
  background: var(--bg-secondary);
  margin: 12px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--border-color);
  position: relative;
  overflow: hidden;
}

.overview-title {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 14px;
}

.title-left {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary);
  flex-wrap: nowrap;
  white-space: nowrap;
}

.mobile-profit-summary {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  font-size: 12px;
  font-weight: 500;
  margin-left: auto;
  white-space: nowrap;
  flex-wrap: nowrap;
}

.mobile-profit-summary span {
  margin-right: 10px;
}

.mobile-profit-summary span:last-child {
  margin-right: 0;
}

.mobile-profit-summary .up {
  color: var(--color-up);
}

.mobile-profit-summary .down {
  color: var(--color-down);
}

.mobile-profit-summary .closed {
  color: #999;
}

/* [WHAT] 手机版首页持仓新布局：账户分块（参考全景大屏）；顶部全局单行已迁到 top-header 第二行 */
.m-holding-bar {
  display: flex;
  align-items: center;
  gap: 0;   /* [WHAT] 去掉统一间距；左间距只留给 总市值/涨跌幅%（margin-left），交易中/盈亏/星标K线 左侧不留间距 */
  flex: 1;
  min-width: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
  flex-wrap: nowrap;
  white-space: nowrap;
}
.m-bar-profit {
  font-family: 'SF Mono', Consolas, monospace;
  font-size: 15px;   /* 百分比 + 盈亏 放大（原 13px） */
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 6px;
  margin-left: 10px;   /* [WHAT] 总市值 → 盈亏金额 间距（与总市值左侧同节奏） */
}
.m-bar-profit.up { background: rgba(239, 68, 68, 0.14); color: #f87171; }   /* 浅红底：涨（与市值卡同配色） */
.m-bar-profit.down { background: rgba(34, 197, 94, 0.16); color: #4ade80; } /* 浅绿底：跌（与市值卡同配色） */
.m-bar-profit.closed { color: #999; }
/* [WHAT] 涨跌幅%：左侧 5px 间距（与「盈亏金额」分隔）；margin-left 覆写 .m-bar-profit 的 10px */
.m-bar-pct { margin-left: 5px; }
/* [WHAT] 手机首页第二行：涨跌幅左侧的「三账户总市值」小卡（随当日涨跌涨红跌绿，与每个账户市值卡同配色；不写「总市值」三字） */
.m-bar-mv {
  font-family: 'SF Mono', Consolas, monospace;
  font-size: 15px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 6px;
  margin-left: 10px;   /* [WHAT] 总市值左侧保留间距（与交易中分隔）；其余组件左间距见各自规则 */
  white-space: nowrap;
}
.m-bar-mv.up { background: rgba(239, 68, 68, 0.14); color: #f87171; }
.m-bar-mv.down { background: rgba(34, 197, 94, 0.16); color: #4ade80; }
.m-bar-mv.closed { color: #999; background: transparent; }

/* [WHAT] 手机首页自动刷新开关：与全景大屏一致的图标按钮，开启时变蓝（is-on） */
.auto-refresh-toggle {
  width: 30px;
  height: 30px;
  border-radius: 6px;
  background: var(--bg-secondary, #2a2f3a);
  border: 1px solid var(--border-light, #3a4150);
  color: var(--text-primary, #e5e7eb);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  transition: all 0.2s;
}
.auto-refresh-toggle.is-on {
  background: var(--primary-color);
  border-color: var(--primary-color);
  color: #fff;
}
/* 更新进度条（含 交易中/更新中/已更新/未更新）：移到最左侧，作为状态指示（替代原呼吸点位置） */
.m-holding-bar .m-update-progress {
  margin-left: 0;
  margin-right: 0;
  flex-shrink: 0;
}

.m-account-block {
  margin-bottom: 14px;
}
.m-account-block:last-child {
  margin-bottom: 0;
}

/* [WHAT] 手机端账户头部：图标(缩小,左) 与 市值卡(右,同高) 均相对中间两行 meta 垂直居中；市值卡随当日涨跌涨红跌绿 */
.m-account-header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 0;   /* 取消与下方 index-grid 的间距 */
  padding: 0;
}
.m-account-icon {
  width: 18px;
  height: 18px;
  border-radius: 4px;
  object-fit: cover;
  flex: 0 0 auto;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2);
}
/* [WHAT] 现金：钱袋图标 + 金额，沿用原第一行样式，不动 */
.m-account-cash {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-size: 12px;
  font-weight: 600;
  font-family: 'SF Mono', Consolas, monospace;
  color: var(--primary-color, #6366f1);
  background: var(--bg-tertiary, rgba(99, 102, 241, 0.12));
  border: 1px solid var(--border-light);
  border-radius: 4px;
  padding: 1px 6px;
  flex-shrink: 0;
  white-space: nowrap;
}
.m-cash-icon {
  font-size: 11px;
  line-height: 1;
}
/* [WHAT] 市值卡：拉到最右、与两行同高；总市值垂直居中(突出)，账户持仓收益率贴底、弱化 */
.m-account-mv-card {
  flex: 0 0 auto;
  align-self: stretch;
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 72px;
  padding: 10px 10px;
  border-radius: 8px;
  font-family: 'SF Mono', Consolas, monospace;
  font-size: 15px;
  font-weight: 700;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}
/* 总市值：沿用卡片当日涨跌配色（涨红/跌绿），字号略放大以突出 */
.m-mv-amount {
  font-size: 16px;
  font-weight: 700;
  line-height: 1;
}
/* 账户持仓收益率：贴底、字体极小仅可见，单独配色（正=红 负=绿，中国配色） */
.m-mv-rate {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 2px;
  text-align: center;
  font-size: 8px;
  font-weight: 500;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  opacity: 0.85;
}
.m-mv-rate.up { color: #f87171; }   /* 正(盈利)：红 */
.m-mv-rate.down { color: #4ade80; } /* 负(亏损)：绿 */
.m-account-mv-card.up { background: rgba(239, 68, 68, 0.14); color: #f87171; }   /* 浅红：涨 */
.m-account-mv-card.down { background: rgba(34, 197, 94, 0.16); color: #4ade80; } /* 浅绿：跌 */
/* 其余信息（数量 + 占比 + QD/定投/可投）占满右侧，内部两行 */
.m-account-meta {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.m-account-meta-top {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: nowrap;
  overflow: hidden;
}
.m-account-count {
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
}
/* [WHAT] 账户持仓市值占比进度条（现金图标右侧）：轨道=总仓位(现金+市值)，填充=持仓市值，空白=闲置现金 */
.m-account-position {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}
.m-pos-track {
  position: relative;
  width: 44px;
  height: 4px;
  border-radius: 999px;
  background: var(--bg-tertiary, rgba(99, 102, 241, 0.10));
  overflow: hidden;
  box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.10);
  flex-shrink: 0;
}
.m-pos-fill {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  border-radius: 999px;
  background: linear-gradient(90deg, var(--primary-color, #6366f1) 0%, #8b5cf6 100%);
  box-shadow: 0 0 6px rgba(99, 102, 241, 0.45);
  transition: width 0.45s cubic-bezier(0.4, 0, 0.2, 1);
}
.m-pos-label {
  font-size: 11px;
  font-weight: 700;
  font-family: 'SF Mono', Consolas, monospace;
  color: var(--primary-color, #6366f1);
  min-width: 30px;
  text-align: left;
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}
.m-account-position-empty {
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
}
/* [WHAT] QD占比标签：与现金余额/持仓占比进度条同为蓝色调，保持视觉一致 */
.m-qd-tag {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 1px 4px;
  font-size: 9px;
  font-weight: 500;
  font-family: 'SF Mono', Consolas, monospace;
  color: #ffffff;
  background-color: #9333ea;
  border-radius: 8px;
  flex-shrink: 0;
  white-space: nowrap;
}
.m-qd-tag .m-dca-label,
.m-qd-tag .m-dca-value { color: #ffffff; }
/* [WHAT] 第二行「定投·可投」整体可点击：跳转手机版定投页 */
.m-dca-group {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
  flex-shrink: 0;
  -webkit-tap-highlight-color: transparent;
}
.m-dca-group:active { opacity: 0.6; }
/* [WHAT] 第二行新增「盈利比例」：账户当日盈亏百分比，涨红/跌绿 */
.m-dca-pl.up { color: var(--color-up); }
.m-dca-pl.down { color: var(--color-down); }

/* [WHAT] 账户头部第二行：QD占比 / 每日定投额 / 可投天数（与全景大屏 QD定投概览同口径） */
.m-account-dca-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  font-family: 'SF Mono', Consolas, monospace;
  font-size: 11px;
}
.m-dca-item {
  display: inline-flex;
  align-items: baseline;
  gap: 3px;
}
.m-dca-label {
  color: var(--text-muted);
}
.m-dca-value {
  color: var(--text-primary);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
/* [WHAT] 第二行新增「盈亏」字段：当天账户盈亏金额，涨红/跌绿（无背景色） */
.m-dca-profit.up { color: var(--color-up); }
.m-dca-profit.down { color: var(--color-down); }
.m-dca-sep {
  color: var(--text-muted);
  opacity: 0.5;
}

/* [WHAT] 基金更新进度条（与全景大屏 update-progress 同视觉）：交易中呼吸绿点，仅「更新中」显示进度条 */
.m-update-progress {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
  padding: 2px 7px;
  border-radius: 4px;
  white-space: nowrap;
}
.m-update-progress.not-updated { color: var(--text-secondary); background: rgba(158, 158, 158, 0.1); }
.m-update-progress.not-updated .m-update-fill { background: var(--text-muted); }
.m-update-progress.updating { color: #4caf50; background: rgba(76, 175, 80, 0.1); }
.m-update-progress.updating .m-update-fill { background: #4caf50; }
.m-update-progress.updated { color: #4caf50; background: rgba(76, 175, 80, 0.1); }
.m-update-progress.updated .m-update-fill { background: #4caf50; }
.m-update-progress.closed { color: var(--text-secondary); background: rgba(158, 158, 158, 0.1); }
.m-update-progress.closed .m-update-fill { background: var(--text-muted); }
.m-update-progress.in-trading {
  padding: 2px 8px;
  background: rgba(76, 175, 80, 0.12);
  color: #4caf50;
  border-radius: 12px;
}
.m-up-live-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #4caf50;
  box-shadow: 0 0 0 0 rgba(76, 175, 80, 0.7);
  animation: m-breath-dot 1.8s ease-in-out infinite;
}
@keyframes m-breath-dot {
  0%, 100% { box-shadow: 0 0 0 0 rgba(76, 175, 80, 0.6); opacity: 1; }
  50% { box-shadow: 0 0 0 6px rgba(76, 175, 80, 0); opacity: 0.7; }
}
.m-update-bar {
  width: 36px;
  height: 4px;
  background: rgba(0, 0, 0, 0.15);
  border-radius: 2px;
  overflow: hidden;
  flex-shrink: 0;
}
.m-update-fill {
  height: 100%;
  border-radius: 2px;
  transition: width 0.4s;
}
.m-update-text {
  font-size: 11px;
  font-weight: 600;
  font-family: 'SF Mono', Consolas, monospace;
}

/* [WHAT] 持仓趋势桌面/移动双版本切换容器（.home-holdings-desktop / .home-holdings-mobile）
   [WHY] 手机端改版后电脑端一度和手机端一模一样（丢了排序/简全/账户筛选/全景面板入口）。
         外层不复用 .web-only：桌面端 .web-only.web-only 规则会把容器强制 display:flex 破坏块级布局 */
@media (min-width: 768px) {
  .home-holdings-mobile { display: none !important; }
}
@media (max-width: 767px) {
  .home-holdings-desktop { display: none !important; }
}

/* [WHAT] 手机版星标K线入口：跟在盈亏后面，44px 触控区，不挤占布局
   [WHY] 触屏点击目标太小容易点空，用负 margin 把视觉尺寸和点击区分离 */
.mobile-star-entry {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  margin-right: -6px;
  flex: 0 0 auto;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}

.mobile-star-entry::before {
  content: '';
  position: absolute;
  inset: -7px;
}

.mobile-star-icon {
  width: 17px;
  height: 17px;
  fill: var(--color-up, #f5222d);
  opacity: 0.95;
}

.mobile-star-entry.is-empty .mobile-star-icon {
  fill: currentColor;
  opacity: 0.32;
}

.mobile-star-entry:active .mobile-star-icon {
  transform: scale(0.86);
}

.mobile-star-badge {
  position: absolute;
  top: -1px;
  right: -3px;
  min-width: 14px;
  height: 14px;
  padding: 0 3px;
  border-radius: 7px;
  background: var(--color-up, #f5222d);
  color: #fff;
  font-size: 10px;
  line-height: 14px;
  font-style: normal;
  text-align: center;
  box-sizing: border-box;
}

/* [WHAT] 手机版 vConsole 调试开关：开关本体尽量小（和星标占位差不多大），右侧加「调试」两字说明用途 */
.vconsole-toggle {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
  flex: 0 0 auto;
  margin-left: 2px;
  margin-right: 2px;
  -webkit-tap-highlight-color: transparent;
}
/* 扩大点击热区，避免太小点不中 */
.vconsole-toggle::before {
  content: '';
  position: absolute;
  inset: -8px;
}
/* 开关本体：小药丸 */
.vconsole-switch {
  position: relative;
  width: 24px;
  height: 14px;
  border-radius: 7px;
  background: rgba(140, 140, 140, 0.45);
  flex: 0 0 auto;
  transition: background 0.18s;
}
.vconsole-toggle.on .vconsole-switch {
  background: #07c160;
}
.vconsole-knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 0 1px rgba(0, 0, 0, 0.4);
  transition: transform 0.18s;
}
.vconsole-toggle.on .vconsole-knob {
  transform: translateX(10px);
}
/* 右侧「调试」两字 */
.vconsole-label {
  font-size: 11px;
  line-height: 14px;
  color: var(--text-secondary);
  white-space: nowrap;
}
.vconsole-toggle.on .vconsole-label {
  color: #07c160;
}

.update-status {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 4px;
  font-weight: 500;
}

.update-status.updated {
  color: var(--color-down);
  background: rgba(67, 160, 79, 0.1);
}

.update-status.not-updated {
  color: var(--text-secondary);
  background: rgba(158, 158, 158, 0.1);
}

.sort-buttons {
  display: flex;
  gap: 8px;
  margin-left: 12px;
}

.sort-web-icon {
  width: 36px;
  height: 36px;
  cursor: pointer;
  opacity: 0.6;
  transition: all 0.2s ease;
  border-radius: 6px;
  padding: 4px;
}

.sort-web-icon:hover {
  opacity: 0.8;
}

.sort-web-icon.active {
  opacity: 1;
  background: rgba(59, 130, 246, 0.1);
}

.source-buttons {
  display: flex;
  gap: 8px;
  margin-left: 12px;
  align-items: center;
}

.reference-ma-badge {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  background: rgba(59, 130, 246, 0.08);
  border: 1px solid rgba(59, 130, 246, 0.2);
  border-radius: 6px;
  margin-left: 8px;
}

.reference-ma-label {
  font-size: 12px;
  color: #3b82f6;
  font-weight: 500;
}

.reference-ma-value {
  font-size: 12px;
  font-weight: 700;
  font-family: var(--font-number);
}

.reference-ma-value.up {
  color: #3b82f6;
}

.reference-ma-value.down {
  color: #3b82f6;
}

.ui-mode-toggle {
  display: flex;
  align-items: center;
  background: var(--bg-primary, #f5f5f5);
  border-radius: 6px;
  overflow: hidden;
  border: 1px solid var(--border-light, #e0e0e0);
  margin-right: 4px;
}

.ui-mode-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 24px;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary, #999);
  cursor: pointer;
  transition: all 0.2s;
  user-select: none;
}

.ui-mode-btn:first-child {
  border-right: 1px solid var(--border-light, #e0e0e0);
}

.ui-mode-btn.active {
  background: linear-gradient(180deg, #0ea5e9, #22d3ee);
  color: #05263b;
  font-weight: 600;
}

.ui-mode-btn:hover:not(.active) {
  background: var(--bg-secondary, #eee);
}

.filter-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 8px;
  height: 24px;
  background: #f5f5f5;
  border-radius: 4px;
  margin-right: 4px;
}

.filter-label {
  font-size: 12px;
  color: #666;
  white-space: nowrap;
}

.source-button {
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 4px;
  overflow: hidden;
}

.source-button.active {
  box-shadow: 0 0 0 2px #0ea5e9;
}

.panorama-text {
  font-size: 12px;
  font-weight: 500;
  color: var(--primary-color);
  background: rgba(var(--primary-color-rgb), 0.1);
  padding: 2px 8px;
  border-radius: 10px;
  border: 1px solid var(--primary-color);
}

.portfolio-btn {
  background: transparent !important;
  border: none !important;
  padding: 0 !important;
  box-shadow: none !important;
}

.jd-update-status {
  font-size: 12px;
  padding: 2px 8px;
  border-radius: 4px;
  margin-left: 8px;
}

.jd-update-status.updated {
  color: #4caf50;
  background: rgba(76, 175, 80, 0.1);
}

.jd-update-status.updating {
  color: #4caf50;
  background: rgba(76, 175, 80, 0.1);
}

.jd-update-status.not-updated {
  color: var(--text-secondary);
  background: rgba(158, 158, 158, 0.1);
}

.all-button,
.qdii-button {
  padding: 0 8px;
  min-width: 40px;
  height: 24px;
  font-size: 11px;
}

.source-button:not(.all-button):not(.qdii-button) {
  padding: 0;
  min-width: 24px;
  height: 24px;
}

.source-icon {
  width: 20px;
  height: 20px;
  object-fit: contain;
  border-radius: 3px;
}

.sort-buttons .van-button {
  font-size: 11px;
  padding: 4px 8px;
  min-width: unset;
}

.sort-buttons .van-button--primary {
  background: linear-gradient(180deg, #0ea5e9, #22d3ee) !important;
  border-color: transparent !important;
  color: #05263b !important;
  font-weight: 600;
}

.live-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--text-muted);
  transition: all 0.3s;
}

.live-dot.trading {
  background: var(--color-down);
  animation: pulse 1.5s ease-in-out infinite;
  box-shadow: 0 0 8px var(--color-down);
}

.live-dot.break {
  background: var(--color-primary);
  animation: pulse 3s ease-in-out infinite;
  box-shadow: 0 0 6px var(--color-primary);
}

.live-dot.closed {
  background: var(--text-muted);
  animation: none;
}

@keyframes pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.5; transform: scale(0.85); }
}

/* 交易状态标签 */
.trading-status {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 2px;
}

.status-text {
  font-size: 12px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 4px;
}

.trading-status.trading .status-text {
  background: rgba(81, 207, 102, 0.15);
  color: var(--color-down);
}

.trading-status.break .status-text {
  background: rgba(255, 193, 7, 0.15);
  color: var(--color-primary);
}

.trading-status.closed .status-text {
  background: var(--bg-tertiary);
  color: var(--text-secondary);
}

.status-time {
  font-size: 10px;
  color: var(--text-muted);
  font-family: var(--font-number);
}

/* [WHAT] 持仓趋势头部右上角：时间 + 已收盘 横排单行，节省上下空间（与下方竖排的 .trading-status 区分） */
.trading-status.m-status-inline {
  flex-direction: row;
  align-items: center;
  gap: 6px;
}

.holding-stats {
  display: flex;
  align-items: center;
  gap: 12px;
}

.overview-buttons {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 12px;
}

@media (max-width: 767px) {
  /* 移动端：隐藏网页端按钮 */
  .title-left .web-only {
    display: none;
  }

  .jd-update-status {
    margin-left: 4px;
    font-size: 11px;
    padding: 2px 6px;
  }
  
  /* 移动端：显示第二行按钮 */
  .overview-buttons {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 10px;
  }
  
  .overview-buttons .sort-buttons {
    display: flex;
    gap: 8px;
  }
  
  /* 移动端：小图标按钮样式 - 与持仓页面保持一致 */
  .sort-icon-button {
    width: 28px;
    height: 28px;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: all 0.2s;
    opacity: 0.6;
    border-radius: 4px;
  }
  
  .sort-icon-button.active {
    opacity: 1;
    background: rgba(59, 130, 246, 0.1);
  }
  
  .sort-icon-button:active {
    opacity: 0.8;
  }
  
  .sort-icon {
    width: 100%;
    height: 100%;
    object-fit: contain;
    display: block;
    padding: 4px;
  }
  
  .overview-buttons .source-buttons {
    display: flex;
    gap: 8px;
  }
  
  /* 移动端：调整利润率和今日盈亏的样式 - 移到第二行 */
   
  /* 移动端 holding-stats 只显示交易状态 */
  .holding-stats .profit-section {
    display: none;
  }
  
  .holding-stats {
    margin-left: auto;
  }
  
  .profit-row {
    margin-top: 8px;
    margin-bottom: 8px;
  }
  
  .profit-row .profit-section {
    display: flex;
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
  }
  
  .profit-row .profit-item {
    display: flex;
    flex-direction: row;
    align-items: center;
    gap: 2px;
    flex: 1;
  }
  
  .profit-row .profit-divider {
    width: 1px;
    height: 16px;
    background: var(--border-color);
    flex-shrink: 0;
  }
  
  .profit-row .profit-label {
    font-size: 10px;
    color: var(--text-secondary);
  }
  
  .profit-row .profit-value,
  .profit-row .profit-percent {
    font-size: 11px;
    font-weight: 600;
    font-family: var(--font-number);
  }
}

@media (min-width: 768px) {
  /* 网页端：隐藏第二行按钮 */
  .overview-buttons {
    display: none;
  }
  
  /* 网页端：显示第一行按钮 */
  .title-left .web-only {
    display: flex;
  }
  
  .title-left .web-only.sort-buttons {
    display: flex;
    gap: 8px;
    margin-left: 12px;
  }
  
  .title-left .web-only.source-buttons {
    display: flex;
    gap: 8px;
    margin-left: 12px;
  }
}

.profit-section {
  display: flex;
  gap: 16px;
  align-items: baseline;
}

.profit-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  min-width: 70px;
}

.profit-divider {
  width: 1px;
  background: var(--border-color);
  align-self: stretch;
}

.profit-item.up .profit-value,
.profit-item.up .profit-percent {
  color: var(--color-up);
}

.profit-item.down .profit-value,
.profit-item.down .profit-percent {
  color: var(--color-down);
}

.profit-item.closed .profit-value,
.profit-item.closed .profit-percent {
  color: #999;
}

.profit-label {
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
}

.profit-value,
.profit-percent {
  font-size: 14px;
  font-weight: 600;
  font-family: var(--font-number);
  white-space: nowrap;
}

.view-more {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  font-weight: 500;
  color: var(--color-secondary);
  padding: 6px 10px;
  background: var(--color-secondary-bg);
  border-radius: var(--radius-md);
  transition: all 0.2s;
}

.view-more:active {
  background: var(--bg-active);
}

.index-grid {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 6px;
}

.index-item {
  padding: 4px 4px;
  background: var(--bg-primary);
  border-radius: var(--radius-md);
  border: 1px solid var(--border-light);
  transition: all 0.2s;
  position: relative;
  overflow: hidden;
  cursor: pointer;
}

.index-item:active {
  transform: scale(0.98);
}

.index-item.up {
  border-color: rgba(255, 107, 107, 0.25);
  background: linear-gradient(135deg, var(--bg-primary) 0%, rgba(255, 107, 107, 0.05) 100%);
}

.index-item.down {
  border-color: rgba(81, 207, 102, 0.25);
  background: linear-gradient(135deg, var(--bg-primary) 0%, rgba(81, 207, 102, 0.05) 100%);
}

.index-name {
  font-size: 10px;
  color: var(--text-secondary);
  margin-bottom: 6px;
  display: block;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
  height: 16px;
  line-height: 16px;
}

/* 基金名称内容容器 */
.fund-name-content {
  display: flex;
  align-items: center;
  width: 100%;
  height: 100%;
  gap: 6px;
}

/* 基金名称左侧（平台图标） */
.fund-name-left {
  flex-shrink: 0;
}

/* 基金名称中间（QDII标识） */
.fund-name-middle {
  flex-shrink: 0;
}

/* 基金名称右侧（基金名称） */
.fund-name-right {
  flex: 1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  text-align: left;
}

/* 平台图标样式 */
.source-icon-small {
  width: 14px;
  height: 14px;
  border-radius: 2px;
  object-fit: contain;
}

/* QDII标签样式 */
.qdii-tag {
  display: inline-block;
  padding: 1px 4px;
  font-size: 9px;
  font-weight: 500;
  color: #ffffff;
  background-color: #9333ea;
  border-radius: 8px;
  vertical-align: middle;
}

/* 确保垂直居中对齐 */
.fund-name-left,
.fund-name-middle,
.fund-name-right {
  display: flex;
  align-items: center;
  height: 100%;
}

.index-content {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0;
  margin-bottom: 3px;
}

.index-left {
  flex: 0 0 40%;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: stretch;
}

.index-right {
  flex: 0 0 60%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.fund-code {
  font-size: 12px;
  font-weight: 700;
  font-family: var(--font-number);
  letter-spacing: -0.2px;
  color: var(--color-primary);
  margin-bottom: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  text-align: center;
}

.fund-sectors {
  font-size: 9px;
  color: var(--text-muted);
  line-height: 1.2;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  text-overflow: ellipsis;
  text-align: center;
  width: 100%;
}

.index-change {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  font-size: 18px;
  font-weight: 700;
  font-family: var(--font-number);
  padding: 6px 10px;
  border-radius: 8px;
  width: 100%;
  text-align: center;
  margin-right: 11px;
}

.index-item.up .index-change {
  color: var(--color-up);
  background: rgba(255, 107, 107, 0.12);
}

.index-item.down .index-change {
  color: var(--color-down);
  background: rgba(81, 207, 102, 0.12);
}

/* 趋势预测 */
.index-trend {
  padding: 8px 10px;
}

.index-trend .trend-prediction {
  display: flex;
  align-items: stretch;
  gap: 0;
  width: 100%;
}

.index-trend .trend-column {
  flex: 0 0 25%;
  width: 25%;
  max-width: 25%;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 0 4px;
}

.index-trend .trend-column-1 {
  flex: 0 0 25%;
  width: 25%;
  max-width: 25%;
  border-right: 1px solid var(--border-color);
  padding-right: 8px;
}

.index-trend .trend-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  width: 100%;
  text-align: center;
}

.index-trend .trend-item-vertical {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  width: 100%;
}

.index-trend .trend-label {
  font-size: 10px;
  color: var(--text-secondary);
  text-align: center;
  line-height: 1.2;
}

.index-trend .trend-value {
  font-size: 12px;
  font-weight: 600;
  text-align: center;
  line-height: 1.2;
}

.index-trend .trend-text {
  font-size: 11px;
  font-weight: 500;
  text-align: center;
  line-height: 1.2;
}

.index-trend .trend-text.up {
  color: var(--color-up);
}

.index-trend .trend-text.down {
  color: var(--color-down);
}

.index-trend .trend-value.up {
  color: var(--color-up);
}

.index-trend .trend-value.down {
  color: var(--color-down);
}

/* 底部进度条效果 */
.index-bar {
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  height: 2px;
}

.index-item.up .index-bar {
  background: linear-gradient(90deg, transparent 0%, var(--color-up) 50%, transparent 100%);
}

.index-item.down .index-bar {
  background: linear-gradient(90deg, transparent 0%, var(--color-down) 50%, transparent 100%);
}

/* 全球指数 */
.global-indices {
  padding: 12px;
  background: var(--bg-secondary);
  margin: 8px 12px;
  border-radius: 12px;
}

.global-indices .section-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary);
  cursor: pointer;
}

.global-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 8px;
  margin-top: 12px;
}

.global-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 12px;
  background: var(--bg-primary);
  border-radius: 8px;
}

.global-name {
  font-size: 12px;
  color: var(--text-primary);
  display: flex;
  align-items: center;
  gap: 4px;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.region-tag {
  font-size: 10px;
  padding: 1px 4px;
  border-radius: 3px;
  font-weight: 500;
  flex-shrink: 0;
}

.region-tag.cn { background: #fee2e2; color: #dc2626; }
.region-tag.hk { background: #fef3c7; color: #d97706; }
.region-tag.us { background: #dbeafe; color: #2563eb; }
.region-tag.eu { background: #e0e7ff; color: #4f46e5; }
.region-tag.asia { background: #d1fae5; color: #059669; }

.global-price {
  font-size: 13px;
  font-weight: 600;
  margin: 0 8px;
}

.global-change {
  font-size: 12px;
  font-weight: 500;
  min-width: 55px;
  text-align: right;
}

.global-item.up .global-price,
.global-item.up .global-change {
  color: var(--color-up);
}

.global-item.down .global-price,
.global-item.down .global-change {
  color: var(--color-down);
}

.expand-hint {
  text-align: center;
  font-size: 12px;
  color: var(--text-secondary);
  padding: 10px 0 4px;
  cursor: pointer;
}

/* 快捷入口 - 交易终端风格 */
.quick-actions {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 6px;
  padding: 16px 12px;
  margin: 0 12px 12px;
  background: var(--bg-secondary);
  border-radius: var(--radius-lg);
  border: 1px solid var(--border-color);
}

.action-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 12px 4px;
  cursor: pointer;
  border-radius: var(--radius-md);
  transition: all 0.2s;
}

.action-item:active {
  background: var(--bg-active);
  transform: scale(0.95);
}

.action-icon {
  width: 44px;
  height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: linear-gradient(135deg, var(--bg-tertiary) 0%, var(--bg-elevated) 100%);
  border-radius: var(--radius-md);
  color: var(--color-primary);
  border: 1px solid var(--border-color);
  transition: all 0.2s;
}

.action-item:active .action-icon {
  border-color: var(--color-primary);
  box-shadow: 0 0 12px rgba(255, 193, 7, 0.2);
}

.action-item span {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary);
}

/* 自选基金标题 */
.section-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 16px 8px;
}

.section-title {
  font-size: 16px;
  font-weight: 600;
  color: var(--text-primary);
}

.fund-count {
  font-size: 12px;
  color: var(--text-secondary);
}

/* 财经资讯 - 交易终端风格 */
.news-section {
  margin: 0 12px 12px;
  background: var(--bg-secondary);
  border-radius: var(--radius-lg);
  border: 1px solid var(--border-color);
  overflow: hidden;
}

.news-section .section-header {
  padding: 14px 16px;
  border-bottom: 1px solid var(--border-color);
  background: linear-gradient(90deg, var(--bg-secondary) 0%, var(--bg-tertiary) 100%);
}

.news-section .section-title {
  display: flex;
  align-items: center;
  gap: 8px;
}

.news-section .section-title::before {
  content: '';
  display: inline-block;
  width: 3px;
  height: 16px;
  background: var(--color-primary);
  border-radius: 2px;
}

.news-list {
  padding: 0;
}

.news-item {
  padding: 14px 16px;
  border-bottom: 1px solid var(--border-light);
  cursor: pointer;
  transition: all 0.2s;
  position: relative;
}

.news-item::before {
  content: '';
  position: absolute;
  left: 0;
  top: 50%;
  transform: translateY(-50%);
  width: 2px;
  height: 0;
  background: var(--color-secondary);
  transition: height 0.2s;
}

.news-item:active::before {
  height: 60%;
}

.news-item:last-child {
  border-bottom: none;
}

.news-item:active {
  background: var(--bg-hover);
}

.news-content {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.news-title {
  font-size: 14px;
  color: var(--text-primary);
  line-height: 1.4;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.news-meta {
  display: flex;
  gap: 12px;
  font-size: 12px;
  color: var(--text-secondary);
}

.news-source {
  color: var(--color-primary);
}

.news-loading {
  padding: 24px;
  display: flex;
  justify-content: center;
}

/* 全球主要指数样式 */
.index-grid.market-index-grid {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 6px;
}

.market-index-item {
  padding: 8px 6px;
  background: var(--bg-primary);
  border-radius: var(--radius-md);
  border: 1px solid var(--border-light);
  transition: all 0.2s;
  position: relative;
  overflow: hidden;
  cursor: pointer;
}

.market-index-item:active {
  transform: scale(0.98);
}

.market-index-item.up {
  border-color: rgba(255, 107, 107, 0.25);
  background: linear-gradient(135deg, var(--bg-primary) 0%, rgba(255, 107, 107, 0.05) 100%);
}

.market-index-item.down {
  border-color: rgba(81, 207, 102, 0.25);
  background: linear-gradient(135deg, var(--bg-primary) 0%, rgba(81, 207, 102, 0.05) 100%);
}

.market-index-content {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 6px;
}

.market-index-left {
  flex: 0 0 40%;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
}

.market-index-right {
  flex: 0 0 60%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.market-index-name {
  font-size: 10px;
  color: var(--text-secondary);
  text-align: center;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
  height: 14px;
  line-height: 14px;
  margin-bottom: 2px;
}

.market-index-value {
  text-align: center;
}

.market-index-value-num {
  font-size: 13px;
  font-weight: 600;
  font-family: var(--font-number);
  color: var(--text-primary);
}

.market-index-change {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 14px;
  font-weight: 700;
  font-family: var(--font-number);
  text-align: center;
  padding: 4px 8px;
  border-radius: 6px;
  width: 100%;
  justify-content: center;
}

.market-index-item.up .market-index-change {
  color: var(--color-up);
}

.market-index-item.down .market-index-change {
  color: var(--color-down);
}

.market-index-bar {
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  height: 2px;
  margin-top: 4px;
}

.market-index-item.up .market-index-bar {
  background: linear-gradient(90deg, transparent 0%, var(--color-up) 50%, transparent 100%);
}

.market-index-item.down .market-index-bar {
  background: linear-gradient(90deg, transparent 0%, var(--color-down) 50%, transparent 100%);
}

/* 底部占位 */
.bottom-spacer {
  height: calc(60px + env(safe-area-inset-bottom, 0px));
}

.refresh-time {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 12px;
  font-size: 12px;
  color: var(--text-secondary);
  padding: 8px 0;
  background: var(--bg-primary);
}

.alert-badge {
  padding: 2px 8px;
  background: var(--color-primary);
  color: #fff;
  border-radius: 10px;
  font-size: 10px;
}

/* 提醒设置弹窗 */
.alert-dialog {
  padding: 16px;
  background: var(--bg-secondary);
}

.dialog-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 16px;
  font-weight: 500;
  margin-bottom: 12px;
  color: var(--text-primary);
}

.dialog-fund {
  font-size: 14px;
  color: var(--text-secondary);
  padding: 12px 0;
  border-bottom: 1px solid var(--border-color);
  margin-bottom: 12px;
}

.dialog-footer {
  padding-top: 16px;
}

/* 资讯详情弹窗 */
.news-detail {
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--bg-secondary);
}

.news-detail-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 16px;
  font-size: 16px;
  font-weight: 600;
  color: var(--text-primary);
  border-bottom: 1px solid var(--border-color);
  flex-shrink: 0;
}

.news-detail-content {
  flex: 1;
  padding: 16px;
  overflow-y: auto;
}

.news-detail-title {
  font-size: 18px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.5;
  margin: 0 0 12px;
}

.news-detail-meta {
  display: flex;
  gap: 16px;
  font-size: 13px;
  color: var(--text-secondary);
  margin-bottom: 16px;
  padding-bottom: 16px;
  border-bottom: 1px solid var(--border-color);
}

.news-detail-summary {
  font-size: 15px;
  line-height: 1.8;
  color: var(--text-primary);
}

.news-detail-footer {
  padding: 16px;
  border-top: 1px solid var(--border-color);
  flex-shrink: 0;
}

/* 移动端和网页端控制 */
@media (max-width: 767px) {
  /* 移动端：隐藏搜索框 */
  .search-bar {
    display: none;
  }

  /* 移动端：market-overview紧凑间距 */
  .market-overview {
    padding: 12px 2px;
    margin: 12px 4px;
  }
  /* 含手机版持仓容器的 market-overview：顶部内边距缩小一半（原 12px → 6px） */
  .market-overview:has(.home-holdings-mobile) {
    padding-top: 6px;
  }

  /* 移动端：R移动分位策略卡片（复用全景 StrategyAnalysisPanel，宽度与北美产业对齐） */
  .mobile-only.strategy-home-wrap {
    display: block;
    margin: 12px 4px;
  }

  /* 移动端：北美产业紧凑间距，与全球主要指数保持一致 */
  .mobile-only.us-sector-overview {
    padding: 12px 2px;
    margin: 12px 4px;
  }
  .mobile-only .us-sector-grid {
    grid-template-columns: repeat(4, 1fr);
    gap: 4px;
    margin-top: 8px;
  }
  .mobile-only .us-sector-item {
    padding: 6px 2px;
  }

  .overview-title {
    margin-bottom: 2px;
  }

  /* 移动端：持仓趋势每行3个 */
  .index-grid:not(.market-index-grid) {
    grid-template-columns: repeat(3, 1fr);
    gap: 2px;
    margin-top: 10px;
  }

  .index-item {
    padding: 2px;
  }

  .index-grid.market-index-grid {
    gap: 2px;
  }

  .market-index-item {
    padding: 2px;
  }
  
  /* 移动端：item内部布局 */
  .mobile-item-layout {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 0px;
  }
  
  .mobile-item-row {
    display: flex;
    align-items: center;
    width: 100%;
  }
  
  /* 第一行：图标 + 基金名称 */
  .mobile-item-row-1 {
    min-height: 14px;
    padding: 0px 0;
  }
  
  .mobile-item-row-1 .fund-name-content {
    gap: 3px;
  }
  
  .mobile-item-row-1 .source-icon-small {
    width: 10px;
    height: 10px;
  }
  
  .mobile-item-row-1 .qdii-tag {
    font-size: 7px;
    padding: 1px 2px;
  }
  
  .mobile-item-row-1 .fund-name-right {
    font-size: 10px;
    line-height: 1.2;
  }
  
  /* 第二行：基金代码 和 行业板块 */
  .mobile-item-row-2 {
    justify-content: space-between;
    gap: 3px;
    min-height: 12px;
    padding: 0px 0;
  }
  
  .mobile-item-row-2 .fund-code {
    font-size: 9px;
    font-weight: 600;
    flex-shrink: 0;
  }
  
  .mobile-item-row-2 .fund-sectors {
    font-size: 8px;
    color: var(--text-secondary);
    flex: 1;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  
  /* 第三行：涨跌幅模块 */
  .mobile-item-row-3 {
    justify-content: center;
    min-height: 14px;
    padding: 0px 0;
  }
  
  .mobile-item-row-3 .index-change {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 3px;
    font-size: 11px;
    font-weight: 600;
    margin-right: 0;
  }
  
  /* 第四行：趋势预测 */
  .mobile-item-row-4 {
    justify-content: space-between;
    min-height: 12px;
    padding: 0px 4px;
  }
  
  .mobile-item-row-4 .trend-prediction {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    gap: 4px;
  }
  
  .mobile-item-row-4 .trend-item {
    display: flex;
    align-items: center;
    gap: 2px;
    flex: 1;
  }
  
  .mobile-item-row-4 .trend-item-vertical {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    flex: 1;
  }
  
  .mobile-item-row-4 .trend-label {
    font-size: 8px;
    color: var(--text-secondary);
    flex-shrink: 0;
  }
  
  .mobile-item-row-4 .trend-value {
    font-size: 8px;
    font-weight: 600;
  }
  
  .mobile-item-row-4 .trend-value.up {
    color: var(--up-color);
  }
  
  .mobile-item-row-4 .trend-value.down {
    color: var(--down-color);
  }
  
  .mobile-item-row-4 .trend-text {
    font-size: 8px;
    font-weight: 500;
  }
  
  .mobile-item-row-4 .trend-text.up {
    color: var(--up-color);
  }
  
  .mobile-item-row-4 .trend-text.down {
    color: var(--down-color);
  }
  
  /* 移动端：全球主要指数布局 */
  .index-grid.market-index-grid {
    grid-template-columns: repeat(3, 1fr);
    gap: 0px;
  }
  
  .mobile-market-layout {
    display: flex;
    flex-direction: column;
    gap: 0px;
    padding: 0px;
  }
  
  .mobile-market-row {
    display: flex;
    align-items: center;
    width: 100%;
  }
  
  /* 第一行：指数名称 */
  .mobile-market-row-1 {
    min-height: 16px;
    padding: 0px 0;
  }
  
  .mobile-market-row-1 .market-index-name {
    font-size: 10px;
    text-align: center;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    width: 100%;
  }
  
  /* 第二行：涨跌幅度 */
  .mobile-market-row-2 {
    justify-content: center;
    min-height: 18px;
    padding: 0px 0;
  }
  
  .mobile-market-row-2 .market-index-change {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 3px;
    font-size: 11px;
    font-weight: 600;
  }
  
  /* 移动端：隐藏快捷入口和自选基金 */
  .quick-actions {
    display: none;
  }
  
  .section-header {
    display: none;
  }
  
  .refresh-time {
    display: none;
  }
  
  /* 移动端：标题和按钮在一行 */
  .top-header {
    flex-direction: row;
    align-items: center;
    gap: 8px;
    padding: 8px 12px;
    padding-top: calc(8px + env(safe-area-inset-top, 0px));
    flex-wrap: wrap;
  }
  /* 移动端：第一行占满 → 第二行（持仓盈亏条）自然换到下一行 */
  .top-header-main-row {
    flex: 1 1 100%;
  }
  .top-header-second-row {
    flex: 0 0 100%;
    margin-top: 6px;
  }
  
  .header-left {
    flex-shrink: 0;
  }
  
  .app-title {
    font-size: 16px;
  }
  
  .header-right {
    flex: 1;
    display: flex;
    justify-content: flex-end;
    align-items: center;
    gap: 8px;
  }
  
  .mobile-only {
    display: flex;
    align-items: center;
    gap: 0px;
  }
  
  .auto-refresh-label {
    font-size: 11px;
  }
  
  /* 移动端：指数显示容器 - 横向排列 */
  .mobile-indices-container {
    display: flex;
    flex-direction: row;
    gap: 6px;
    margin-left: 8px;
    flex-wrap: nowrap;
    overflow-x: auto;
  }
  
  /* 移动端：参考均线项 - 保持蓝色 */
  .mobile-ma-item {
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 4px 8px;
    background: rgba(59, 130, 246, 0.1);
    border: 1px solid rgba(59, 130, 246, 0.3);
    border-radius: 6px;
    min-width: 56px;
    cursor: pointer;
    transition: all 0.2s;
  }
  
  .mobile-ma-item:hover {
    background: rgba(59, 130, 246, 0.15);
    border-color: rgba(59, 130, 246, 0.5);
  }
  
  .mobile-ma-name {
    font-size: 10px;
    color: #60a5fa;
    white-space: nowrap;
  }
  
  .mobile-ma-value {
    font-size: 11px;
    font-weight: 600;
    margin-top: 2px;
    color: #60a5fa;
    font-family: var(--font-number);
  }
  
  /* 移动端：单个指数项 - 根据涨跌变化配色 */
  .mobile-index-item {
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 4px 8px;
    background: rgba(255, 255, 255, 0.03);
    border: 1px solid var(--border-light);
    border-radius: 6px;
    min-width: 56px;
    cursor: pointer;
    transition: all 0.2s;
  }
  
  .mobile-index-item:hover {
    background: rgba(255, 255, 255, 0.08);
  }
  
  /* 上涨样式 */
  .mobile-index-item.up {
    border-color: rgba(255, 107, 107, 0.3);
    background: linear-gradient(135deg, rgba(255, 255, 255, 0.03) 0%, rgba(255, 107, 107, 0.08) 100%);
  }
  
  /* 下跌样式 */
  .mobile-index-item.down {
    border-color: rgba(81, 207, 102, 0.3);
    background: linear-gradient(135deg, rgba(255, 255, 255, 0.03) 0%, rgba(81, 207, 102, 0.08) 100%);
  }
  
  /* 移动端：指数名称 */
  .mobile-index-name {
    font-size: 10px;
    color: var(--text-secondary);
    white-space: nowrap;
  }
  
  /* 移动端：指数涨跌幅 */
  .mobile-index-change {
    font-size: 11px;
    font-weight: 600;
    margin-top: 2px;
    font-family: var(--font-number);
  }
  
  .mobile-index-item.up .mobile-index-change {
    color: var(--color-up);
  }
  
  .mobile-index-item.down .mobile-index-change {
    color: var(--color-down);
  }
}

@media (min-width: 768px) {
  .mobile-only {
    display: none !important;
  }
  
  /* 网页端：隐藏利润行 */
  .profit-row {
    display: none;
  }
  
  /* 网页端：显示网页端元素 */
  .web-only {
    display: block;
  }
  
  /* 网页端：确保按钮水平排列 */
  .web-only.web-only {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  
  /* 网页端：全球指数保持grid布局 */
  .index-grid.market-index-grid.web-only {
    display: grid;
  }
}

@media (max-width: 767px) {
  .web-only {
    display: none !important;
  }
}

/* ========== 前10大重仓股 ========== */
.index-holdings {
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  margin-top: 2px;
  width: 100%;
}

.top-holdings-label {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  font-size: 11px;
  font-weight: 600;
  font-family: var(--font-number);
  padding: 3px 8px;
  border-radius: 6px;
  width: 100%;
  color: #05263b;
  background: linear-gradient(180deg, #0ea5e9, #22d3ee);
}

.top-holdings-arrow {
  color: #05263b;
}

/* ========== 当日分时估值 ========== */
.intraday-section {
  margin-top: 2px;
  overflow: hidden;
  width: 100%;
}

.intraday-arrow {
  color: #05263b;
  transition: transform 0.2s;
}

.intraday-label {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  font-size: 11px;
  font-weight: 600;
  font-family: var(--font-number);
  color: #05263b;
  background: linear-gradient(180deg, #0ea5e9, #22d3ee);
  border-radius: 6px;
  padding: 3px 8px;
  width: 100%;
  text-align: center;
}

.intraday-label-mobile {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  font-size: 11px;
  font-weight: 600;
  font-family: var(--font-number);
  color: #05263b;
  background: linear-gradient(180deg, #0ea5e9, #22d3ee);
  border-radius: 6px;
  padding: 3px 8px;
  text-align: center;
  width: 100%;
}

.intraday-time {
  font-size: 10px;
  color: #999;
}

.intraday-content {
  padding: 0 12px 8px;
}

.intraday-loading {
  display: flex;
  justify-content: center;
  padding: 20px 0;
}

.intraday-chart-wrapper {
  background: var(--bg-primary, rgba(0,0,0,0.02));
  border-radius: 8px;
  padding: 8px;
}

.intraday-summary {
  display: flex;
  justify-content: center;
  margin-bottom: 4px;
}

.intraday-latest {
  font-size: 13px;
  font-weight: 600;
}

.intraday-canvas {
  width: 100%;
  height: 140px;
}

.intraday-empty {
  text-align: center;
  padding: 20px 0;
  font-size: 12px;
  color: #999;
}

.mobile-item-row-5 {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 0;
  margin-top: 2px;
  cursor: pointer;
}

.top-holdings-popup {
  padding: 20px;
}

.top-holdings-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}

.top-holdings-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.top-holdings-icon {
  font-size: 18px;
}

.top-holdings-title {
  font-size: 16px;
  font-weight: 600;
  color: var(--text-primary);
}

.top-holdings-fund-info {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 16px;
}

.top-holdings-fund-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.top-holdings-fund-code {
  font-size: 12px;
  color: var(--text-secondary);
}

.top-holdings-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 6px;
  max-height: 55vh;
  overflow-y: auto;
  overflow-x: hidden;
}

.top-holdings-card {
  background: var(--bg-primary);
  border-radius: 8px;
  padding: 8px 10px;
  border: 1px solid var(--border-light);
  overflow: hidden;
}

.thc-name {
  font-size: 12px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-primary);
  display: block;
  margin-bottom: 4px;
}

.thc-bottom {
  display: flex;
  align-items: center;
  gap: 6px;
}

.thc-change {
  font-size: 12px;
  font-weight: 600;
  padding: 1px 5px;
  border-radius: 3px;
  color: var(--text-secondary);
}

.thc-change.up {
  color: var(--color-up);
  background: rgba(255, 107, 107, 0.12);
}

.thc-change.down {
  color: var(--color-down);
  background: rgba(81, 207, 102, 0.12);
}

.thc-weight {
  font-size: 11px;
  color: var(--text-secondary);
}

.top-holdings-close-btn {
  width: 100%;
  height: 40px;
  margin-top: 16px;
  border: none;
  border-radius: 10px;
  background: linear-gradient(180deg, #0ea5e9, #22d3ee);
  color: #05263b;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  transition: opacity 0.2s;
}

.top-holdings-close-btn:hover {
  opacity: 0.9;
}

.top-holdings-close-btn:active {
  opacity: 0.8;
}

.top-holdings-empty {
  text-align: center;
  padding: 30px 0;
  color: #999;
  font-size: 14px;
}

.top-holdings-loading {
  display: flex;
  justify-content: center;
  padding: 30px 0;
}

/* ========== 北美产业（移动端首页） ========== */
.us-sector-overview {
  display: block;
  padding: 16px;
  background: var(--bg-secondary);
  margin: 12px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--border-color);
  position: relative;
  overflow: hidden;
}

.us-sector-update {
  font-size: 11px;
  font-weight: 400;
  color: var(--text-secondary);
  margin-left: 4px;
}

.us-sector-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 6px;
  margin-top: 8px;
}

.us-sector-item {
  background: var(--bg-primary);
  border: 1px solid var(--border-light);
  border-radius: var(--radius-md);
  padding: 8px 4px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  text-align: center;
  min-width: 0;
  cursor: pointer;
  transition: all 0.15s;
}

.us-sector-item:active {
  transform: scale(0.97);
}

.us-sector-item-name {
  font-size: 10px;
  color: var(--text-primary);
  line-height: 1.1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  flex-wrap: wrap;
}

.us-sector-item-icon {
  font-size: 11px;
  flex-shrink: 0;
  line-height: 1;
}

.us-sector-item-change {
  font-size: 12px;
  font-weight: 700;
  font-family: var(--font-number);
  line-height: 1;
}

.us-sector-item-change.up {
  color: var(--color-up);
}

.us-sector-item-change.down {
  color: var(--color-down);
}

/* ========== 北美产业板块详情弹窗（样式参考前10大重仓股） ========== */
.us-sector-detail {
  padding: 20px;
}

.us-sd-header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
}

.us-sd-icon {
  font-size: 20px;
}

.us-sd-name {
  font-size: 18px;
  font-weight: 600;
  color: var(--text-primary);
}

.us-sd-change {
  font-size: 18px;
  font-weight: 700;
  font-family: var(--font-number);
  margin-left: auto;
}

.us-sd-change.up {
  color: var(--color-up);
}

.us-sd-change.down {
  color: var(--color-down);
}

.us-sd-sub {
  font-size: 12px;
  color: var(--text-secondary);
  margin-bottom: 16px;
}

.us-sd-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 6px;
  max-height: 55vh;
  overflow-y: auto;
  overflow-x: hidden;
}

.us-sd-card {
  background: var(--bg-primary);
  border-radius: 8px;
  padding: 8px 10px;
  border: 1px solid var(--border-light);
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 6px;
}

.us-sdc-name {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  line-height: 1.3;
}

.us-sdc-bottom {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.us-sdc-code {
  font-size: 11px;
  color: var(--text-secondary);
  font-family: var(--font-number);
}

.us-sdc-change {
  font-size: 12px;
  font-weight: 600;
  padding: 1px 5px;
  border-radius: 3px;
}

.us-sdc-change.up {
  color: var(--color-up);
  background: rgba(255, 107, 107, 0.12);
}

.us-sdc-change.down {
  color: var(--color-down);
  background: rgba(81, 207, 102, 0.12);
}

.us-sd-empty {
  grid-column: 1 / -1;
  text-align: center;
  padding: 30px 0;
  color: #999;
  font-size: 14px;
}

.us-sd-close {
  width: 100%;
  height: 40px;
  margin-top: 16px;
  border: none;
  border-radius: 10px;
  background: linear-gradient(180deg, #0ea5e9, #22d3ee);
  color: #05263b;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  transition: opacity 0.2s;
}

.us-sd-close:hover {
  opacity: 0.9;
}

.us-sd-close:active {
  opacity: 0.8;
}

/* ========== 当日分时估值弹窗 ========== */
.intraday-popup {
  padding: 20px;
}

.intraday-popup-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}

.intraday-popup-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.intraday-popup-icon {
  color: var(--color-primary);
}

.intraday-popup-title {
  font-size: 16px;
  font-weight: 600;
  color: var(--text-primary);
}

.intraday-popup-fund-info {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 16px;
}

.intraday-popup-fund-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.intraday-popup-fund-code {
  font-size: 12px;
  color: var(--text-secondary);
}

.intraday-popup-chart {
  min-height: 200px;
}

.intraday-popup-chart-wrapper {
  background: var(--bg-primary, rgba(0,0,0,0.02));
  border-radius: 10px;
  padding: 12px;
}

.intraday-popup-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.intraday-popup-latest {
  font-size: 15px;
  font-weight: 600;
}

.intraday-popup-time {
  font-size: 12px;
  color: #999;
}

.intraday-popup-canvas {
  width: 100%;
  height: 220px;
}

.intraday-popup-empty {
  text-align: center;
  padding: 40px 0;
  color: #999;
  font-size: 14px;
}

.intraday-popup-loading {
  display: flex;
  justify-content: center;
  padding: 40px 0;
}

.intraday-popup-close-btn {
  width: 100%;
  height: 40px;
  margin-top: 16px;
  border: none;
  border-radius: 10px;
  background: linear-gradient(180deg, #0ea5e9, #22d3ee);
  color: #05263b;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  transition: opacity 0.2s;
}

.intraday-popup-close-btn:hover {
  opacity: 0.9;
}

.intraday-popup-close-btn:active {
  opacity: 0.8;
}

/* ========== 观察基金分割线 ========== */
.observe-divider {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 8px;
  margin: 4px 0;
  grid-column: 1 / -1;
}

.observe-divider-line {
  flex: 1;
  height: 1px;
  background: repeating-linear-gradient(
    to right,
    var(--border-color) 0px,
    var(--border-color) 4px,
    transparent 4px,
    transparent 8px
  );
}

.observe-divider-text {
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
  font-weight: 500;
}

.observe-profit-badge {
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 600;
  font-family: var(--font-number);
  white-space: nowrap;
  margin-left: 8px;
}

.observe-profit-badge.up {
  background: rgba(239, 68, 68, 0.1);
  color: #ef4444;
}

.observe-profit-badge.down {
  background: rgba(34, 197, 94, 0.1);
  color: #22c55e;
}

.observe-profit-badge.closed {
  background: rgba(153, 153, 153, 0.1);
  color: #999;
}

@media (max-width: 767px) {
  .observe-divider {
    padding: 8px 4px;
    margin: 2px 0;
  }
  
  .observe-divider-text {
    font-size: 11px;
  }
}

/* ========== 添加后涨幅 ========== */
.added-gain-section {
  margin-top: 2px;
  overflow: hidden;
  width: 100%;
}

.added-gain-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  font-size: 11px;
  font-weight: 600;
  font-family: var(--font-number);
  padding: 3px 8px;
  border-radius: 6px;
  width: 100%;
}

.added-gain-badge.up {
  color: var(--color-up);
  background: rgba(255, 107, 107, 0.12);
}

.added-gain-badge.down {
  color: var(--color-down);
  background: rgba(81, 207, 102, 0.12);
}

/* 移动端：去掉累计涨幅背景色，减小字体 */
@media (max-width: 767px) {
  .added-gain-badge.up,
  .added-gain-badge.down {
    background: transparent;
  }

  .mobile-added-gain {
    font-size: 10px;
    gap: 0;
  }
}

/* ========== 长按操作横条 ========== */
.fund-action-bar {
  position: fixed;
  z-index: 9999;
  display: flex;
  background: var(--bg-secondary);
  border-radius: 12px;
  box-shadow: 0 4px 20px rgba(0, 0, 0, 0.3);
  border: 1px solid var(--border-color);
  animation: actionBarFadeIn 0.3s ease;
}

@keyframes actionBarFadeIn {
  from {
    opacity: 0;
    transform: translateY(10px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.action-bar-btn {
  min-width: 70px;
  height: 36px;
  border: 1px solid #999;
  background: var(--primary-color);
  color: white;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.2s;
  white-space: nowrap;
}

.action-bar-btn:hover {
  opacity: 0.9;
}

.action-bar-btn:active {
  transform: scale(0.95);
}

.action-bar-btn.delete {
  background: #ee0a24;
}

.action-bar-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 9998;
  background: transparent;
}

/* ========== 交易弹窗 ========== */
.trade-type-group {
  display: flex;
  margin: 8px 16px 12px;
  background: var(--bg-primary);
  border-radius: 8px;
  padding: 3px;
}

.trade-type-tab {
  flex: 1;
  text-align: center;
  padding: 8px 0;
  font-size: 14px;
  font-weight: 500;
  border-radius: 6px;
  cursor: pointer;
  transition: all 0.2s;
  color: var(--text-secondary);
}

.trade-type-tab.active.buy {
  background: rgba(246, 70, 93, 0.15);
  color: #f6465d;
}

.trade-type-tab.active.sell {
  background: rgba(14, 203, 129, 0.15);
  color: #0ecb81;
}

.trade-preview {
  margin: 8px 16px 0;
  padding: 10px 12px;
  background: var(--bg-primary);
  border-radius: 8px;
  font-size: 13px;
  color: var(--text-secondary);
}

.trade-preview span {
  font-weight: 600;
  color: var(--text-primary);
}

/* 清仓比例选择行 */
.clear-ratio-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 4px 16px 0;
  padding: 8px 0;
}
.clear-ratio-label {
  font-size: 13px;
  color: var(--text-secondary);
  flex-shrink: 0;
}
.clear-ratio-btns {
  display: flex;
  gap: 6px;
  flex: 1;
}
.clear-ratio-btn {
  flex: 1;
  padding: 6px 0;
  border: 1px solid var(--border-light, #e5e5e5);
  background: var(--bg-primary);
  color: var(--text-secondary);
  border-radius: 6px;
  font-size: 13px;
  cursor: pointer;
  transition: all 0.15s;
}
.clear-ratio-btn.active {
  border-color: var(--color-up, #f6465d);
  color: var(--color-up, #f6465d);
  background: rgba(246, 70, 93, 0.08);
  font-weight: 600;
}

.net-value-tag {
  font-size: 11px;
  padding: 2px 6px;
  border-radius: 3px;
  margin-right: 8px;
  font-weight: 500;
}

.estimate-tag {
  background: rgba(246, 70, 93, 0.15);
  color: #f6465d;
  border: 1px solid rgba(246, 70, 93, 0.3);
}

.nav-tag {
  background: rgba(14, 203, 129, 0.15);
  color: #0ecb81;
  border: 1px solid rgba(14, 203, 129, 0.3);
}

.net-value-info {
  margin: 0 16px 8px;
  padding: 8px 10px;
  background: var(--bg-primary);
  border-radius: 6px;
  font-size: 12px;
  color: #f0b90b;
  font-style: italic;
}

/* ========== AI追踪添加弹窗 ========== */
.add-form {
  padding: 16px;
}

.form-item {
  margin-bottom: 16px;
}

.form-item label {
  display: block;
  font-size: 14px;
  color: var(--text-primary);
  margin-bottom: 8px;
}

.fund-name-preview {
  font-size: 12px;
  color: var(--color-primary);
  margin-top: 4px;
}

/* ========== 调整成本弹窗 ========== */
.cost-dialog {
  display: flex;
  flex-direction: column;
  background: var(--bg-secondary);
  border-radius: 12px;
}

.cost-dialog .dialog-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 16px;
  font-size: 16px;
  font-weight: 600;
  border-bottom: 1px solid var(--border-color);
}

.cost-dialog .dialog-content {
  padding: 8px 0 16px;
}

.cost-dialog .dialog-footer {
  padding: 12px 16px 16px;
}

.cost-tip {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 16px;
  font-size: 12px;
  color: var(--text-secondary);
  margin-bottom: 12px;
  margin-top: 8px;
}

.form-item {
  margin: 12px 16px;
}

.form-label {
  display: block;
  font-size: 14px;
  color: var(--text-primary);
  margin-bottom: 8px;
  font-weight: 500;
}

.source-radio-group {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
}

.source-radio {
  flex: 1;
  min-width: 80px;
  padding: 8px 0;
  font-size: 14px;
  text-align: center;
}

.qdii-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 0;
}

.qdii-label {
  font-size: 14px;
  color: var(--text-primary);
  font-weight: 500;
}
</style>
