<script setup lang="ts">
// [WHY] 星标K线要同时出现在「独立星标页」和「全景大屏第二列」，逻辑不该写两份
// [WHAT] 本组件只负责：读星标列表 → 周期切换 → 用 MiniKLineChart 铺网格
// [WHAT] 估值/净值由 useFundValuation（或父层传入的 liveData）统一提供，本组件不做二次判定，
//        只把 { currentValue, dayChange, isNav } 透传给 MiniKLineChart

import { ref, computed, onMounted, onActivated, onDeactivated, onUnmounted, watch } from 'vue'
import { useRouter } from 'vue-router'
import MiniKLineChart from './MiniKLineChart.vue'
import { getStarredFunds, removeStarredFund, getStarredFundMeta, updateStarredFundMeta, starMetaFromFund, type StarredFundMeta } from '@/utils/storage'
import { showToast, showConfirmDialog } from 'vant'
import { useHoldingStore } from '@/stores/holding'
import { useFundValuation, type FundValuationData } from '@/composables/useFundValuation'
import { getCalendarDateStr } from '@/utils/navDate'
import { isHolidaySync } from '@/utils/holiday'
import { useFundUpdateStatus } from '@/composables/useFundUpdateStatus'
import { useThemeStore } from '@/stores/theme'

type Period = '1m' | '3m' | '6m' | '1y'

const props = withDefaults(defineProps<{
  /** 每行几个图：全景大屏 2 个，独立页 3 个 */
  columns?: number
  /** 当前周期（支持 v-model:period） */
  period?: Period
  /** 是否显示默认顶部工具条。父层要用自己的头部（全景大屏）就传 #toolbar 插槽 */
  showToolbar?: boolean
  /** 每个图右上角的「详情 / 移除」按钮 */
  showControls?: boolean
  /**
   * [WHAT] 是否显示「详情（放大）」按钮；关掉后只剩「移除」
   * [WHY] 手机版卡片只有 186px 宽，两个按钮吃掉 48px，把右上角挡得死死的；
   *       而且手机上点小图标容易误触，只留一个「移除」更符合触屏习惯
   */
  showDetail?: boolean
  /**
   * [WHAT] 默认工具条上的刷新按钮
   * [WHY] 全景大屏有自己的全局刷新按钮，这里再放一个就是两个入口，关掉
   */
  showRefresh?: boolean
  /** [WHAT] 图上是否画持仓市值；全景大屏列窄且左列已有市值，关掉 */
  showMarketValue?: boolean
  /**
   * [WHAT] 把持仓市值（无持仓显示「未出仓」）画在基金名后面内联显示
   * [WHY] 全景大屏要在星标K线基金名后直接关联持仓市值；默认 false 不开启，
   *       独立星标页仍走右对齐市值布局
   */
  showNameMarketValue?: boolean
  /**
   * [WHAT] 每个 K 线卡片第二行【左侧】显示持仓金额（手机版星标页用）
   * [WHY] 用户要求手机页第二行右侧是「当日% / 累计%」，左侧补「持仓金额」；默认 false，仅手机页开启
   */
  showLeftMarketValue?: boolean
  /** [WHAT] 点详情时新开窗口（全景大屏用，避免把大屏页面顶掉）；默认站内跳转 */
  openInNewTab?: boolean
  /** dark = 固定深色；auto = 跟随全局主题 */
  colorScheme?: 'dark' | 'auto'
  /** 单个图表的宽高比 */
  aspectRatio?: string
  /**
   * [WHAT] > 0 时改用 auto-fill 自适应列数（每个图至少这么宽），忽略 columns
   * [WHY] 独立星标页是全屏的，一行放几个应该随窗口宽度变化；全景大屏则是固定 2 个
   */
  minItemWidth?: number
  /**
   * [WHAT] 父层已加载好的实时数据（全景大屏复用自己的 liveFundData）
   * [WHY] 全景大屏每 60s 已经拉过一次全量估值，K线列不传就会再多一轮请求
   */
  liveData?: Map<string, FundValuationData> | null
  /**
   * [WHAT] 工具条是否显示 QDII 圆点开关；默认显示
   * [WHY] 用户要往星标里加一批 QDII 基金专门看 K线，需要一个一眼能切的开关（点亮=只看 QDII，熄灭=只看其他）；
   *       全景大屏用自己的 #toolbar 头部，但也从插槽拿到 qdiiOnly / toggleQdiiOnly 自行渲染，
   *       所以这个开关只控制「内置工具条」（独立星标页）是否显示
   */
  showQdiiFilter?: boolean
  /**
   * [WHAT] 是否在每个 K 线卡片左上角显示「净值是否已更新」状态点
   * [WHY] 用户要求星标K线页去掉「估值/净值」聚合标签，改用与 .home 持仓趋势（FundGridItem）一致的逐只标记：
   *       交易中=灰 / 未更新=灰(与交易中同色) / 已更新=柔白(比纯白暗、不刺眼)。默认关，仅星标页开启，避免污染全景大屏密集布局。
   */
  showUpdateStatus?: boolean
  /**
   * [WHAT] 是否在图表区上方显示「账户配色」图例（支付宝蓝 / 腾讯白 / 京东土黄）
   * [WHY] 用户要按账户给每张卡片染色以便一眼区分，图例负责说明颜色↔账户的对应关系；默认开，需要极简布局的父层可关
   */
  showAccountLegend?: boolean
}>(), {
  columns: 2,
  period: '3m',
  showToolbar: true,
  showControls: true,
  showDetail: true,
  showRefresh: true,
  showMarketValue: true,
  showNameMarketValue: false,
  showLeftMarketValue: false,
  openInNewTab: false,
  colorScheme: 'dark',
  aspectRatio: '16 / 10',
  liveData: null,
  minItemWidth: 0,
  showQdiiFilter: true,
  showUpdateStatus: false,
  showAccountLegend: true,
})

