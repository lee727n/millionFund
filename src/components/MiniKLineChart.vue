<script setup lang="ts">
// [WHY] 星标K线页面用的轻量走势图，一页多个实例时性能可控
// [WHAT] 精简版：只画业绩走势 + 沪深300对比 + 成本线 + 交易点 + T交易点
// [WHAT] 新增：点击显示交易点信息 + 估值显示 + 1分钟自动刷新
// [DEPS] 复用 OKXChart 的业绩收益率算法和 findDateIndex 容错匹配

import { ref, computed, onMounted, onUnmounted, watch, nextTick } from 'vue'
import { fetchSimpleKLineData, fetchHS300History, fetchFundAccurateData, type SimpleKLineData } from '@/api/fundFast'
import { getTradesByCode, getTTradesByCode } from '@/utils/storage'
import { useThemeStore } from '@/stores/theme'

/** 外部传入的实时数据（估值 / 净值） */
interface MiniKLineRealtime {
  currentValue: number
  dayChange: number
  /** currentValue 用的是净值还是估值 —— 唯一判定出口，等价于 fetchFundAccurateData().isNav */
  isNav: boolean
}

// ========== Props ==========
// [FIX] showHS300 默认 true —— Vue 3 对「未传入的 Boolean 类型 prop」会默认 false，
//       导致 `props.showHS300 !== false` 这个本意「默认开、显式 false 才关」的判断
//       永远为 false，沪深300 对比线整条不画。必须用 withDefaults 显式给默认值。
const props = withDefaults(defineProps<{
  fundCode: string
  period?: '1m' | '3m' | '6m' | '1y'
  /** 是否绘制沪深300 对比线；默认 true，传 false 关闭 */
  showHS300?: boolean
  fundName?: string
  /**
   * [WHAT] 单只基金的「净值是否已更新」状态，用于给基金名称上色（与 .home 持仓趋势 FundGridItem 同口径）
   * [WHY] 用户要求星标K线页用「基金名称颜色」表达估值/净值状态，而不是独立圆点；颜色与 FundGridItem 一致：
   *       交易中(pending)=灰 / 已更新(updated)=黄 / 未更新(not-updated)=绿。不传则名称用默认主色。
   */
  updateStatus?: 'pending' | 'updated' | 'not-updated'
  marketValue?: number
  returnRate?: number
  costNavValue?: number
  /**
   * [WHAT] 是否在信息条右对齐显示持仓市值（¥xxx）
   * [WHY] 独立星标页用；全景大屏关掉（列窄且左列已有市值），改走 showNameMarketValue 内联
   * [EDGE] 与 showNameMarketValue 互斥：两者都开时以内联为准，右对齐让位（见 rightItems 守卫）
   */
  showMarketValue?: boolean
  /**
   * [WHAT] 把持仓市值（或无持仓时的「未出仓」）画在基金名后面、同一行内联显示
   * [WHY] 全景大屏星标K线要在基金名后直接关联持仓市值；默认 false 不打开，
   *       避免影响独立星标页原有的「右对齐市值」布局
   * [EDGE] marketValue == null 时显示「未出仓」（持仓已删 / 从未建仓）—— 由父层保证
   *       无持仓时不传 marketValue 即可；开启本开关时右对齐市值自动让位（见 rightItems 守卫）
   */
  showNameMarketValue?: boolean
  /**
   * [WHAT] 在第二行信息条【左侧】显示持仓金额（¥xxx / xx万）
   * [WHY] 手机版星标K线页要求：第二行右侧是「当日% / 累计%」，左侧补「持仓金额」，分列两翼一目了然
   * [EDGE] 仅 twoLineHeader（窄图两行头）模式下绘制，避免和单行的基金名挤在一起；金额走 fmtWan 口径
   */
  showLeftMarketValue?: boolean
  /**
   * [WHAT] 父层（如全景大屏）已经拉好的实时数据，传进来就不再自己请求
   * [WHY] 全景大屏一页十几个图，各自 fetchFundAccurateData 会把请求放大 N 倍，
   *       而且可能与页面其它模块拿到的估值/净值口径不一致
   * [EDGE] 传 null / 不传 → 退回组件内部自己拉（独立星标K线页就是这么用）
   */
  realtime?: MiniKLineRealtime | null
  /** dark = 固定深色（独立星标K线页是深色底）；auto = 跟随全局主题（全景大屏深浅色都要能看） */
  colorScheme?: 'dark' | 'auto'
  /**
   * [WHAT] 右上角被父层悬浮按钮（「详情 / 移除」）占掉的宽度，px
   * [WHY] 信息条和 Y 轴顶部刻度原来都顶到最右边，正好被按钮盖住。
   *       组件自己不知道父层盖了几个按钮，所以由父层（StarKLinePanel）算好传进来；
   *       传 0 / 不传 = 右上角没东西，按原样画满。
   */
  topRightReserve?: number
}>(), {
  showHS300: true,
  topRightReserve: 0,
  showMarketValue: true,
  showNameMarketValue: false,
  showLeftMarketValue: false,
})

// ========== 常量 ==========
const PERIOD_DAYS: Record<string, number> = {
  '1m': 30, '3m': 90, '6m': 180, '1y': 365,
}
const DEFAULT_PERIOD = '3m'

// ========== 主题 ==========
const themeStore = useThemeStore()
function getColors() {
  const isLight = props.colorScheme === 'auto' && themeStore?.actualTheme === 'light'
  if (isLight) {
    return {
      bgPrimary: '#ffffff',
      textPrimary: '#1f2329',
      textSecondary: '#8b939e',
      textUpdated: '#b8860b',
      gridColor: '#eef0f3',
      borderColor: '#dfe3e8',
      upColor: '#f6465d',
      downColor: '#0ecb81',
      // 白底上 #f0b90b 偏浅看不清，压深一档
      hs300Color: '#c98a00',
    }
  }
  // 默认深色：StarKLine 页面是深色背景
  return {
    bgPrimary: '#0b0e11',
    textPrimary: '#eaecef',
    textSecondary: '#848e9c',
    textUpdated: '#d4a017',
    gridColor: '#1e2329',
    borderColor: '#2b3139',
    upColor: '#f6465d',
    downColor: '#0ecb81',
    hs300Color: '#f0b90b',
  }
}

// [WHAT] 买入点按金额深浅着色：金额越小越浅、越大越深，均为红色。
// [WHY] 用「绝对金额」而非「单基金内相对区间」着色——跨基金一致：1W 的点永远比 5000 红，
//       不会因某基金里还有更大的买点而被稀释成浅色。以 12000 为深红基准（≈1W 即接近最深），
//       极小金额仍有最低红度；非有限金额回退主题红。
function getBuyAmountColor(amount: number): string {
  if (!isFinite(amount)) return '#f6465d'
  const REF = 12000
  const t = Math.max(0, Math.min(1, amount / REF)) // 0=极小, 1=≥REF(深红)
  const light = 72 - t * 34 // 72%(浅=少) → 38%(深=多)
  return `hsl(351, 88%, ${light.toFixed(1)}%)`
}

// ========== 状态 ==========
interface HS300Point { time: string; value: number }
interface PerfPoint { time: string; fundReturn: number; hs300Return: number }

const rawData = ref<SimpleKLineData[]>([])
const hs300Data = ref<HS300Point[]>([])
const isLoading = ref(false)
const hasError = ref(false)
const canvasRef = ref<HTMLCanvasElement | null>(null)
const containerRef = ref<HTMLDivElement | null>(null)

