<script setup lang="ts">
// [WHAT] 全景大屏 - 网页端专用，一个页面整合所有核心模块
// [WHY] 利用大屏空间，Portfolio持仓 + 量化观察 + AI追踪 + 交易记录 + AI分析 同屏展示

import { computed, ref, onMounted, onUnmounted, reactive, watch, nextTick } from 'vue'
import { useRouter } from 'vue-router'
import { useHoldingStore } from '@/stores/holding'
import { useAITrackingStore } from '@/stores/aiTracking'
import { useThemeStore } from '@/stores/theme'
import {
  getTrades, addStarredFund, removeStarredFund, getStarredFunds, getStarredFundMeta, starMetaFromFund,
  getPanoramaColWidths, savePanoramaColWidths,
  getPanoramaAccountOrder, savePanoramaAccountOrder,
  getPanoramaAccountCash, savePanoramaAccountCash,
  getPanoramaModuleHeights, savePanoramaModuleHeights,
  PANORAMA_ACCOUNT_KEYS
} from '@/utils/storage'
import StarKLinePanel from '@/components/StarKLinePanel.vue'
// [TEMP-DISABLED] 全景大屏「AI 交易分析」模块已隐藏，相关分析逻辑暂不执行
// import { analyzeTrades, type TradeAnalysisResult } from '@/utils/aiAnalyzer'
import { fetchMarketIndicesFast, fetchGlobalIndices, fetchFundAccurateData, fetchLatestNetValue, fetchNetValueHistoryFast, fetchTopHoldings, fetchIndexTimeShare, getIndexSecid, type MarketIndexSimple, type GlobalIndex, type HoldingStock, type IndexTimeShare } from '@/api/fundFast'
import { useFundValuation } from '@/composables/useFundValuation'
import { useFundUpdateStatus } from '@/composables/useFundUpdateStatus'
import { createTrade } from '@/composables/useFundTrade'
import { resolveFundValue, type FundValueResult } from '@/utils/fundValue'
import { getCalendarDateStr } from '@/utils/navDate'
import { ACCOUNT_RETURN_CURVE_ENABLED } from '@/utils/intradayReturn'
import { executeDueDCAsCloud, getDCAPlans, planDailyRate, getDcaTodaySync, isDcaCloudDoneToday } from '@/utils/dca'
import { tradeTypeLabel } from '@/types/fund'
import { showConfirmDialog, showToast, showLoadingToast, closeToast } from 'vant'
import BackupActions from '@/components/BackupActions.vue'
import FundName from '@/components/FundName.vue'
import AccountReturnCurve from '@/components/AccountReturnCurve.vue'
import IndexTimeShareChart from '@/components/IndexTimeShareChart.vue'
import StrategyAnalysisPanel from '@/components/StrategyAnalysisPanel.vue'
import { useTabbar } from '@/composables/useTabbar'
import { fetchUsSectorOverview, type UsSectorOverview, type UsSectorData } from '@/api/usSector'

const router = useRouter()
const holdingStore = useHoldingStore()
const aiTrackingStore = useAITrackingStore()
const themeStore = useThemeStore()

// [市值排查] 调成本份额追踪日志开关。如需启用，把 COST_ADJUST_TRACE 改为 true（或让 WorkBuddy 打开"市值排查log"）
const COST_ADJUST_TRACE = false
const COST_ADJUST_TRACE_CODE = '017811'

// [WHAT] 底部导航开关：全景页默认隐藏，这里给用户一个手动调出来的入口
const { tabbarForceShow, toggleTabbar } = useTabbar()

// ============ 基础状态 ============
const indices = ref<MarketIndexSimple[]>([])
const refreshing = ref(false)

// ============ 美区产业板块数据 ============
// [WHAT] 北美产业板块实时涨跌幅，放在第三列上半部分
const usSectorOverview = ref<UsSectorOverview | null>(null)
const usSectorLoading = ref(false)

async function loadUsSector() {
  usSectorLoading.value = true
  try {
    usSectorOverview.value = await fetchUsSectorOverview()
  } catch (e) {
    console.error('[Panorama] 美区板块加载失败:', e)
  } finally {
    usSectorLoading.value = false
  }
}

// [WHAT] 美区板块涨跌幅颜色
function usSectorColor(change: number): string {
  if (change > 0.01) return 'var(--color-up)'
  if (change < -0.01) return 'var(--color-down)'
  return 'var(--text-secondary)'
}

// [WHAT] 美区板块进度条宽度（按当日最大涨跌幅归一化）
const usSectorMaxAbs = computed(() => {
  const sectors = usSectorOverview.value?.sectors || []
  if (sectors.length === 0) return 1
  return Math.max(...sectors.map(s => Math.abs(s.changePercent)), 0.01)
})
function usSectorBarWidth(change: number): number {
  return Math.min((Math.abs(change) / usSectorMaxAbs.value) * 100, 100)
}

// ============ 美区板块代表标的详情弹窗 ============
// [WHAT] 点击北美产业板块方块，弹出该板块所有代表标的的实时行情
// [STYLE] 参考前10大重仓股弹窗的卡片网格布局
const usSectorDetailModal = ref<{ open: boolean; sector: UsSectorData | null }>({
  open: false, sector: null,
})

function openUsSectorDetail(sector: UsSectorData) {
  usSectorDetailModal.value = { open: true, sector }
}

// ============ 指数分时展开 ============
// [WHAT] 顶部指数（A 股）点击展开，右侧显示当天完整分时曲线
// [WHY] 东方财富分时接口数据不稳定，暂时停用点击入口（代码保留，改 true 即可重新启用）
const INDEX_TIMESHARE_ENABLED = false
const selectedIndex = ref<MarketIndexSimple | null>(null)
const timeShare = ref<IndexTimeShare | null>(null)
const timeShareLoading = ref(false)

function selectIndex(idx: MarketIndexSimple) {
  // 临时停用：数据接口不稳定，关闭点击展开入口（代码保留）
  if (!INDEX_TIMESHARE_ENABLED) return
  // 非 A 股指数无分时数据，不可展开
  if (!getIndexSecid(idx.code)) return
  // 再次点击收起
  if (selectedIndex.value && selectedIndex.value.code === idx.code) {
    selectedIndex.value = null
    timeShare.value = null
    return
  }
  selectedIndex.value = idx
  timeShare.value = null
  loadIndexTimeShare(idx)
}

async function loadIndexTimeShare(idx: MarketIndexSimple) {
  const preClose = idx.current > 0 ? idx.current / (1 + idx.changePercent / 100) : 0
  // 首次加载才显示 loading；刷新时保留旧曲线，避免某次请求失败导致空白闪烁
  const firstLoad = !timeShare.value || timeShare.value.points.length === 0
  if (firstLoad) timeShareLoading.value = true
  const data = await fetchIndexTimeShare(idx.code, idx.name, preClose)
  // 异步回来时若已切换到别的指数，丢弃
  if (selectedIndex.value && selectedIndex.value.code === idx.code) {
    // 刷新拿到空数据时不覆盖已有曲线（只对非空结果更新）
    if (data.points.length > 0) timeShare.value = data
    timeShareLoading.value = false
  }
}
let refreshTimer: number | undefined

// [WHAT] 自动刷新倒计时 + 开关
// [WHY] 用户想在刷新按钮旁看到「还有多少秒刷新」，并希望手动开关自动刷新
const AUTO_REFRESH_SECONDS = 60
const autoRefreshEnabled = ref(true)
const countdown = ref(AUTO_REFRESH_SECONDS)

// 1 秒级倒计时：自动刷新开着时每秒递减，归零触发一次非强制刷新并复位
function tickCountdown() {
  if (!autoRefreshEnabled.value) return
  countdown.value--
  if (countdown.value <= 0) {
    countdown.value = AUTO_REFRESH_SECONDS
    refreshAll(false)
  }
}

// 手动开关自动刷新
function toggleAutoRefresh() {
  autoRefreshEnabled.value = !autoRefreshEnabled.value
  if (autoRefreshEnabled.value) {
    countdown.value = AUTO_REFRESH_SECONDS
    showToast('自动刷新已开启')
  } else {
    showToast('自动刷新已关闭')
  }
}

// 刷新闪动标记：每次刷新后递增，触发 fm-today 动画
const flashTick = ref(0)
// [WHAT] 策略分析面板刷新信号：自动刷新自增走缓存；手动 ↻ 自增 forceRefreshTick 强制重拉实时指数
const strategyRefreshTick = ref(0)
const strategyForceRefreshTick = ref(0)
const flashActive = ref(false)
watch(flashTick, async () => {
  flashActive.value = false
  await nextTick()
  flashActive.value = true
  setTimeout(() => { flashActive.value = false }, 800)
})

// ============ 列宽拖拽调整 ============
// [WHAT] 全景大屏四列宽度可拖拽调整，持久化到 localStorage
// [WHY] 用户需要根据内容多少自由分配各列宽度
// 列序: 0=Portfolio 1=K线全景 2=策略分析+北美产业+量化观察 3=AI追踪+交易记录
const COL_COUNT = 4
const MIN_COL_WIDTH = 12  // 每列最小 12%（4 列最多占 48%，不会互相挤没）
const RESIZER_WIDTH = 12  // 与 .col-resizer 的 flex-basis 保持一致
type ColWidths = [number, number, number, number]

const colWidths = ref<ColWidths>(getPanoramaColWidths())
const draggingResizer = ref<number | null>(null)  // 当前拖拽的分隔条索引 (0=1|2之间, 1=2|3之间, 2=3|4之间)
const dragStartX = ref(0)
const dragStartWidths = ref<ColWidths>([0, 0, 0, 0])
const mainGridRef = ref<HTMLElement | null>(null)

/**
 * [WHAT] 列宽按百分比分，但要给中间的分隔条让出固定像素宽
 * [WHY] 4 列百分比之和恒为 100%，再加上 3 条 12px 的分隔条就会超出容器 36px；
 *       .main-grid 是 overflow:hidden，超出的部分表现为最后一列右边被切掉
 * [HOW] 把 36px 平分到 4 列上，每列减掉 9px，总宽正好回到 100%
 */
const COL_BASIS_OFFSET = (RESIZER_WIDTH * (COL_COUNT - 1)) / COL_COUNT  // 9px
function colStyle(index: number) {
  return {
    flexBasis: `calc(${colWidths.value[index]}% - ${COL_BASIS_OFFSET}px)`,
    flexGrow: 0,
    flexShrink: 0,
  }
}

function onResizerMouseDown(e: MouseEvent, index: number) {
  e.preventDefault()
  e.stopPropagation()
  draggingResizer.value = index
  dragStartX.value = e.clientX
  dragStartWidths.value = [...colWidths.value] as ColWidths
  document.body.style.cursor = 'col-resize'
  document.body.style.userSelect = 'none'
}

function onResizerTouchStart(e: TouchEvent, index: number) {
  e.preventDefault()
  e.stopPropagation()
  draggingResizer.value = index
  dragStartX.value = e.touches[0].clientX
  dragStartWidths.value = [...colWidths.value] as ColWidths
}

function onMouseMove(e: MouseEvent) {
  if (draggingResizer.value === null) return
  handleDragMove(e.clientX)
}

function onTouchMove(e: TouchEvent) {
  if (draggingResizer.value === null) return
  e.preventDefault()
  handleDragMove(e.touches[0].clientX)
}

function handleDragMove(currentX: number) {
  if (draggingResizer.value === null) return
  const grid = mainGridRef.value
  if (!grid) return
  // [FIX] 列的百分比是相对「内容区」算的，clamp 掉 padding 后拖拽手感才对得上鼠标位移
  const cs = window.getComputedStyle(grid)
  const innerWidth = grid.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0)
  const gridWidth = innerWidth > 0 ? innerWidth : grid.clientWidth
  const deltaPct = ((currentX - dragStartX.value) / gridWidth) * 100
  const idx = draggingResizer.value
  if (idx < 0 || idx >= COL_COUNT - 1) return

  // [WHAT] 只有被拖的分隔条两侧的相邻列此消彼长，两列之和恒定 → 总和永远 100%
  const start = dragStartWidths.value
  const pairSum = (start[idx] ?? 0) + (start[idx + 1] ?? 0)
  // [EDGE] 两列初始和就已经小于 2*MIN 时，取一半，避免上下界交叉
  const lower = Math.min(MIN_COL_WIDTH, pairSum / 2)
  const wi = Math.max(lower, Math.min((start[idx] ?? 0) + deltaPct, pairSum - lower))
  const wj = pairSum - wi

  const next = [...start] as ColWidths
  next[idx] = +wi.toFixed(2)
  next[idx + 1] = +wj.toFixed(2)
  colWidths.value = next
}

function onDragEnd() {
  if (draggingResizer.value !== null) {
    draggingResizer.value = null
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
    savePanoramaColWidths(colWidths.value)
  }
}

// ============ 列内模块垂直拖拽调整 ============
// [WHAT] 列3（策略分析+美区+量化观察）、列4（AI追踪+交易记录）内部模块高度可上下拖拽
// [HOW] 类似水平拖拽，用 flexBasis 百分比控制，拖拽时调整相邻两模块比例
// 列3模块: 0=策略分析 1=美区产业 2=量化观察
// 列4模块: 0=AI追踪 1=交易记录（AI交易分析暂隐藏，由 3 段缩为 2 段）
// [WHAT] 高度比例从 localStorage 读取，拖拽结束后落盘，避免每次重拖
const savedModuleHeights = getPanoramaModuleHeights()
const rowHeightsCol3 = ref<number[]>([...savedModuleHeights.col3])
const rowHeightsCol4 = ref<number[]>([...savedModuleHeights.col4])

interface RowDragState {
  col: 3 | 4           // 哪一列
  index: number        // 分隔条索引（第几个分隔条）
  startY: number       // 起始鼠标 Y
  startHeights: number[]  // 起始高度比例
}
const draggingRowResizer = ref<RowDragState | null>(null)
const colCenterRef = ref<HTMLElement | null>(null)
const colRightRef = ref<HTMLElement | null>(null)

const ROW_RESIZER_HEIGHT = 6  // 与 .row-resizer 的高度保持一致
const MIN_ROW_HEIGHT = 10     // 每个模块最小 10%

function rowStyle(col: 3 | 4, index: number) {
  const heights = col === 3 ? rowHeightsCol3.value : rowHeightsCol4.value
  return {
    flexBasis: `calc(${heights[index]}% - ${ROW_RESIZER_HEIGHT}px)`,
    flexGrow: 0,
    flexShrink: 0,
  }
}

function onRowResizerMouseDown(e: MouseEvent, col: 3 | 4, index: number) {
  e.preventDefault()
  e.stopPropagation()
  const heights = col === 3 ? rowHeightsCol3.value : rowHeightsCol4.value
  draggingRowResizer.value = {
    col,
    index,
    startY: e.clientY,
    startHeights: [...heights],
  }
  document.body.style.cursor = 'row-resize'
  document.body.style.userSelect = 'none'
}

function onRowResizerTouchStart(e: TouchEvent, col: 3 | 4, index: number) {
  e.preventDefault()
  e.stopPropagation()
  const heights = col === 3 ? rowHeightsCol3.value : rowHeightsCol4.value
  draggingRowResizer.value = {
    col,
    index,
    startY: e.touches[0].clientY,
    startHeights: [...heights],
  }
}

function handleRowDragMove(currentY: number) {
  const state = draggingRowResizer.value
  if (!state) return
  const colEl = state.col === 3 ? colCenterRef.value : colRightRef.value
  if (!colEl) return
  const colHeight = colEl.clientHeight
  if (colHeight <= 0) return

  const deltaPct = ((currentY - state.startY) / colHeight) * 100
  const idx = state.index
  const start = state.startHeights

  // 上方模块增加，下方模块减少
  let up = start[idx] + deltaPct
  let down = start[idx + 1] - deltaPct

  // 约束：不小于最小高度
  if (up < MIN_ROW_HEIGHT) { up = MIN_ROW_HEIGHT; down = start[idx] + start[idx + 1] - MIN_ROW_HEIGHT }
  if (down < MIN_ROW_HEIGHT) { down = MIN_ROW_HEIGHT; up = start[idx] + start[idx + 1] - MIN_ROW_HEIGHT }

  const next = [...start]
  next[idx] = up
  next[idx + 1] = down

  if (state.col === 3) rowHeightsCol3.value = next
  else rowHeightsCol4.value = next
}

function onRowMouseMove(e: MouseEvent) {
  if (draggingRowResizer.value === null) return
  handleRowDragMove(e.clientY)
}

function onRowTouchMove(e: TouchEvent) {
  if (draggingRowResizer.value === null) return
  e.preventDefault()
  handleRowDragMove(e.touches[0].clientY)
}

function onRowDragEnd() {
  if (draggingRowResizer.value !== null) {
    draggingRowResizer.value = null
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
    // [WHAT] 拖拽结束即持久化当前列内模块高度比例
    savePanoramaModuleHeights({ col3: rowHeightsCol3.value, col4: rowHeightsCol4.value })
  }
}

onMounted(() => {
  window.addEventListener('mousemove', onRowMouseMove)
  window.addEventListener('mouseup', onRowDragEnd)
  window.addEventListener('touchmove', onRowTouchMove, { passive: false })
  window.addEventListener('touchend', onRowDragEnd)
})

onUnmounted(() => {
  window.removeEventListener('mousemove', onRowMouseMove)
  window.removeEventListener('mouseup', onRowDragEnd)
  window.removeEventListener('touchmove', onRowTouchMove)
  window.removeEventListener('touchend', onRowDragEnd)
})

onMounted(() => {
  window.addEventListener('mousemove', onMouseMove)
  window.addEventListener('mouseup', onDragEnd)
  window.addEventListener('touchmove', onTouchMove, { passive: false })
  window.addEventListener('touchend', onDragEnd)
})

onUnmounted(() => {
  window.removeEventListener('mousemove', onMouseMove)
  window.removeEventListener('mouseup', onDragEnd)
  window.removeEventListener('touchmove', onTouchMove)
  window.removeEventListener('touchend', onDragEnd)
})

// [WHAT] 响应式星标集合：让持仓卡上的星星在星标变更后即时切换红/空心，不被 localStorage 读取的非响应式吞掉
const starredCodes = ref<Set<string>>(new Set(getStarredFunds()))
function refreshStarredCodes() {
  starredCodes.value = new Set(getStarredFunds())
}
function isStarred(code: string): boolean {
  return starredCodes.value.has(code)
}
window.addEventListener('starred-funds-changed', refreshStarredCodes)
onUnmounted(() => window.removeEventListener('starred-funds-changed', refreshStarredCodes))

// ============ 交易状态 ============
// [FIX] 必须依赖响应式时间，不能用裸 new Date()——后者非响应式，computed 首次求值后
// 会被永久缓存，导致状态卡死（如午休不翻下午盘、周末不翻开市）。
// 统一由一个响应式 currentDate 驱动 currentTime / isWeekend / tradingStatus。
const currentDate = ref(new Date())
const isWeekend = computed(() => {
  const day = currentDate.value.getDay()
  return day === 0 || day === 6
})
// [WHAT] 交易时段状态（已更新/未更新/交易中）由共享组合式 useFundUpdateStatus 提供（单例定时器，组件复用）
const { tradingSession } = useFundUpdateStatus()
const tradingStatus = computed(() => {
  if (isWeekend.value) return { text: '休市', class: 'closed', sub: '周末' }
  // [FIX] 必须精确到分钟：A股 上午盘 9:30-11:30，午休 11:30-13:00，下午盘 13:00-15:00。
  // 只按小时判断会让 11:00-11:29 也显示成午休（应仍为上午盘），看起来「没跟时间联动」。
  const d = currentDate.value
  const mins = d.getHours() * 60 + d.getMinutes()
  if (mins < 9 * 60 + 30) return { text: '未开盘', class: 'closed', sub: '09:30 开盘' }
  if (mins < 11 * 60 + 30) return { text: '交易中', class: 'trading', sub: '上午盘' }
  if (mins < 13 * 60) return { text: '午休', class: 'noon', sub: '11:30-13:00' }
  if (mins < 15 * 60) return { text: '交易中', class: 'trading', sub: '下午盘' }
  return { text: '已休市', class: 'closed', sub: '09:30 开盘' }
})

// 只统计真正持仓（排除 observe 量化观察）
const realHoldings = computed(() => holdingStore.holdings.filter(f => f.source !== 'observe'))

// ============ 更新进度 ============
const updateProgress = computed(() => {
  const all = realHoldings.value
  if (all.length === 0) return { updated: 0, total: 0, text: '无数据', class: 'closed', percent: 0 }
  const total = all.length
  const updated = all.filter(f => f.isUpdated).length
  const inTrading = tradingSession.value === 'morning' || tradingSession.value === 'afternoon'
  if (inTrading) return { updated, total, text: '交易中', class: 'updating', percent: (updated / total) * 100 }
  if (updated === 0) return { updated, total, text: '未更新', class: 'not-updated', percent: 0 }
  if (updated < total) return { updated, total, text: `更新中 ${updated}/${total}`, class: 'updating', percent: (updated / total) * 100 }
  return { updated, total, text: `已更新 ${total}/${total}`, class: 'updated', percent: 100 }
})

// ============ 时间 ============
// [FIX] currentDate 为响应式时钟源，currentTime 派生自它，保证交易状态随时间刷新
const currentTime = computed(() => {
  const d = currentDate.value
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
})
function updateTime() {
  currentDate.value = new Date()
}

// ============ 打开新窗口 ============
function openStarKLine() {
  window.open('/star-kline', '_blank')
}

// [WHAT] 打开北美产业板块行情页（新标签页，不打断全景大屏）
function openUsSector() {
  window.open('/us-sector', '_blank')
}