const emit = defineEmits<{ 'update:period': [Period] }>()

const router = useRouter()
const holdingStore = useHoldingStore()
const themeStore = useThemeStore()
// [WHAT] 京东色跟随「实际生效的主题」：auto 模式跟随系统/用户选择，与 MiniKLineChart.getColors() 的 hs300 色一致
const effectiveDark = computed(() =>
  props.colorScheme === 'dark' || (props.colorScheme === 'auto' && themeStore?.actualTheme === 'dark')
)
// [WHAT] 只有父层没给 liveData 时才自己拉一份（独立星标页就是这种用法）
const ownValuation = useFundValuation()

const periodTabs = [
  { key: '1m', label: '1月' },
  { key: '3m', label: '3月' },
  { key: '6m', label: '6月' },
  { key: '1y', label: '1年' },
] as const

// ========== 状态 ==========
const starredList = ref<string[]>([])
const activePeriod = ref<Period>(props.period)
const refreshing = ref(false)
const isReady = ref(false)
/** [WHAT] 递增它就能强制所有图表重挂载（手动刷新时用） */
const reloadTick = ref(0)
let timer: ReturnType<typeof setInterval> | null = null
let tradingTimer: ReturnType<typeof setInterval> | null = null

watch(() => props.period, v => { activePeriod.value = v })
watch(activePeriod, v => emit('update:period', v))

// ========== 实时数据（估值 / 净值）==========
const liveMap = computed(() => props.liveData ?? ownValuation.liveFundData.value)

function realtimeFor(code: string): { currentValue: number; dayChange: number; isNav: boolean } | null {
  const d = liveMap.value.get(code)
  if (!d || !(d.currentValue > 0)) return null
  return {
    currentValue: d.currentValue,
    dayChange: d.dayChange ?? 0,
    isNav: d.isNav,
  }
}

// ========== QDII 筛选（极简圆点开关）==========
// [WHAT] 一个点亮的圆点：点亮=只看 QDII，熄灭(默认)=只看非 QDII（其他）
// [WHY] 用户要往星标里加一批 QDII 基金专门看 K线，要一个一眼能切的开关；
//       默认熄灭=看其他，避免一上来就把现有非 QDII 星标和以后加的 QDII 混在一起
const qdiiOnly = ref(false)
function setQdiiOnly(v: boolean) { qdiiOnly.value = v }
function toggleQdiiOnly() { qdiiOnly.value = !qdiiOnly.value }

// [WHAT] 单只基金的 QDII 标记：持仓里有就用持仓的手动开关，已清仓（持仓里没有）退回星标快照
// [WHY] 与全局口径一致——QDII 判定只用持仓手动开关，不自动从接口推导；清仓后快照里保留了 isQDII
function isQdiiCode(code: string): boolean {
  const h = (holdingStore.holdings || []).find((x: any) => x.code === code)
  if (h) return !!h.isQDII
  return !!getStarredFundMeta(code)?.isQDII
}

// [WHAT] 真正渲染的列表：先按账户排序（starredList），再按 QDII 圆点开关筛选
const displayList = computed(() => {
  if (!qdiiOnly.value) return starredList.value.filter(c => !isQdiiCode(c))
  return starredList.value.filter(c => isQdiiCode(c))
})

/**
 * [WHAT] 当前这一屏用的到底是估值还是净值（给工具条显示用）
 * [WHY] 用户要能一眼看出延线点的数据来源；只要有任一只是估值就显示「估值」
 *       只统计当前筛选后实际展示的基金，避免被隐藏分组干扰基准显示
 */
const valueBasis = computed(() => {
  let nav = 0
  let est = 0
  for (const code of displayList.value) {
    const d = liveMap.value.get(code)
    if (!d || !(d.currentValue > 0)) continue
    if (d.isNav) nav++
    else est++
  }
  if (nav === 0 && est === 0) return ''
  return est > 0 ? '估值' : '净值'
})