// ========== 实时数据（净值/估值）==========
// [FIX] 参考 Detail 逻辑：调用 fetchFundAccurateData 根据 dataSource 判断
const realtimeData = ref<{
  currentValue: number
  dayChange: number
  dataSource: string  // [DEPRECATED] 仅日志排查，判定一律用 isNav
  /** currentValue 用的是净值还是估值（唯一判定出口） */
  isNav: boolean
} | null>(null)

// [WHAT] 实际采用的实时数据：外部传入优先，没传才用自己拉的
// [WHY] 组件内部所有绘制点只认 rt，避免「外部数据」和「自取数据」两套分支各写一遍
const rt = computed(() => props.realtime ?? realtimeData.value)

// ========== 点击交互 ==========
const clickedPoint = ref<{ x: number; y: number; data: any } | null>(null)

// ========== 自动刷新定时器 ==========
let refreshTimer: ReturnType<typeof setInterval> | null = null

// ========== 快照（避免重启 / 重进页面时白底 + 「加载中」闪烁）==========
// [WHY] 手机版星标K线每次进页面先白底 + 「加载中」，很突兀。
// [WHAT] 每次 drawChart 成功渲染后，把 canvas 截一张 JPEG 存 localStorage；
//        下次挂载先同步读出这张图当占位（不显示「加载中」），再正常加载、加载完覆盖并更新快照。
// [WHY] key 用 `skp_snapshot_` 中性前缀，命中不了 storage.ts 的 CACHE_PREFIXES
//        (fund_/api_/market_/estimate_)，版本清理不会误删；且按 code + period + 主题 区分，
//        深/浅色快照互不打扰。
const SKP_SNAPSHOT_PREFIX = 'skp_snapshot_'

function snapshotStorageKey(): string {
  const scheme = props.colorScheme === 'dark' ? 'dark' : (themeStore?.actualTheme || 'dark')
  const period = props.period || DEFAULT_PERIOD
  return `${SKP_SNAPSHOT_PREFIX}${props.fundCode}_${period}_${scheme}`
}

const snapshot = ref<string | null>(readSnapshot())

function readSnapshot(): string | null {
  try {
    return localStorage.getItem(snapshotStorageKey()) || null
  } catch {
    return null
  }
}

// [WHAT] 截图后置 400ms 再落盘，避免 resize / 多次重绘时高频写 localStorage
let captureTimer: number | null = null
function scheduleSnapshotCapture() {
  if (captureTimer) clearTimeout(captureTimer)
  captureTimer = window.setTimeout(() => {
    captureTimer = null
    doSnapshotCapture()
  }, 400)
}
function doSnapshotCapture() {
  const canvas = canvasRef.value
  if (!canvas) return
  try {
    const url = canvas.toDataURL('image/jpeg', 0.6)
    // [EDGE] 某些低端机 toDataURL 可能返回超长串 / 异常；放弃以免写爆 localStorage
    if (!url || url.length > 250000) return
    localStorage.setItem(snapshotStorageKey(), url)
    snapshot.value = url
  } catch {
    // 隐私模式 / 配额超限：忽略，下次再试
  }
}

// ========== 工具函数 ==========

/** [WHAT] 悬浮按钮的高度（StarKLinePanel 的 .skp-ctrl-btn 22px + 2px 外边距），用于判断 Y 轴顶部刻度是否被压住 */
const RESERVE_BOTTOM = 26
/** [WHAT] 单行排版时给基金名留的最小宽度；右侧值排完还不够就整段不画，绝不压字 */
const MIN_NAME_WIDTH = 34

/**
 * [WHAT] 金额按「万」单位显示，与全景大屏持仓列 / 持仓页口径一致
 * [WHY] 用户要求星标K线金额同持仓一样用「20.23万」这种，免得数位数
 * [HOW] ≥1万 显示 x.xx万（2 位小数），否则显示四舍五入整数（如 123）
 */
function fmtWan(v: number): string {
  if (Math.abs(v) >= 10000) return (v / 10000).toFixed(2) + '万'
  return Math.round(v).toString()
}

/**
 * [WHAT] 顶部信息条的排版：单行还是两行、信息条多高、画布 padding
 * [WHY] 原来 drawChart 和 handleCanvasClick 各写一份 padding 计算，改一处忘一处坐标就对不上；
 *       抽出来两边共用，点击命中判定和绘制永远一致
 * [HOW] 窄图（手机 2 列 / 全景列）一行塞不下「名称 + 涨跌幅 + 累计涨幅」会互相压字，
 *       图够高时拆两行：基金名独占第一行，涨跌幅 / 累计涨幅放第二行
 */
function computeLayout(width: number, height: number) {
  const hasInfo = !!props.fundName || props.marketValue != null || props.returnRate != null
  const compact = width < 280
  const twoLineHeader = hasInfo && compact && height >= 130
  const infoBarHeight = hasInfo ? (twoLineHeader ? 26 : 14) : 0
  const padding = { top: 2 + infoBarHeight, right: 40, bottom: 16, left: 4 }
  return { hasInfo, twoLineHeader, infoBarHeight, padding }
}

/** [WHAT] 按像素宽度截断文本，超长加省略号（canvas 没有 text-overflow，只能二分找能放下的最长前缀） */
function ellipsize(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (maxWidth <= 10) return ''
  if (ctx.measureText(text).width <= maxWidth) return text
  let lo = 0
  let hi = text.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (ctx.measureText(text.slice(0, mid) + '…').width <= maxWidth) lo = mid
    else hi = mid - 1
  }
  return lo > 0 ? text.slice(0, lo) + '…' : ''
}

function findDateIndex(data: { time: string }[], targetDate: string): number {
  if (!targetDate || data.length === 0) return -1
  const strictIdx = data.findIndex(d => d.time === targetDate)
  if (strictIdx !== -1) return strictIdx
  const targetClean = (targetDate.split(' ')[0] || targetDate).slice(0, 10)
  const cleanIdx = data.findIndex(d => {
    const dataClean = (d.time.split(' ')[0] || d.time).slice(0, 10)
    return dataClean === targetClean
  })
  if (cleanIdx !== -1) return cleanIdx
  let bestIdx = -1
  let minDiffDays = Infinity
  const targetTime = new Date(targetClean).getTime()
  if (isNaN(targetTime)) return -1
  for (let i = 0; i < data.length; i++) {
    const dataClean = (data[i]!.time.split(' ')[0] || data[i]!.time).slice(0, 10)
    const dataTime = new Date(dataClean).getTime()
    if (isNaN(dataTime)) continue
    const diffDays = Math.abs(dataTime - targetTime) / (1000 * 60 * 60 * 24)
    if (diffDays < minDiffDays) { minDiffDays = diffDays; bestIdx = i }
  }
  if (bestIdx !== -1 && minDiffDays <= 7) return bestIdx
  return -1
}

// ========== 计算：周期过滤 ==========
function getFilteredData(): SimpleKLineData[] {
  const periodKey = props.period || DEFAULT_PERIOD
  const days = PERIOD_DAYS[periodKey] || 90
  const now = new Date()
  const startDate = new Date(now.getTime() - days * 24 * 60 * 60 * 1000)
  const startStr = `${startDate.getFullYear()}-${String(startDate.getMonth() + 1).padStart(2, '0')}-${String(startDate.getDate()).padStart(2, '0')}`
  return rawData.value.filter(d => d.time >= startStr)
}