// ============ K线全景列 ============
const klinePanelRef = ref<InstanceType<typeof StarKLinePanel> | null>(null)
const klinePeriod = ref<'1m' | '3m' | '6m' | '1y'>('3m')
const klinePeriodTabs = [
  { key: '1m', label: '1月' },
  { key: '3m', label: '3月' },
  { key: '6m', label: '6月' },
  { key: '1y', label: '1年' },
] as const

// ============ 基金实时数据缓存（供交易记录 + AI追踪 共用） ============
// [REFACTOR] 估值拉取 / 缓存 / 收益率计算统一由 useFundValuation 负责，此处不再内联实现
// 格式: Map<code, { estimate, nav, currentValue, dataSource, dayChange, navDate }>
const { liveFundData, loadFundData, calcPostReturn } = useFundValuation()

// ============ 前10大重仓股弹窗 ============
const topHoldingsModal = ref<{ open: boolean; fund: any; stocks: HoldingStock[]; loading: boolean }>({
  open: false, fund: null, stocks: [], loading: false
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

// ============ Portfolio 持仓 ============
// [WHAT] 每个账户内基金按「累计收益」(addedGain = 真ROI = (现价-买价)/买价) 降序排列
// [WHY] 用户要求改成按累计收益从高到低排，原来按当天估值(todayChange)排
function sortByChange(funds: any[]) {
  return [...funds].sort((a, b) => {
    const ga = typeof a.addedGain === 'number' ? a.addedGain : -Infinity
    const gb = typeof b.addedGain === 'number' ? b.addedGain : -Infinity
    return gb - ga
  })
}

function buildAccountFunds(source: string | null) {
  let funds: any[]
  if (source === null) {
    // source 为 undefined/null/空 的归为一组
    funds = holdingStore.holdings.filter(f =>
      f.source !== 'ali' && f.source !== 'TX' && f.source !== 'JD' && f.source !== 'observe'
    )
  } else {
    funds = holdingStore.holdings.filter(f => f.source === source)
  }
  const totalValue = funds.reduce((t, f) => t + (f.currentValue || 0) * (f.shares || 0), 0)
  return sortByChange(funds).map(f => ({
    ...f,
    marketValue: (f.currentValue || 0) * (f.shares || 0),
    ratio: totalValue > 0 ? ((f.currentValue || 0) * (f.shares || 0) / totalValue) * 100 : 0
  }))
}

const aliHoldings = computed(() => buildAccountFunds('ali'))
const txHoldings = computed(() => buildAccountFunds('TX'))
const jdHoldings = computed(() => buildAccountFunds('JD'))
const otherHoldings = computed(() => buildAccountFunds(null)) // source=undefined 的

function calcAccountStats(funds: any[]) {
  const marketValue = funds.reduce((t, f) => t + f.marketValue, 0)
  const todayProfit = funds.reduce((t, f) => t + (typeof f.todayProfit === 'number' ? f.todayProfit : parseFloat(f.todayProfit || '0')), 0)
  const prevValue = marketValue - todayProfit
  const profitPercent = prevValue > 0 ? (todayProfit / prevValue) * 100 : 0
  return { marketValue, todayProfit, profitPercent, count: funds.length }
}

const aliStats = computed(() => calcAccountStats(aliHoldings.value))
const txStats = computed(() => calcAccountStats(txHoldings.value))
const jdStats = computed(() => calcAccountStats(jdHoldings.value))
const otherStats = computed(() => calcAccountStats(otherHoldings.value))

// ============ 各账户现金余额 ============
// [WHAT] 支付宝/腾讯/京东 三个账户各自的现金余额，可在持仓列点击编辑
// [WHY] 用户想在大屏直接看到每个账户「持仓市值 + 现金」视图，并在顶栏汇总出现金总余额
const CASH_ACCOUNT_KEYS = ['ali', 'TX', 'JD'] as const
const accountCash = ref<Record<string, number>>(getPanoramaAccountCash())

function getAccountCash(key: string): number {
  return accountCash.value[key] || 0
}

// [WHY] 全景页是 keep-alive 缓存的，setup 只执行一次；云/本地恢复备份后现金已写回 localStorage，
//       但这里不会重挂载、accountCash 仍是恢复前的旧值，看起来就像「现金没恢复出来」。
// [WHAT] 监听恢复事件，重新读回现金，顶栏汇总与各账户现金即时刷新。
function onBackupRestored() {
  accountCash.value = getPanoramaAccountCash()
}
onMounted(() => window.addEventListener('backup-restored', onBackupRestored))
onUnmounted(() => window.removeEventListener('backup-restored', onBackupRestored))
const totalCash = computed(() =>
  CASH_ACCOUNT_KEYS.reduce((t, k) => t + getAccountCash(k), 0)
)


// ---- 现金编辑弹窗 ----
const cashEditDialog = reactive({
  open: false,
  key: '' as string,
  label: '' as string,
  value: 0
})
function openCashEdit(key: string, label: string) {
  cashEditDialog.key = key
  cashEditDialog.label = label
  cashEditDialog.value = getAccountCash(key)
  cashEditDialog.open = true
}
function confirmCashEdit() {
  const v = Number(cashEditDialog.value)
  const next = { ...accountCash.value }
  next[cashEditDialog.key] = isFinite(v) && v >= 0 ? v : 0
  accountCash.value = next
  savePanoramaAccountCash(next)
  cashEditDialog.open = false
  showToast('现金余额已保存')
}
function closeCashEdit() {
  cashEditDialog.open = false
}

// ============ 定投入口 ============
// [WHAT] 持仓 panel 头部「定投」按钮：在新浏览器 tab 打开独立的定投管理页（/dca，桌面端专用）。
//        [WHY] 用户要求定投不再用弹窗，而是独立页面（见 views/DCAPage.vue）。
function openDCATab() {
  window.open('/dca', '_blank')
}

// ============ 持仓 panel 头部：简化版今日定投状态（定投按钮右侧） ============
// [WHAT] 只显示两样：① 今日已落地扣款笔数（本机执行 + 从云端同步，done>0 才显示）② 云端/本地徽标。
// [WHY] 用户要求比完整状态条（已执行·已恢复·未触发）更精简：没扣款就不显示「已执行」，但仍要一眼看到跨设备保护是否开启。
// [NOTE] 计划与云端快照都存 localStorage（非响应式），靠 dcaTick 手动自增触发重算。
const dcaTick = ref(0)
const dcaTodayStat = computed(() => {
  void dcaTick.value
  const today = getCalendarDateStr()
  const plans = getDCAPlans()
  const executed = plans.filter(p => p.lastExecutedDate === today).length
  const sync = getDcaTodaySync(today)
  // done = 今天实际落地的扣款笔数（本机执行 OR 云端同步都算「已执行」）
  return { done: executed + sync.recovered, cloud: sync.cloud, synced: isDcaCloudDoneToday(today) }
})

// ============ 持仓列：账户区块顺序 + 高度（都能拖） ============
// [WHY] 原来 4 个账户区块是 4 段几乎一模一样的静态模板，顺序/高度写死。
//       抽成 accountSections 后：顺序就是数组顺序，高度就是每段的内联 max-height，
//       两种拖拽都只是改这两个响应式数据，模板零改动。
const accountOrder = ref<string[]>(getPanoramaAccountOrder())

const accountSections = computed(() => {
  // [NOTE] 图标走文件里已有的 accountIcons / getSourceIconSrc（在下方定义，computed 是惰性求值所以没问题）
  const meta: Record<string, any> = {
    ali:   { label: '支付宝',   icon: getSourceIconSrc('ali'), cls: 'block-ali' },
    TX:    { label: '腾讯',     icon: getSourceIconSrc('TX'),  cls: 'block-tx' },
    JD:    { label: '京东',     icon: getSourceIconSrc('JD'),  cls: 'block-jd' },
    other: { label: '其他账户', icon: '',                      cls: '', fallback: '📁' }
  }
  const fundsOf: Record<string, any[]> = {
    ali: aliHoldings.value, TX: txHoldings.value, JD: jdHoldings.value, other: otherHoldings.value
  }
  const statsOf: Record<string, any> = {
    ali: aliStats.value, TX: txStats.value, JD: jdStats.value, other: otherStats.value
  }
  // [NOTE] 顺序即 accountOrder；空的账户整段不渲染（和原来的 v-if 行为一致）
  return accountOrder.value
    .filter(key => fundsOf[key]?.length > 0)
    .map(key => {
      // [WHAT] 持仓占比 = 市值 / (现金 + 市值)。总仓位=现金+市值；轨道=总仓位，填充=持仓市值，空白=闲置现金
      const cash = getAccountCash(key)
      const mv = statsOf[key].marketValue
      const totalPosition = cash + mv
      const posPct = totalPosition > 0 ? Math.min(100, (mv / totalPosition) * 100) : 0
      // [WHAT] QD占比（账户头部徽标用）= 该账户 QDII 市值 / 账户市值
      const qdMv = (fundsOf[key] as any[])
        .filter((f: any) => f.isQDII)
        .reduce((t: number, f: any) => t + (f.marketValue || 0), 0)
      const qdPct = mv > 0 ? (qdMv / mv) * 100 : 0
      // [WHAT] 账户持仓收益率（真ROI）= 总盈亏 / 总成本，总成本 = Σ(份额 × 买入净值)
      const totalCost = (fundsOf[key] as any[]).reduce((t: number, f: any) => t + (f.shares || 0) * (f.buyNetValue || 0), 0)
      const holdingReturnRate = totalCost > 0 ? ((mv - totalCost) / totalCost) * 100 : 0
      return {
        key,
        label: meta[key].label,
        icon: meta[key].icon,
        fallback: meta[key].fallback || '',
        cls: meta[key].cls,
        funds: fundsOf[key],
        stats: statsOf[key],
        cash,
        totalPosition,
        posPct,
        qdPct,
        holdingReturnRate
      }
    })
})

// ---- 拖拽 1：按住标题左侧 ⋮⋮ 手柄，上下拖动换顺序 ----
const draggingAccount = ref<string | null>(null)

function onAccountHandleDown(e: PointerEvent, key: string) {
  e.preventDefault()
  e.stopPropagation()
  draggingAccount.value = key
  document.body.style.cursor = 'grabbing'
  document.body.style.userSelect = 'none'
}

// [HOW] 光标落在哪个区块的纵向范围内，就把被拖的块插到那个位置（实时换位，和列宽拖拽同手感）
function onAccountPointerMove(e: PointerEvent) {
  if (!draggingAccount.value) return
  const blocks = Array.from(
    document.querySelectorAll<HTMLElement>('.col-portfolio .account-block[data-account]')
  )
  const hit = blocks.find(b => {
    const r = b.getBoundingClientRect()
    return e.clientY >= r.top && e.clientY <= r.bottom
  })
  const targetKey = hit?.dataset.account
  if (!targetKey || targetKey === draggingAccount.value) return

  const arr = [...accountOrder.value]
  const from = arr.indexOf(draggingAccount.value)
  const to = arr.indexOf(targetKey)
  if (from < 0 || to < 0) return
  arr.splice(from, 1)
  arr.splice(to, 0, draggingAccount.value)
  accountOrder.value = arr
}

/** [WHAT] 拖拽收尾：清状态 + 落盘 */
function onAccountDragEnd() {
  if (draggingAccount.value) {
    draggingAccount.value = null
    savePanoramaAccountOrder(accountOrder.value)
  }
  document.body.style.cursor = ''
  document.body.style.userSelect = ''
}

/** [WHAT] 恢复默认账户顺序 */
function resetAccountLayout() {
  accountOrder.value = [...PANORAMA_ACCOUNT_KEYS]
  savePanoramaAccountOrder(accountOrder.value)
  showToast('已恢复默认布局')
}

// [WHY] 用 pointer 事件统一鼠标/触摸
onMounted(() => {
  window.addEventListener('pointermove', onAccountPointerMove)
  window.addEventListener('pointerup', onAccountDragEnd)
  window.addEventListener('pointercancel', onAccountDragEnd)
})

onUnmounted(() => {
  window.removeEventListener('pointermove', onAccountPointerMove)
  window.removeEventListener('pointerup', onAccountDragEnd)
  window.removeEventListener('pointercancel', onAccountDragEnd)
})

const totalStats = computed(() => {
  const all = [...aliHoldings.value, ...txHoldings.value, ...jdHoldings.value, ...otherHoldings.value]
  const marketValue = all.reduce((t, f) => t + f.marketValue, 0)
  const todayProfit = all.reduce((t, f) => t + (typeof f.todayProfit === 'number' ? f.todayProfit : parseFloat(f.todayProfit || '0')), 0)
  const prevValue = marketValue - todayProfit
  const profitPercent = prevValue > 0 ? (todayProfit / prevValue) * 100 : 0
  return { marketValue, todayProfit, profitPercent, count: all.length }
})

// ============ 量化观察 ============
const observeHoldings = computed(() => {
  const funds = holdingStore.holdings.filter(f => f.source === 'observe')
  const totalValue = funds.reduce((t, f) => t + (f.currentValue || 0) * (f.shares || 0), 0)
  return sortByChange(funds).map(f => ({
    ...f,
    marketValue: (f.currentValue || 0) * (f.shares || 0),
    ratio: totalValue > 0 ? ((f.currentValue || 0) * (f.shares || 0) / totalValue) * 100 : 0
  }))
})

// ============ 交易记录（带 postReturn 计算 + 按基金分组） ============
// [FIX] 改为 computed，直接依赖 liveFundData，实现渐进式显示
// liveFundData 每 set 一次就触发重算，交易记录面板不需要等 loadFundData 全部完成
const allTradesWithReturn = computed(() => {
  const trades = getTrades()
  return trades
    .map(t => ({ ...t, postReturn: calcPostReturn(t) }))
    .sort((a, b) => {
      if (a.code !== b.code) return a.code.localeCompare(b.code)
      return (b.createdAt || 0) - (a.createdAt || 0)
    })
})

// ============ 交易记录时间过滤 ============
// [WHY] 交易只发生在交易日，用「近N个自然日」过滤会踩坑：
//       周一选「近3天」= 09-07/09-06/09-05，上周五 09-04 反而被排除，而周末根本没交易。
//       所以区间一律按「有交易的日期」倒序取前 N 个，工作日/节假日自动对齐。
const tradeFilter = ref<string>('all')   // 'all' | 'today' | 'recent3' | 'prev' | 'YYYY-MM-DD'
const showTradeFilterMenu = ref(false)

const WEEKDAY_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
function getWeekdayLabel(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number)
  return WEEKDAY_CN[new Date(y, m - 1, d).getDay()]
}

// 实际有交易的日期（倒序）+ 当天条数。只列有数据的日期，避免点到空白日
const tradeDateStats = computed(() => {
  const map = new Map<string, number>()
  allTradesWithReturn.value.forEach(t => {
    if (!t.date) return
    map.set(t.date, (map.get(t.date) || 0) + 1)
  })
  return Array.from(map.entries())
    .map(([date, count]) => ({ date, count, weekday: getWeekdayLabel(date) }))
    .sort((a, b) => b.date.localeCompare(a.date))
})

// 「上一交易日」= 严格早于今天、且确实有交易的最近一天
// [WHAT] 周一打开就是上周五；若周五没操作会继续往前找到最近一次有交易的日子
const prevTradeDate = computed(() => {
  const today = getCalendarDateStr()
  return tradeDateStats.value.find(d => d.date < today) || null
})

const tradeFilterLabel = computed(() => {
  const f = tradeFilter.value
  if (f === 'all') return '全部'
  if (f === 'today') return '今日'
  if (f === 'recent3') return '近3日'
  if (f === 'prev') return prevTradeDate.value ? `上一交易日 ${prevTradeDate.value.date.slice(5)}` : '上一交易日'
  return f
})

const filteredTrades = computed(() => {
  const f = tradeFilter.value
  if (f === 'all') return allTradesWithReturn.value
  if (f === 'today') {
    const today = getCalendarDateStr()
    return allTradesWithReturn.value.filter(t => t.date === today)
  }
  if (f === 'recent3') {
    const dates = new Set(tradeDateStats.value.slice(0, 3).map(d => d.date))
    return allTradesWithReturn.value.filter(t => dates.has(t.date))
  }
  if (f === 'prev') {
    return prevTradeDate.value
      ? allTradesWithReturn.value.filter(t => t.date === prevTradeDate.value!.date)
      : []
  }
  // 精确日期
  return allTradesWithReturn.value.filter(t => t.date === f)
})

function selectTradeFilter(value: string) {
  tradeFilter.value = value
  showTradeFilterMenu.value = false
}

function toggleTradeFilterMenu() {
  showTradeFilterMenu.value = !showTradeFilterMenu.value
}

// 按基金分组（复用 Trader 逻辑）
const groupedTrades = computed(() => {
  const holdingShares = new Map(holdingStore.holdings.map((h: any) => [h.code, h.shares || 0]))
  const holdingCodes = new Set(holdingStore.holdings.map((h: any) => h.code))
  const groups = new Map<string, any>()

  filteredTrades.value.forEach(trade => {
    if (!groups.has(trade.code)) {
      // [FIX] 持仓已清掉（份额归 0 或已移除）→ 标记已清仓（含按比例清仓后归零的情况）
      const remaining = holdingShares.get(trade.code)
      const isCleared = remaining === undefined || remaining === 0 || !holdingCodes.has(trade.code)
      groups.set(trade.code, {
        code: trade.code,
        name: trade.name,
        source: trade.source,
        isCleared,
        trades: []
      })
    }
    groups.get(trade.code).trades.push(trade)
  })

  // 已清仓排后面
  return Array.from(groups.values()).sort((a, b) => {
    if (a.isCleared !== b.isCleared) return a.isCleared ? 1 : -1
    return a.code.localeCompare(b.code)
  })
})

// 辅助：基金 logo
function getFundLogoUrl(code: string) {
  return `https://logo.eastmoney.com/${code}.png`
}
function onLogoError(e: Event) {
  const img = e.target as HTMLImageElement
  if (img) img.style.display = 'none'
}
// @ts-ignore
import aliIcon from '@/assets/ali.jpg'
// @ts-ignore
import txIcon from '@/assets/TX.jpg'
// @ts-ignore
import jdIcon from '@/assets/JD.jpg'
const accountIcons: Record<string, string> = { ali: aliIcon, TX: txIcon, JD: jdIcon }
function getSourceIconSrc(source?: string) {
  return source ? (accountIcons[source] || '') : ''
}

// ============ 顶部：QD 占比 + 定投概览模块 ============
// [WHAT] 在「利润率」与「交易状态」之间展示：总 QDII 市值占市值比例；
//        三账户各自的 QD 占比、日均定投额、剩余可投天数。不额外增加顶栏高度。
const QD_ACCOUNT_KEYS = ['ali', 'TX', 'JD'] as const
const qdAccountMeta: Record<string, { label: string; icon: string }> = {
  ali: { label: '支付宝', icon: aliIcon },
  TX: { label: '腾讯', icon: txIcon },
  JD: { label: '京东', icon: jdIcon }
}
const qdAccountHoldings: Record<string, any> = {
  ali: aliHoldings,
  TX: txHoldings,
  JD: jdHoldings
}

// 三账户各自的 QD 占比 / 日均定投额 / 可投天数
const qdDcaStats = computed(() => {
  const plans = getDCAPlans()
  const dcaByAcc: Record<string, { dailyRate: number; planCount: number }> = {}
  for (const acc of QD_ACCOUNT_KEYS) dcaByAcc[acc] = { dailyRate: 0, planCount: 0 }
  for (const p of plans) {
    if (!(p.source in dcaByAcc)) continue
    if (!p.active || !(p.amount > 0)) continue
    dcaByAcc[p.source].dailyRate += planDailyRate(p)
    dcaByAcc[p.source].planCount += 1
  }
  return QD_ACCOUNT_KEYS.map(acc => {
    const cash = getAccountCash(acc)
    const holdings = (qdAccountHoldings[acc] as any).value as any[]
    const mv = holdings.reduce((t: number, f: any) => t + (f.marketValue || 0), 0)
    const qdMv = holdings
      .filter((f: any) => f.isQDII)
      .reduce((t: number, f: any) => t + (f.marketValue || 0), 0)
    // [WHAT] QD占比 = QDII 市值 / 该账户市值（不再计入现金余额）
    const d = dcaByAcc[acc]
    return {
      key: acc,
      label: qdAccountMeta[acc].label,
      icon: qdAccountMeta[acc].icon,
      cash,
      mv,
      qdMv,
      qdPct: mv > 0 ? (qdMv / mv) * 100 : 0,
      dailyRate: d.dailyRate,
      planCount: d.planCount,
      daysRemaining: d.dailyRate > 0 ? Math.floor(cash / d.dailyRate) : Infinity
    }
  })
})

// 总 QDII 市值 / 总市值（不再计入现金余额）
const qdTotal = computed(() => {
  const qdMv = qdDcaStats.value.reduce((t, a) => t + a.qdMv, 0)
  const denom = totalStats.value.marketValue
  return {
    qdMv,
    denom,
    pct: denom > 0 ? (qdMv / denom) * 100 : 0
  }
})

// [TEMP-DISABLED] AI 交易分析暂不执行（模块已隐藏），避免无用的 analyzeTrades 计算
// // AI 分析（使用 liveFundData 作为 fundDataMap）
// const aiAnalysis = computed<TradeAnalysisResult>(() => {
//   return analyzeTrades(getTrades(), liveFundData.value)
// })

// [WHY] 当天新增的转换：成本基准=当天净值，「累计」应为 0（当天真实涨跌由「今日」字段展示）
function isConversionSameDay(r: { date: string }): boolean {
  if (!r.date) return false
  const d = new Date(r.date + 'T00:00:00')
  const now = new Date()
  return d.getFullYear() === now.getFullYear() &&
         d.getMonth() === now.getMonth() &&
         d.getDate() === now.getDate()
}

// ============ AI 追踪 ============
// 用 liveFundData 计算 buyChange/sellChange（和 AITracking.vue 一致的逻辑）
function computeTrackChange(code: string, nav: number): number {
  const data = liveFundData.value.get(code)
  if (!data || !nav) return 0
  // 与 AITracking.vue 一致：只使用统一估值层给出的 currentValue；拉取失败为 0 时不拿旧净值冒充当前值。
  const currentPrice = data.currentValue || 0
  if (!currentPrice) return 0
  return ((currentPrice - nav) / nav) * 100
}

const aiTrackRecords = computed(() => {
  return aiTrackingStore.records
    .map(r => {
      const sellLive = liveFundData.value.get(r.sellCode)
      const buyLive = liveFundData.value.get(r.buyCode)
      return {
        ...r,
        sellChange: isConversionSameDay(r) ? 0 : computeTrackChange(r.sellCode, r.sellNav),
        buyChange: isConversionSameDay(r) ? 0 : computeTrackChange(r.buyCode, r.buyNav),
        sellToday: sellLive?.dayChange ?? 0,
        buyToday: buyLive?.dayChange ?? 0
      }
    })
    .sort((a, b) => {
      const diffA = (a.buyChange || 0) - (a.sellChange || 0)
      const diffB = (b.buyChange || 0) - (b.sellChange || 0)
      return diffB - diffA
    })
})

const aiTrackStats = computed(() => {
  // 与 AITracking.vue 一致：当天刚添加的转换尚未进入成功/失败统计，累计为 0。
  const records = aiTrackRecords.value.filter(r => !isConversionSameDay(r))
  const successCount = records.filter(r => r.buyChange >= r.sellChange).length
  const totalDiff = records.reduce((t, r) => t + (r.buyChange - r.sellChange), 0)
  return { total: records.length, success: successCount, totalChange: totalDiff }
})

// ============ 市场指数 ============
// 目标顺序：上证指数、创业板指、沪深300、日经225、标普500、纳斯达克
const targetIndexNames = ['上证指数', '创业板指', '沪深300', '日经225', '标普500', '纳斯达克']

async function loadIndices() {
  try {
    const [a, b] = await Promise.all([fetchMarketIndicesFast(), fetchGlobalIndices()])
    // 合并成统一的 MarketIndexSimple 格式
    const merged: MarketIndexSimple[] = [...a]
    b.forEach((g: GlobalIndex) => {
      if (!merged.find(m => m.name === g.name)) {
        merged.push({
          code: g.code,
          name: g.name,
          current: g.price,
          change: g.price * g.changePercent / 100,
          changePercent: g.changePercent
        })
      }
    })
    // 按目标顺序排列
    const sorted = targetIndexNames
      .map(name => merged.find(m => m.name === name))
      .filter((x): x is MarketIndexSimple => !!x)
    indices.value = sorted

    // 分时面板已展开时，用最新行情刷新（昨收基准 + 曲线）
    if (selectedIndex.value) {
      const cur = sorted.find(m => m.code === selectedIndex.value!.code)
      if (cur) {
        selectedIndex.value = cur
        loadIndexTimeShare(cur)
      } else {
        selectedIndex.value = null
        timeShare.value = null
      }
    }
  } catch (e) { /* 静默 */ }
}

// ============ 核心刷新 ============
async function refreshAll(forceRefresh: boolean = false) {
  refreshing.value = true
  countdown.value = AUTO_REFRESH_SECONDS  // 手动或自动刷新都重置倒计时
  // [FIX] 手动刷新时先把持仓从 localStorage 回读一次：全景用 window.open('_blank') 在新窗口打开详情，
  //       在 Detail 改了来源/持仓后原全景标签页的内存 holdings 已过期；即便 storage 事件没触发，
  //       这里手动兜底，保证「回全景点 ↻ 刷新」能立刻反映来源变更（不再卡在量化观察）。
  if (forceRefresh) holdingStore.syncHoldingsFromStorage()
  try {
    // 1. 收集所有需要实时价格的基金代码
    const codes = new Set<string>()
    // 交易记录里的
    getTrades().forEach(t => codes.add(t.code))
    // AI追踪里的
    aiTrackingStore.records.forEach(r => {
      codes.add(r.sellCode)
      codes.add(r.buyCode)
    })
    // 持仓里的
    holdingStore.holdings.forEach((h: any) => codes.add(h.code))
    // 星标K线里的（即便已清仓删除，也要继续拉估值，让用户继续关注）
    // [WHY] 星标记录里冗余了 isQDII 快照，删持仓后也能拿到正确估值口径
    getStarredFunds().forEach(c => codes.add(c))

    // 2. 并发拉取所有基金实时数据（未更新的才拉，已更新的直接复用 holdingStore）
    // [FIX] 非强制刷新时复用缓存，避免 initHoldings 拉过之后重复拉
    // [WHY] 星标里已删除持仓的基金，用 star meta 里的 isQDII 兜底，保证 QDII 估值口径正确
    const starQdii: Record<string, boolean> = {}
    holdingStore.holdings.forEach((h: any) => { starQdii[h.code] = !!h.isQDII })
    getStarredFunds().forEach(c => {
      if (!(c in starQdii)) {
        const m = getStarredFundMeta(c)
        if (m?.isQDII) starQdii[c] = true
      }
    })
    await loadFundData([...codes], forceRefresh, starQdii)

    // [WHAT] 估值刷新完成后，按账户聚合当日收益率并采样进「当日收益曲线」序列。
    // [WHY] 全景大屏原本只走 loadFundData（实时估值），不调 refreshEstimates，导致自身不连续采样；
    //       这里在估值落地后补一次采样，使全景的 60s 自动刷新也能持续累积曲线（采样内部已按交易时段闸门，非交易时段不落盘）。
    // [DISABLED] 该功能暂时隐藏 + 停止采集（ACCOUNT_RETURN_CURVE_ENABLED = false），恢复时改回 true 即可。
    if (ACCOUNT_RETURN_CURVE_ENABLED) holdingStore.recordAccountReturnSamples()

    // [WHAT] 估值刷新完成后，执行「今天到期」的定投计划（买入 auto_invest 交易 + 扣减账户现金 + 累加持仓份额）。
    // [WHY] 此时持仓已带最新 currentValue（净值或估值），可直接作为买入价。定投仅在网页打开且触发刷新时执行，
    //       过去的交易日不补买（没有历史每日净值，用今日净值回补过去日期在经济学上是错的）。
    // [WHAT] 定投执行：手动 ↻（forceRefresh=true）强制同步；60s 自动刷新（forceRefresh=false）尊重「今日已处理」标记，不再打 gist。
    const dcaResult = await executeDueDCAsCloud(getCalendarDateStr(), { force: forceRefresh })
    // [WHAT] 定投已改动现金余额与持仓份额，重新读回 ref 让顶栏/账户现金/市值即时刷新
    // [WHY] 除了本机执行(executed)，「从云端恢复他机的扣款」(recovered) 同样会扣本机现金、加份额，也要刷新
    if (dcaResult.executed.length || dcaResult.recovered > 0) {
      accountCash.value = getPanoramaAccountCash()
    }
    // [WHAT] 刷新简化版定投状态条（done / 云端徽标）
    dcaTick.value++

    // AI 追踪的估值成本也在每次全景刷新时校正：
    // 添加当天先用估值并记录估值日期；晚间/次日拿到历史净值后替换为同一天的真实净值。
    await aiTrackingStore.confirmEstimatedNavs()

    // 3. 刷新指数
    await loadIndices()

    // 3.5 刷新美区产业板块（并发，不阻塞主流程）
    loadUsSector()

    // 3.6 策略分析面板跟着刷新：手动 ↻ 强制重拉收盘定稿，自动刷新只在非交易时段复用已定稿缓存
    if (forceRefresh) strategyForceRefreshTick.value++
    else strategyRefreshTick.value++

    // 4. K线全景列跟着刷
    // [WHAT] 实时估值已经由上面的 loadFundData → liveFundData 自动带过去（图会自己重绘）；
    //       这里手动刷新时额外重载一次历史净值曲线，保证「一个 ↻ 全页都刷」
    // [EDGE] 自动轮询（forceRefresh=false）不重挂载图表，避免每 60s 闪一下
    if (forceRefresh) klinePanelRef.value?.refresh()

    // 5. 触发闪动效果
    flashTick.value++
  } catch (e) {
    console.error('[Panorama] 刷新失败:', e)
  } finally {
    refreshing.value = false
  }
}

// ============ 生命周期 ============
onMounted(async () => {
  updateTime()
  setInterval(updateTime, 1000)

  // 关键：初始化 holdingStore，否则持仓数据为空
  // [FIX] 等待 initHoldings 完成，确保 isUpdated 字段被正确设置
  await holdingStore.initHoldings()

  // 完整刷新内部已包含指数、基金估值和板块数据，启动不再额外预加载一次指数
  await refreshAll()

  // 1 秒级倒计时：归零时自动触发一次非强制刷新（复用缓存），并复位到 60s
  // [WHAT] 用 1s ticker 取代原来的 60s 固定 interval，这样能显示「还有多少秒刷新」且开关可控
  refreshTimer = window.setInterval(tickCountdown, 1000)
})

onUnmounted(() => {
  if (refreshTimer) clearInterval(refreshTimer)
})

// ============ 跳转 ============
function goDetail(code: string) {
  // [WHAT] 新窗口打开详情
  // [WHY] 全景是常驻工作台，站内跳转会把整个大屏顶掉，回来还得重新加载
  window.open(`/detail/${code}`, '_blank')
}
function goPortfolio() { router.push('/portfolio') }
// [TEMP-DISABLED] AI 交易分析模块详情入口
// function goTradeCenter() { router.push('/trade-center') }
function goAITracking() { router.push('/ai-tracking') }

// ============ 长按快捷操作 ============
const selectedFundForAction = ref<any>(null)
const showFundActionBar = ref(false)
const actionBarPosition = reactive({ top: 0, left: 0, width: 350 })
const longpressTimer = ref<number | null>(null)
const isLongpressTriggered = ref(false)

function startLongpressTimer(event: TouchEvent | MouseEvent, fund: any) {
  isLongpressTriggered.value = false
  longpressTimer.value = window.setTimeout(() => {
    isLongpressTriggered.value = true
    if (navigator.vibrate) navigator.vibrate(10)
    selectedFundForAction.value = fund
    const target = (event.target as HTMLElement).closest('.fund-mini-card') as HTMLElement
    if (!target) return
    const rect = target.getBoundingClientRect()
    const gap = 8
    let left = rect.left
    let top = rect.bottom + gap
    const abW = 320
    const abH = 36
    if (left + abW > window.innerWidth) left = window.innerWidth - abW - 16
    if (left < 16) left = 16
    if (top + abH > window.innerHeight) top = rect.top - abH - gap
    actionBarPosition.top = top
    actionBarPosition.left = left
    actionBarPosition.width = abW
    showFundActionBar.value = true
  }, 500)
}

function endLongpressTimer() {
  if (longpressTimer.value) {
    clearTimeout(longpressTimer.value)
    longpressTimer.value = null
  }
}

function closeActionBar() {
  showFundActionBar.value = false
}

function handleCardTouchStart(e: TouchEvent, fund: any) { startLongpressTimer(e, fund) }
function handleCardTouchEnd(e: TouchEvent) {
  endLongpressTimer()
  if (isLongpressTriggered.value) e.preventDefault()
}
function handleCardTouchMove() { endLongpressTimer() }
function handleCardMouseDown(e: MouseEvent, fund: any) { startLongpressTimer(e, fund) }
function handleCardMouseUp() { endLongpressTimer() }
function handleCardMouseMove() { endLongpressTimer() }

// 操作按钮
function handleActionTrade() { openTradeDialog() }
function handleActionConvert() { openAddAITrackingDialog() }
function handleActionAdjust() { openCostDialog() }
function handleActionSource() { openSourceDialog() }
function handleActionDelete() {
  closeActionBar()
  if (selectedFundForAction.value) {
    showConfirmDialog({
      title: '确认删除',
      message: `确认删除 ${selectedFundForAction.value.name} (${selectedFundForAction.value.code})？`,
    })
      .then(() => {
        holdingStore.removeHolding(selectedFundForAction.value.code)
        showToast('已删除')
      })
      .catch(() => {})
  }
}

// [WHAT] 持仓卡上的星星：点亮=加入星标K线，空心=取消星标（与手机端星标K线图表同交互）
function toggleStar(fund: any) {
  if (!fund?.code) return
  if (isStarred(fund.code)) {
    removeStarredFund(fund.code)
    showToast('已取消星标')
  } else {
    addStarredFund(fund.code, starMetaFromFund(fund))
    showToast('已加入星标K线')
  }
  refreshStarredCodes() // 立即刷新本地响应式集合，星星即时变色
}

// ============ 交易弹窗（加仓/减仓）============
const showTradeDialog = ref(false)
const tradeFormData = ref({
  type: 'buy' as 'buy' | 'sell',
  amount: '',
  netValue: '',
  date: '',
  isEstimate: true,
  isClear: false,
  clearRatio: 1 // [WHAT] 清仓比例：1=全清, 0.5=1/2, 1/3, 0.25=1/4
})
async function openTradeDialog() {
  closeActionBar()
  const holding = selectedFundForAction.value
  if (!holding) return
  tradeFormData.value = {
    type: 'buy',
    amount: '',
    netValue: holding.currentValue ? holding.currentValue.toFixed(4) : '',
    date: getCalendarDateStr(),
    isEstimate: true,
    isClear: false,
    clearRatio: 1
  }
  showTradeDialog.value = true
  await nextTick()
  try {
    // [HOW] 取值的唯一出口：净值/估值判定、是否为最新净值，都由 resolveFundValue 给出
    const r: FundValueResult = await resolveFundValue(holding.code, holding.isQDII === true, true)
    // value 为 0 表示「本次不更新」，此时退回净值兜底，不动表单
    const v = r.hasValue ? r.value : r.nav
    if (v > 0) {
      tradeFormData.value.netValue = v.toFixed(4)
      // 只有「是净值」且「这期净值就是今天的」才算已确认，否则一律按估值提交
      tradeFormData.value.isEstimate = !r.isConfirmed
    }
  } catch {}
}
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

// 清仓模式下：净值到位（实时估值）或比例变化时，自动刷新带出的金额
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
  const isClear = tradeFormData.value.isClear
  const date = tradeFormData.value.date || getCalendarDateStr()
  // [WHAT] 清仓：按「当前持仓份额」自动带出份额与金额，无需用户手填
  let type: 'buy' | 'sell' = tradeFormData.value.type
  let shares: number
  let amount: number
  if (isClear) {
    const cur = holdingStore.holdings.find(h => h.code === holding.code)
    const totalShares = cur?.shares || 0
    const ratio = tradeFormData.value.clearRatio || 1
    if (totalShares <= 0) return showToast('当前无持仓份额可清仓')
    if (!netValue || netValue <= 0) return showToast('请输入有效的净值')
    type = 'sell'
    // 全清(ratio>=1)直接卖光；按比例则四舍五入保留 2 位份额
    const sellShares = ratio >= 1 ? totalShares : Math.round(totalShares * ratio * 100) / 100
    shares = sellShares
    amount = sellShares * netValue
    tradeFormData.value.amount = amount.toFixed(2)
  } else {
    amount = parseFloat(tradeFormData.value.amount)
    if (!amount || amount <= 0) return showToast('请输入有效的交易金额')
    if (!netValue || netValue <= 0) return showToast('请输入有效的净值')
    shares = amount / netValue
  }
  // [FIX] 减仓前先校验份额不超过持仓，避免「已写入交易记录/已调整现金」后又回退导致数据不一致
  const cur = holdingStore.holdings.find(h => h.code === holding.code)
  if (type === 'sell' && !isClear && cur && shares > (cur.shares || 0)) {
    return showToast(`减仓份额超过当前持仓(${cur.shares?.toFixed(2)}份)`)
  }

  showLoadingToast({ message: '提交中...', forbidClick: true })
  try {
    // [WHAT] 统一走 useFundTrade.createTrade（加仓/减仓共用出口，避免漏 estimated/source/estimateAtTrade）
    createTrade({
      code: holding.code, name: holding.name, type, date, amount,
      netValue, shares, fee: 0, estimated: tradeFormData.value.isEstimate,
      source: holding.source
    })
    if (cur) {
      if (type === 'buy') cur.shares = (cur.shares || 0) + shares
      // 清仓/减仓：剩余 = 当前份额 - 卖出份额（全清 ratio>=1 后归 0），交易记录自动标记「已清仓」
      else cur.shares = Math.max(0, (cur.shares || 0) - shares)
      cur.currentValue = netValue
      holdingStore.addOrUpdateHolding(cur)
    }
    // [WHAT] 交易已联动写入现金余额，重新读回 ref 让顶栏/账户现金即时刷新
    accountCash.value = getPanoramaAccountCash()
    closeToast()
    showToast({ message: `${isClear ? '清仓' : tradeTypeLabel(type)}成功`, duration: 2000 })
    showTradeDialog.value = false
    selectedFundForAction.value = null
  } catch (e) {
    closeToast(); showToast('交易提交失败')
  }
}