/**
 * [WHAT] 当前筛选后实际展示的星标基金的「当天收益」总和（货币单位，元）
 * [WHY] 全景大屏星标K线头部要显示这一屏所有基金的当日盈亏合计；QDII 圆点开关切换后 displayList 变化，合计随之联动
 * [HOW] 直接复用持仓 store 已算好的 `holding.todayProfit`（与 stores/holding.ts 同日收益口径一致，
 *        = shares * prevNav * dayChange/100）；无持仓（仅星标快照）的基金没有市值，跳过不计入。
 */
const displayDailyProfit = computed(() => {
  const holdings = new Map<string, any>((holdingStore.holdings || []).map((h: any) => [h.code, h]))
  let sum = 0
  for (const code of displayList.value) {
    const h = holdings.get(code)
    const tp = h != null ? Number(h.todayProfit) : NaN
    if (Number.isFinite(tp)) sum += tp
  }
  return sum
})

/**
 * [WHAT] 单只基金的「净值是否已更新」状态，与 .home 持仓趋势（FundGridItem.getFundNameClass）同口径：
 *        交易中=灰(pending) / 已更新=柔白(比纯白暗、不刺眼) / 未更新=灰(not-updated，与交易中同色)
 * [WHY] 用户要求星标K线页去掉「估值/净值」聚合标签，改用和持仓趋势一致的逐只标记；颜色取值与 FundGridItem 完全一致。
 * [HOW] 直接复用共享组合式 useFundUpdateStatus（与持仓/量化观察/AI追踪 同一套判定）；交易时间内=灰，
 *       否则优先用持仓 isUpdated，无持仓退回 liveMap.isNav 判定。
 */
const { fundUpdateStatus } = useFundUpdateStatus()

// ========== 持仓信息（名称 / 市值 / 收益率 / 成本净值）==========
// [FIX] 持仓被删后，从星标快照里兜底取 name / 累计涨跌幅 / 成本线，保证还能继续显示
// [WHY] 用户清仓并删除持仓后，星标K线仍想继续关注这只基金。这些字段原本只从 holdingStore 推导，
//       持仓一删就全空；现在删除持仓只清 holdingStore，星标快照保留，靠快照继续显示。
const fundInfoMap = computed(() => {
  const m = new Map<string, { name: string; marketValue?: number; returnRate?: number; costNavValue?: number; source?: string }>()
  const holdings = new Map<string, any>((holdingStore.holdings || []).map((h: any) => [h.code, h]))
  for (const code of starredList.value) {
    const h = holdings.get(code)
    const meta = getStarredFundMeta(code)
    if (h) {
      m.set(code, {
        name: h.name || h.code,
        marketValue: h.marketValue,
        returnRate: h.addedGain,
        costNavValue: h.buyNetValue,
        source: h.source,
      })
    } else {
      // [FIX] 持仓删了也继续显示：用星标快照里的名称 / 累计涨跌幅 / 成本线 / 账户
      m.set(code, {
        name: meta?.name || '',
        returnRate: meta?.addedGain,
        costNavValue: meta?.buyNetValue,
        source: meta?.source,
      })
    }
  }
  return m
})

// ========== 账户配色（卡片 1px 描边 + 图例）==========
// [WHAT] 3 个账户各一色：支付宝蓝(#1677FF) / 腾讯白(#fff) / 京东土黄(HS300 同色系)
// [WHY] 用户要「一眼从图里区分基金属于哪个账户」；与持仓列分组顺序(ali→TX→JD)同一口径。
//       色值走 CSS 变量，深色主题的京东色提亮一档，保证两种主题都看得清。
// [NOTE] source 取值：ali=支付宝 / TX=腾讯 / JD=京东；observe/其他不着色（不属于这 3 个实盘账户）
const ACCOUNT_VAR: Record<string, string> = {
  ali: 'var(--acct-ali)',
  TX: 'var(--acct-tx)',
  JD: 'var(--acct-jd)',
}
/** [WHAT] 该基金卡片描边颜色；非 3 个实盘账户返回 null（用默认边框） */
function accountBorderColor(code: string): string | null {
  const src = fundInfoMap.value.get(code)?.source
  return src ? (ACCOUNT_VAR[src] ?? null) : null
}
const accountLegend = [
  { key: 'ali', label: '支付宝', cssVar: 'var(--acct-ali)' },
  { key: 'TX', label: '腾讯', cssVar: 'var(--acct-tx)' },
  { key: 'JD', label: '京东', cssVar: 'var(--acct-jd)' },
]