// ========== 计算：业绩收益率 ==========
function getPerformanceData(filtered: SimpleKLineData[]): PerfPoint[] {
  if (filtered.length === 0) return []
  const fundFirstValue = filtered[0]?.value || 1

  const hs300Map = new Map<string, number>()
  hs300Data.value.forEach(h => hs300Map.set(h.time, h.value))

  const fundStartTime = filtered[0]?.time
  let hs300FirstValue = 1
  for (const h of hs300Data.value) {
    if (h.time >= fundStartTime) { hs300FirstValue = h.value; break }
  }
  let lastValidHS300Value = hs300FirstValue

  return filtered.map(point => {
    const fundReturn = ((point.value - fundFirstValue) / fundFirstValue) * 100
    let hs300Return = 0
    const hs300Value = hs300Map.get(point.time)
    if (hs300Value !== undefined) {
      lastValidHS300Value = hs300Value
      if (hs300FirstValue > 0) {
        hs300Return = ((hs300Value - hs300FirstValue) / hs300FirstValue) * 100
      }
    } else {
      if (hs300FirstValue > 0 && lastValidHS300Value > 0) {
        hs300Return = ((lastValidHS300Value - hs300FirstValue) / hs300FirstValue) * 100
      }
    }
    return { time: point.time, fundReturn, hs300Return }
  })
}

// ========== 数据加载 ==========
/** HS300 返回值是「新->旧」，这里转成图表要的「旧->新」 */
function toHS300Points(records: { date: string; netValue: number }[]) {
  return records.map(item => ({ time: item.date, value: item.netValue })).reverse()
}

let retryTimer: number | null = null

async function loadData() {
  if (!props.fundCode) return
  isLoading.value = true
  hasError.value = false
  try {
    // [FIX] 去掉 clearFundCache，避免每次挂载都强制刷新导致串行队列拥堵
    // clearFundCache(props.fundCode)
    // 串行加载！共用 Data_netWorthTrend 全局变量
    const kline = await fetchSimpleKLineData(props.fundCode, 400)
    const hs300 = await fetchHS300History(400)
    rawData.value = kline
    hs300Data.value = toHS300Points(hs300)

    // [EDGE] 拿不到沪深300（脚本超时/被别的请求挤掉）时补一次，否则对比线整条消失
    if (hs300.length === 0) {
      console.warn('[MiniKLineChart] 沪深300数据为空，对比线不显示:', props.fundCode)
      retryTimer = window.setTimeout(async () => {
        const retry = await fetchHS300History(400)
        if (retry.length > 0) {
          hs300Data.value = toHS300Points(retry)
          await nextTick()
          drawChart()
        }
      }, 2000)
    }

    await nextTick()
    drawChart()
  } catch (err) {
    console.error('[MiniKLineChart] 加载失败:', props.fundCode, err)
    hasError.value = true
  } finally {
    isLoading.value = false
  }
}

// ========== 加载实时数据（净值/估值）==========
// [FIX] 参考 Detail 逻辑：调用 fetchFundAccurateData
async function loadRealtime() {
  if (!props.fundCode) return
  // [WHAT] 外部已给实时数据（全景大屏）时不再自己请求，避免重复拉取
  if (props.realtime) return
  try {
    const data = await fetchFundAccurateData(props.fundCode)
    // [DEBUG] 调试日志
    // console.log('[MiniKLineChart] 实时数据加载完成:', props.fundCode, data)
    if (data && data.currentValue > 0) {
      realtimeData.value = {
        currentValue: data.currentValue,
        dayChange: data.dayChange,
        dataSource: data.dataSource,
        isNav: data.isNav
      }
      await nextTick()
      drawChart()
    } else {
      // console.warn('[MiniKLineChart] 实时数据无效:', props.fundCode, data)
    }
  } catch (err) {
    // console.warn('[MiniKLineChart] 实时数据加载失败:', props.fundCode, err)
  }
}