// ============ 调成本弹窗 ============
const showCostDialog = ref(false)
const costFormData = ref({ amount: '', profit: '' })
// [FIX] 弹窗打开时预取最新净值，用于「预计份额」实时预览，避免用户把「新增金额」误当成「调后总市值」录入
const costBasisNetValue = ref(0)
const costBasisLoading = ref(false)
function openCostDialog() {
  closeActionBar()
  const holding = selectedFundForAction.value
  if (!holding) return showToast('暂未持有该基金')
  costFormData.value = {
    amount: (holding.marketValue || holding.shares * holding.currentValue || 0).toString(),
    profit: (holding.profit !== undefined ? holding.profit : (holding.currentValue && holding.buyNetValue ? (holding.currentValue - holding.buyNetValue) * holding.shares : 0)).toString()
  }
  // 预取最新净值（nav 口径）供预览；失败不影响提交（提交时再拉一次）
  costBasisLoading.value = true
  costBasisNetValue.value = 0
  fetchFundAccurateData(holding.code, holding.isQDII, true)
    .then((acc: any) => { if (acc && acc.nav > 0) costBasisNetValue.value = acc.nav })
    .catch(() => {})
    .finally(() => { costBasisLoading.value = false })
  showCostDialog.value = true
}
// [FIX] 实时预览：调后总市值 ÷ 最新净值 = 预计份额。让用户录入前就能核对份额是否对得上
const costPreviewShares = computed(() => {
  const mv = parseFloat(costFormData.value.amount)
  if (!mv || mv <= 0 || costBasisNetValue.value <= 0) return null
  return mv / costBasisNetValue.value
})
async function submitCostAdjust() {
  const holding = selectedFundForAction.value
  if (!holding) return
  // 从 store 拿最新状态，避免 selectedFundForAction 是陈旧快照
  const cur = holdingStore.holdings.find((h) => h.code === holding.code)
  const base = cur || holding as any
  const marketValue = parseFloat(costFormData.value.amount)
  const profit = parseFloat(costFormData.value.profit)
  if (!marketValue || marketValue <= 0) return showToast('请输入有效的持仓市值')
  if (isNaN(profit)) return showToast('请输入有效的持仓收益')
  showLoadingToast({ message: '获取最新净值...', forbidClick: true })
  try {
    let latestNetValue: number | null = null
    let latestDate = ''
    const accurate = await fetchFundAccurateData(base.code, base.isQDII, true)
    // [FIX] 份额换算用「最新公布的净值（nav）」，与 Home / Detail 两个入口保持一致。
    // [WHY] 支付宝等平台展示的持仓市值 / 持仓收益都基于「昨日净值」，用户手动录入的市值、收益
    //       也是按昨日净值口径来的；用 nav 反推份额，才能和支付宝手里实际持有的份额对上。
    //       用 currentValue（今天估值 / 今天净值）算出的份额会和支付宝对不上（用户明确：用今天的值换算「和支付宝不一样」）。
    if (accurate && accurate.nav > 0) {
      latestNetValue = accurate.nav
      latestDate = accurate.navDate || ''
    } else if (accurate && accurate.currentValue > 0) {
      // 兜底：极少数 nav 取不到时退化为用 currentValue
      latestNetValue = accurate.currentValue
      latestDate = accurate.navDate || accurate.estimateTime || ''
    }
    if (!latestNetValue) {
      const r = await fetchLatestNetValue(base.code)
      if (r && r.netValue > 0) { latestNetValue = r.netValue; latestDate = r.date }
    }
    if (!latestNetValue) { closeToast(); return showToast('获取最新净值失败') }
    const newShares = marketValue / latestNetValue
    // [市值排查] 仅当开关打开时才追踪
    if (COST_ADJUST_TRACE && base.code === COST_ADJUST_TRACE_CODE) console.log('[COST-ADJUST][submit]', base.code, 'marketValue=', marketValue, 'profit=', profit, 'latestNetValue=', latestNetValue, 'newShares=', newShares.toFixed(2))
    const costNetValue = newShares > 0 ? (marketValue - profit) / newShares : latestNetValue
    const addedGain = ((latestNetValue - costNetValue) / costNetValue) * 100
    holdingStore.addOrUpdateHolding({
      code: base.code, name: base.name, buyNetValue: costNetValue, shares: newShares,
      buyDate: base.buyDate, holdingDays: base.holdingDays,
      industrySectors: base.industrySectors, source: base.source,
      isQDII: base.isQDII, createdAt: base.createdAt,
      currentValue: latestNetValue, addedGain, marketValue, profit,
      // [FIX] 把这次编辑用的净值日期 / 是否净值 / 是否已更新一并落盘。
      //       否则 valueDate 停留在旧值 → 下次刷新判定「手上净值不是当前这期」→ 走慢路径
      //       用今天实时值重算 marketValue/profit，把刚录入的市值/收益覆盖掉，看起来像「没保存 / 份额没加上」。
      //       落盘最新 navDate 后，净值已公布的常见场景 valueDate=今天 → 快路径直接复用、原样保留本次编辑。
      valueDate: latestDate,
      isNav: true,
      isUpdated: true
    })
    const saved = holdingStore.holdings.find((h: any) => h.code === base.code)
    // [市值排查] 仅当开关打开时才追踪
    if (COST_ADJUST_TRACE && base.code === COST_ADJUST_TRACE_CODE) console.log('[COST-ADJUST][after-save]', base.code, 'shares=', saved?.shares, 'marketValue=', saved?.marketValue, 'valueDate=', saved?.valueDate, 'isNav=', saved?.isNav, 'isUpdated=', saved?.isUpdated)
    closeToast()
    showToast({ message: `成本已更新，份额 ${newShares.toFixed(2)}，成本净值 ${costNetValue.toFixed(4)}`, duration: 2500 })
    showCostDialog.value = false
    selectedFundForAction.value = null
  } catch (e) {
    closeToast(); showToast('调整失败')
  }
}