// ========== 列表 / 数据加载 ==========
// [WHAT] 账户分组顺序：支付宝 → 腾讯 → 京东 → 其他 → 量化观察
// [WHY] 默认按星标添加顺序会把不同账户的基金穿插在一起，扫一眼看不出哪只属于哪个账户；
//       改成按账户分组后，与左侧持仓列（PanoramaDashboard 的 aliHoldings / txHoldings /
//       jdHoldings / otherHoldings）同一口径，左右两列上下顺序能对齐
// [NOTE] source 取值见 PanoramaDashboard 的账户单选：ali=支付宝 / TX=腾讯 / JD=京东 / observe=量化观察
const ACCOUNT_RANK: Record<string, number> = { ali: 0, TX: 1, JD: 2, observe: 4 }
const RANK_OTHER = 3

function accountRank(source?: string): number {
  if (!source) return RANK_OTHER
  return ACCOUNT_RANK[source] ?? RANK_OTHER
}

/**
 * [WHAT] 星标列表重排：先按账户分组，组内按累计收益(addedGain)降序（与左侧持仓 sortByChange 同口径），
 *       收益相同则兜底保留星标添加顺序
 * [WHY] 持仓列已改为按 addedGain（真ROI=(现价-买价)/买价）排序，星标K线必须同步，否则左右顺序对不上
 * [EDGE] 星标了但不在持仓里的基金没有 source，统一归到「其他」组；addedGain 从星标快照兜底
 */
function sortStarredByAccount(codes: string[]): string[] {
  const holdings = new Map<string, any>(
    (holdingStore.holdings || []).map((h: any) => [h.code, h])
  )
  return codes
    .map((code, i) => {
      // [FIX] 已删持仓的星标基金，用星标快照兜底取 source / addedGain，分组排序不塌成「其他」
      const h = holdings.get(code) ?? getStarredFundMeta(code)
      return { code, i, h }
    })
    .sort((a, b) => {
      const ra = accountRank(a.h?.source)
      const rb = accountRank(b.h?.source)
      if (ra !== rb) return ra - rb
      const ga = typeof a.h?.addedGain === 'number' ? a.h.addedGain : -Infinity
      const gb = typeof b.h?.addedGain === 'number' ? b.h.addedGain : -Infinity
      if (gb !== ga) return gb - ga
      return a.i - b.i
    })
    .map(x => x.code)
}

function refreshList() {
  starredList.value = sortStarredByAccount([...getStarredFunds()])
  // [FIX] 默认（非 QDII）组为空、但 QDII 组有数据时，自动切到 QDII，
  //       否则「有星标却整页空白（K线加载不出来）」——尤其用户只加了 QDII 基金看 K线时。
  //       只在当前还是默认 off 时自动翻转，不跟用户手动切换打架。
  if (!qdiiOnly.value) {
    const hasNonQdii = starredList.value.some(c => !isQdiiCode(c))
    const hasQdii = starredList.value.some(isQdiiCode)
    if (!hasNonQdii && hasQdii) qdiiOnly.value = true
  }
}

/**
 * [FIX] 把「持仓派生的展示字段」冗余进星标快照，删除持仓后星标K线仍能显示名称/累计涨跌幅/成本线
 * [WHY] fundInfoMap 原本只从 holdingStore 推导这些字段，持仓一删就全空。这里在每次刷新/持仓变化时，
 *       对「仍持仓且已星标」的基金静默写回快照（updateStarredFundMeta 不广播，避免 onStarredChanged 死循环）。
 *       持仓被删后 h 取不到 → 跳过 → 快照保留删除前最后一次的值。
 */
function starMetaEquals(prev: StarredFundMeta, patch: Partial<StarredFundMeta>): boolean {
  return (
    prev.name === patch.name &&
    prev.source === patch.source &&
    !!prev.isQDII === !!patch.isQDII &&
    prev.addedGain === patch.addedGain &&
    prev.buyNetValue === patch.buyNetValue &&
    prev.valueDate === patch.valueDate &&
    prev.currentValue === patch.currentValue &&
    prev.todayChange === patch.todayChange
  )
}

function syncStarMeta() {
  const holdings = new Map<string, any>((holdingStore.holdings || []).map((h: any) => [h.code, h]))
  for (const code of starredList.value) {
    const h = holdings.get(code)
    if (!h) continue // 没持仓就不覆盖快照（保留删除前最后一次的快照）
    const patch = starMetaFromFund(h)
    const prev = getStarredFundMeta(code)
    if (!prev || !starMetaEquals(prev, patch)) {
      updateStarredFundMeta(code, patch)
    }
  }
}

async function ensureHoldings() {
  if (holdingStore.holdings.length === 0) {
    await holdingStore.initHoldings()
  }
}

/** [WHAT] 给估值层提供每只星标基金的 QDII 标记（持仓里取不到就退回星标快照） */
function buildStarQdiiMap(): Record<string, boolean> {
  const map: Record<string, boolean> = {}
  for (const h of (holdingStore.holdings || [])) map[h.code] = !!h.isQDII
  for (const code of starredList.value) {
    if (!(code in map)) {
      const m = getStarredFundMeta(code)
      if (m?.isQDII) map[code] = true
    }
  }
  return map
}