// ========== 点击事件处理 ==========
function handleCanvasClick(e: MouseEvent) {
  const canvas = canvasRef.value
  if (!canvas) return

  const rect = canvas.getBoundingClientRect()
  const x = e.clientX - rect.left
  const y = e.clientY - rect.top

  // 获取当前显示的数据
  const filtered = getFilteredData()
  if (filtered.length === 0) return

  const perfData = getPerformanceData(filtered)
  if (perfData.length === 0) return

  // 计算图表区域（与 drawChart 共用同一套排版，命中判定才不会和画出来的位置错开）
  const width = rect.width
  const height = rect.height
  const { padding } = computeLayout(width, height)
  const mainHeight = height - padding.top - padding.bottom
  const chartWidth = width - padding.left - padding.right

  // [FIX] 和 drawChart 完全一致：先算「今天延伸点」（估值点），命中判定必须用同一套坐标，
  //       否则延伸点的 x 坐标算错，点不中今天的交易（如 9.30 加仓点）
  const today = new Date()
  const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
  let extendedPerfData = perfData
  if (rt.value && rt.value.currentValue > 0) {
    const lastDate = filtered[filtered.length - 1]?.time?.split(' ')[0] || ''
    if (lastDate !== todayStr) {
      const fundFirstValue = filtered[0]?.value || 1
      const fundReturn = ((rt.value.currentValue - fundFirstValue) / fundFirstValue) * 100
      extendedPerfData = [...perfData, {
        time: todayStr,
        fundReturn,
        hs300Return: perfData[perfData.length - 1]?.hs300Return ?? 0
      }]
    }
  }
  const hasExtension = extendedPerfData.length > perfData.length

  // 计算收益率范围（和 drawChart 保持一致，必须包含延伸点 + HS300 + 成本线，
  // 否则 toY 映射和画出来的位置不一致，高亮红点会跑到下方很远的地方）
  const showHS300Line = props.showHS300 !== false && hs300Data.value.length > 0
  const allReturns = [
    ...extendedPerfData.map(d => d.fundReturn),
    ...(showHS300Line ? extendedPerfData.map(d => d.hs300Return) : []),
  ]
  if ((props.costNavValue ?? 0) > 0) {
    const firstVal = filtered[0]?.value || 1
    allReturns.push((((props.costNavValue ?? 0) - firstVal) / firstVal) * 100)
  }
  let minR = Math.min(...allReturns, 0)
  let maxR = Math.max(...allReturns, 0)
  const margin = ((maxR - minR) || 2) * 0.1
  minR -= margin; maxR += margin
  const range = maxR - minR || 1

  const toY = (r: number) => padding.top + mainHeight * (1 - (r - minR) / range)
  // [FIX] toX 必须用 extendedPerfData.length，否则最后一个延伸点会超出画布、点不中
  const toX = (i: number) => padding.left + (chartWidth / Math.max(extendedPerfData.length - 1, 1)) * i

  // 获取交易记录
  // [FIX] 定投(auto_invest) **不画**买卖点（用户明确要求：定投资金 K线上不要添加买入点）。
  //       原代码不过滤类型，定投会被当成「非 buy」→ 画成绿色卖点，与需求相反。
  const trades = getTradesByCode(props.fundCode).filter(t => t.type === 'buy' || t.type === 'sell')
  const tTrades = getTTradesByCode(props.fundCode)

  // 检测是否点击了交易标记点
  let clickedTrade: any = null
  let clickedTTrade: any = null
  let clickedTTradeType: 'buy' | 'sell' | null = null

  // [FIX] 严格匹配日期，匹配不到再检查是否是今天的交易（延伸点），与 drawChart 的画法一致；
  //       不再用 findDateIndex（有 7 天兜底会把 9.30 误匹配到 9.29），并且取「最近命中」而非第一个命中，
  //       避免相邻日期的交易点互相遮挡（例如 9.29 加仓点挡住 9.30 加仓点）
  let bestTradeDist = 10
  for (const trade of trades) {
    const tradeDateOnly = (trade.date.split(' ')[0] || trade.date).slice(0, 10)
    const strictIdx = filtered.findIndex(d => {
      const dDateOnly = (d.time.split(' ')[0] || d.time).slice(0, 10)
      return dDateOnly === tradeDateOnly
    })

    let perfIdx = -1
    let fundReturn = 0
    if (strictIdx !== -1) {
      perfIdx = strictIdx
      fundReturn = perfData[strictIdx]?.fundReturn ?? 0
    } else if (hasExtension && tradeDateOnly === todayStr) {
      perfIdx = extendedPerfData.length - 1
      fundReturn = extendedPerfData[perfIdx].fundReturn
    } else {
      continue
    }

    const px = toX(perfIdx)
    const py = toY(fundReturn)
    const dist = Math.sqrt((px - x) ** 2 + (py - y) ** 2)
    if (dist < bestTradeDist) {
      bestTradeDist = dist
      clickedTrade = { ...trade, x: px, y: py }
    }
  }

  // 检测T交易点（同样严格匹配 + 延伸点逻辑 + 最近命中）
  if (!clickedTrade) {
    let bestTDist = 10
    for (const t of tTrades) {
      const buyDateOnly = (t.buyDate.split(' ')[0] || t.buyDate).slice(0, 10)
      const sellDateOnly = (t.sellDate.split(' ')[0] || t.sellDate).slice(0, 10)

      const buyIdx = filtered.findIndex(d => ((d.time.split(' ')[0] || d.time).slice(0, 10)) === buyDateOnly)
      const sellIdx = filtered.findIndex(d => ((d.time.split(' ')[0] || d.time).slice(0, 10)) === sellDateOnly)

      let buyPerfIdx = -1, sellPerfIdx = -1, buyReturn = 0, sellReturn = 0
      if (buyIdx !== -1) { buyPerfIdx = buyIdx; buyReturn = perfData[buyIdx]?.fundReturn ?? 0 }
      else if (hasExtension && buyDateOnly === todayStr) { buyPerfIdx = extendedPerfData.length - 1; buyReturn = extendedPerfData[buyPerfIdx].fundReturn }
      else continue

      if (sellIdx !== -1) { sellPerfIdx = sellIdx; sellReturn = perfData[sellIdx]?.fundReturn ?? 0 }
      else if (hasExtension && sellDateOnly === todayStr) { sellPerfIdx = extendedPerfData.length - 1; sellReturn = extendedPerfData[sellPerfIdx].fundReturn }
      else continue

      const bx = toX(buyPerfIdx), by = toY(buyReturn)
      const sx = toX(sellPerfIdx), sy = toY(sellReturn)

      const distB = Math.sqrt((bx - x) ** 2 + (by - y) ** 2)
      if (distB < bestTDist) { bestTDist = distB; clickedTTrade = { ...t, x: bx, y: by }; clickedTTradeType = 'buy' }
      const distS = Math.sqrt((sx - x) ** 2 + (sy - y) ** 2)
      if (distS < bestTDist) { bestTDist = distS; clickedTTrade = { ...t, x: sx, y: sy }; clickedTTradeType = 'sell' }
    }
  }

  // 设置点击状态
  if (clickedTrade) {
    clickedPoint.value = {
      x: clickedTrade.x,
      y: clickedTrade.y,
      data: {
        type: 'trade',
        trade: clickedTrade
      }
    }
    drawChart()
  } else if (clickedTTrade) {
    clickedPoint.value = {
      x: clickedTTrade.x,
      y: clickedTTrade.y,
      data: {
        type: 'ttrade',
        ttrade: clickedTTrade,
        ttradeType: clickedTTradeType
      }
    }
    drawChart()
  } else {
    // 点击空白处关闭提示
    if (clickedPoint.value) {
      clickedPoint.value = null
      drawChart()
    }
  }
}