// ============ 来源弹窗 ============
const showSourceDialog = ref(false)
const sourceFormData = ref({ source: '' as string, isQDII: false })
function openSourceDialog() {
  closeActionBar()
  const holding = selectedFundForAction.value
  if (!holding) return
  sourceFormData.value = { source: holding.source || '', isQDII: holding.isQDII || false }
  showSourceDialog.value = true
}
function submitSourceChange() {
  const holding = selectedFundForAction.value
  if (!holding) return
  const cur = holdingStore.holdings.find(h => h.code === holding.code)
  if (cur) {
    cur.source = sourceFormData.value.source.trim() || undefined
    cur.isQDII = sourceFormData.value.isQDII
    holdingStore.addOrUpdateHolding(cur)
    showToast('已更新')
  }
  showSourceDialog.value = false
  selectedFundForAction.value = null
}

// ============ AI追踪添加弹窗 ============
type NewRecord = { date: string; sellCode: string; sellName: string; buyCode: string; buyName: string }
const showAddModal = ref(false)
const newRecord = ref<NewRecord>({ date: '', sellCode: '', sellName: '', buyCode: '', buyName: '' })
function resetNewRecord() {
  newRecord.value = { date: '', sellCode: '', sellName: '', buyCode: '', buyName: '' }
}

function getSnapshotDate(info: { isNav?: boolean; navDate?: string; estimateTime?: string }, fallback: string): string {
  if (info.isNav && info.navDate) return info.navDate
  const estimateDate = info.estimateTime?.slice(0, 10)
  return estimateDate || fallback
}

function openAddAITrackingDialog() {
  closeActionBar()
  resetNewRecord()
  const h = selectedFundForAction.value
  if (h) {
    newRecord.value.sellCode = h.code
    newRecord.value.sellName = h.name
    newRecord.value.date = getCalendarDateStr()
  }
  showAddModal.value = true
}
async function fetchFundInfoForAIT(type: 'sell' | 'buy') {
  const code = type === 'sell' ? newRecord.value.sellCode : newRecord.value.buyCode
  if (!code) return
  try {
    const info = await fetchFundAccurateData(code)
    if (info) {
      if (type === 'sell') newRecord.value.sellName = info.name
      else newRecord.value.buyName = info.name
    }
  } catch {}
}
async function confirmAddRecord() {
  if (!newRecord.value.sellCode || !newRecord.value.buyCode) {
    showToast({ message: '请填写基金代码', duration: 2000 }); return
  }
  showLoadingToast('添加中...')
  try {
    let sellName = newRecord.value.sellName, buyName = newRecord.value.buyName
    let sellNav = 0, buyNav = 0, sellNavEstimated = false, buyNavEstimated = false
    let sellNavDate = '', buyNavDate = ''
    const targetDate = newRecord.value.date || getCalendarDateStr()
    if (newRecord.value.date) {
      const days = Math.ceil((Date.now() - new Date(newRecord.value.date).getTime()) / 86400000) + 10
      const [sellH, buyH] = await Promise.all([
        fetchNetValueHistoryFast(newRecord.value.sellCode, days),
        fetchNetValueHistoryFast(newRecord.value.buyCode, days)
      ])
      const sr = sellH.records?.find((r: any) => r.date === newRecord.value.date)
      const br = buyH.records?.find((r: any) => r.date === newRecord.value.date)
      if (sr && br) {
        sellName = sellName || newRecord.value.sellCode
        buyName = buyName || newRecord.value.buyCode
        sellNav = sr.netValue; buyNav = br.netValue
        sellNavEstimated = false; buyNavEstimated = false
        sellNavDate = newRecord.value.date; buyNavDate = newRecord.value.date
      } else {
        const [si, bi] = await Promise.all([
          fetchFundAccurateData(newRecord.value.sellCode, false, true),
          fetchFundAccurateData(newRecord.value.buyCode, false, true)
        ])
        if (si && si.currentValue > 0) {
          sellName = si.name; sellNav = si.currentValue
          sellNavEstimated = !si.isNav
          sellNavDate = getSnapshotDate(si, newRecord.value.date)
        }
        else { closeToast(); showToast('获取卖出基金信息失败'); return }
        if (bi && bi.currentValue > 0) {
          buyName = bi.name; buyNav = bi.currentValue
          buyNavEstimated = !bi.isNav
          buyNavDate = getSnapshotDate(bi, newRecord.value.date)
        }
        else { closeToast(); showToast('获取买入基金信息失败'); return }
      }
    } else {
      const [si, bi] = await Promise.all([
        fetchFundAccurateData(newRecord.value.sellCode),
        fetchFundAccurateData(newRecord.value.buyCode)
      ])
      if (si && si.currentValue > 0) {
        sellName = si.name; sellNav = si.currentValue
        sellNavEstimated = !si.isNav
        sellNavDate = getSnapshotDate(si, targetDate)
      }
      else { closeToast(); showToast('获取卖出基金信息失败'); return }
      if (bi && bi.currentValue > 0) {
        buyName = bi.name; buyNav = bi.currentValue
        buyNavEstimated = !bi.isNav
        buyNavDate = getSnapshotDate(bi, targetDate)
      }
      else { closeToast(); showToast('获取买入基金信息失败'); return }
    }
    aiTrackingStore.addRecord({
      sellCode: newRecord.value.sellCode, sellName, sellNav, sellNavEstimated, sellNavDate,
      buyCode: newRecord.value.buyCode, buyName, buyNav, buyNavEstimated, buyNavDate, date: targetDate
    })
    closeToast()
    showToast({ message: '已添加到 AI 追踪', duration: 2000 })
    showAddModal.value = false
    resetNewRecord()
  } catch (e) { closeToast(); showToast('添加失败') }
}

// ============ 工具函数 ============
function fmtMoney(v: number) {
  if (Math.abs(v) >= 10000) return (v / 10000).toFixed(2) + '万'
  return Math.round(v).toString()
}
function fmtPct(v: number) {
  return (v >= 0 ? '+' : '') + v.toFixed(2) + '%'
}
// QD 占比等"占比/比例"用，不带正负号（与涨跌幅的 + 区分）
function fmtRatio(v: number) {
  return v.toFixed(1) + '%'
}
function fmtIndexPct(v: number) {
  return (v >= 0 ? '+' : '') + v.toFixed(2) + '%'
}

// AI追踪辅助
function getTrackDiff(r: any) {
  return (r.buyChange || 0) - (r.sellChange || 0)
}
function getTrackSuccess(r: any) {
  return !isConversionSameDay(r) && (r.buyChange || 0) >= (r.sellChange || 0)
}
function getTrackStatusClass(r: any) {
  if (isConversionSameDay(r)) return ''
  return getTrackSuccess(r) ? 'success' : 'fail'
}
function getTrackChangeClass(r: any, type: 'sell' | 'buy') {
  if (isConversionSameDay(r)) return ''
  const value = type === 'sell' ? (r.sellChange || 0) : (r.buyChange || 0)
  return value >= 0 ? 'up' : 'down'
}
// [TEMP-DISABLED] AI 交易分析相关信号辅助函数（随模块一起隐藏）
// function getSignalIcon(signal: string) {
//   const map: Record<string, string> = { take_profit: '🎯', buy_back: '🔄', cut_loss: '🛑', add_on_dip: '📉', observe: '👀' }
//   return map[signal] || '⚪'
// }
// function getSignalLabel(signal: string) {
//   const map: Record<string, string> = { take_profit: '止盈', buy_back: '回补', cut_loss: '止损', add_on_dip: '补仓', observe: '观察' }
//   return map[signal] || '观望'
// }
// // 根据基金 code 查找 AI 交易信号
// function getFundSignal(fundCode: string) {
//   return aiAnalysis.value.signals?.find((s: any) => s.fundCode === fundCode)
// }

// 净/估标签：某基金当天是否已更新净值（liveFundData.isNav）
function navTagOf(code: string): '净' | '估' {
  return liveFundData.value.get(code)?.isNav ? '净' : '估'
}

// AI追踪模块用：把 liveFundData 转成「按 code 查 isNav」的兜底表，传给 <FundName> 判断状态色
const aiLiveIsNavMap = computed(() => {
  const m = new Map<string, { isNav?: boolean }>()
  liveFundData.value.forEach((v: any, code: string) => m.set(code, { isNav: v.isNav }))
  return m
})
</script>