/** [WHAT] 拉取星标基金的实时数据；父层给了 liveData 就交给父层，不重复请求 */
async function loadRealtime(force = false) {
  if (props.liveData) return
  const codes = starredList.value
  if (codes.length === 0) return
  await ownValuation.loadFundData(codes, force, buildStarQdiiMap())
}

async function boot() {
  refreshList()
  await ensureHoldings()
  // [FIX] 持仓是异步加载的：第一次 refreshList 时 holdings 还是空的，取不到 source，
  //       会全被当成「其他」组。加载完必须再排一次
  refreshList()
  syncStarMeta()
  // [PERF] 不等「当天估值」算完就先渲染：每张 MiniKLineChart 挂载后会自己拉历史净值先画出走势，
  //        估值/净值（realtime）到位后通过 props.realtime 触发重绘，把「今天延伸点」补上。
  //        这样首屏历史 K 线立即出现，不再被批量估值请求卡住整页。
  isReady.value = true
  // 估值/净值数据后台补齐（不阻塞渲染）；完成后 realtimeFor 返回非 null → 各图表自动重绘当日点
  loadRealtime()
}

/**
 * [WHAT] 重读星标列表 + 让所有图表重挂载（历史净值会重新拉）
 * [WHY] 供全景大屏的全局刷新按钮调用，做到「一个刷新入口，K线列跟着刷」
 * [EDGE] 不弹 toast：父层已经有自己的刷新反馈
 */
function reloadCharts() {
  refreshList()
  reloadTick.value++
}

async function handleRefresh() {
  if (refreshing.value) return
  refreshing.value = true
  try {
    refreshList()
    syncStarMeta()
    await loadRealtime(true)
    reloadTick.value++
    showToast('已刷新')
  } catch (err) {
    console.error('[StarKLinePanel] 刷新失败:', err)
  } finally {
    refreshing.value = false
  }
}

function setPeriod(p: Period) {
  activePeriod.value = p
}

// [WHAT] 暴露给父层：全景大屏刷新时调用 refresh() 即可
defineExpose({ refresh: reloadCharts })

// [WHAT] 是否处于交易时间（工作日 9:30–11:30 / 13:00–15:00，跳过节假日）
// [WHY] 自动刷新只在交易时间强制拉估值；盘后净值已定，force=true 会穿透缓存 +
//       打掉 HTTP 缓存（fundFast.ts:434 的 ?v=Date.now()），把每只基金完整净值历史
//       每 60s 重下一遍，纯浪费。逻辑与 fetchFundAccurateData 内的判定保持一致。
function isTradingTimeNow(): boolean {
  const now = new Date()
  const dayOfWeek = now.getDay()
  const today = getCalendarDateStr(now)
  const isWeekday = dayOfWeek >= 1 && dayOfWeek <= 5 && !isHolidaySync(today)
  if (!isWeekday) return false
  const h = now.getHours()
  const m = now.getMinutes()
  return (h === 9 && m >= 30) || (h > 9 && h < 11) || (h === 11 && m <= 30) || (h >= 13 && h < 15)
}

function startAutoRefresh() {
  stopAutoRefresh()
  if (props.liveData) return  // 父层有自己的刷新周期
  // [WHAT] 每个周期重新判定：交易时间才 force 拉估值，盘后走缓存（零网络，傍晚新净值仍会被拉到）
  // [WHY] 盘后 force=true 是纯浪费（净值不会变，却每 60s 重下完整历史）。
  timer = setInterval(() => { loadRealtime(isTradingTimeNow()) }, 60000)
}
function stopAutoRefresh() {
  if (timer) { clearInterval(timer); timer = null }
}

// [WHAT] 星标在别处（首页 / 全景持仓卡片）被增删时，这里要跟着变
function onStarredChanged() {
  refreshList()
  syncStarMeta()
  loadRealtime()
}

// [WHAT] 持仓的「账户归属 + 累计收益」指纹
// [WHY] 用户在别处改了某只基金的账户、或者估值刷新导致 addedGain 变化时，
//       排序要跟着变，否则会和左侧持仓列顺序对不上
// [NOTE] 只取排序用到的两个字段，避免持仓任何字段变动都触发重排
const orderSignature = computed(() =>
  (holdingStore.holdings || [])
    .map(h => `${h.code}:${h.source || ''}:${h.addedGain ?? ''}`)
    .join('|')
)
watch(orderSignature, () => { refreshList(); syncStarMeta() })

// ========== 操作 ==========
async function handleRemove(code: string) {
  try {
    await showConfirmDialog({
      title: '移除星标',
      message: `确定将 ${code} 从星标K线中移除？`,
      confirmButtonText: '移除',
      confirmButtonColor: '#f6465d',
    })
    removeStarredFund(code)
    showToast('已移除')
    refreshList()
  } catch { /* 取消 */ }
}