// ========== Canvas 绘制 ==========
function drawChart() {
  const canvas = canvasRef.value
  const container = containerRef.value
  if (!canvas || !container) return

  // 设置 canvas 尺寸
  const rect = container.getBoundingClientRect()
  const dpr = window.devicePixelRatio || 1
  canvas.width = rect.width * dpr
  canvas.height = rect.height * dpr
  canvas.style.width = rect.width + 'px'
  canvas.style.height = rect.height + 'px'

  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.setTransform(1, 0, 0, 1, 0, 0) // [FIX] 重置 transform，避免 scale 累积导致坐标偏移
  ctx.scale(dpr, dpr)

  const width = rect.width
  const height = rect.height
  // [FIX] 紧凑布局：padding 大幅缩小，让更多空间留给曲线
  const { hasInfo, twoLineHeader, infoBarHeight, padding } = computeLayout(width, height)
  const mainHeight = height - padding.top - padding.bottom
  const chartWidth = width - padding.left - padding.right
  const colors = getColors()

  // 背景
  ctx.fillStyle = colors.bgPrimary
  ctx.fillRect(0, 0, width, height)

  // ========== 顶部信息条 ==========
  // [FIX] 原来是「名称左 / 涨跌幅居中 / 市值偏右 / 收益率最右」四组死坐标：
  //       窄图（手机 2 列 186px、全景列 ~145px）上名称会和居中的涨跌幅压字，
  //       收益率又正好落在右上角「详情 / 移除」按钮底下。
  //       现在改成：右侧的量按 measureText 实际宽度从右往左排（右边界让开悬浮按钮），
  //       基金名拿剩下的空间并按像素截断；放不下就直接不画，宁缺勿重叠。
  if (hasInfo) {
    const reserve = props.topRightReserve || 0
    const rightLimit = width - 2 - reserve
    // [WHAT] 窄图上省掉「净值 / 估值」后缀（约 26px），把空间让给基金名
    const compact = width < 280
    const suffix = compact ? '' : (rt.value ? (rt.value.isNav ? ' 净值' : ' 估值') : '')

    // 右对齐的量：累计收益率 → 市值 → 当日涨跌幅（从右往左依次排）
    const rightItems: { text: string; color: string; font: string }[] = []
    if (props.returnRate !== undefined && props.returnRate !== null) {
      rightItems.push({
        text: `${props.returnRate >= 0 ? '+' : ''}${props.returnRate.toFixed(2)}%`,
        color: props.returnRate >= 0 ? colors.upColor : colors.downColor,
        font: 'bold 9px Arial',
      })
    }
    // [FIX] 右对齐市值：仅当 showMarketValue 开启、且非内联模式（showNameMarketValue）时绘制，
    //       避免与「基金名后内联市值」重复显示；关闭 showMarketValue 时（移动端 / 全景大屏）完全不画
    // [WHAT] 金额走 fmtWan（≥1万→x.xx万），与持仓列口径一致
    if (props.marketValue !== undefined && props.marketValue !== null && props.showMarketValue && !props.showNameMarketValue) {
      rightItems.push({
        text: fmtWan(props.marketValue),
        color: colors.textSecondary,
        font: '9px Arial',
      })
    }
    // [HOW] isNav 由数据生产方（fetchFundAccurateData / useFundValuation）统一判定，此处只消费
    if (rt.value && rt.value.dayChange !== undefined) {
      const dayChange = rt.value.dayChange
      rightItems.push({
        text: `${dayChange >= 0 ? '+' : ''}${dayChange.toFixed(2)}%${suffix}`,
        color: dayChange >= 0 ? colors.upColor : colors.downColor,
        font: 'bold 10px Arial',
      })
    }

    // 先量后画：两行时名称独占第一行（整行宽），单行时只拿右侧排完剩下的空间
    const GAP = 6
    const placed: { text: string; color: string; font: string; x: number }[] = []
    let cursor = rightLimit
    for (const it of rightItems) {
      ctx.font = it.font
      const w = ctx.measureText(it.text).width
      if (!twoLineHeader && cursor - w - padding.left < MIN_NAME_WIDTH) break // 放不下就整段不画
      placed.push({ ...it, x: cursor })
      cursor = cursor - w - GAP
    }
    // [WHAT] 名称后附加值（持仓市值 / 未出仓）：仅当 showNameMarketValue 开启时
    // [WHY] 全景大屏星标K线要在基金名后面直接关联持仓市值，没有持仓显示「未出仓」
    // [HOW] 先量出后缀宽度，从 nameMax 里扣掉，保证「名称…后缀」整体不压到右侧的涨跌幅
    let nameSuffix = ''
    let suffixColor = colors.textSecondary
    if (props.showNameMarketValue) {
      if (props.marketValue !== undefined && props.marketValue !== null) {
        nameSuffix = ` ${fmtWan(props.marketValue)}`
      } else {
        nameSuffix = ' 未持仓'
      }
    }
    ctx.font = '9px Arial'
    const suffixWidth = nameSuffix ? ctx.measureText(nameSuffix).width : 0
    const SUFFIX_GAP = 4

    const nameMax = twoLineHeader
      ? rightLimit - padding.left - 2 - suffixWidth - SUFFIX_GAP
      : Math.max(0, cursor - padding.left - 2 - suffixWidth - SUFFIX_GAP)

    // 基金名称（代码兜底）
    const nameY = twoLineHeader ? 11 : infoBarHeight - 3
    // [WHAT] 名称颜色跟随「净值是否已更新」状态，与 .home 持仓趋势 FundGridItem 同口径
    //        交易中=灰 / 未更新=灰(与交易中同色) / 已更新=暗黄(textUpdated，与全局 --fund-name-accent 一致)；无状态则用默认主色（全景大屏等未传时）
    ctx.fillStyle = props.updateStatus === 'updated'
      ? colors.textUpdated
      : props.updateStatus === 'not-updated'
        ? colors.textSecondary
        : props.updateStatus === 'pending'
          ? colors.textSecondary
          : colors.textPrimary
    ctx.font = 'bold 10px Arial'
    ctx.textAlign = 'left'
    const drawnName = ellipsize(ctx, props.fundName || props.fundCode, nameMax)
    ctx.fillText(drawnName, padding.left, nameY)
    // [FIX] 必须在「还是 10px 粗体」时量名称真实宽度，再切到 9px 画后缀；
    //       若在 9px 下量 10px 粗体名称，量出的宽度偏小 → 后缀被左移压到名称上（用户反馈「叠加」）
    const nameDrawnWidth = ctx.measureText(drawnName).width

    // 名称后附加值（紧挨名称右侧）
    if (nameSuffix) {
      ctx.font = '9px Arial'
      ctx.fillStyle = suffixColor
      ctx.fillText(nameSuffix, padding.left + nameDrawnWidth + SUFFIX_GAP, nameY + 1)
    }

    // [WHAT] 第二行【左侧】持仓金额：仅 showLeftMarketValue 开启、且是「两行头」窄图时绘制，
    //        与右侧的「当日% / 累计%」分列两翼。单行模式下会和基金名挤在一起，故跳过。
    if (props.showLeftMarketValue && twoLineHeader && props.marketValue !== undefined && props.marketValue !== null) {
      const leftY = 23
      ctx.textAlign = 'left'
      ctx.font = '9px Arial'
      ctx.fillStyle = colors.textSecondary
      ctx.fillText(`持仓 ${fmtWan(props.marketValue)}`, padding.left, leftY)
    }

    // 右侧的量
    ctx.textAlign = 'right'
    for (const it of placed) {
      ctx.font = it.font
      ctx.fillStyle = it.color
      ctx.fillText(it.text, it.x, twoLineHeader ? 23 : infoBarHeight - 3)
    }
  }

  const filtered = getFilteredData()
  if (filtered.length < 2) {
    ctx.fillStyle = colors.textSecondary
    ctx.font = '12px Arial'
    ctx.textAlign = 'center'
    ctx.fillText('数据不足', width / 2, height / 2)
    return
  }

  const perfData = getPerformanceData(filtered)
  const showHS300Line = props.showHS300 !== false && hs300Data.value.length > 0

  // ========== 先计算 extendedPerfData（用于后续所有坐标计算）==========
  // [FIX] 延伸点的收益率必须相对于 filtered[0].value 计算，与 getPerformanceData 基准一致
  //       不能用 lastPoint.value，否则 Y 坐标完全错误（Detail 页面也是以第一个点为基准）
  let extendedPerfData = perfData
  if (rt.value && rt.value.currentValue > 0) {
    const today = new Date()
    const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
    
    const lastPoint = filtered[filtered.length - 1]
    const lastDate = lastPoint?.time?.split(' ')[0] || ''
    
    if (lastDate !== todayStr) {
      const fundFirstValue = filtered[0]?.value || 1
      const fundReturn = ((rt.value.currentValue - fundFirstValue) / fundFirstValue) * 100
      
      extendedPerfData = [...perfData, {
        time: todayStr,
        fundReturn,
        hs300Return: perfData[perfData.length - 1]?.hs300Return ?? 0
      }]
    }
  }

  // ========== 收益率范围（必须包含 extendedPerfData 的所有点）==========
  const allReturns = [
    ...extendedPerfData.map(d => d.fundReturn),
    ...(showHS300Line ? extendedPerfData.map(d => d.hs300Return) : []),
  ]
  if ((props.costNavValue ?? 0) > 0) {
    const firstVal = filtered[0]?.value || 1
    allReturns.push((((props.costNavValue ?? 0) - firstVal) / firstVal) * 100)
  }
  let minR = Math.min(...allReturns, 0)
  let maxR = Math.max(...allReturns, 0)
  const margin = ((maxR - minR) || 2) * 0.1
  minR -= margin; maxR += margin
  const range = maxR - minR || 1

  const toY = (r: number) => padding.top + mainHeight * (1 - (r - minR) / range)
  // [FIX] toX 也必须用 extendedPerfData.length，否则最后一个延伸点会超出画布
  const toX = (i: number) => padding.left + (chartWidth / Math.max(extendedPerfData.length - 1, 1)) * i

  // ========== 网格线 + Y轴刻度 ==========
  ctx.strokeStyle = colors.gridColor
  ctx.lineWidth = 1
  ctx.fillStyle = colors.textSecondary
  ctx.font = '8px Arial'
  ctx.textAlign = 'left'
  const reserve = props.topRightReserve || 0
  for (let i = 0; i <= 4; i++) {
    const r = maxR - range * i / 4
    const y = toY(r)
    ctx.beginPath(); ctx.moveTo(padding.left, y); ctx.lineTo(width - padding.right, y); ctx.stroke()
    // [FIX] 最上面那个刻度（累计涨幅）正好落在右上角「移除」按钮底下 → 改成右对齐并左移让开
    if (reserve > 0 && y < RESERVE_BOTTOM) {
      ctx.textAlign = 'right'
      ctx.fillText(`${r.toFixed(1)}%`, width - reserve - 2, y + 3)
      ctx.textAlign = 'left'
    } else {
      ctx.fillText(`${r.toFixed(1)}%`, width - padding.right + 3, y + 3)
    }
  }

  // ========== 0% 基准线 ==========
  const zeroY = toY(0)
  ctx.strokeStyle = colors.borderColor
  ctx.lineWidth = 1
  ctx.beginPath(); ctx.moveTo(padding.left, zeroY); ctx.lineTo(width - padding.right, zeroY); ctx.stroke()

  // ========== 成本线 ==========
  if ((props.costNavValue ?? 0) > 0) {
    const firstVal = filtered[0]?.value || 1
    const costR = (((props.costNavValue ?? 0) - firstVal) / firstVal) * 100
    const costY = toY(costR)
    ctx.beginPath(); ctx.moveTo(padding.left, costY); ctx.lineTo(width - padding.right, costY)
    ctx.strokeStyle = '#1677ff'; ctx.lineWidth = 1; ctx.setLineDash([5, 3]); ctx.stroke(); ctx.setLineDash([])
    
    // 成本线标签
    ctx.fillStyle = '#1677ff'; ctx.font = '8px Arial'; ctx.textAlign = 'left'
    ctx.fillText(`成 ${(props.costNavValue ?? 0).toFixed(3)}`, padding.left + 3, costY - 3)
  }

  // ========== 基金曲线（带渐变填充）==========
  const fundPoints = extendedPerfData.map((d, i) => ({ x: toX(i), y: toY(d.fundReturn) }))
  if (fundPoints.length > 1) {
    const lastPoint = extendedPerfData[extendedPerfData.length - 1]
    const isUp = (lastPoint?.fundReturn ?? 0) >= 0
    const lineColor = isUp ? colors.upColor : colors.downColor
    const grad = ctx.createLinearGradient(0, padding.top, 0, zeroY)
    grad.addColorStop(0, lineColor + '40')
    grad.addColorStop(1, lineColor + '05')
    ctx.fillStyle = grad
    ctx.beginPath()
    ctx.moveTo(fundPoints[0].x, zeroY)
    for (let i = 0; i < fundPoints.length; i++) ctx.lineTo(fundPoints[i].x, fundPoints[i].y)
    ctx.lineTo(fundPoints[fundPoints.length - 1].x, zeroY)
    ctx.closePath(); ctx.fill()

    ctx.strokeStyle = lineColor; ctx.lineWidth = 1.5
    ctx.beginPath()
    for (let i = 0; i < fundPoints.length; i++) {
      if (i === 0) ctx.moveTo(fundPoints[0].x, fundPoints[0].y)
      else ctx.lineTo(fundPoints[i].x, fundPoints[i].y)
    }
    ctx.stroke()
  }

  // ========== 沪深300 曲线 ==========
  // [FIX] 原来是「灰色半透明虚线」，小图里基本看不见，用户以为没画。
  //       改成和 Detail 页 OKXChart 一致的黄色实线（浅色主题压深一档保证可读）
  if (showHS300Line) {
    ctx.strokeStyle = colors.hs300Color
    ctx.lineWidth = 1.3
    ctx.setLineDash([])
    ctx.beginPath()
    let started = false
    for (let i = 0; i < perfData.length; i++) {
      const p = perfData[i]
      if (!p || isNaN(p.hs300Return)) continue
      const x = toX(i), y = toY(p.hs300Return)
      if (!started) { ctx.moveTo(x, y); started = true } else { ctx.lineTo(x, y) }
    }
    if (started) ctx.stroke()
  }

  // ========== X轴日期标签 ==========
  ctx.fillStyle = colors.textSecondary; ctx.font = '8px Arial'; ctx.textAlign = 'center'
  const labelStep = Math.max(1, Math.floor(perfData.length / 4))
  for (let i = 0; i < perfData.length; i += labelStep) {
    const d = perfData[i]
    if (d) {
      const datePart = (d.time.split(' ')[0] || d.time).slice(5) // MM-DD
      ctx.fillText(datePart, toX(i), height - 8)
    }
  }

  // ========== 交易点标记 ==========
  // [FIX] 定投不画买卖点，理由/口径同上方 handleCanvasClick（两处必须一致，否则画出来的点点不中）
  const trades = getTradesByCode(props.fundCode).filter(t => t.type === 'buy' || t.type === 'sell')
  const tTrades = getTTradesByCode(props.fundCode)

  // 获取今天的日期字符串
  const today = new Date()
  const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
  const hasExtension = extendedPerfData.length > perfData.length

  // [DEBUG] 调试日志
  // if (trades.length > 0) {
  //   console.log('[MiniKLineChart] 交易记录:', trades)
  //   console.log('[MiniKLineChart] 今天日期:', todayStr)
  //   console.log('[MiniKLineChart] hasExtension:', hasExtension)
  //   console.log('[MiniKLineChart] filtered 最后日期:', filtered[filtered.length - 1]?.time)
  //   console.log('[MiniKLineChart] extendedPerfData 长度:', extendedPerfData.length)
  // }

  for (const trade of trades) {
    // [FIX] 不能用 findDateIndex（有7天兜底），今天的交易日期不在 filtered 里会错误匹配到最近日期
    // 必须严格匹配日期，匹配不到就检查是否是今天（延伸点）
    const tradeDateOnly = (trade.date.split(' ')[0] || trade.date).slice(0, 10)
    const strictIdx = filtered.findIndex(d => {
      const dDateOnly = (d.time.split(' ')[0] || d.time).slice(0, 10)
      return dDateOnly === tradeDateOnly
    })

    // [DEBUG] 调试日志
    // console.log('[MiniKLineChart] 交易日期:', trade.date, '→ 提取:', tradeDateOnly, '→ strictIdx:', strictIdx)

    let perfIdx: number
    let fundReturn: number

    if (strictIdx !== -1) {
      // 严格匹配成功
      perfIdx = strictIdx
      fundReturn = perfData[strictIdx]?.fundReturn ?? 0
    } else if (hasExtension && tradeDateOnly === todayStr) {
      // 今天的交易 → 使用延伸点
      perfIdx = extendedPerfData.length - 1
      fundReturn = extendedPerfData[perfIdx].fundReturn
    } else {
      // [DEBUG] 调试日志
      // console.log('[MiniKLineChart] 跳过交易点:', trade.date, '原因: strictIdx=-1 且 (hasExtension=', hasExtension, '或 tradeDateOnly !== todayStr)')
      continue
    }

    const x = toX(perfIdx)
    const y = toY(fundReturn)
    const isBuy = trade.type === 'buy'
    ctx.beginPath()
    ctx.arc(x, y, 2.5, 0, Math.PI * 2)
    // [WHAT] 买入点按金额深浅着色（浅=少，深=多）；卖出保持绿
    ctx.fillStyle = isBuy ? getBuyAmountColor(trade.amount) : colors.downColor
    ctx.fill()
  }

  // ========== T交易紫色点 + 虚线连接 ==========
  for (const t of tTrades) {
    let buyIdx = findDateIndex(filtered, t.buyDate)
    let sellIdx = findDateIndex(filtered, t.sellDate)
    let buyPerfIdx = buyIdx
    let sellPerfIdx = sellIdx
    let buyReturn = perfData[buyIdx]?.fundReturn ?? 0
    let sellReturn = perfData[sellIdx]?.fundReturn ?? 0

    // [FIX] 提取日期部分进行比较，避免时间部分导致比较失败
    const buyDateOnly = (t.buyDate.split(' ')[0] || t.buyDate).slice(0, 10)
    const sellDateOnly = (t.sellDate.split(' ')[0] || t.sellDate).slice(0, 10)

    // 如果买入日期找不到，检查是否是今天且存在延伸点
    if (buyIdx === -1 && hasExtension && buyDateOnly === todayStr) {
      buyPerfIdx = extendedPerfData.length - 1
      buyReturn = extendedPerfData[buyPerfIdx].fundReturn
    } else if (buyIdx === -1) {
      continue
    }

    // 如果卖出日期找不到，检查是否是今天且存在延伸点
    if (sellIdx === -1 && hasExtension && sellDateOnly === todayStr) {
      sellPerfIdx = extendedPerfData.length - 1
      sellReturn = extendedPerfData[sellPerfIdx].fundReturn
    } else if (sellIdx === -1) {
      continue
    }

    const bx = toX(buyPerfIdx), by = toY(buyReturn)
    const sx = toX(sellPerfIdx), sy = toY(sellReturn)

    // 虚线连接
    ctx.strokeStyle = '#a855f780'; ctx.lineWidth = 1; ctx.setLineDash([3, 3])
    ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(sx, sy); ctx.stroke(); ctx.setLineDash([])

    // 紫色点
    for (const [px, py] of [[bx, by], [sx, sy]]) {
      ctx.beginPath(); ctx.arc(px, py, 2, 0, Math.PI * 2)
      ctx.fillStyle = '#a855f7'; ctx.fill()
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1; ctx.stroke()
    }
  }

  // ========== 买入金额深浅图例 ==========
  // [WHAT] 存在买入点时画：浅(左)=少 → 深(右)=多，对应绝对金额着色口径（与图上点一致）
  if (trades.some(t => t.type === 'buy')) {
    const lw = 56, lh = 6
    const lx = (width - lw) / 2
    const ly = height - padding.bottom - lh - 4
    const grad = ctx.createLinearGradient(lx, 0, lx + lw, 0)
    grad.addColorStop(0, getBuyAmountColor(0))
    grad.addColorStop(1, getBuyAmountColor(12000))
    ctx.fillStyle = grad
    ctx.fillRect(lx, ly, lw, lh)
    ctx.strokeStyle = colors.borderColor
    ctx.lineWidth = 0.5
    ctx.strokeRect(lx, ly, lw, lh)
    ctx.fillStyle = colors.textSecondary
    ctx.font = '8px Arial'
    ctx.textAlign = 'left'
    ctx.fillText('少', lx, ly - 2)
    ctx.textAlign = 'right'
    ctx.fillText('多', lx + lw, ly - 2)
  }

  // ========== 渲染成功后截图存档（避免白屏 + 加载中）==========
  // [WHY] 仅在「数据已画出」(filtered>=2，已绕过上方 early-return) 后调用；
  //       点中交易点的 tooltip 不计入快照，保持快照干净。
  if (!clickedPoint.value) {
    scheduleSnapshotCapture()
  }

  // ========== 点击提示框 ==========
  if (clickedPoint.value) {
    const cp = clickedPoint.value
    const data = cp.data

    // 垂直线
    ctx.strokeStyle = colors.textSecondary + '60'
    ctx.lineWidth = 1
    ctx.setLineDash([3, 3])
    ctx.beginPath()
    ctx.moveTo(cp.x, padding.top)
    ctx.lineTo(cp.x, height - padding.bottom)
    ctx.stroke()
    ctx.setLineDash([])

    // 高亮点
    ctx.beginPath()
    ctx.arc(cp.x, cp.y, 4, 0, Math.PI * 2)
    // [WHAT] 买入点高亮也用金额深浅色，与图上一致；T交易保持紫
    const hiColor = data.type === 'ttrade'
      ? '#a855f7'
      : (data.type === 'trade' && data.trade.type === 'buy'
        ? getBuyAmountColor(data.trade.amount)
        : colors.upColor)
    ctx.fillStyle = hiColor
    ctx.fill()
    ctx.strokeStyle = '#fff'
    ctx.lineWidth = 1.5
    ctx.stroke()

    // 根据类型构建提示框内容
    let lines: string[] = []
    let borderColor = colors.borderColor

    if (data.type === 'trade') {
      const trade = data.trade
      const isBuy = trade.type === 'buy'
      borderColor = isBuy ? colors.upColor : colors.downColor
      // [WHAT] 涨幅 = 该交易点当天的净值(基准) → 最新估值/净值的涨跌
      // [WHY] 基准必须是「这笔交易当天那一根的净值」，而不是区间首根净值 —— 否则点不同的交易点
      //       算出来是同一个数（区间累计），与用户预期「每个点位到现在最新的涨幅都不一样」相悖。
      //       最新值优先取实时估值 rt.value.currentValue（含今日分时估值），盘后用最后一根已发布净值兜底。
      const perfSeries = getFilteredData()
      const base = trade.netValue || 0
      const latestValue = (rt.value?.currentValue && rt.value.currentValue > 0)
        ? rt.value.currentValue
        : (perfSeries[perfSeries.length - 1]?.value ?? 0)
      const gainPct = base > 0 ? ((latestValue - base) / base) * 100 : 0
      lines = [
        `${isBuy ? '加仓' : '减仓'} ${trade.date}`,
        `金额: ${trade.amount.toFixed(2)} 元`,
        `净值: ${trade.netValue.toFixed(4)}`,
        `涨幅: ${gainPct >= 0 ? '+' : ''}${gainPct.toFixed(2)}%`
      ]
    } else if (data.type === 'ttrade') {
      const t = data.ttrade
      const isBuy = data.ttradeType === 'buy'
      const isProfit = t.profit >= 0
      borderColor = '#a855f7'
      lines = [
        `${isBuy ? '做T买入' : '做T卖出'} ${isBuy ? t.buyDate : t.sellDate}`,
        `金额: ${(isBuy ? t.buyAmount : t.sellAmount).toFixed(2)} 元`,
        `净值: ${(isBuy ? t.buyNetValue : t.sellNetValue).toFixed(4)}`,
        `做T收益: ${isProfit ? '+' : ''}${t.profit.toFixed(2)} 元`,
        `收益率: ${isProfit ? '+' : ''}${t.returnRate.toFixed(2)}%`,
        `持有天数: ${t.holdingDays} 天`
      ]
    }

    // 测量提示框尺寸
    ctx.font = '10px Arial'
    const maxWidth = Math.max(...lines.map(l => ctx.measureText(l).width))
    const boxWidth = maxWidth + 12
    const lineHeight = 14
    const boxHeight = lines.length * lineHeight + 8

    // 确定提示框位置（自动适应边界，四点都不溢出）
    // [FIX] 之前只夹了 顶/右，基金「买入后下跌」时买点位置偏高，提示框翻到点下方会溢出底边被裁切。
    //       这里先按「点在上方区域→放上方、点在下方区域→放下方」「点在左/右区域→放右/左」选主方向，
    //       再用四边界兜底夹紧，保证任何角落点击都能完整看到。
    const boxXRight = cp.x + 8
    const boxXLeft = cp.x - boxWidth - 8
    const boxYAbove = cp.y - boxHeight - 8
    const boxYBelow = cp.y + 8
    // 主方向：上方有空间放上方，否则放下方
    let boxY = (cp.y > padding.top + boxHeight + 8) ? boxYAbove : boxYBelow
    // 主方向：右侧有空间放右侧，否则放左侧
    let boxX = (cp.x < width - padding.right - boxWidth - 8) ? boxXRight : boxXLeft
    // 四边界兜底夹紧
    if (boxY < padding.top) boxY = padding.top
    if (boxY + boxHeight > height - padding.bottom) boxY = height - padding.bottom - boxHeight
    if (boxX < padding.left) boxX = padding.left
    if (boxX + boxWidth > width - padding.right) boxX = width - padding.right - boxWidth

    // 绘制提示框背景
    ctx.fillStyle = 'rgba(0, 0, 0, 0.85)'
    ctx.beginPath()
    ctx.roundRect(boxX, boxY, boxWidth, boxHeight, 4)
    ctx.fill()

    // 绘制提示框边框
    ctx.strokeStyle = borderColor
    ctx.lineWidth = 1
    ctx.stroke()

    // 绘制提示文字
    ctx.textAlign = 'left'
    ctx.font = '10px Arial'
    lines.forEach((line, i) => {
      let lineColor = '#ffffff'
      if (data.type === 'ttrade' && (line.startsWith('做T收益') || line.startsWith('收益率'))) {
        lineColor = data.ttrade.profit >= 0 ? colors.upColor : colors.downColor
      } else if (data.type === 'trade' && line.startsWith('涨幅')) {
        // [WHAT] 涨幅按涨跌染色，和 累计收益率线 / 当日涨跌幅 一致
        const m = line.match(/-?\d+(?:\.\d+)?/)
        const v = m ? parseFloat(m[0]) : 0
        lineColor = v >= 0 ? colors.upColor : colors.downColor
      }
      ctx.fillStyle = lineColor
      ctx.fillText(line, boxX + 6, boxY + 14 + i * lineHeight)
    })
  }
}