<template>
  <div class="panorama-dashboard">
    <!-- ========== 顶部状态栏 ========== -->
    <header class="top-bar">
      <div class="top-left">
        <span class="logo-dot"></span>
        <span class="top-title">AI 百万实盘</span>
      </div>

      <div class="top-stats">
        <div class="stat-block cash-block">
          <span class="stat-label">现金余额</span>
          <span class="stat-value">{{ fmtMoney(totalCash) }}</span>
        </div>
        <div class="stat-block" :class="isWeekend ? 'closed' : (totalStats.todayProfit >= 0 ? 'up' : 'down')">
          <span class="stat-label">总市值</span>
          <span class="stat-value">{{ fmtMoney(totalStats.marketValue) }}</span>
        </div>
        <div class="stat-block" :class="isWeekend ? 'closed' : (totalStats.todayProfit >= 0 ? 'up' : 'down')">
          <span class="stat-label">今日盈亏</span>
          <span class="stat-value">{{ isWeekend ? '休市' : fmtMoney(totalStats.todayProfit) }}</span>
        </div>
        <div class="stat-block" :class="isWeekend ? 'closed' : (totalStats.profitPercent >= 0 ? 'up' : 'down')">
          <span class="stat-label">利润率</span>
          <span class="stat-value">{{ isWeekend ? '休市' : fmtPct(totalStats.profitPercent) }}</span>
        </div>
        <!-- QD占比 / 定投概览（利润率 与 交易状态 之间，纵向窄列布局，横向不占空间） -->
        <div class="qd-dca-panel">
          <div class="qd-dca-total">
            <span class="qd-dca-total-label">QD占比</span>
            <span class="qd-dca-total-value">{{ fmtRatio(qdTotal.pct) }}</span>
            <span class="qd-dca-total-sub">QD市值 {{ fmtMoney(qdTotal.qdMv) }}</span>
          </div>
          <div class="qd-dca-sep"></div>
          <div class="qd-dca-accounts">
            <div
              v-for="a in qdDcaStats"
              :key="a.key"
              class="qd-dca-acc"
              :class="{ 'no-dca': a.planCount === 0 }"
              :title="`${a.label}：QD市值 ${fmtMoney(a.qdMv)} / 市值 ${fmtMoney(a.mv)}（占 ${fmtRatio(a.qdPct)}）；日均定投 ¥${Math.round(a.dailyRate)}，按当前现金可投 ${a.daysRemaining === Infinity ? '∞' : a.daysRemaining} 天`"
            >
              <img class="qd-dca-acc-icon" :src="a.icon" :alt="a.label" @error="onLogoError" />
              <template v-if="a.planCount > 0">
                <span class="qd-dca-acc-dca">定投 ¥{{ Math.round(a.dailyRate) }}/天</span>
                <span class="qd-dca-acc-days">可投 {{ a.daysRemaining === Infinity ? '∞' : a.daysRemaining }}天</span>
              </template>
              <span class="qd-dca-acc-dca none" v-else>未设定投</span>
            </div>
          </div>
        </div>
        <div class="stat-block trading-status" :class="tradingStatus.class">
          <span class="stat-label">交易状态</span>
          <span class="stat-value"><span class="live-dot"></span>{{ tradingStatus.text }}</span>
          <span class="stat-sub">{{ tradingStatus.sub }}</span>
        </div>
      </div>

      <div class="top-indices" v-if="indices.length > 0">
        <template v-for="idx in indices.slice(0, 6)" :key="idx.code">
          <div 
            class="index-tile"
          :class="[
            idx.changePercent >= 0 ? 'up' : 'down',
            { clickable: INDEX_TIMESHARE_ENABLED && !!getIndexSecid(idx.code), active: INDEX_TIMESHARE_ENABLED && selectedIndex?.code === idx.code }
          ]"
            @click="selectIndex(idx)"
          >
            <span class="index-name">{{ idx.name }}</span>
            <span class="index-value">{{ idx.current.toFixed(2) }}</span>
            <span class="index-pct">{{ fmtIndexPct(idx.changePercent) }}</span>
          </div>
          <!-- 点击 A 股指数后，在它右侧插入同尺寸分时示意图方块 -->
          <div
            v-if="INDEX_TIMESHARE_ENABLED && selectedIndex && selectedIndex.code === idx.code"
            class="index-timeshare-mini"
            :class="idx.changePercent >= 0 ? 'up' : 'down'"
          >
            <IndexTimeShareChart
              compact
              :points="timeShare ? timeShare.points : []"
              :pre-close="idx.current > 0 ? idx.current / (1 + idx.changePercent / 100) : 0"
              :loading="timeShareLoading"
            />
            <button class="its-mini-close" @click.stop="selectedIndex = null; timeShare = null" title="收起">✕</button>
          </div>
        </template>
      </div>

      <div class="top-right">
        <!-- 第一行：深浅 · 备份组 · 底部导航开关 -->
        <div class="top-row top-row-1">
          <!-- 主题切换（与 Holding 持仓页面同款，自带连接分段样式） -->
          <div class="theme-toggle">
            <span
              class="theme-toggle-btn"
              :class="{ active: themeStore.actualTheme === 'light' }"
              @click="themeStore.setTheme('light')"
            >浅</span>
            <span
              class="theme-toggle-btn"
              :class="{ active: themeStore.actualTheme === 'dark' }"
              @click="themeStore.setTheme('dark')"
            >深</span>
          </div>

          <!-- 备份 / 云备份 / 云恢复：连接成一段（与「我的持仓」页共用同一套逻辑） -->
          <div class="seg top-backup-seg">
            <BackupActions
              class="top-backup-actions"
              :show-local-restore="false"
              button-class="top-text-btn"
              @restored="() => refreshAll(true)"
            />
          </div>

          <button
            class="top-icon-btn"
            :class="{ 'is-on': tabbarForceShow }"
            @click="toggleTabbar"
            :title="tabbarForceShow ? '隐藏底部导航' : '显示底部导航'"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <rect x="3" y="4" width="18" height="16" rx="2"/>
              <path d="M3 15h18"/>
            </svg>
          </button>
        </div>

        <!-- 第二行：时钟 · 操作组(星标/自动刷新/刷新) · 倒计时 -->
        <div class="top-row top-row-2">
          <span class="clock">{{ currentTime }}</span>
          <div class="seg top-actions">
            <button class="seg-btn" @click="openStarKLine" title="星标K线">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>
              </svg>
            </button>
            <button
              class="seg-btn auto-refresh-toggle"
              :class="{ 'is-on': autoRefreshEnabled }"
              @click="toggleAutoRefresh"
              :title="autoRefreshEnabled ? '关闭自动刷新' : '开启自动刷新'"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M21 12a9 9 0 1 1-2.64-6.36"/>
                <polyline points="21 3 21 9 15 9"/>
              </svg>
            </button>
            <button class="seg-btn refresh-btn" :class="{ spinning: refreshing }" @click="() => refreshAll(true)" :disabled="refreshing" title="手动刷新">↻</button>
          </div>
          <span class="refresh-countdown" :class="{ off: !autoRefreshEnabled }">
            {{ autoRefreshEnabled ? countdown + 's' : '已停' }}
          </span>
        </div>
      </div>
    </header>

    <!-- ========== 主区域：4 列布局（可拖拽调整宽度） ========== -->
    <main class="main-grid" ref="mainGridRef">
      <!-- ========== 左列：Portfolio ========== -->
      <section class="col col-portfolio" :style="colStyle(0)">
        <div class="panel-header">
          <span class="panel-title">💼 Portfolio 持仓</span>
          <span class="panel-sub">共 {{ totalStats.count }} 只 · 市值 {{ fmtMoney(totalStats.marketValue) }}</span>
          <!-- [WHAT] 定投入口 + 今日状态合并为一个紫色按钮：点击在新 tab 打开定投管理页（/dca）。
               [WHY] 用户要求定投按钮与「已执行」合并成一个，不分开两个。
               文字：今天有扣款(done>0)→「定投·已执行N」，否则→「定投·未执行」；右侧紧跟 云端/本地 徽标（无间距）。 -->
          <button
            class="panel-dca-btn"
            :title="dcaTodayStat.cloud ? '云端协调已开启（跨设备只扣一次）· 点击打开定投管理' : '本地模式（未配置云端 Token，无跨设备去重）· 点击打开定投管理'"
            @click="openDCATab"
          >
            <span class="dca-icon">📅</span>
            <span class="pdca-text">{{ dcaTodayStat.done > 0 ? '定投·已执行' + dcaTodayStat.done : '定投·未执行' }}</span>
            <span class="panel-dca-cloud-inline" :class="dcaTodayStat.cloud ? 'on' : 'off'">
              {{ dcaTodayStat.cloud ? '云端' : '本地' }}
            </span>
            <span
              v-if="dcaTodayStat.synced"
              style="margin-left:6px;font-size:13px;color:#52c41a;opacity:.95;font-weight:700"
              title="今日已同步：云端协调已处理完成，自动刷新不再请求云端 gist"
            >✓</span>
          </button>
          <!-- 更新进度 -->
          <div class="update-progress" :class="[updateProgress.class, { 'in-trading': tradingSession === 'morning' || tradingSession === 'afternoon' }]">
            <!-- 交易中：绿点呼吸 + 文字 -->
            <template v-if="tradingSession === 'morning' || tradingSession === 'afternoon'">
              <span class="up-live-dot"></span>
              <span class="update-progress-text">{{ updateProgress.text }}</span>
            </template>
            <!-- 非交易中：进度条 + 文字 -->
            <template v-else>
              <div class="update-progress-bar">
                <div class="update-progress-fill" :style="{ width: updateProgress.percent + '%' }"></div>
              </div>
              <span class="update-progress-text">{{ updateProgress.text }}</span>
            </template>
          </div>
        </div>

        <div class="col-scroll">
          <!-- [WHAT] 账户区块：按住标题左侧 ⋮⋮ 手柄上下拖 → 换顺序（高度不再单独限制，区块按内容自适应、整列滚动） -->
          <template v-for="(acc, accIdx) in accountSections" :key="acc.key">
            <div
              class="account-block"
              :class="[acc.cls, { 'is-dragging': draggingAccount === acc.key, 'is-last': accIdx === accountSections.length - 1 }]"
              :data-account="acc.key"
            >
              <div class="account-header">
                <span
                  class="account-drag-handle"
                  title="按住拖动，调整账户上下顺序"
                  @pointerdown="onAccountHandleDown($event, acc.key)"
                >&#8942;&#8942;</span>
                <img v-if="acc.icon" :src="acc.icon" class="account-icon" />
                <span v-else class="account-icon-fallback">{{ acc.fallback }}</span>
                <span
                  v-if="acc.key !== 'other'"
                  class="account-cash"
                  title="点击编辑现金余额"
                  @click.stop="openCashEdit(acc.key, acc.label)"
                >
                  <span class="account-cash-icon">💰</span>{{ fmtMoney(getAccountCash(acc.key)) }}
                </span>
                <!-- [WHAT] 现金图标右侧的持仓占比进度条：轨道=总仓位(现金+市值)，填充=持仓市值，空白=闲置现金 -->
                <div
                  v-if="acc.totalPosition > 0"
                  class="account-position"
                  :title="`持仓占比 ${fmtPct(acc.posPct)} · 市值 ${fmtMoney(acc.stats.marketValue)} / 总仓位 ${fmtMoney(acc.totalPosition)}（含现金 ${fmtMoney(acc.cash)}）`"
                >
                  <div class="pos-track">
                    <div class="pos-fill" :style="{ width: acc.posPct + '%' }"></div>
                  </div>
                  <span class="pos-label">{{ Math.round(acc.posPct) + '%' }}</span>
                  <span class="pano-qd-badge" :title="`QDII 占比 ${fmtRatio(acc.qdPct)}`">QD {{ fmtRatio(acc.qdPct) }}</span>
                </div>
                <span v-else class="account-position-empty">—</span>
                <!-- [WHAT] 当日收益曲线：画在持仓进度条和市值之间，小示意图
                     base = 昨日市值（= 当前市值 - 当日盈亏），用于在老采样点缺 a 金额字段时由收益率反推盈亏金额
                     [DISABLED] 暂时隐藏（ACCOUNT_RETURN_CURVE_ENABLED = false），恢复时改回 true 即可 -->
                <AccountReturnCurve
                  v-if="ACCOUNT_RETURN_CURVE_ENABLED"
                  :account-key="acc.key"
                  :base="Math.max(0, (acc.stats.marketValue || 0) - (acc.stats.todayProfit || 0))"
                />
                <div class="account-spacer"></div>
                <span
                  class="account-return-badge"
                  :class="acc.holdingReturnRate >= 0 ? 'up' : 'down'"
                  :title="`账户持仓收益率 ${fmtPct(acc.holdingReturnRate)}`"
                >{{ (acc.holdingReturnRate >= 0 ? '+' : '') + acc.holdingReturnRate.toFixed(2) + '%' }}</span>
                <span class="account-stat">{{ fmtMoney(acc.stats.marketValue) }}</span>
                <span
                  v-if="acc.key !== 'other'"
                  class="account-profit"
                  :class="isWeekend ? 'closed' : (acc.stats.todayProfit >= 0 ? 'up' : 'down')"
                >{{ isWeekend ? '' : (acc.stats.todayProfit >= 0 ? '+' : '') + fmtMoney(acc.stats.todayProfit) }}</span>
                <span
                  class="account-pct"
                  :class="isWeekend ? 'closed' : (acc.stats.profitPercent >= 0 ? 'up' : 'down')"
                >
                  {{ isWeekend ? '休市' : fmtPct(acc.stats.profitPercent) }}
                </span>
              </div>
              <div class="fund-mini-grid">
                <div class="fund-grid-scroll">
                  <div
                    v-for="fund in acc.funds"
                    :key="fund.code"
                    class="fund-mini-card"
                    @click="goDetail(fund.code)"
                    @touchstart="handleCardTouchStart($event, fund)"
                    @touchend="handleCardTouchEnd"
                    @touchmove="handleCardTouchMove"
                    @mousedown="handleCardMouseDown($event, fund)"
                    @mouseup="handleCardMouseUp"
                    @mousemove="handleCardMouseMove"
                  >
                    <!-- 今日涨幅徽章（绝对定位右上角，只这一个用绝对定位） -->
                    <span class="fm-today" :class="[fund.todayChange && parseFloat(fund.todayChange) >= 0 ? 'up' : 'down', { 'no-data': !fund.todayChange, 'flash': flashActive }]">
                      <span class="fm-today-arrow">{{ fund.todayChange && parseFloat(fund.todayChange) >= 0 ? '▲' : (fund.todayChange ? '▼' : '') }}</span>
                      {{ fund.todayChange ? fmtPct(parseFloat(fund.todayChange)) : '--' }}
                    </span>
                    <!-- 第一行：QD + 名称 + 星标 + 行业备注 -->
                    <div class="fm-row fm-row-top">
                      <span v-if="fund.isQDII" class="fm-qd-tag">QD</span>
                      <FundName :code="fund.code" :name="fund.name" :slice="8" @click.stop="openTopHoldings(fund, $event)" />
                      <span
                        class="fm-star"
                        :class="{ starred: isStarred(fund.code) }"
                        :title="isStarred(fund.code) ? '取消星标' : '加入星标K线'"
                        @click.stop="toggleStar(fund)"
                      >
                        <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
                          <path d="M12 2.5l2.95 6.06 6.6.96-4.77 4.65 1.13 6.58L12 17.97 6.09 20.75l1.13-6.58L2.45 9.52l6.6-.96z" />
                        </svg>
                      </span>
                      <span v-if="fund.industrySectors" class="fm-industry" :title="'行业：' + fund.industrySectors">{{ fund.industrySectors?.replace(/\n+/g, '·').trim() }}</span>
                    </div>
                    <!-- 第二行：code+估/净+估值(+评级+信号) 靠左，市值+累计 靠右 -->
                    <div class="fm-row fm-row-bottom">
                      <div class="fm-row-bottom-left">
                        <span class="fm-code">{{ fund.code }}</span>
                        <span class="fm-val-label" :class="liveFundData.get(fund.code)?.isNav ? 'is-nav' : 'is-est'">
                          {{ liveFundData.get(fund.code)?.isNav ? '净' : '估' }}
                        </span>
                        <span class="fm-value">{{ (fund.currentValue ?? 0).toFixed(3) }}</span>
                        <span v-if="fund.fundScore" class="fm-score" :class="'level-' + fund.fundScore.level">{{ fund.fundScore.level }}</span>
                        <!-- [TEMP-DISABLED] AI 交易信号图标（随 AI 交易分析模块一起隐藏）
                        <span
                          v-if="getFundSignal(fund.code)"
                          class="fm-ai-signal"
                          :class="'signal-' + getFundSignal(fund.code).signal"
                          :title="'AI建议：' + getSignalLabel(getFundSignal(fund.code).signal)"
                        >{{ getSignalIcon(getFundSignal(fund.code).signal) }}</span>
                        -->
                      </div>
                      <div class="fm-row-bottom-right">
                        <span class="fm-market">{{ fmtMoney((fund.currentValue ?? 0) * (fund.shares ?? 0)) }}</span>
                        <span
                          class="fm-added"
                          v-if="fund.addedGain !== undefined"
                          :class="fund.addedGain >= 0 ? 'up' : 'down'"
                        >
                          累计 {{ fund.addedGain >= 0 ? '+' : '' }}{{ fund.addedGain.toFixed(2) }}%
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </template>

          <div v-if="totalStats.count === 0" class="empty-hint">暂无持仓数据</div>
        </div><!-- /col-scroll -->
      </section>

      <!-- 拖拽分隔条 1：Portfolio | K线全景 -->
      <div
        class="col-resizer"
        :class="{ active: draggingResizer === 0 }"
        @mousedown="onResizerMouseDown($event, 0)"
        @touchstart="onResizerTouchStart($event, 0)"
      ><div class="col-resizer-handle"></div></div>

      <!-- ========== 第二列：K线全景（与独立星标页共用 StarKLinePanel） ========== -->
      <section class="col col-kline" :style="colStyle(1)">
        <div class="panel-block panel-block-kline">
          <!--
            [WHAT] 头部用 #toolbar 插槽顶掉组件自带工具条，标题/数量/基准/全屏/周期合成一行
            [WHAT] 复用页面自己的 liveFundData：估值/净值口径与持仓、交易记录一致，且不重复请求
            [WHAT] 不再有自己的刷新按钮：跟着页面右上角的 ↻ 走
          -->
          <StarKLinePanel
            ref="klinePanelRef"
            v-model:period="klinePeriod"
            :columns="2"
            color-scheme="auto"
            :live-data="liveFundData"
            :show-refresh="false"
            :show-market-value="false"
            :show-name-market-value="true"
            :show-update-status="true"
            open-in-new-tab
          >
            <template #toolbar="{ period, setPeriod, count, dailyProfit, qdiiOnly, toggleQdiiOnly }">
              <div class="panel-header">
                <span class="panel-title">⭐ 星标K线</span>
                <span class="panel-sub">{{ count }} 只</span>
                <span class="panel-profit" :class="dailyProfit >= 0 ? 'up' : 'down'">
                  {{ dailyProfit >= 0 ? '+' : '' }}{{ fmtMoney(dailyProfit) }}
                </span>
                <span class="panel-link" @click="openStarKLine">全屏 →</span>
                <button
                  class="kline-qdii-toggle"
                  :class="{ active: qdiiOnly }"
                  @click="toggleQdiiOnly"
                  title="点亮只看 QDII，熄灭只看其他"
                >
                  <span class="kline-qdii-dot"></span>
                  <span class="kline-qdii-label">QDII</span>
                </button>
                <div class="kline-seg">
                  <button
                    v-for="t in klinePeriodTabs"
                    :key="t.key"
                    class="kline-seg-btn"
                    :class="{ active: period === t.key }"
                    @click="setPeriod(t.key)"
                  >{{ t.label }}</button>
                </div>
              </div>
            </template>
          </StarKLinePanel>
        </div>
      </section>

      <!-- 拖拽分隔条 2：K线全景 | 量化观察 -->
      <div
        class="col-resizer"
        :class="{ active: draggingResizer === 1 }"
        @mousedown="onResizerMouseDown($event, 1)"
        @touchstart="onResizerTouchStart($event, 1)"
      ><div class="col-resizer-handle"></div></div>

      <!-- ========== 中列：策略分析 + 美区产业板块 + AI追踪 ========== -->
      <section class="col col-center" :style="colStyle(2)" ref="colCenterRef">
        <!-- 策略分析（R策略滚动分位版：当前 R 值、应有持仓、规则、最近切换） -->
        <div class="panel-block panel-block-strategy" :style="rowStyle(3, 0)">
          <StrategyAnalysisPanel :refresh-tick="strategyRefreshTick" :force-refresh-tick="strategyForceRefreshTick" />
        </div>

        <!-- 垂直拖拽分隔条：策略分析 | 美区产业 -->
        <div
          class="row-resizer"
          :class="{ active: draggingRowResizer?.col === 3 && draggingRowResizer?.index === 0 }"
          @mousedown="onRowResizerMouseDown($event, 3, 0)"
          @touchstart="onRowResizerTouchStart($event, 3, 0)"
        ><div class="row-resizer-handle"></div></div>

        <!-- 美区产业板块（简洁版，无涨跌统计） -->
        <div class="panel-block panel-block-us-sector" :style="rowStyle(3, 1)">
          <div class="panel-header">
            <span class="panel-title">🌎 北美产业</span>
            <span class="panel-sub" v-if="usSectorOverview">{{ usSectorOverview.updateTime }}</span>
            <span class="panel-link" @click="openUsSector">详情 →</span>
          </div>
          <div class="us-sector-grid" v-if="usSectorOverview && usSectorOverview.sectors.length > 0">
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
                :style="{ color: usSectorColor(sector.changePercent) }"
              >{{ sector.changePercent >= 0 ? '+' : '' }}{{ sector.changePercent.toFixed(2) }}%</div>
            </div>
          </div>
          <div v-else-if="usSectorLoading" class="empty-hint">加载中...</div>
          <div v-else class="empty-hint">暂无数据</div>
        </div>

        <!-- 垂直拖拽分隔条：美区产业 | 量化观察 -->
        <div
          class="row-resizer"
          :class="{ active: draggingRowResizer?.col === 3 && draggingRowResizer?.index === 1 }"
          @mousedown="onRowResizerMouseDown($event, 3, 1)"
          @touchstart="onRowResizerTouchStart($event, 3, 1)"
        ><div class="row-resizer-handle"></div></div>

        <!-- 量化观察（第三列最下面） -->
        <div class="panel-block panel-block-observe" :style="rowStyle(3, 2)">
          <div class="panel-header">
            <span class="panel-title">🔍 量化观察</span>
            <span class="panel-sub">{{ observeHoldings.length }} 只观察中</span>
          </div>
          <div class="observe-list" v-if="observeHoldings.length > 0">
            <div 
              v-for="fund in observeHoldings" 
              :key="fund.code"
              class="observe-row"
              @click="goDetail(fund.code)"
            >
              <div class="observe-name-wrap">
                <FundName :code="fund.code" :name="fund.name" :slice="10" class="observe-name" @click.stop="openTopHoldings(fund, $event)" />
                <span class="observe-code" :title="fund.code">{{ fund.code }}</span>
                <span v-if="fund.industrySectors" class="fm-industry observe-industry" :title="'行业：' + fund.industrySectors">{{ fund.industrySectors?.replace(/\n+/g, '·').trim() }}</span>
              </div>
              <span 
                class="observe-today"
                :class="fund.todayChange && parseFloat(fund.todayChange) >= 0 ? 'up' : 'down'"
              >
                {{ fund.todayChange ? fmtPct(parseFloat(fund.todayChange)) : '--' }}
              </span>
              <span 
                class="observe-added" 
                v-if="fund.addedGain !== undefined" 
                :class="fund.addedGain >= 0 ? 'up' : 'down'"
              >
                累{{ fund.addedGain >= 0 ? '+' : '' }}{{ fund.addedGain.toFixed(2) }}%
              </span>
            </div>
          </div>
          <div v-else class="empty-hint">暂无观察标的</div>
        </div>
      </section>

      <!-- 拖拽分隔条 3：量化观察 | AI追踪 -->
      <div
        class="col-resizer"
        :class="{ active: draggingResizer === 2 }"
        @mousedown="onResizerMouseDown($event, 2)"
        @touchstart="onResizerTouchStart($event, 2)"
      ><div class="col-resizer-handle"></div></div>

      <!-- ========== 右列：AI 追踪 + 交易记录（AI 交易分析暂隐藏） ========== -->
      <section class="col col-right" :style="colStyle(3)" ref="colRightRef">
        <!-- AI 追踪（第四列上半部分） -->
        <div class="panel-block panel-block-tracking" :style="rowStyle(4, 0)">
          <div class="panel-header">
            <span class="panel-title">🤖 AI 追踪</span>
            <span class="panel-sub">{{ aiTrackStats.success }}/{{ aiTrackStats.total }} 成功</span>
            <span class="panel-link" @click="goAITracking()">详情 →</span>
          </div>
          <div class="track-list" v-if="aiTrackRecords.length > 0">
            <div 
              v-for="record in aiTrackRecords" 
              :key="record.id"
              class="track-row"
              :class="getTrackStatusClass(record)"
            >
              <div class="track-funds">
                <FundName :code="record.sellCode" :name="record.sellName || record.sellCode" :slice="6" class="track-fund-name" :live-is-nav-map="aiLiveIsNavMap" />
                <span class="track-arrow">→</span>
                <FundName :code="record.buyCode" :name="record.buyName || record.buyCode" :slice="6" class="track-fund-name" :live-is-nav-map="aiLiveIsNavMap" />
                <span class="track-diff" :class="isConversionSameDay(record) ? '' : (getTrackSuccess(record) ? 'up' : 'down')">
                  {{ getTrackDiff(record) >= 0 ? '+' : '' }}{{ getTrackDiff(record).toFixed(2) }}%
                </span>
              </div>
              <div class="track-changes">
                <span class="track-change-item" :class="getTrackChangeClass(record, 'sell')">
                  卖 <span class="track-today-tag" :class="record.sellToday >= 0 ? 'up' : 'down'">{{ navTagOf(record.sellCode) }}{{ fmtPct(record.sellToday) }}</span>累{{ fmtPct(record.sellChange || 0) }}
                </span>
                <span class="track-change-item" :class="getTrackChangeClass(record, 'buy')">
                  买 <span class="track-today-tag" :class="record.buyToday >= 0 ? 'up' : 'down'">{{ navTagOf(record.buyCode) }}{{ fmtPct(record.buyToday) }}</span>累{{ fmtPct(record.buyChange || 0) }}
                </span>
              </div>
            </div>
            <div v-if="aiTrackRecords.length > 8" class="track-more">+{{ aiTrackRecords.length - 8 }} 调仓记录</div>
          </div>
          <div v-else class="empty-hint">暂无 AI 调仓记录</div>
        </div>

        <!-- [TEMP-DISABLED] AI 交易分析模块及上下分隔条（保留注释，需要时取消注释并恢复 col4 高度为 3 段）
        <div class="row-resizer"
          :class="{ active: draggingRowResizer?.col === 4 && draggingRowResizer?.index === 0 }"
          @mousedown="onRowResizerMouseDown($event, 4, 0)"
          @touchstart="onRowResizerTouchStart($event, 4, 0)"
        ><div class="row-resizer-handle"></div></div>

        <div class="panel-block panel-block-ai-analysis" :style="rowStyle(4, 1)">
          <div class="panel-header">
            <span class="panel-title">📊 AI 交易分析</span>
            <span class="panel-sub">{{ aiAnalysis.summary.totalTrades }} 笔交易</span>
            <span
              class="ai-signal-count"
              :class="{ 'has-signal': aiAnalysis.signals.length > 0 }"
              :title="`待处理信号 ${aiAnalysis.signals.length}`"
            >{{ aiAnalysis.signals.length }}</span>
            <span class="panel-link" @click="goTradeCenter()">详情 →</span>
          </div>

          <div class="ai-signal-list" v-if="aiAnalysis.signals.length > 0">
            <div 
              v-for="signal in aiAnalysis.signals.slice(0, 5)" 
              :key="signal.id"
              class="ai-signal-row"
              @click="router.push(`/detail/${signal.fundCode}`)"
            >
              <span class="signal-badge">{{ getSignalIcon(signal.signal) }} {{ getSignalLabel(signal.signal) }}</span>
              <span class="signal-name" :title="signal.fundName">{{ signal.fundName?.slice(0, 8) }}</span>
              <span class="signal-score" :class="signal.returnRate >= 0 ? 'up' : 'down'">
                {{ signal.returnRate >= 0 ? '+' : '' }}{{ signal.returnRate.toFixed(1) }}%
              </span>
            </div>
          </div>
          <div v-else class="ai-no-signal">✅ 暂无交易信号</div>
        </div>

        <div class="row-resizer"
          :class="{ active: draggingRowResizer?.col === 4 && draggingRowResizer?.index === 1 }"
          @mousedown="onRowResizerMouseDown($event, 4, 1)"
          @touchstart="onRowResizerTouchStart($event, 4, 1)"
        ><div class="row-resizer-handle"></div></div>
        -->

        <!-- 垂直拖拽分隔条：AI追踪 | 交易记录 -->
        <div
          class="row-resizer"
          :class="{ active: draggingRowResizer?.col === 4 && draggingRowResizer?.index === 0 }"
          @mousedown="onRowResizerMouseDown($event, 4, 0)"
          @touchstart="onRowResizerTouchStart($event, 4, 0)"
        ><div class="row-resizer-handle"></div></div>

        <!-- 交易记录（按基金分组，Trader 同款 UI） -->
        <div class="panel-block panel-block-trades" :style="rowStyle(4, 1)">
          <div class="panel-header">
            <span class="panel-title">📋 交易记录</span>
            <!-- 时间过滤下拉：按「交易日」而非自然日 -->
            <div class="trade-filter" @click.stop>
              <div class="trade-filter-btn" @click="toggleTradeFilterMenu">
                <span class="tf-label">{{ tradeFilterLabel }}</span>
                <span class="tf-arrow" :class="{ open: showTradeFilterMenu }">▾</span>
              </div>
              <div class="trade-filter-menu" v-if="showTradeFilterMenu" @click.stop>
                <div class="tf-item" :class="{ active: tradeFilter === 'all' }" @click="selectTradeFilter('all')">全部</div>
                <div class="tf-item" :class="{ active: tradeFilter === 'today' }" @click="selectTradeFilter('today')">今日</div>
                <div
                  class="tf-item tf-prev"
                  :class="{ active: tradeFilter === 'prev', disabled: !prevTradeDate }"
                  @click="prevTradeDate && selectTradeFilter('prev')"
                >
                  上一交易日
                  <span class="tf-hint" v-if="prevTradeDate">{{ prevTradeDate.date.slice(5) }} {{ prevTradeDate.weekday }}</span>
                </div>
                <div class="tf-item" :class="{ active: tradeFilter === 'recent3' }" @click="selectTradeFilter('recent3')">近3日</div>
                <div class="tf-divider" v-if="tradeDateStats.length > 0"></div>
                <div class="tf-scroll">
                  <div
                    v-for="d in tradeDateStats"
                    :key="d.date"
                    class="tf-item tf-date"
                    :class="{ active: tradeFilter === d.date }"
                    @click="selectTradeFilter(d.date)"
                  >
                    <span class="tf-date-str">{{ d.date.slice(5) }}</span>
                    <span class="tf-weekday">{{ d.weekday }}</span>
                    <span class="tf-count">{{ d.count }}条</span>
                  </div>
                </div>
              </div>
            </div>
            <span class="panel-sub">{{ filteredTrades.length }} 条 · {{ groupedTrades.length }} 只基金</span>
          </div>
          <div class="trade-list grouped" v-if="groupedTrades.length > 0">
            <div 
              v-for="group in groupedTrades" 
              :key="group.code"
              class="trade-fund-card"
              :class="{ 'is-cleared': group.isCleared }"
            >
              <div class="trade-fund-header" @click="goDetail(group.code)">
                <img :src="getFundLogoUrl(group.code)" class="trade-fund-logo" @error="onLogoError" />
                <img 
                  v-if="group.source && getSourceIconSrc(group.source)" 
                  :src="getSourceIconSrc(group.source)" 
                  class="trade-fund-source" 
                />
                <span class="trade-fund-name" :title="group.name">{{ group.name?.slice(0, 10) }}</span>
                <span class="trade-fund-code">{{ group.code }}</span>
                <span v-if="group.isCleared" class="trade-cleared-tag">已清仓</span>
              </div>
              <div class="trade-fund-items">
                <div
                  v-for="trade in group.trades"
                  :key="trade.id"
                  class="trade-item"
                  :class="trade.type"
                >
                  <span class="trade-type-badge" :class="trade.type">
                    {{ tradeTypeLabel(trade.type) }}
                  </span>
                  <span class="trade-date">{{ trade.date }}</span>
                  <span class="trade-amount">{{ trade.amount?.toFixed(0) }}元</span>
                  <span class="trade-nav" :class="{ 'is-estimate': trade.estimated }">
                    {{ trade.netValue?.toFixed(4) }}
                    <span class="nav-tag">{{ trade.estimated ? '估' : '净' }}</span>
                  </span>
                  <span 
                    class="trade-return" 
                    :class="(trade.postReturn ?? 0) >= 0 ? 'up' : 'down'"
                  >
                    {{ (trade.postReturn ?? 0) >= 0 ? '+' : '' }}{{ (trade.postReturn ?? 0).toFixed(2) }}%
                  </span>
                </div>
              </div>
            </div>
          </div>
          <div v-else class="empty-hint">暂无交易记录</div>
        </div>
      </section>
    </main>

    <!-- 交易过滤下拉：点击外部关闭 -->
    <div class="tf-overlay" v-if="showTradeFilterMenu" @click="showTradeFilterMenu = false"></div>

    <!-- 长按快捷操作条 -->
    <div
      v-if="showFundActionBar"
      class="fund-action-bar"
      :style="{
        top: actionBarPosition.top + 'px',
        left: actionBarPosition.left + 'px',
        width: actionBarPosition.width + 'px'
      }"
      @click.stop
    >
      <button class="action-bar-btn" @click="handleActionTrade">交易</button>
      <button class="action-bar-btn" @click="handleActionConvert">转换</button>
      <button class="action-bar-btn" @click="handleActionAdjust">调成本</button>
      <button class="action-bar-btn" @click="handleActionSource">来源</button>
      <button class="action-bar-btn delete" @click="handleActionDelete">删除</button>
    </div>

    <!-- 点击其他区域关闭 -->
    <div
      v-if="showFundActionBar"
      class="action-bar-overlay"
      @click="closeActionBar"
    ></div>

    <!-- 交易弹窗 -->
    <van-dialog
      v-model:show="showTradeDialog"
      :close-on-click-overlay="false"
      show-cancel-button
      class="pa-dialog"
    >
      <template #header>
        <div class="pa-dialog-header">
          <span>{{ selectedFundForAction?.name }} ({{ selectedFundForAction?.code }})</span>
          <span class="pa-dialog-close" @click="showTradeDialog = false">✕</span>
        </div>
      </template>
      <div class="pa-dialog-body">
        <div class="pa-type-switch">
          <div
            :class="['pa-type-btn', 'buy', { active: tradeFormData.type === 'buy' && !tradeFormData.isClear }]"
            @click="setTradeType('buy')"
          >加仓</div>
          <div
            :class="['pa-type-btn', 'sell', { active: tradeFormData.type === 'sell' && !tradeFormData.isClear }]"
            @click="setTradeType('sell')"
          >减仓</div>
          <div
            :class="['pa-type-btn', 'sell', { active: tradeFormData.isClear }]"
            @click="setTradeType('clear')"
          >清仓</div>
        </div>
        <div class="pa-field">
          <label>交易金额 (元)</label>
          <input v-model="tradeFormData.amount" type="number" :readonly="tradeFormData.isClear" :placeholder="tradeFormData.isClear ? '清仓金额自动带出' : '请输入金额'" />
        </div>
        <div class="pa-clear-ratio" v-if="tradeFormData.isClear">
          <span class="pa-clear-ratio-label">清仓比例</span>
          <div class="pa-clear-ratio-btns">
            <button
              type="button"
              v-for="r in CLEAR_RATIOS"
              :key="r.value"
              class="pa-clear-ratio-btn"
              :class="{ active: isClearRatioActive(r.value) }"
              @click="setClearRatio(r.value)"
            >{{ r.label }}</button>
          </div>
        </div>
        <div class="pa-field">
          <label>
            净值
            <span v-if="tradeFormData.isEstimate" class="pa-tag estimate">估值</span>
            <span v-else class="pa-tag nav">净值</span>
          </label>
          <input v-model="tradeFormData.netValue" type="number" step="0.0001" />
        </div>
        <div class="pa-field">
          <label>日期</label>
          <input v-model="tradeFormData.date" type="date" />
        </div>
        <div class="pa-info" v-if="tradeFormData.isClear">
          清仓份额：{{ (() => { const h = holdingStore.holdings.find(x => x.code === selectedFundForAction?.code); const total = h?.shares || 0; const ratio = tradeFormData.clearRatio || 1; const s = ratio >= 1 ? total : Math.round(total * ratio * 100) / 100; return s.toFixed(2) })() }} 份（{{ clearRatioLabel() }}）
        </div>
        <div class="pa-info" v-else-if="tradeFormData.amount && tradeFormData.netValue">
          预计份额：{{ (parseFloat(tradeFormData.amount) / parseFloat(tradeFormData.netValue)).toFixed(2) }} 份
        </div>
      </div>
      <div class="pa-dialog-footer">
        <button class="pa-btn cancel" @click="showTradeDialog = false">取消</button>
        <button class="pa-btn confirm" @click="submitTrade">确认{{ tradeFormData.isClear ? '清仓' : tradeTypeLabel(tradeFormData.type) }}</button>
      </div>
    </van-dialog>

    <!-- 现金余额编辑弹窗 -->
    <van-dialog
      v-model:show="cashEditDialog.open"
      :close-on-click-overlay="false"
      show-cancel-button
      class="pa-dialog"
    >
      <template #header>
        <div class="pa-dialog-header">
          <span>{{ cashEditDialog.label }} · 现金余额</span>
          <span class="pa-dialog-close" @click="closeCashEdit">✕</span>
        </div>
      </template>
      <div class="pa-dialog-body">
        <div class="pa-field">
          <label>现金余额 (元)</label>
          <input v-model="cashEditDialog.value" type="number" step="0.01" placeholder="请输入该账户现金余额" />
        </div>
        <div class="pa-info">
          持仓市值 {{ fmtMoney(getAccountCash(cashEditDialog.key)) }} + 现金 {{ fmtMoney(Number(cashEditDialog.value) || 0) }}
        </div>
      </div>
      <div class="pa-dialog-footer">
        <button class="pa-btn cancel" @click="closeCashEdit">取消</button>
        <button class="pa-btn confirm" @click="confirmCashEdit">保存</button>
      </div>
    </van-dialog>

    <!-- 调成本弹窗 -->
    <van-dialog
      v-model:show="showCostDialog"
      :close-on-click-overlay="false"
      show-cancel-button
      class="pa-dialog"
    >
      <template #header>
        <div class="pa-dialog-header">
          <span>调整成本</span>
          <span class="pa-dialog-close" @click="showCostDialog = false">✕</span>
        </div>
      </template>
      <div class="pa-dialog-body">
        <div class="pa-fund-info">{{ selectedFundForAction?.name }} ({{ selectedFundForAction?.code }})</div>
        <div class="pa-field">
          <label>调后持仓市值 (元)<span class="pa-sub">＝请输入支付宝上的最新总市值</span></label>
          <input v-model="costFormData.amount" type="number" step="0.01" />
        </div>
        <div class="pa-field">
          <label>累计收益 (元)</label>
          <input v-model="costFormData.profit" type="number" step="0.01" />
        </div>
        <div class="pa-hint">
          系统将自动获取最新净值，重新计算份额和成本净值。
        </div>
        <div class="pa-preview" v-if="costPreviewShares !== null">
          预计份额：<b>{{ costPreviewShares.toFixed(2) }}</b> 份
          <span class="pa-preview-sub">（调后市值 ÷ 最新净值 {{ costBasisNetValue.toFixed(4) }}）</span>
        </div>
        <div class="pa-preview pa-preview-loading" v-else-if="costBasisLoading">正在获取最新净值…</div>
      </div>
      <div class="pa-dialog-footer">
        <button class="pa-btn cancel" @click="showCostDialog = false">取消</button>
        <button class="pa-btn confirm" @click="submitCostAdjust">确认调整</button>
      </div>
    </van-dialog>

    <!-- 来源弹窗 -->
    <van-dialog
      v-model:show="showSourceDialog"
      :close-on-click-overlay="false"
      show-cancel-button
      class="pa-dialog"
    >
      <template #header>
        <div class="pa-dialog-header">
          <span>修改来源</span>
          <span class="pa-dialog-close" @click="showSourceDialog = false">✕</span>
        </div>
      </template>
      <div class="pa-dialog-body">
        <div class="pa-fund-info">{{ selectedFundForAction?.name }} ({{ selectedFundForAction?.code }})</div>
        <div class="pa-field">
          <label>账户来源</label>
          <div class="pa-radio-group">
            <label class="pa-radio">
              <input type="radio" v-model="sourceFormData.source" value="ali" /> 支付宝
            </label>
            <label class="pa-radio">
              <input type="radio" v-model="sourceFormData.source" value="TX" /> 腾讯
            </label>
            <label class="pa-radio">
              <input type="radio" v-model="sourceFormData.source" value="JD" /> 京东
            </label>
            <label class="pa-radio">
              <input type="radio" v-model="sourceFormData.source" value="observe" /> 量化观察
            </label>
            <label class="pa-radio">
              <input type="radio" v-model="sourceFormData.source" value="" /> 其他
            </label>
          </div>
        </div>
        <div class="pa-field pa-switch-field">
          <label>QDII 海外基金</label>
          <input type="checkbox" v-model="sourceFormData.isQDII" class="pa-switch" />
        </div>
      </div>
      <div class="pa-dialog-footer">
        <button class="pa-btn cancel" @click="showSourceDialog = false">取消</button>
        <button class="pa-btn confirm" @click="submitSourceChange">保存</button>
      </div>
    </van-dialog>

    <!-- AI追踪转换弹窗 -->
    <van-dialog
      v-model:show="showAddModal"
      :close-on-click-overlay="false"
      show-cancel-button
      class="pa-dialog"
    >
      <template #header>
        <div class="pa-dialog-header">
          <span>添加调仓记录</span>
          <span class="pa-dialog-close" @click="showAddModal = false">✕</span>
        </div>
      </template>
      <div class="pa-dialog-body">
        <div class="pa-field">
          <label>调仓日期（可选）</label>
          <input v-model="newRecord.date" type="date" />
        </div>
        <div class="pa-field">
          <label>卖出基金代码</label>
          <input v-model="newRecord.sellCode" placeholder="请输入基金代码" @blur="fetchFundInfoForAIT('sell')" />
          <div class="pa-fund-name-preview" v-if="newRecord.sellName">{{ newRecord.sellName }}</div>
        </div>
        <div class="pa-field">
          <label>买入基金代码</label>
          <input v-model="newRecord.buyCode" placeholder="请输入基金代码" @blur="fetchFundInfoForAIT('buy')" />
          <div class="pa-fund-name-preview" v-if="newRecord.buyName">{{ newRecord.buyName }}</div>
        </div>
      </div>
      <div class="pa-dialog-footer">
        <button class="pa-btn cancel" @click="showAddModal = false">取消</button>
        <button class="pa-btn confirm" @click="confirmAddRecord">添加</button>
      </div>
    </van-dialog>

    <!-- 前10大重仓股弹窗 -->
    <van-popup
      v-model:show="topHoldingsModal.open"
      position="center"
      round
      :style="{ width: '88%', maxWidth: '420px', background: 'var(--bg-secondary)' }"
    >
      <div class="pa-top-holdings">
        <div class="pa-th-header">
          <span>📈 前10重仓股票</span>
        </div>
        <div class="pa-th-fund-info">
          <span class="pa-th-fund-name">{{ topHoldingsModal.fund?.name }}</span>
          <span class="pa-th-fund-code">#{{ topHoldingsModal.fund?.code }}</span>
        </div>
        <div class="pa-th-grid" v-if="!topHoldingsModal.loading">
          <div
            v-for="(stock, idx) in topHoldingsModal.stocks"
            :key="stock.code || idx"
            class="pa-th-card"
          >
            <span class="pa-thc-name">{{ stock.name }}</span>
            <div class="pa-thc-bottom">
              <span
                v-if="stock.change !== null"
                class="pa-thc-change"
                :class="stock.change > 0 ? 'up' : stock.change < 0 ? 'down' : ''"
              >{{ stock.change > 0 ? '+' : '' }}{{ stock.change.toFixed(2) }}%</span>
              <span v-else class="pa-thc-change">--</span>
              <span class="pa-thc-weight">{{ stock.weight }}</span>
            </div>
          </div>
          <div v-if="topHoldingsModal.stocks.length === 0" class="pa-th-empty">
            暂无重仓股数据
          </div>
        </div>
        <div class="pa-th-loading" v-else>
          <van-loading size="24px">加载中...</van-loading>
        </div>
        <button class="pa-th-close" @click="topHoldingsModal.open = false">关闭</button>
      </div>
    </van-popup>

    <!-- 美区板块代表标的详情弹窗（居中，参考重仓股弹窗） -->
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
            :style="{ color: usSectorColor(usSectorDetailModal.sector.changePercent) }"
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
        </div>
        <button class="us-sd-close" @click="usSectorDetailModal.open = false">关闭</button>
      </div>
    </van-popup>
  </div>