function goDetail(code: string) {
  // [WHAT] 全景大屏里用新窗口打开，避免把大屏页面顶掉；独立页仍是站内跳转
  if (props.openInNewTab) {
    window.open(`/detail/${code}`, '_blank')
    return
  }
  router.push(`/detail/${code}`)
}

// ========== 生命周期 ==========
onMounted(async () => {
  window.addEventListener('starred-funds-changed', onStarredChanged)
  await boot()
  startAutoRefresh()
})
onActivated(async () => {
  refreshList()
  await ensureHoldings()
  refreshList() // 同上：持仓加载完按账户重排
  syncStarMeta()
  isReady.value = true
  loadRealtime() // [FIX] 重新激活时补齐实时数据（全景有 liveData 会提前返回，不影响；手机页走自拉）
  startAutoRefresh()
})
onDeactivated(() => stopAutoRefresh())
onUnmounted(() => {
  window.removeEventListener('starred-funds-changed', onStarredChanged)
  stopAutoRefresh()
  if (tradingTimer) clearInterval(tradingTimer)
})

// ========== 布局 ==========
/**
 * [WHAT] 右上角悬浮按钮实际占掉的宽度，传给 MiniKLineChart 让它把信息条和 Y 轴顶部刻度让开
 * [WHY] 按钮是绝对定位盖在 canvas 上的，canvas 自己量不到；父层按按钮数算好传下去，
 *       两边不会各算各的。改动按钮数量/尺寸时只动这一处。
 * [HOW] .skp-ctrl-btn 22px、间距 2px、容器 right:2px，再留 2px 呼吸
 */
const controlReserve = computed(() => {
  if (!props.showControls) return 0
  const n = (props.showDetail ? 1 : 0) + 1 // 详情（可选）+ 移除
  return 2 + n * 22 + (n - 1) * 2 + 2
})

const gridStyle = computed(() => ({
  gridTemplateColumns: props.minItemWidth > 0
    ? `repeat(auto-fill, minmax(${props.minItemWidth}px, 1fr))`
    : `repeat(${Math.max(1, props.columns)}, minmax(0, 1fr))`,
}))
const itemStyle = computed(() => ({ aspectRatio: props.aspectRatio }))
</script>

<template>
  <div class="skp" :class="{ 'skp-dark': colorScheme === 'dark', 'skp-acct-dark': effectiveDark }">
    <!--
      头部：默认渲染自带工具条；父层（全景大屏）可以传 #toolbar 换成自己的一行头部，
      作用域参数给到周期、数量、估值/净值基准，避免父层再写一套状态
    -->
    <slot
      name="toolbar"
      :period="activePeriod"
      :set-period="setPeriod"
      :count="displayList.length"
      :value-basis="valueBasis"
      :daily-profit="displayDailyProfit"
      :qdii-only="qdiiOnly"
      :toggle-qdii-only="toggleQdiiOnly"
      :refresh="reloadCharts"
      :force-refresh="handleRefresh"
    >
      <div v-if="showToolbar" class="skp-toolbar">
        <span class="skp-count">★ {{ displayList.length }}</span>
        <span v-if="valueBasis" class="skp-basis" :class="valueBasis === '估值' ? 'est' : 'nav'">{{ valueBasis }}</span>
        <span class="skp-spacer"></span>
        <button
          v-if="showRefresh"
          class="skp-btn"
          :class="{ spinning: refreshing }"
          @click="handleRefresh"
          :disabled="refreshing"
          title="刷新"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M21 12a9 9 0 11-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/>
            <path d="M21 3v5h-5"/>
          </svg>
        </button>
        <button
          v-if="showQdiiFilter"
          class="skp-qdii-toggle"
          :class="{ active: qdiiOnly }"
          @click="toggleQdiiOnly"
          title="点亮只看 QDII，熄灭只看其他"
        >
          <span class="skp-qdii-dot"></span>
          <span class="skp-qdii-label">QDII</span>
        </button>
        <div class="skp-seg">
          <button
            v-for="t in periodTabs"
            :key="t.key"
            class="skp-seg-btn"
            :class="{ active: activePeriod === t.key }"
            @click="activePeriod = t.key"
          >{{ t.label }}</button>
        </div>
      </div>
    </slot>

    <!-- 账户配色图例（3 个实盘账户；手机/全景/独立页共用同一组件，一处即可全生效） -->
    <div v-if="showAccountLegend && displayList.length > 0" class="skp-acct-legend">
      <span class="skp-acct-legend-title">账户</span>
      <span v-for="a in accountLegend" :key="a.key" class="skp-acct-legend-item">
        <i class="skp-acct-legend-dot" :style="{ background: a.cssVar }"></i>{{ a.label }}
      </span>
    </div>

    <!-- 图表区 -->
    <div class="skp-body">
      <div v-if="displayList.length === 0" class="skp-empty">
        <div class="skp-empty-icon">★</div>
        <template v-if="starredList.length === 0">
          <div class="skp-empty-text">还没有星标基金</div>
          <div class="skp-empty-hint">长按基金卡片，点击"星标"即可添加</div>
        </template>
        <template v-else-if="qdiiOnly">
          <div class="skp-empty-text">暂无 QDII 星标基金</div>
          <div class="skp-empty-hint">熄灭 QDII 开关即可查看其他星标</div>
        </template>
        <template v-else>
          <div class="skp-empty-text">暂无其他星标基金</div>
          <div class="skp-empty-hint">点亮 QDII 开关即可查看 QDII 星标</div>
        </template>
      </div>

      <div v-else class="skp-grid" :style="gridStyle">
        <div
          v-for="code in displayList"
          :key="code"
          class="skp-item"
          :style="[itemStyle, accountBorderColor(code) ? { borderColor: accountBorderColor(code)! } : {}]"
        >
          <div v-if="showControls" class="skp-item-controls">
            <button v-if="showDetail" class="skp-ctrl-btn" @click="goDetail(code)" title="查看详情">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>
                <polyline points="15 3 21 3 21 9"/>
                <line x1="10" y1="14" x2="21" y2="3"/>
              </svg>
            </button>
            <button class="skp-ctrl-btn remove" @click="handleRemove(code)" title="移除">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <line x1="18" y1="6" x2="6" y2="18"/>
                <line x1="6" y1="6" x2="18" y2="18"/>
              </svg>
            </button>
          </div>
          <MiniKLineChart
            v-if="isReady"
            :key="code + '-' + reloadTick"
            :fund-code="code"
            :period="activePeriod"
            :fund-name="fundInfoMap.get(code)?.name || ''"
            :update-status="showUpdateStatus ? fundUpdateStatus(code, liveMap) : undefined"
            :market-value="fundInfoMap.get(code)?.marketValue"
            :show-market-value="showMarketValue"
            :show-name-market-value="showNameMarketValue"
            :show-left-market-value="showLeftMarketValue"
            :return-rate="fundInfoMap.get(code)?.returnRate"
            :cost-nav-value="fundInfoMap.get(code)?.costNavValue"
            :realtime="realtimeFor(code)"
            :color-scheme="colorScheme"
            :top-right-reserve="controlReserve"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* [WHAT] 两套配色：dark 给独立星标页（深底），默认走主题变量给全景大屏 */