// ========== 生命周期 ==========
onMounted(() => {
  loadData()
  loadRealtime()
  // 1分钟自动刷新实时数据
  refreshTimer = setInterval(() => {
    loadRealtime()
  }, 60000)
})
watch(() => props.fundCode, () => {
  loadData()
  loadRealtime()
})
watch(() => props.period, () => { nextTick(drawChart) })
watch(() => themeStore?.actualTheme, () => { nextTick(drawChart) })
// [WHAT] 外部实时数据变化就重绘；外部撤走数据（变 null）时补一次自取，兜底不空白
watch(() => props.realtime, (val) => {
  if (val) nextTick(drawChart)
  else if (!realtimeData.value) loadRealtime()
})
// [FIX] 监听展示 props 变化时重绘（store 异步加载完成后 props 更新）
// 必须用数组形式监听每个 prop，不能用 () => [props.a, props.b] 因为数组引用不变
watch(
  [() => props.fundName, () => props.marketValue, () => props.returnRate, () => props.costNavValue],
  () => { nextTick(drawChart) }
)

// [WHAT] fundCode / period / 主题 变化时，快照 key 跟着变：读出对应快照当占位，
//        没有则退回「加载中」，不会把旧 code / 旧主题 的快照错配当前图
watch(
  [() => props.fundCode, () => props.period, () => props.colorScheme, () => themeStore?.actualTheme],
  () => { snapshot.value = readSnapshot() }
)