</template>

<style scoped>
/* ============ 全局 ============ */
.panorama-dashboard {
  height: 100vh;
  display: flex;
  flex-direction: column;
  background: var(--bg-primary);
  color: var(--text-primary);
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
  overflow: hidden;
}

/* ============ 顶部状态栏 ============ */
.top-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 20px;
  background: linear-gradient(180deg, var(--bg-secondary) 0%, var(--bg-primary) 100%);
  border-bottom: 1px solid var(--border-light);
  flex-shrink: 0;
  flex-wrap: nowrap;
}

.top-left {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.logo-dot {
  width: 10px;
  height: 10px;
  background: linear-gradient(135deg, #f87171, #6366f1);
  border-radius: 50%;
  box-shadow: 0 0 8px rgba(248, 113, 113, 0.5);
}

.top-title {
  font-size: 15px;
  font-weight: 700;
  letter-spacing: 0.5px;
}

.top-stats {
  display: flex;
  gap: 20px;
}

.stat-block {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
}

.stat-label {
  font-size: 10px;
  color: var(--text-muted);
}

.stat-value {
  font-size: 16px;
  font-weight: 700;
  font-family: 'SF Mono', Consolas, monospace;
  font-variant-numeric: tabular-nums;
  display: flex;
  align-items: center;
  gap: 6px;
}

.stat-sub {
  font-size: 9px;
  color: var(--text-muted);
}

/* [WHAT] 现金余额块：与总市值同款上下布局，加一抹差异化底色便于一眼定位 */
.cash-block {
  padding: 2px 10px;
  border-radius: 6px;
  background: var(--bg-tertiary, rgba(99, 102, 241, 0.12));
  border: 1px solid var(--border-light);
}
.cash-block .stat-label { color: var(--primary-color, #6366f1); }
.cash-block .stat-value { color: var(--primary-color, #6366f1); }

.stat-block.up .stat-value,
.account-pct.up,
.account-profit.up,
.observe-today.up,
.observe-added.up,
.track-change-item.up,
.track-diff.up,
/* .signal-score.up, */
.trade-return.up,
.fm-today.up {
  color: var(--color-up) !important;
}

.stat-block.down .stat-value,
.account-pct.down,
.account-profit.down,
.observe-today.down,
.observe-added.down,
.track-change-item.down,
.track-diff.down,
/* .signal-score.down, */
.trade-return.down,
.fm-added.down,
.fm-today.down {
  color: var(--color-down) !important;
}

.stat-block.closed .stat-value,
.account-pct.closed,
.account-profit.closed {
  color: var(--text-secondary) !important;
}

.live-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--color-up);
  animation: pulse 2s infinite;
}

.trading-status.closed .live-dot { background: var(--text-muted); animation: none; }
.trading-status.noon .live-dot { background: #f0883e; }

/* ============ 账户头部：QDII 占比徽标（与手机版 QD 标签同款：白字紫底圆角） ============ */
.pano-qd-badge {
  display: inline-block;
  padding: 1px 5px;
  font-size: 10px;
  font-weight: 600;
  font-family: 'SF Mono', Consolas, monospace;
  color: #ffffff;
  background-color: #9333ea;
  border-radius: 8px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  flex-shrink: 0;
  line-height: 1.4;
}

/* ============ 顶栏 QD占比 / 定投概览模块 ============
   [WHAT] 插入在「利润率」与「交易状态」之间；高度与 stat-block 对齐，不额外撑高顶栏。 */
.qd-dca-panel {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 2px 12px;
  border-radius: 8px;
  background: var(--bg-tertiary, rgba(99, 102, 241, 0.08));
  border: 1px solid var(--border-light);
}
.qd-dca-total {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 1px;
  flex-shrink: 0;
}
.qd-dca-total-label {
  font-size: 10px;
  color: var(--text-muted);
}
.qd-dca-total-value {
  font-size: 16px;
  font-weight: 700;
  font-family: 'SF Mono', Consolas, monospace;
  font-variant-numeric: tabular-nums;
  color: #f0883e;
  line-height: 1.1;
}
.qd-dca-total-sub {
  font-size: 9px;
  color: var(--text-muted);
}
.qd-dca-sep {
  width: 1px;
  align-self: stretch;
  background: var(--border-light);
  margin: 2px 0;
}
.qd-dca-accounts {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.qd-dca-acc {
  display: flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
  line-height: 1.35;
}
.qd-dca-acc-icon {
  width: 15px;
  height: 15px;
  border-radius: 3px;
  object-fit: cover;
  flex-shrink: 0;
}
.qd-dca-acc-dca {
  font-size: 10px;
  color: var(--primary-color, #6366f1);
  font-variant-numeric: tabular-nums;
}
.qd-dca-acc-dca.none {
  color: var(--text-muted);
}
.qd-dca-acc-days {
  font-size: 10px;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
}

@keyframes pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.3; }
}

.top-indices {
  display: flex;
  gap: 8px;
  flex: 0 1 auto;
  justify-content: flex-start;
  min-width: 0;
  overflow: hidden;
}

.index-tile {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 4px 10px;
  border-radius: 6px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-light);
  min-width: 90px;
}

.index-tile.up { border-top: 2px solid var(--color-up); }
.index-tile.down { border-top: 2px solid var(--color-down); }

.index-name {
  font-size: 10px;
  color: var(--text-muted);
}

.index-value {
  font-size: 13px;
  font-weight: 600;
  font-family: 'SF Mono', Consolas, monospace;
}

.index-pct {
  font-size: 11px;
  font-weight: 600;
  font-family: 'SF Mono', Consolas, monospace;
}

.index-tile.up .index-value,
.index-tile.up .index-pct { color: var(--color-up); }
.index-tile.down .index-value,
.index-tile.down .index-pct { color: var(--color-down); }

.index-tile.clickable { cursor: pointer; transition: transform 0.15s, box-shadow 0.15s; }
.index-tile.clickable:hover { transform: translateY(-1px); box-shadow: 0 2px 8px rgba(0, 0, 0, 0.12); }
.index-tile.active { outline: 2px solid var(--primary-color, #6366f1); }

/* ============ 指数分时示意图（内联小方块） ============ */
.index-timeshare-mini {
  position: relative;
  display: flex;
  align-items: stretch;
  min-width: 110px;
  padding: 4px 8px;
  border-radius: 6px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-light);
  overflow: hidden;
}
.index-timeshare-mini.up { border-top: 2px solid var(--color-up); }
.index-timeshare-mini.down { border-top: 2px solid var(--color-down); }
.its-mini-close {
  position: absolute;
  top: -7px;
  right: -7px;
  width: 16px;
  height: 16px;
  line-height: 14px;
  text-align: center;
  border-radius: 50%;
  background: var(--bg-primary);
  border: 1px solid var(--border-light);
  color: var(--text-muted);
  font-size: 10px;
  cursor: pointer;
  padding: 0;
}
.its-mini-close:hover { color: var(--text-primary); }

/* ============ 顶部右侧：紧凑双行工具栏 ============ */
.top-right {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;            /* 两行之间的垂直间距 */
  flex-shrink: 0;
  margin-left: auto;
}
.top-row {
  display: flex;
  align-items: center;
  gap: 8px;            /* 逻辑分组之间的间距（组内按钮零间距、连接成段） */
}
/* 连接式分段控件：组内按钮共享 1px 边框、零内间距，仅两端圆角 */
.seg {
  display: inline-flex;
  align-items: stretch;
  border: 1px solid var(--border-light);
  border-radius: 6px;
  overflow: hidden;
  background: var(--bg-secondary);
}
.seg > * {
  height: 30px;
  min-width: 30px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-right: 1px solid var(--border-light);
  border-radius: 0;
  background: transparent;
  color: var(--text-primary);
  cursor: pointer;
  padding: 0;
  transition: all 0.15s;
}
.seg > :last-child {
  border-right: none;
}
.seg > :hover:not(.is-on) {
  background: var(--bg-tertiary);
  color: var(--primary-color);
}
.seg > .is-on {
  background: var(--primary-color);
  color: #fff;
}
.seg > .is-on:hover {
  background: var(--primary-color);
  color: #fff;
}
/* BackupActions 的 van-button 在 seg 内表现为连接的分段项（display:contents 让其成为 seg 直接子级） */
.top-backup-seg > .top-backup-actions {
  display: contents !important;
}
.top-backup-seg :deep(.van-button.top-text-btn) {
  height: 30px;
  padding: 0 10px;
  font-size: 12px;
  line-height: 1;
  border: none;
  border-right: 1px solid var(--border-light);
  border-radius: 0;
  background: transparent;
  color: var(--text-secondary);
  transition: all 0.15s;
}
.top-backup-seg :deep(.van-button.top-text-btn:last-child) {
  border-right: none;
}
.top-backup-seg :deep(.van-button.top-text-btn:hover) {
  background: var(--bg-tertiary);
  color: var(--primary-color);
}

/* 主题切换按钮（与 Holding.vue 同款，自带连接分段样式，高度与 .seg 对齐） */
.theme-toggle {
  display: flex;
  align-items: stretch;
  height: 30px;
  box-sizing: border-box;
  background: var(--bg-secondary);
  border-radius: 6px;
  overflow: hidden;
  border: 1px solid var(--border-light);
}

.theme-toggle-btn {
  display: flex;
  align-items: center;
  padding: 0 10px;
  font-size: 12px;
  color: var(--text-secondary);
  cursor: pointer;
  transition: all 0.2s;
  user-select: none;
}

.theme-toggle-btn.active {
  background: var(--primary-color);
  color: #fff;
  font-weight: 600;
}

.theme-toggle-btn:hover:not(.active) {
  color: var(--text-primary);
}

.clock {
  font-size: 16px;
  font-weight: 700;
  font-family: 'SF Mono', Consolas, monospace;
  font-variant-numeric: tabular-nums;
  color: var(--primary-color, #6366f1);
  line-height: 1;
}

/* [NOTE] 刷新按钮现已位于 .seg 分段控件内，边框/圆角/背景由 .seg 统一提供，这里只保留字形与旋转动画 */
.refresh-btn {
  min-width: 30px;
  font-size: 16px;
  color: var(--text-primary);
  cursor: pointer;
}
.refresh-btn.spinning { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }

/* [WHAT] 刷新按钮旁的「距下次自动刷新」倒计时 + 自动刷新开关 */
.refresh-countdown {
  font-size: 12px;
  font-family: 'SF Mono', Consolas, monospace;
  color: var(--text-secondary);
  min-width: 36px;
  text-align: center;
  user-select: none;
}
.refresh-countdown.off { opacity: 0.5; }
.auto-refresh-toggle.is-on {
  /* 复用 .top-icon-btn.is-on 的蓝色高亮（已开启） */
  color: #fff;
}

.top-icon-btn {
  width: 30px;
  height: 30px;
  border-radius: 6px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-light);
  color: var(--text-primary);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.2s;
}

.top-icon-btn:hover {
  background: var(--bg-tertiary);
  color: var(--primary-color);
}

/* [WHAT] 顶部图标按钮的「已开启」态（底部导航开关用） */
.top-icon-btn.is-on {
  background: var(--primary-color);
  border-color: var(--primary-color);
  color: #fff;
}

/* ============ 顶部备份按钮组 ============ */
/* [WHY] 按钮渲染在 BackupActions 子组件内部，父级 scoped 样式必须走 :deep 才够得着 */
.top-backup-actions :deep(.van-button.top-text-btn) {
  height: 30px;
  padding: 0 10px;
  font-size: 12px;
  line-height: 1;
  border-radius: 6px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-light);
  color: var(--text-secondary);
  transition: all 0.2s;
}

.top-backup-actions :deep(.van-button.top-text-btn:hover) {
  background: var(--bg-tertiary);
  border-color: var(--primary-color);
  color: var(--primary-color);
}

/* ============ 主区域 ============ */
.main-grid {
  flex: 1;
  display: flex;
  gap: 0;
  padding: 12px;
  min-height: 0;
  overflow: hidden;
}

.col {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  overflow: hidden;
}

/* ============ 列拖拽分隔条 ============ */
/* [注意] flex-basis 12px 必须和脚本里的 RESIZER_WIDTH 一致，否则最后一列会被挤出屏幕 */
.col-resizer {
  flex: 0 0 12px;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: col-resize;
  position: relative;
  z-index: 10;
}

.col-resizer-handle {
  width: 3px;
  height: 40px;
  border-radius: 2px;
  background: var(--border-light);
  transition: all 0.2s;
}

.col-resizer:hover .col-resizer-handle {
  height: 60px;
  width: 4px;
  background: var(--color-primary, #3b82f6);
}

.col-resizer.active .col-resizer-handle {
  height: 80%;
  width: 4px;
  background: var(--color-primary, #3b82f6);
  box-shadow: 0 0 8px rgba(59, 130, 246, 0.4);
}

/* ============ 列内模块垂直拖拽分隔条 ============ */
.row-resizer {
  flex: 0 0 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: row-resize;
  position: relative;
  z-index: 10;
}

.row-resizer-handle {
  width: 40px;
  height: 3px;
  border-radius: 2px;
  background: var(--border-light);
  transition: all 0.2s;
}

.row-resizer:hover .row-resizer-handle {
  width: 60px;
  height: 4px;
  background: var(--color-primary, #3b82f6);
}

.row-resizer.active .row-resizer-handle {
  width: 80%;
  height: 4px;
  background: var(--color-primary, #3b82f6);
  box-shadow: 0 0 8px rgba(59, 130, 246, 0.4);
}

/* ============ Panel 通用 ============ */
.panel-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  background: var(--bg-secondary);
  border-bottom: 1px solid var(--border-light);
  flex-shrink: 0;
}

.panel-title {
  font-size: 13px;
  font-weight: 700;
}

.panel-sub {
  font-size: 11px;
  color: var(--text-muted);
  margin-left: 4px;
}

/* 星标K线头部：当前这一屏（按 QDII 开关筛选后）所有基金的当日收益合计 */
.panel-profit {
  font-size: 11px;
  font-weight: 700;
  margin-left: 6px;
  font-variant-numeric: tabular-nums;
}
.panel-profit.up { color: var(--color-up, #f6465d); }
.panel-profit.down { color: var(--color-down, #0ecb81); }

.panel-link {
  margin-left: auto;
  font-size: 11px;
  color: var(--text-secondary);
  cursor: pointer;
  padding: 2px 6px;
  border-radius: 4px;
  transition: all 0.15s;
}

.panel-link:hover {
  color: var(--color-primary, #3b82f6);
  background: var(--bg-tertiary);
}

/* 更新进度条（与 Home.vue 统一） */
.update-progress {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: 10px;
  padding: 2px 8px;
  border-radius: 4px;
  flex-shrink: 0;
}

/* not-updated: 灰色（未开始） */
.update-progress.not-updated { color: var(--text-secondary); background: rgba(158,158,158,0.1); }
.update-progress.not-updated .update-progress-fill { background: var(--text-muted); }

/* updating: 绿色（更新中） */
.update-progress.updating { color: #4caf50; background: rgba(76,175,80,0.1); }
.update-progress.updating .update-progress-fill { background: #4caf50; }

/* 交易中：简化容器，呼吸绿点 */
.update-progress.in-trading {
  padding: 3px 10px;
  background: rgba(76,175,80,0.12);
  color: #4caf50;
  border-radius: 12px;
}
.up-live-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #4caf50;
  box-shadow: 0 0 0 0 rgba(76, 175, 80, 0.7);
  animation: breath-dot 1.8s ease-in-out infinite;
}
@keyframes breath-dot {
  0%, 100% { box-shadow: 0 0 0 0 rgba(76, 175, 80, 0.6); opacity: 1; }
  50% { box-shadow: 0 0 0 6px rgba(76, 175, 80, 0); opacity: 0.7; }
}

/* updated: 绿色（全部更新完） */
.update-progress.updated { color: #4caf50; background: rgba(76,175,80,0.1); }
.update-progress.updated .update-progress-fill { background: #4caf50; }

.update-progress.closed { color: var(--text-secondary); background: rgba(158,158,158,0.1); }
.update-progress.closed .update-progress-fill { background: var(--text-muted); }

.update-progress-bar {
  width: 40px;
  height: 4px;
  background: rgba(0,0,0,0.15);
  border-radius: 2px;
  overflow: hidden;
}

.update-progress-fill {
  height: 100%;
  border-radius: 2px;
  transition: width 0.4s;
}

.update-progress-text {
  font-size: 11px;
  font-weight: 600;
  font-family: 'SF Mono', Consolas, monospace;
}

.empty-hint {
  padding: 30px;
  text-align: center;
  color: var(--text-muted);
  font-size: 13px;
}

/* ============ Portfolio 左列 ============ */
.col-portfolio {
  background: var(--bg-secondary);
  border-radius: 8px;
  border: 1px solid var(--border-light);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.col-portfolio .panel-header {
  background: var(--bg-secondary);
  flex-shrink: 0;
}

.col-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  /* [WHY] 原来是 50px，那是「底部 Tabbar 悬浮遮挡」时代的遗留。现在 Tabbar 是 .page-wrapper 的
           flex 兄弟节点、不覆盖内容（全景页还默认隐藏），50px 纯属白占一屏。留 12px 收尾即可。 */
  padding-bottom: 12px;
}

/* [WHY] 顶部不要留白：面板标题栏自带 8px 下内边距，区块之间也有分隔条 + 上一块的 10px 下内边距，
        再给每个区块加 10px 上内边距纯属浪费。只保留下内边距做收尾呼吸。 */
.account-block {
  padding: 0 14px 10px;
  border-bottom: 1px solid var(--border-light);
}

.account-block:last-child { border-bottom: none; }

/* [WHY] 区块之间现在插了高度分隔条，最后一个区块不再是 :last-child，用显式 class 收尾边框 */
.account-block.is-last { border-bottom: none; }

.account-header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
}

/* ============ 账户区块：拖拽排序 + 高度调整 ============ */

/* ① 排序手柄 */
.account-drag-handle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 15px;
  height: 20px;
  flex-shrink: 0;
  font-size: 11px;
  line-height: 1;
  letter-spacing: -3px;
  padding-right: 3px;
  color: var(--text-tertiary);
  cursor: grab;
  user-select: none;
  touch-action: none;
  border-radius: 3px;
  transition: all 0.15s;
}

.account-drag-handle:hover {
  color: var(--primary-color);
  background: var(--bg-tertiary);
}

.account-drag-handle:active { cursor: grabbing; }

.account-block.is-dragging {
  opacity: 0.5;
  outline: 1px dashed var(--primary-color);
  outline-offset: -2px;
  border-radius: 4px;
}

.account-icon {
  width: 20px;
  height: 20px;
  border-radius: 4px;
}

.account-icon-fallback {
  width: 20px;
  height: 20px;
  border-radius: 4px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
  background: var(--bg-primary);
}

.account-spacer { flex: 1; }

.account-stat {
  font-size: 13px;
  font-weight: 600;
  font-family: 'SF Mono', Consolas, monospace;
}

/* [WHAT] 账户持仓收益率徽标：金额左侧，红绿背景 badge（正=红底 负=绿底），白字，类似 QD 徽标风格 */
.account-return-badge {
  display: inline-flex;
  align-items: center;
  font-size: 12px;
  font-weight: 700;
  font-family: 'SF Mono', Consolas, monospace;
  font-variant-numeric: tabular-nums;
  color: #fff;
  padding: 2px 7px;
  border-radius: 6px;
  line-height: 1;
  flex-shrink: 0;
}
.account-return-badge.up { background: #ef4444; }   /* 正(盈利)：红底 */
.account-return-badge.down { background: #22c55e; } /* 负(亏损)：绿底 */

.account-profit {
  font-size: 12px;
  font-weight: 600;
  font-family: 'SF Mono', Consolas, monospace;
  margin-left: 6px;
}

.account-pct {
  font-size: 13px;
  font-weight: 700;
  font-family: 'SF Mono', Consolas, monospace;
  min-width: 60px;
  text-align: right;
}

/* [WHAT] 账户现金余额：账户标题行内可点击编辑的小标签 */
.account-cash {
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
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
  transition: all 0.15s;
}
.account-cash:hover {
  filter: brightness(1.08);
  border-color: var(--primary-color, #6366f1);
}
.account-cash:active { transform: scale(0.96); }
.account-cash-icon { font-size: 11px; line-height: 1; }

/* [WHAT] 定投按钮：持仓 panel 头部唯一入口（panel-sub 右侧），进入定投管理弹窗 */
.panel-dca-btn {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-size: 11px;
  font-weight: 600;
  color: #fff;
  background: linear-gradient(135deg, #6366f1, #8b5cf6);
  border: none;
  border-radius: 4px;
  padding: 2px 7px;
  margin-left: 8px;
  cursor: pointer;
  white-space: nowrap;
  transition: all 0.15s;
}
.panel-dca-btn:hover { filter: brightness(1.08); }
.panel-dca-btn:active { transform: scale(0.96); }
.panel-dca-btn.has-plan {
  background: linear-gradient(135deg, #1989fa, #21c1ff);
}
.dca-icon { font-size: 11px; line-height: 1; }
/* [WHAT] 合并后的定投按钮内：云端/本地 徽标（紧贴文字，无额外间距，半透明白底配色在紫底上可读） */
.panel-dca-cloud-inline {
  font-size: 9px;
  font-weight: 700;
  line-height: 1;
  border-radius: 3px;
  padding: 1px 4px;
  margin-left: 0;
  white-space: nowrap;
}
.panel-dca-cloud-inline.on { color: #67e8f9; background: rgba(255, 255, 255, 0.22); }
.panel-dca-cloud-inline.off { color: #fde68a; background: rgba(255, 255, 255, 0.22); }
.dca-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 14px;
  height: 14px;
  padding: 0 3px;
  margin-left: 1px;
  font-size: 9px;
  font-weight: 700;
  color: #6366f1;
  background: #fff;
  border-radius: 7px;
}

/* [WHAT] 「复位」按钮(.panel-link，带 margin-left:auto)已移除，原由它把更新进度条顶到最右；
         这里接手，保持 Portfolio panel 头部的更新进度条仍然右对齐（只作用于持仓列，不影响其他 panel） */
.col-portfolio .panel-header .update-progress { margin-left: auto; }

/* ============ 账户持仓进度条（现金图标右侧） ============ */
/* [WHAT] 轨道=总仓位(现金+市值)，填充=持仓市值(渐变主色)，空白=闲置现金；右侧等宽百分比标签 */
.account-position {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.pos-track {
  position: relative;
  width: 38px;
  height: 8px;
  border-radius: 999px;
  background: var(--bg-tertiary, rgba(99, 102, 241, 0.10));
  overflow: hidden;
  box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.10);
}
.pos-fill {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  border-radius: 999px;
  background: linear-gradient(90deg, var(--primary-color, #6366f1) 0%, #8b5cf6 100%);
  box-shadow: 0 0 6px rgba(99, 102, 241, 0.45);
  transition: width 0.45s cubic-bezier(0.4, 0, 0.2, 1);
}
/* 顶部高光，让填充段更有质感 */
.pos-fill::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: 999px;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.35), rgba(255, 255, 255, 0) 60%);
}
.pos-label {
  font-size: 11px;
  font-weight: 700;
  font-family: 'SF Mono', Consolas, monospace;
  color: var(--primary-color, #6366f1);
  min-width: 34px;
  text-align: left;
  font-variant-numeric: tabular-nums;
}
.account-position-empty {
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
  width: 76px;
  text-align: center;
}
/* 窄屏收窄进度条，避免标题行溢出 */
@media (max-width: 1280px) {
  .pos-track { width: 28px; }
  .account-position-empty { width: 56px; }
}

.fund-mini-grid {
  padding: 0;
}

.fund-grid-scroll {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 6px;
  padding-right: 3px;
}

.fund-mini-card {
  padding: 8px 8px 6px;
  background: var(--bg-primary);
  border-radius: 6px;
  cursor: pointer;
  transition: all 0.15s;
  border: 1px solid var(--border-light);
  display: flex;
  flex-direction: column;
  gap: 4px;
  position: relative;
  overflow: hidden;
}

.fund-mini-card:hover {
  border-color: var(--color-primary, #3b82f6);
  transform: translateY(-1px);
  background: var(--bg-secondary);
}

.fund-mini-card:active {
  background: rgba(59, 130, 246, 0.25);
  border-color: var(--color-primary, #3b82f6);
  transform: scale(0.97);
}

.fm-row {
  display: flex;
  align-items: center;
  gap: 4px;
  line-height: 1.2;
}

.fm-row-top {
  min-height: 14px;
  padding-right: 62px;
}

.fm-row-bottom {
  justify-content: space-between;
  align-items: center;
  gap: 4px;
  margin-top: 2px;
}

.fm-row-bottom-left {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.fm-row-bottom-right {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.fm-qd-tag {
  font-size: 8px;
  padding: 0 3px;
  border-radius: 3px;
  background: #9333ea;
  color: #fff;
  font-weight: 600;
  flex-shrink: 0;
}

.fm-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 90px;
  min-width: 0;
  transition: color 0.3s;
}

/* [WHAT] 持仓卡名称右侧的星标切换：实心红=已星标，空心红边框=未星标（与手机端星标K线图表一致） */
.fm-star {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-left: 3px;
  cursor: pointer;
  flex-shrink: 0;
  color: #f6465d;
  transition: transform 0.12s;
}
.fm-star svg {
  fill: none;
  stroke: #f6465d;
  stroke-width: 1.6;
  stroke-linejoin: round;
  display: block;
}
.fm-star.starred svg {
  fill: #f6465d;
  stroke: #f6465d;
}
.fm-star:active {
  transform: scale(1.25);
}

/* [WHAT] 基金名后紧跟的「行业板块」备注标签（持仓列 + 量化观察共用） */
.fm-industry {
  font-size: 9px;
  font-weight: 500;
  line-height: 1.4;
  color: var(--text-secondary);
  background: var(--bg-tertiary);
  padding: 0 4px;
  border-radius: 3px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 64px;
  flex-shrink: 1;
  min-width: 0;
}

/* 交易时间内：已更新=橙色，未更新=绿色 */
.fm-name.fm-updated, .observe-name.fm-updated { color: var(--fund-name-accent); }
.fm-name.fm-pending, .observe-name.fm-pending { color: rgba(255, 255, 255, 0.55); }
.fm-name.fm-in-trading, .observe-name.fm-in-trading { color: rgba(255, 255, 255, 0.55); }

.fm-score {
  font-size: 11px;
  font-weight: 700;
  padding: 0 4px;
  border-radius: 3px;
  flex-shrink: 0;
  letter-spacing: 0.5px;
}
.fm-score.level-S { background: rgba(255,107,107,0.2); color: #ff6b6b; }
.fm-score.level-A { background: rgba(255,167,38,0.2); color: #ffa726; }
.fm-score.level-B { background: rgba(102,187,106,0.2); color: #66bb6a; }
.fm-score.level-C { background: rgba(66,165,245,0.2); color: #42a5f5; }
.fm-score.level-D { background: rgba(120,144,156,0.2); color: #78909c; }

/* [TEMP-DISABLED] AI 交易信号图标
.fm-ai-signal {
  font-size: 10px;
  line-height: 1;
  margin-left: 1px;
  flex-shrink: 0;
  cursor: help;
  filter: drop-shadow(0 0 2px rgba(0,0,0,0.4));
}
*/

.fm-code {
  font-size: 8px;
  font-family: 'SF Mono', Consolas, monospace;
  color: var(--text-muted);
  flex-shrink: 0;
}

.fm-val-label {
  font-size: 8px;
  font-weight: 600;
  padding: 0 3px;
  border-radius: 2px;
  flex-shrink: 0;
}
.fm-val-label.is-nav { background: rgba(120,144,156,0.2); color: var(--text-muted); }
.fm-val-label.is-est { background: rgba(245,158,11,0.2); color: #f59e0b; }

.fm-value {
  font-size: 9px;
  font-weight: 500;
  font-family: 'SF Mono', Consolas, monospace;
  color: var(--text-secondary);
  flex-shrink: 0;
}

/* 今日涨幅 - 绝对定位右上角徽章 */
.fm-today {
  position: absolute;
  top: 5px;
  right: 5px;
  font-size: 15px;
  font-weight: 800;
  font-family: 'SF Mono', Consolas, monospace;
  padding: 3px 8px;
  border-radius: 4px;
  letter-spacing: 0.5px;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  line-height: 1;
  z-index: 1;
}
.fm-today-arrow {
  font-size: 10px;
  opacity: 0.85;
}
.fm-today.up {
  background: rgba(255,107,107,0.15);
}
.fm-today.down {
  background: rgba(81,207,102,0.15);
}
.fm-today.no-data {
  color: var(--text-muted);
  background: rgba(158, 158, 158, 0.15);
}

/* 刷新时闪动 */
.fm-today.flash {
  animation: fm-flash 0.8s ease-out;
}
@keyframes fm-flash {
  0% { transform: scale(1); }
  30% { transform: scale(1.15); filter: brightness(1.5); }
  100% { transform: scale(1); filter: brightness(1); }
}

.fm-market {
  font-size: 8px;
  color: var(--text-secondary);
  font-family: 'SF Mono', Consolas, monospace;
}

.fm-added {
  font-size: 10px;
  font-weight: 700;
  font-family: 'SF Mono', Consolas, monospace;
  padding: 1px 5px;
  border-radius: 3px;
  flex-shrink: 0;
  letter-spacing: 0.3px;
}
.fm-added.up { background: rgba(255,107,107,0.15); color: var(--color-up); }
.fm-added.down { background: rgba(81,207,102,0.15); color: var(--color-down); }

.fund-mini-more {
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 10px;
  color: var(--text-muted);
  background: var(--bg-primary);
  border-radius: 6px;
  min-height: 52px;
  border: 1px dashed var(--border-light);
}

/* ============ 中列 ============ */
.col-center {
  display: flex;
  flex-direction: column;
  gap: 0;
  overflow: hidden;
}

/* 策略分析：列3顶部，高度由 rowStyle(3,0) 控制，可上下拖拽 */
.panel-block-strategy {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.panel-block-strategy > * {
  flex: 1;
  min-height: 0;
}

/* 美区产业板块：占列2上半 */
.panel-block-us-sector {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.panel-block-us-sector .panel-header { flex-shrink: 0; }

.us-sector-grid {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 4px;
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 1px;
  align-content: start;
}

.us-sector-item {
  background: var(--bg-primary);
  border: 1px solid var(--border-light);
  border-radius: 4px;
  padding: 15px 2px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0;
  text-align: center;
  min-width: 0;
  transition: border-color 0.15s, background 0.15s;
  cursor: pointer;
}

.us-sector-item:hover {
  border-color: var(--color-primary);
  background: var(--bg-tertiary);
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
  font-family: 'SF Mono', Consolas, monospace;
  line-height: 1;
}

/* AI追踪：占列4上半 */
.panel-block-tracking { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.panel-block-tracking .panel-header { flex-shrink: 0; }

.panel-block {
  background: var(--bg-secondary);
  border-radius: 8px;
  border: 1px solid var(--border-light);
  overflow: hidden;
}

/* ============ K线全景列（第二列） ============ */
.col-kline {
  overflow: hidden;
}

.panel-block-kline {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.panel-block-kline .panel-header {
  flex-shrink: 0;
  gap: 6px;
  /* [WHAT] 标题 / 数量 / 基准 / 全屏 / 周期 全挤在一行，列被拖窄时宁可裁掉也不换行 */
  white-space: nowrap;
  overflow: hidden;
}

/* K线头部的周期切换 */
.kline-seg {
  display: flex;
  background: var(--bg-tertiary);
  border-radius: 6px;
  padding: 2px;
  gap: 1px;
  flex-shrink: 0;
}
.kline-seg-btn {
  padding: 0 7px;
  border: none;
  background: transparent;
  font-size: 11px;
  color: var(--text-secondary);
  cursor: pointer;
  border-radius: 4px;
  line-height: 18px;
  transition: all 0.15s;
}
.kline-seg-btn:hover { color: var(--text-primary); }
.kline-seg-btn.active {
  background: var(--bg-secondary);
  color: var(--color-primary, #3b82f6);
  font-weight: 600;
}

/* K线头部的 QDII 圆点开关 */
.kline-qdii-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 8px 0 6px;
  border: 1px solid var(--border-light);
  background: var(--bg-tertiary);
  border-radius: 6px;
  cursor: pointer;
  color: var(--text-secondary);
  font-size: 11px;
  line-height: 18px;
  flex-shrink: 0;
  transition: all 0.15s;
}
.kline-qdii-toggle:hover { color: var(--text-primary); }
.kline-qdii-toggle.active {
  color: var(--color-primary, #3b82f6);
  border-color: var(--color-primary, #3b82f6);
}
.kline-qdii-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  border: 2px solid var(--text-secondary);
  box-sizing: border-box;
  transition: all 0.15s;
  flex-shrink: 0;
}
.kline-qdii-toggle.active .kline-qdii-dot {
  background: var(--color-primary, #3b82f6);
  border-color: var(--color-primary, #3b82f6);
  box-shadow: 0 0 4px var(--color-primary, #3b82f6);
}

/* 量化观察 */
.observe-list {
  padding: 8px 14px;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.observe-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 4px;
  border-bottom: 1px solid var(--border-light);
  cursor: pointer;
  transition: background 0.15s;
}

.observe-row:hover { background: var(--bg-tertiary); }
.observe-row:last-child { border-bottom: none; }

.observe-name-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 0;
}

.observe-name {
  font-size: 12px;
  flex: 0 1 auto;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}

.observe-code {
  font-size: 10px;
  font-family: 'SF Mono', Consolas, monospace;
  color: rgba(255, 255, 255, 0.4);
  background: rgba(255, 255, 255, 0.06);
  padding: 0 4px;
  border-radius: 3px;
  flex-shrink: 0;
  letter-spacing: 0.3px;
}

.observe-today {
  font-size: 12px;
  font-weight: 700;
  font-family: 'SF Mono', Consolas, monospace;
  min-width: 52px;
  text-align: right;
  flex-shrink: 0;
}

.observe-added {
  font-size: 10px;
  font-weight: 600;
  font-family: 'SF Mono', Consolas, monospace;
  padding: 1px 4px;
  border-radius: 3px;
  flex-shrink: 0;
}
.observe-added.up { background: rgba(255,107,107,0.12); color: var(--color-up); }
.observe-added.down { background: rgba(81,207,102,0.12); color: var(--color-down); }

/* AI 追踪 */
.track-list {
  padding: 8px 14px;
  overflow-y: auto;
  flex: 1;
  min-height: 0;
}

.track-row {
  padding: 8px;
  background: var(--bg-primary);
  border-radius: 6px;
  margin-bottom: 6px;
  border-left: 3px solid transparent;
}

.track-row.success { border-left-color: var(--color-up); }
.track-row.fail { border-left-color: var(--color-down); }

.track-funds {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  margin-bottom: 4px;
}

.track-fund-name {
  max-width: 80px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.track-funds .track-fund-name:last-of-type { flex: 1; }

.track-funds .track-diff {
  flex-shrink: 0;
}

.track-arrow { color: var(--text-muted); font-size: 11px; }

.track-today-tag {
  display: inline-block;
  font-size: 12px;
  font-weight: 700;
  padding: 1px 4px;
  border-radius: 3px;
  margin: 0 3px;
  line-height: 1.2;
}
.track-today-tag.up { background: rgba(245, 34, 45, 0.2); color: #ff7875; }
.track-today-tag.down { background: rgba(82, 196, 26, 0.2); color: #73d13d; }

.track-changes {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  font-family: 'SF Mono', Consolas, monospace;
}

.track-diff {
  margin-left: auto;
  font-weight: 700;
  font-size: 12px;
}

.track-more {
  font-size: 11px;
  color: var(--text-muted);
  text-align: center;
  padding: 8px;
}

/* ============ 右列 ============ */
.col-right {
  display: flex;
  flex-direction: column;
  gap: 0;
  overflow: hidden;
}

/* 量化观察：列3最下面 */
.panel-block-observe {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.panel-block-observe .panel-header { flex-shrink: 0; }

/* [TEMP-DISABLED] AI 交易分析模块样式（随模块一起隐藏）
.panel-block-ai-analysis {
  flex: 0 0 auto;
}
.panel-block-ai-analysis .panel-header { flex-shrink: 0; }

.ai-signal-count {
  font-size: 11px;
  font-weight: 700;
  line-height: 1.4;
  font-family: 'SF Mono', Consolas, monospace;
  color: var(--text-secondary);
  min-width: 24px;
  text-align: center;
  padding: 1px 7px;
  border-radius: 4px;
  background: var(--bg-primary);
  border: 1px solid transparent;
  transition: all 0.2s;
}

.ai-signal-count.has-signal {
  color: #fbbf24;
  background: rgba(251, 191, 36, 0.14);
  border-color: rgba(251, 191, 36, 0.3);
}

.ai-signal-list {
  padding: 6px 14px;
  max-height: 180px;
  overflow-y: auto;
}

.ai-signal-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 4px;
  border-bottom: 1px solid var(--border-light);
  cursor: pointer;
  font-size: 12px;
  transition: background 0.15s;
}

.ai-signal-row:hover { background: var(--bg-tertiary); }
.ai-signal-row:last-child { border-bottom: none; }

.signal-badge {
  font-size: 11px;
  padding: 2px 6px;
  background: var(--bg-tertiary);
  border-radius: 4px;
  flex-shrink: 0;
}

.signal-name {
  flex: 1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.signal-score {
  font-weight: 700;
  font-family: 'SF Mono', Consolas, monospace;
  font-size: 12px;
}

.ai-no-signal {
  padding: 14px;
  text-align: center;
  font-size: 12px;
  color: var(--text-secondary);
}
*/

/* 交易记录 */
.panel-block-trades { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.panel-block-trades .panel-header { flex-shrink: 0; }

/* ============ 交易记录时间过滤下拉 ============ */
.trade-filter {
  position: relative;
  flex-shrink: 0;
}

.trade-filter-btn {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  background: var(--bg-primary);
  border: 1px solid var(--border-light);
  border-radius: 5px;
  cursor: pointer;
  transition: all 0.15s;
  user-select: none;
}
.trade-filter-btn:hover {
  border-color: var(--color-primary, #3b82f6);
}

.tf-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
}

.tf-arrow {
  font-size: 9px;
  color: var(--text-muted);
  transition: transform 0.2s;
  line-height: 1;
}
.tf-arrow.open { transform: rotate(180deg); }

.tf-overlay {
  position: fixed;
  inset: 0;
  z-index: 9000;
}

.trade-filter-menu {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  z-index: 9100;
  min-width: 190px;
  background: #1e2a3a;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 8px;
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.55);
  padding: 4px;
  animation: tf-slide-down 0.14s ease-out;
}

@keyframes tf-slide-down {
  from { opacity: 0; transform: translateY(-4px); }
  to   { opacity: 1; transform: translateY(0); }
}

.tf-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 9px;
  font-size: 12px;
  color: #cbd5e1;
  border-radius: 5px;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.12s;
}
.tf-item:hover { background: rgba(255, 255, 255, 0.08); }
.tf-item.active {
  background: rgba(59, 130, 246, 0.22);
  color: #93c5fd;
  font-weight: 600;
}
.tf-item.disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.tf-item.disabled:hover { background: transparent; }

.tf-prev { justify-content: space-between; }
.tf-hint {
  font-size: 10px;
  color: #64748b;
  font-family: 'SF Mono', Consolas, monospace;
}

.tf-divider {
  height: 1px;
  background: rgba(255, 255, 255, 0.1);
  margin: 4px 2px;
}

.tf-scroll {
  max-height: 220px;
  overflow-y: auto;
}
.tf-scroll::-webkit-scrollbar { width: 4px; }
.tf-scroll::-webkit-scrollbar-thumb {
  background: rgba(255, 255, 255, 0.15);
  border-radius: 2px;
}

.tf-date { justify-content: flex-start; }
.tf-date-str {
  font-family: 'SF Mono', Consolas, monospace;
  font-size: 11px;
}
.tf-weekday {
  font-size: 10px;
  color: #64748b;
}
.tf-count {
  margin-left: auto;
  font-size: 10px;
  color: #64748b;
  font-family: 'SF Mono', Consolas, monospace;
}

/* 交易记录 - 分组卡片风格（Trader 同款） */
.trade-list.grouped {
  padding: 4px 12px 30px 12px;
  overflow-y: auto;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.trade-fund-card {
  background: var(--bg-secondary);
  border-radius: 8px;
  padding: 8px 10px;
  border: 1px solid var(--border-light);
}

.trade-fund-card.is-cleared {
  opacity: 0.75;
  border-style: dashed;
}

.trade-fund-header {
  display: flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--border-light);
}

.trade-fund-logo {
  width: 20px;
  height: 20px;
  border-radius: 4px;
  background: var(--bg-primary);
  flex-shrink: 0;
}

.trade-fund-source {
  width: 16px;
  height: 16px;
  border-radius: 3px;
  flex-shrink: 0;
  margin-left: -4px;
  border: 1px solid var(--bg-secondary);
}

.trade-fund-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: 1;
}

.trade-fund-code {
  font-size: 10px;
  color: var(--text-muted);
  font-family: 'SF Mono', Consolas, monospace;
}

.trade-cleared-tag {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 3px;
  background: rgba(34, 197, 94, 0.15);
  color: var(--color-up);
  font-weight: 600;
  flex-shrink: 0;
}

.trade-fund-items {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding-top: 6px;
}

.trade-item {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  line-height: 1.4;
}

.trade-type-badge {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 3px;
  font-weight: 600;
  flex-shrink: 0;
  min-width: 30px;
  text-align: center;
}

.trade-type-badge.buy { background: rgba(34, 197, 94, 0.15); color: var(--color-up); }
.trade-type-badge.sell { background: rgba(239, 68, 68, 0.15); color: var(--color-down); }
/* 定投：买入方向但独立配色（蓝），避免与普通加仓混淆 */
.trade-type-badge.auto_invest { background: rgba(25, 137, 250, 0.15); color: #1989fa; }
.trade-type-badge.dividend { background: rgba(255, 152, 0, 0.15); color: #ff9800; }

.trade-date {
  font-size: 10px;
  color: var(--text-muted);
  font-family: 'SF Mono', Consolas, monospace;
  flex-shrink: 0;
}

.trade-amount {
  font-size: 11px;
  font-family: 'SF Mono', Consolas, monospace;
  color: var(--text-secondary);
  min-width: 55px;
  text-align: right;
}

.trade-nav {
  font-size: 10px;
  font-family: 'SF Mono', Consolas, monospace;
  color: var(--text-muted);
  min-width: 58px;
  text-align: right;
}

.trade-nav.is-estimate {
  color: #f59e0b;
}

.nav-tag {
  font-size: 8px;
  padding: 0 3px;
  margin-left: 2px;
  border-radius: 2px;
  background: rgba(255,255,255,0.08);
}

.trade-return {
  font-weight: 700;
  font-family: 'SF Mono', Consolas, monospace;
  font-size: 11px;
  min-width: 50px;
  text-align: right;
  margin-left: auto;
}

/* 滚动条美化 */
.col-center::-webkit-scrollbar,
.col-right::-webkit-scrollbar,
.observe-list::-webkit-scrollbar,
.track-list::-webkit-scrollbar,
.trade-list::-webkit-scrollbar {
  width: 6px;
}

.col-center::-webkit-scrollbar-track,
.col-right::-webkit-scrollbar-track,
.observe-list::-webkit-scrollbar-track,
.track-list::-webkit-scrollbar-track,
.trade-list::-webkit-scrollbar-track {
  background: transparent;
}

.col-center::-webkit-scrollbar-thumb,
.col-right::-webkit-scrollbar-thumb,
.observe-list::-webkit-scrollbar-thumb,
.track-list::-webkit-scrollbar-thumb,
.trade-list::-webkit-scrollbar-thumb {
  background: var(--border-light);
  border-radius: 3px;
}

/* ============ 长按快捷操作条 ============ */
.fund-action-bar {
  position: fixed;
  z-index: 9999;
  display: flex;
  gap: 4px;
  padding: 4px;
  background: #1e2a3a;
  border-radius: 8px;
  border: 1px solid rgba(255,255,255,0.12);
  box-shadow: 0 4px 20px rgba(0,0,0,0.5);
  backdrop-filter: blur(8px);
  animation: ab-slide-up 0.15s ease-out;
}

@keyframes ab-slide-up {
  from { opacity: 0; transform: translateY(6px); }
  to   { opacity: 1; transform: translateY(0); }
}

.action-bar-btn {
  flex: 1;
  min-width: 0;
  height: 28px;
  border: none;
  background: rgba(255,255,255,0.08);
  color: #e2e8f0;
  font-size: 11px;
  font-weight: 600;
  border-radius: 5px;
  cursor: pointer;
  transition: background 0.15s, transform 0.1s;
  white-space: nowrap;
  padding: 0 8px;
}
.action-bar-btn:hover { background: rgba(255,255,255,0.18); }
.action-bar-btn:active { transform: scale(0.95); }
.action-bar-btn.delete { background: rgba(239,68,68,0.25); color: #fca5a5; }
.action-bar-btn.delete:hover { background: rgba(239,68,68,0.4); }

.action-bar-overlay {
  position: fixed;
  inset: 0;
  z-index: 9998;
  background: transparent;
}

/* ============ 弹窗深色主题 ============ */
:deep(.van-dialog) {
  background: #1e2a3a !important;
  color: #e2e8f0;
  border-radius: 12px !important;
  max-width: 420px;
}
:deep(.van-dialog__header) { display: none; }
:deep(.van-dialog__content) { background: #1e2a3a !important; }
:deep(.van-dialog__message) { color: #cbd5e1 !important; }
:deep(.van-dialog__footer) { display: none; }

/* 基金名称可点击 */
.fm-name { cursor: pointer; }
.fm-name:hover { opacity: 0.8; }
.observe-name { cursor: pointer; }
.observe-name:hover { opacity: 0.8; }

/* ========== 前10大重仓股弹窗（深色主题） ========== */
.pa-top-holdings { padding: 20px; }

.pa-th-header {
  font-size: 16px;
  font-weight: 600;
  color: #e2e8f0;
  margin-bottom: 12px;
}

.pa-th-fund-info {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 16px;
}

.pa-th-fund-name {
  font-size: 14px;
  font-weight: 600;
  color: #e2e8f0;
}

.pa-th-fund-code {
  font-size: 12px;
  color: #94a3b8;
}

.pa-th-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 6px;
  max-height: 50vh;
  overflow-y: auto;
}

.pa-th-card {
  background: rgba(255,255,255,0.05);
  border-radius: 8px;
  padding: 8px 10px;
  border: 1px solid rgba(255,255,255,0.08);
}

.pa-thc-name {
  font-size: 12px;
  font-weight: 500;
  color: #e2e8f0;
  display: block;
  margin-bottom: 4px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pa-thc-bottom {
  display: flex;
  align-items: center;
  gap: 6px;
}

.pa-thc-change {
  font-size: 12px;
  font-weight: 600;
  padding: 1px 5px;
  border-radius: 3px;
  color: #94a3b8;
}

.pa-thc-change.up {
  color: #ef4444;
  background: rgba(239,68,68,0.12);
}

.pa-thc-change.down {
  color: #22c55e;
  background: rgba(34,197,94,0.12);
}

.pa-thc-weight {
  font-size: 11px;
  color: #94a3b8;
}

.pa-th-empty {
  text-align: center;
  padding: 30px 0;
  color: #64748b;
  font-size: 14px;
}

.pa-th-loading {
  display: flex;
  justify-content: center;
  padding: 30px 0;
}

.pa-th-close {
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
}

.pa-dialog-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 14px 16px;
  font-size: 14px;
  font-weight: 600;
  border-bottom: 1px solid rgba(255,255,255,0.08);
  color: #f1f5f9;
}
.pa-dialog-close { cursor: pointer; font-size: 16px; color: #94a3b8; }

/* ========== 美区板块代表标的详情弹窗（参考重仓股弹窗风格） ========== */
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
  color: #e2e8f0;
}

.us-sd-change {
  font-size: 18px;
  font-weight: 700;
  font-family: 'SF Mono', Consolas, monospace;
  margin-left: auto;
}

.us-sd-sub {
  font-size: 12px;
  color: #94a3b8;
  margin-bottom: 16px;
}

.us-sd-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 8px;
  max-height: 50vh;
  overflow-y: auto;
}

.us-sd-card {
  background: rgba(255,255,255,0.05);
  border-radius: 8px;
  padding: 8px 10px;
  border: 1px solid rgba(255,255,255,0.08);
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 8px;
}

.us-sdc-name {
  font-size: 13px;
  font-weight: 500;
  color: #e2e8f0;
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
  color: #94a3b8;
  font-family: 'SF Mono', Consolas, monospace;
}

.us-sdc-change {
  font-size: 12px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 3px;
  white-space: nowrap;
}

.us-sdc-change.up {
  color: #ef4444;
  background: rgba(239,68,68,0.12);
}

.us-sdc-change.down {
  color: #22c55e;
  background: rgba(34,197,94,0.12);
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
}
.pa-dialog-close:hover { color: #e2e8f0; }

.pa-dialog-body { padding: 16px; }
.pa-fund-info {
  font-size: 12px;
  color: #94a3b8;
  margin-bottom: 12px;
}

.pa-type-switch {
  display: flex;
  gap: 8px;
  margin-bottom: 14px;
}
.pa-type-btn {
  flex: 1;
  text-align: center;
  padding: 8px 0;
  border-radius: 6px;
  font-size: 13px;
  font-weight: 600;
  background: rgba(255,255,255,0.05);
  color: #94a3b8;
  cursor: pointer;
  border: 1px solid transparent;
  transition: all 0.15s;
}
.pa-type-btn.active.buy {
  background: rgba(81,207,102,0.15);
  color: #51cf66;
  border-color: rgba(81,207,102,0.3);
}
.pa-type-btn.active.sell {
  background: rgba(255,107,107,0.15);
  color: #ff6b6b;
  border-color: rgba(255,107,107,0.3);
}

.pa-field {
  margin-bottom: 12px;
}
.pa-field label {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: #94a3b8;
  margin-bottom: 4px;
}
.pa-field input[type="number"],
.pa-field input[type="date"] {
  width: 100%;
  box-sizing: border-box;
  padding: 8px 10px;
  background: rgba(255,255,255,0.06);
  border: 1px solid rgba(255,255,255,0.1);
  border-radius: 6px;
  color: #f1f5f9;
  font-size: 14px;
  outline: none;
  transition: border-color 0.15s;
}
.pa-field input:focus { border-color: #3b82f6; }
.pa-field select {
  width: 100%;
  box-sizing: border-box;
  padding: 8px 10px;
  background: rgba(255,255,255,0.06);
  border: 1px solid rgba(255,255,255,0.1);
  border-radius: 6px;
  color: #f1f5f9;
  font-size: 14px;
  outline: none;
}

/* ============ 定投（DCA）相关样式已移至 views/DCAPage.vue（独立页面，桌面端专用） ============ */

.pa-tag {
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 3px;
  font-weight: 600;
}
.pa-tag.estimate { background: rgba(81,207,102,0.2); color: #73d13d; }
.pa-tag.nav { background: rgba(137,180,250,0.2); color: #89b4fa; }

.pa-info {
  font-size: 12px;
  color: #94a3b8;
  padding: 8px 10px;
  background: rgba(59,130,246,0.1);
  border-radius: 6px;
  margin-bottom: 4px;
}
.pa-clear-ratio {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}
.pa-clear-ratio-label {
  font-size: 13px;
  color: #94a3b8;
  flex-shrink: 0;
}
.pa-clear-ratio-btns {
  display: flex;
  gap: 6px;
  flex: 1;
}
.pa-clear-ratio-btn {
  flex: 1;
  padding: 6px 0;
  border: 1px solid #3a4252;
  background: transparent;
  color: #cbd5e1;
  border-radius: 6px;
  font-size: 13px;
  cursor: pointer;
  transition: all 0.15s;
}
.pa-clear-ratio-btn.active {
  border-color: #f6465d;
  color: #f6465d;
  background: rgba(246, 70, 93, 0.12);
  font-weight: 600;
}
.pa-hint {
  font-size: 11px;
  color: #64748b;
  margin-top: 4px;
}

.pa-sub {
  font-size: 10px;
  font-weight: 400;
  color: #94a3b8;
  margin-left: 6px;
}

.pa-preview {
  margin-top: 10px;
  padding: 8px 10px;
  background: #ecfdf5;
  border: 1px solid #a7f3d0;
  border-radius: 8px;
  font-size: 13px;
  color: #065f46;
}
.pa-preview b { font-size: 15px; color: #047857; }
.pa-preview-sub { font-size: 10px; color: #6b7280; }
.pa-preview-loading { background: #f1f5f9; border-color: #e2e8f0; color: #64748b; }

.pa-fund-name-preview {
  font-size: 12px;
  color: #51cf66;
  margin-top: 4px;
  padding-left: 2px;
}

.pa-radio-group { display: flex; flex-wrap: wrap; gap: 8px; }
.pa-radio {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 13px;
  color: #cbd5e1;
  cursor: pointer;
  padding: 4px 10px;
  background: rgba(255,255,255,0.05);
  border-radius: 5px;
}
.pa-radio input[type="radio"] { accent-color: #3b82f6; }

.pa-switch-field {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.pa-switch { accent-color: #3b82f6; width: 18px; height: 18px; }

.pa-dialog-footer {
  display: flex;
  gap: 10px;
  padding: 0 16px 16px;
}
.pa-btn {
  flex: 1;
  height: 36px;
  border: none;
  border-radius: 6px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.15s;
}
.pa-btn.cancel {
  background: rgba(255,255,255,0.08);
  color: #cbd5e1;
}
.pa-btn.cancel:hover { background: rgba(255,255,255,0.15); }
.pa-btn.confirm {
  background: #3b82f6;
  color: #fff;
}
.pa-btn.confirm:hover { background: #2563eb; }
</style>