.skp {
  --skp-bg: var(--bg-secondary, #fff);
  --skp-surface: var(--bg-tertiary, #f5f6f8);
  --skp-text: var(--text-primary, #1f2329);
  --skp-muted: var(--text-secondary, #8b939e);
  --skp-border: var(--border-light, #e5e7eb);
  --skp-active: var(--color-primary, #3b82f6);
  /* 账户配色：支付宝=图标蓝 / 腾讯=图标白 / 京东=图表土黄(HS300 色) */
  --acct-ali: #1677ff;
  --acct-tx: #ffffff;
  --acct-jd: #c98a00;

  display: flex;
  flex-direction: column;
  /* [WHAT] 撑满父容器并让内部 .skp-body 自己滚动：全景大屏列高固定，独立页是全屏 */
  flex: 1 1 auto;
  height: 100%;
  min-height: 0;
}

.skp-dark {
  --skp-bg: #1a1d24;
  --skp-surface: rgba(255, 255, 255, 0.06);
  --skp-text: #eaecef;
  --skp-muted: #848e9c;
  --skp-border: rgba(255, 255, 255, 0.08);
  --skp-active: #4d8bff;
}

/* [WHAT] 实际生效深底时（含 auto 跟随系统/用户深色），HS300 土黄统一提亮到 #f0b90b，与 MiniKLineChart 深色主题一致 */
.skp-acct-dark {
  --acct-jd: #f0b90b;
}

/* ========== 工具条 ========== */
.skp-toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px;
  border-bottom: 1px solid var(--skp-border);
  flex-shrink: 0;
}

.skp-count {
  font-size: 11px;
  font-weight: 600;
  color: var(--skp-active);
  background: var(--skp-surface);
  padding: 1px 7px;
  border-radius: 8px;
}

.skp-basis {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 4px;
  border: 1px solid var(--skp-border);
  color: var(--skp-muted);
}
/* [WHAT] 直接写死 rgba，不用 color-mix —— Android WebView 的老版本不认 */
.skp-basis.est { color: #f0a020; border-color: rgba(240, 160, 32, 0.4); }
.skp-basis.nav { color: #12b886; border-color: rgba(18, 184, 134, 0.4); }

.skp-spacer { flex: 1; }

.skp-btn {
  width: 24px;
  height: 24px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: none;
  border: none;
  border-radius: 5px;
  cursor: pointer;
  color: var(--skp-muted);
  padding: 0;
}
.skp-btn:hover { color: var(--skp-active); background: var(--skp-surface); }
.skp-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.skp-btn.spinning { animation: skp-spin 1s linear infinite; }
@keyframes skp-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

.skp-seg {
  display: flex;
  background: var(--skp-surface);
  border-radius: 6px;
  padding: 2px;
  gap: 1px;
  height: 22px;
}
.skp-seg-btn {
  padding: 0 8px;
  border: none;
  background: transparent;
  font-size: 11px;
  color: var(--skp-muted);
  cursor: pointer;
  border-radius: 4px;
  line-height: 18px;
  transition: all 0.15s;
}
.skp-seg-btn:hover { color: var(--skp-text); }
.skp-seg-btn.active {
  background: var(--skp-bg);
  color: var(--skp-active);
  font-weight: 600;
}

/* ========== QDII 圆点开关 ========== */
.skp-qdii-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 8px 0 6px;
  border: 1px solid var(--skp-border);
  background: var(--skp-surface);
  border-radius: 6px;
  cursor: pointer;
  color: var(--skp-muted);
  font-size: 11px;
  line-height: 18px;
  flex-shrink: 0;
  transition: all 0.15s;
}
.skp-qdii-toggle:hover { color: var(--skp-text); }
.skp-qdii-toggle.active {
  color: var(--skp-active);
  border-color: var(--skp-active);
}
.skp-qdii-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  border: 2px solid var(--skp-muted);
  box-sizing: border-box;
  transition: all 0.15s;
  flex-shrink: 0;
}
.skp-qdii-toggle.active .skp-qdii-dot {
  background: var(--skp-active);
  border-color: var(--skp-active);
  box-shadow: 0 0 4px var(--skp-active);
}

/* ========== 账户配色图例 ========== */
.skp-acct-legend {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 10px;
  padding: 4px 8px 2px;
  flex-shrink: 0;
  font-size: 10px;
  line-height: 14px;
  color: var(--skp-muted);
}
.skp-acct-legend-title { color: var(--skp-muted); opacity: 0.8; }
.skp-acct-legend-item { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
.skp-acct-legend-dot {
  width: 8px;
  height: 8px;
  border-radius: 2px;
  display: inline-block;
  flex-shrink: 0;
  /* 白点在浅色主题下需要有描边才看得见 */
  border: 1px solid var(--skp-border);
}

/* ========== 图表区 ========== */
.skp-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 8px;
}

.skp-grid {
  display: grid;
  gap: 8px;
  align-content: start;
}

.skp-item {
  position: relative;
  min-height: 0;
  border-radius: 6px;
  overflow: hidden;
  background: var(--skp-surface);
  border: 1px solid var(--skp-border);
  /* [WHAT] 小图不需要 MiniKLineChart 默认的 220px，交给外层宽高比决定 */
  --mini-kline-min-height: 0px;
  --mini-kline-canvas-min-height: 0px;
}

.skp-item :deep(.mini-kline) {
  border: none;
  border-radius: 0;
}
/* [WHAT] MiniKLineChart 自带的 header 与工具条重复，隐藏掉 */
.skp-item :deep(.mini-kline-header) { display: none; }

.skp-item-controls {
  position: absolute;
  top: 2px;
  right: 2px;
  display: flex;
  gap: 2px;
  z-index: 5;
  opacity: 0;
  transition: opacity 0.2s;
}
.skp-item:hover .skp-item-controls,
.skp-item:focus-within .skp-item-controls { opacity: 1; }

/* [WHY] 触屏没有 hover，上面的规则在手机上永远不成立 → 「详情 / 移除」按钮点不到。
        hover: none 直接常显，顺带让手机版星标页也能删星标。 */
@media (hover: none) {
  .skp-item-controls { opacity: 1; }
}

.skp-ctrl-btn {
  width: 22px;
  height: 22px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.55);
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 4px;
  cursor: pointer;
  color: #eaecef;
  padding: 0;
}
.skp-ctrl-btn:hover { color: #fff; background: rgba(0, 0, 0, 0.75); }
.skp-ctrl-btn.remove:hover { color: #f6465d; border-color: #f6465d; }

/* ========== 空状态 ========== */
.skp-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 40px 16px;
  text-align: center;
}
.skp-empty-icon { font-size: 36px; color: var(--skp-border); margin-bottom: 10px; }
.skp-empty-text { font-size: 14px; color: var(--skp-text); margin-bottom: 6px; }
.skp-empty-hint { font-size: 12px; color: var(--skp-muted); line-height: 1.6; }

/* 滚动条 */
.skp-body::-webkit-scrollbar { width: 6px; }
.skp-body::-webkit-scrollbar-track { background: transparent; }
.skp-body::-webkit-scrollbar-thumb { background: var(--skp-border); border-radius: 3px; }
</style>