// ResizeObserver 自适应
let ro: ResizeObserver | null = null
onMounted(() => {
  if (containerRef.value) {
    ro = new ResizeObserver(() => nextTick(drawChart))
    ro.observe(containerRef.value)
  }
})
onUnmounted(() => {
  ro?.disconnect()
  if (retryTimer) {
    clearTimeout(retryTimer)
    retryTimer = null
  }
  if (captureTimer) {
    clearTimeout(captureTimer)
    captureTimer = null
  }
  if (refreshTimer) {
    clearInterval(refreshTimer)
    refreshTimer = null
  }
})
</script>

<template>
  <div class="mini-kline">
    <!-- 标题行 -->
    <div class="mini-kline-header">
      <div class="mini-kline-title">
        <span class="code">{{ fundCode }}</span>
      </div>
      <div class="mini-kline-legend">
        <span class="dot fund-dot"></span>
        <span class="dot-label">净值</span>
        <span class="line hs-line"></span>
        <span class="dot-label">沪深300</span>
      </div>
    </div>

    <!-- Canvas -->
    <div ref="containerRef" class="mini-kline-canvas-wrap">
      <!-- [WHAT] 进页面先显示上次渲染的快照占位，避免白底 + 「加载中」突兀闪烁；无快照才显示「加载中」 -->
      <img
        v-if="snapshot && (isLoading || hasError)"
        :src="snapshot"
        class="mini-kline-snapshot"
        alt=""
        aria-hidden="true"
      />
      <div v-if="isLoading && !snapshot" class="mini-kline-loading">加载中...</div>
      <div v-else-if="hasError && !snapshot" class="mini-kline-error">加载失败</div>
      <canvas
        v-show="!isLoading && !hasError"
        ref="canvasRef"
        class="mini-kline-canvas"
        @click="handleCanvasClick"
      ></canvas>
    </div>
  </div>
</template>

<style scoped>
.mini-kline {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  /* [WHAT] 用 CSS 变量包一层：全景大屏列里放的是小图，需要把默认 220px 压下去 */
  min-height: var(--mini-kline-min-height, 220px);
  border: 1px solid var(--border-color, #e0e0e0);
  border-radius: 8px;
  overflow: hidden;
  background: var(--bg-color, #fff);
}

.mini-kline-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 6px 10px;
  border-bottom: 1px solid var(--border-color, #eee);
  background: var(--header-bg, #fafafa);
}

.mini-kline-title .code {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary, #333);
  letter-spacing: 0.5px;
}

.mini-kline-legend {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 10px;
  color: var(--text-secondary, #999);
}

.mini-kline-legend .dot {
  width: 8px; height: 8px; border-radius: 50%;
}
.mini-kline-legend .fund-dot { background: #f6465d; }
.mini-kline-legend .hs-line {
  width: 12px; height: 2px;
  background: repeating-linear-gradient(90deg, #999 0, #999 3px, transparent 3px, transparent 6px);
}
.mini-kline-legend .dot-label { margin-right: 4px; }

.mini-kline-canvas-wrap {
  flex: 1;
  position: relative;
  min-height: var(--mini-kline-canvas-min-height, 180px);
}

.mini-kline-canvas {
  width: 100%;
  height: 100%;
  display: block;
}

/* [WHAT] 上次渲染的快照占位：铺满画布区，进页面瞬间顶掉白底 + 加载中，加载完由 canvas 覆盖 */
.mini-kline-snapshot {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: fill;
  display: block;
}

.mini-kline-loading, .mini-kline-error {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  color: #999;
}
</style>
