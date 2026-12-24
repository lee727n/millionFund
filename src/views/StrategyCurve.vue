<script setup lang="ts">
// [WHAT] R移动分位策略曲线详情页：1/3/5/10 年可切换，默认 3 条曲线（策略 / 红利低波 / 创业板联接），
//       支持自定义添加任意基金曲线，图上标记策略仓位切换点并支持悬停查看详情。
// [WHY] 全景大屏「📊 R移动分位策略」模块右上角「详情 →」进入本页。
// [DATA] 基金收益按官方 JZZZL 日增长率（分红再投资）累乘；策略口径与 rStrategy.ts 完全一致。

import { ref, computed, onMounted, onUnmounted, watch, nextTick } from 'vue'
import { useRouter } from 'vue-router'
import { showToast } from 'vant'
import {
  createChart, LineSeries, CrosshairMode, LineStyle, createSeriesMarkers,
  type IChartApi, type Time, type SeriesMarker
} from 'lightweight-charts'
import {
  loadCurveBundle, fetchFundCumulativeNav, buildStrategyCurve,
  sliceAndNormalize, windowStartDate,
  computeStats, DEFAULT_CURVES, EXTRA_COLORS, CURVE_FUNDS_KEY,
  type CurveBundle, type CurvePoint, type CurveStats, type StrategySwitch
} from '@/api/strategyCurve'
import { fetchRStrategySeries } from '@/api/rStrategy'
import { isTradingTime } from '@/api/tiantianApi'
import { useThemeStore } from '@/stores/theme'
import { getHoldings, getWatchlist } from '@/utils/storage'

const router = useRouter()
const themeStore = useThemeStore()

type Years = 1 | 3 | 5 | 10
interface CurveConfig { key: string; name: string; color: string }
interface TooltipRow { key: string; name: string; color: string; value: number; ret: number }
interface TooltipState {
  x: number
  y: number
  date: string
  rows: TooltipRow[]
  /** 当日 R 的 5 年滚动分位（0~1） */
  percentile: number | null
  sw: StrategySwitch | null
}

const YEARS: Years[] = [1, 3, 5, 10]
const years = ref<Years>(5)
/** 手机窄屏适配：短标题、更宽松的弹层与固定图表高度 */
const isNarrow = ref(typeof window !== 'undefined' && window.innerWidth < 768)
const bundle = ref<CurveBundle | null>(null)
const loading = ref(true)
const loadError = ref('')
const curves = ref<CurveConfig[]>(DEFAULT_CURVES.map(c => ({ ...c })))
const tooltip = ref<TooltipState | null>(null)
/** 点击图例基金名临时隐藏/显示对应曲线（不持久化，刷新恢复默认全显） */
const hiddenKeys = ref<string[]>([])

// 添加基金弹层
const showAdd = ref(false)
const addCode = ref('')
const adding = ref(false)
// [WHY] 详情页是新开浏览器标签页，Pinia store 未初始化；直接读 localStorage 的代码+名称，
//       不触发任何估值/净值请求。点击某项时才走 addFund() -> fetchFundCumulativeNav() 按需拉历史数据。
const holdingPick = computed(() => {
  const map = new Map<string, string>()
  for (const h of getHoldings()) if (h.code && h.name) map.set(h.code, h.name)
  return [...map.entries()]
    .filter(([code]) => !curves.value.some(c => c.key === code))
    .map(([code, name]) => ({ code, name }))
})
const watchPick = computed(() => {
  const holdingCodes = new Set(getHoldings().map(h => h.code))
  return getWatchlist()
    .filter(code => code && !holdingCodes.has(code) && !curves.value.some(c => c.key === code))
    .map(code => ({ code, name: '' }))
})

const startDate = computed(() => bundle.value ? windowStartDate(bundle.value.endDate, years.value) : '')
const endDate = computed(() => bundle.value?.endDate || '')

/** 当前窗口下每条曲线的归一化点集与统计（含隐藏项，供图例展示） */
const allRendered = computed(() => {
  const b = bundle.value
  if (!b || !startDate.value) return []
  return curves.value.map(c => {
    let pts: CurvePoint[] = []
    if (c.key === 'strategy') {
      pts = sliceAndNormalize(b.strategy.records, startDate.value, endDate.value)
    } else {
      const f = b.funds.get(c.key)
      if (f) pts = sliceAndNormalize(f.records, startDate.value, endDate.value)
    }
    return { config: c, points: pts, stats: computeStats(pts) }
  }).filter(x => x.points.length > 1)
})

/** 实际绘制到图表的曲线（排除点击图例隐藏的） */
const rendered = computed(() => allRendered.value.filter(r => !hiddenKeys.value.includes(r.config.key)))

function toggleCurve(key: string) {
  hiddenKeys.value = hiddenKeys.value.includes(key)
    ? hiddenKeys.value.filter(k => k !== key)
    : [...hiddenKeys.value, key]
}

/** 窗口内的仓位切换点（策略曲线） */
const windowSwitches = computed(() => {
  const b = bundle.value
  if (!b || !startDate.value) return []
  return b.strategy.switches.filter(s => s.execDate >= startDate.value && s.execDate <= endDate.value)
})

const switchByDate = computed(() => new Map(windowSwitches.value.map(s => [s.execDate, s])))
const valueByCurveDate = computed(() => {
  const m = new Map<string, Map<string, number>>()
  for (const r of rendered.value) {
    m.set(r.config.key, new Map(r.points.map(p => [p.date, p.value])))
  }
  return m
})

const chartEl = ref<HTMLDivElement | null>(null)
let chart: IChartApi | null = null

// 默认主线（首次进入必带）：策略 + 红利低波 008163 + 创业板联接 110026
const DEFAULT_KEYS = new Set<string>(DEFAULT_CURVES.map(c => c.key))

function loadCurvesFromStorage() {
  // 始终以默认 3 条打底，再追加用户自定义添加的基金曲线
  curves.value = DEFAULT_CURVES.map(c => ({ ...c }))
  try {
    const raw = localStorage.getItem(CURVE_FUNDS_KEY)
    if (!raw) return
    const arr = JSON.parse(raw)
    if (!Array.isArray(arr)) return
    const seen = new Set<string>(curves.value.map(c => c.key))
    const extra: CurveConfig[] = []
    for (const it of arr) {
      // [FIX] 保存的是 { key, name, color }；兼容旧版可能写入的 code 字段
      const code = typeof it?.key === 'string' ? it.key : (typeof it?.code === 'string' ? it.code : '')
      if (!/^\d{6}$/.test(code) || seen.has(code) || DEFAULT_KEYS.has(code)) continue
      seen.add(code)
      extra.push({
        key: code,
        name: typeof it.name === 'string' && it.name ? it.name : `基金 ${code}`,
        color: typeof it.color === 'string' && it.color ? it.color : EXTRA_COLORS[extra.length % EXTRA_COLORS.length]
      })
    }
    curves.value = [...curves.value, ...extra]
  } catch { /* ignore */ }
}

// 只持久化用户额外添加的基金；默认 3 条固定由 DEFAULT_CURVES 提供，关闭再进仍在
function saveCurves() {
  try {
    localStorage.setItem(CURVE_FUNDS_KEY, JSON.stringify(curves.value.filter(c => !DEFAULT_KEYS.has(c.key))))
  } catch { /* ignore */ }
}

function resetDefault() {
  curves.value = DEFAULT_CURVES.map(c => ({ ...c }))
  saveCurves()
  showToast('已恢复默认 3 条曲线')
}

async function loadData(force = false) {
  loading.value = true
  loadError.value = ''
  try {
    const b = await loadCurveBundle(force)
    if (!b.strategy.records.length || b.funds.get('008163')?.records.length === 0) {
      loadError.value = '历史数据加载失败，请检查网络后重试'
    } else {
      // [WHAT] 补拉持久化在 localStorage 中的自定义基金曲线数据（按需，仅拉已保存的项）
      const extras = curves.value.filter(c => c.key !== 'strategy' && !b.funds.has(c.key))
      if (extras.length) {
        await Promise.all(extras.map(async c => {
          const h = await fetchFundCumulativeNav(c.key, force)
          if (h.records.length) b.funds.set(c.key, h)
        }))
      }
      bundle.value = b
    }
  } catch (e: any) {
    loadError.value = e?.message || '数据加载失败'
  } finally {
    loading.value = false
  }
}

function nextColor(): string {
  const used = new Set(curves.value.map(c => c.color))
  return EXTRA_COLORS.find(c => !used.has(c)) || EXTRA_COLORS[curves.value.length % EXTRA_COLORS.length]
}

async function addFund(codeRaw?: string, nameRaw?: string) {
  const code = (codeRaw ?? addCode.value).trim()
  if (!/^\d{6}$/.test(code)) { showToast('请输入 6 位基金代码'); return }
  if (curves.value.some(c => c.key === code)) { showToast('该基金曲线已存在'); return }
  adding.value = true
  try {
    let h = bundle.value?.funds.get(code)
    if (!h) {
      h = await fetchFundCumulativeNav(code)
      if (!h.records.length) { showToast('未获取到该基金历史净值'); return }
      bundle.value?.funds.set(code, h)
    }
    const name = nameRaw || h.name || `基金 ${code}`
    curves.value.push({ key: code, name, color: nextColor() })
    saveCurves()
    showAdd.value = false
    addCode.value = ''
    showToast(`已添加 ${name}`)
  } catch {
    showToast('添加失败，请稍后重试')
  } finally {
    adding.value = false
  }
}

function removeCurve(key: string) {
  if (key === 'strategy') { showToast('策略主线不可移除'); return }
  curves.value = curves.value.filter(c => c.key !== key)
  saveCurves()
}

function destroyChart() {
  if (chart) { chart.remove(); chart = null }
}

function renderChart(preserveRange = false) {
  // 自动刷新时保留用户当前缩放/平移视野，避免每 60s 跳回 fitContent
  const prevRange = preserveRange && chart ? chart.timeScale().getVisibleRange() : null
  destroyChart()
  tooltip.value = null
  const el = chartEl.value
  const rows = rendered.value
  if (!el || rows.length === 0) return

  const dark = themeStore.actualTheme === 'dark'
  chart = createChart(el, {
    width: el.clientWidth,
    height: el.clientHeight,
    layout: {
      background: { color: dark ? '#161a20' : '#ffffff' },
      textColor: dark ? '#9aa4b2' : '#5b6472',
      fontFamily: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif',
      fontSize: 11,
      attributionLogo: false
    },
    grid: {
      vertLines: { color: dark ? '#242a33' : '#eef0f4' },
      horzLines: { color: dark ? '#242a33' : '#eef0f4' }
    },
    crosshair: {
      mode: CrosshairMode.Normal,
      vertLine: { color: dark ? '#5a6472' : '#9aa4b2', style: LineStyle.Dashed, labelBackgroundColor: dark ? '#2b3139' : '#e8ebf0' },
      horzLine: { color: dark ? '#5a6472' : '#9aa4b2', style: LineStyle.Dashed, labelBackgroundColor: dark ? '#2b3139' : '#e8ebf0' }
    },
    rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.08, bottom: 0.08 } },
    timeScale: { borderVisible: false, timeVisible: false, rightOffset: 6, barSpacing: 8 },
    handleScroll: { mouseWheel: true, pressedMouseMove: true },
    handleScale: { mouseWheel: true, pinch: true }
  })

  const lines: { key: string; name: string; color: string; api: ReturnType<typeof chart.addSeries> }[] = []
  for (const r of rows) {
    const s = chart.addSeries(LineSeries, {
      color: r.config.color,
      lineWidth: r.config.key === 'strategy' ? 3 : 2,
      priceLineVisible: false,
      lastValueVisible: true,
      crosshairMarkerRadius: 4,
      crosshairMarkerBorderWidth: 2,
      crosshairMarkerBackgroundColor: r.config.color,
      crosshairMarkerBorderColor: dark ? '#161a20' : '#ffffff'
    })
    s.setData(r.points.map(p => ({ time: p.date as Time, value: p.value })))
    lines.push({ key: r.config.key, name: r.config.name, color: r.config.color, api: s })
  }

  // 策略曲线上的仓位切换标记
  const strategyLine = lines.find(l => l.key === 'strategy')
  if (strategyLine && windowSwitches.value.length) {
    const markers: SeriesMarker<Time>[] = windowSwitches.value.map(s => ({
      time: s.execDate as Time,
      position: 'aboveBar',
      color: '#f5a623',
      shape: 'circle',
      text: s.to === 'cyb' ? '→创业板' : '→红利'
    }))
    createSeriesMarkers(strategyLine.api, markers)
  }

  // 悬停 tooltip：同时显示所有曲线当日归一化净值 + 切换详情
  chart.subscribeCrosshairMove(param => {
    if (!param.time || !param.point || !chart) { tooltip.value = null; return }
    const date = String(param.time)
    const tRows: TooltipRow[] = []
    for (const r of rendered.value) {
      const v = valueByCurveDate.value.get(r.config.key)?.get(date)
      if (v != null) tRows.push({ key: r.config.key, name: r.config.name, color: r.config.color, value: v, ret: (v - 1) * 100 })
    }
    if (!tRows.length) { tooltip.value = null; return }
    const w = el.clientWidth
    // 手机端触摸时 tooltip 固定在图表顶部居中，避免手指遮挡；桌面端跟随十字光标
    const x = isNarrow.value
      ? Math.max(8, Math.min((w - 230) / 2, w - 230))
      : Math.min(Math.max(param.point.x + 14, 8), Math.max(8, w - 230))
    const pct = bundle.value?.strategy.percentileByDate.get(date)
    tooltip.value = {
      x,
      y: isNarrow.value ? 8 : Math.max(param.point.y - 10, 8),
      date,
      rows: tRows,
      percentile: pct != null && isFinite(pct) ? pct : null,
      sw: switchByDate.value.get(date) || null
    }
  })

  if (prevRange) chart.timeScale().setVisibleRange(prevRange)
  else chart.timeScale().fitContent()
}

function focusSwitch(date: string) {
  if (!chart) return
  const d = new Date(date + 'T00:00:00')
  d.setDate(d.getDate() - 120)
  const from = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  chart.timeScale().setVisibleRange({ from: from as Time, to: date as Time })
}

function onResize() {
  isNarrow.value = window.innerWidth < 768
  const el = chartEl.value
  if (chart && el) chart.applyOptions({ width: el.clientWidth, height: el.clientHeight })
}

/** [WHAT] 60s 轻量实时刷新：仅重拉创业板指/中证红利实时点位并重算策略曲线，
 *        基金历史净值（日频）不重复拉取；交易时段内 R 与移动分位盘中随全景同步更新，
 *        非交易时段复用缓存；保留用户缩放视野，避免图表跳回。
 */
const AUTO_REFRESH_SECONDS = 60
let refreshTimer: number | undefined
let liveRefreshing = false
let preserveRangeOnNextRender = false

async function refreshLive() {
  if (liveRefreshing || loading.value || !bundle.value || !isTradingTime()) return
  liveRefreshing = true
  try {
    const { series, live } = await fetchRStrategySeries()
    if (!live) return
    const b = bundle.value
    const last = series[series.length - 1]
    const prev = b.rSeries[b.rSeries.length - 1]
    if (!last || (prev && last[0] === prev[0] && Math.abs(last[1] - prev[1]) < 1e-6)) return
    const f008 = b.funds.get('008163')
    const f110 = b.funds.get('110026')
    if (!f008 || !f110) return
    const strategy = buildStrategyCurve(series, f008, f110)
    const d = last[0]
    preserveRangeOnNextRender = true
    bundle.value = {
      ...b,
      endDate: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`,
      rSeries: series,
      strategy
    }
  } catch { /* 静默失败，保留上次数据 */ }
  finally { liveRefreshing = false }
}

onMounted(async () => {
  loadCurvesFromStorage()
  await loadData()
  await nextTick()
  renderChart()
  window.addEventListener('resize', onResize)
  refreshTimer = window.setInterval(refreshLive, AUTO_REFRESH_SECONDS * 1000)
})

onUnmounted(() => {
  if (refreshTimer) clearInterval(refreshTimer)
  window.removeEventListener('resize', onResize)
  destroyChart()
})

watch(years, async () => { await nextTick(); renderChart() })
watch(rendered, async () => {
  const keep = preserveRangeOnNextRender
  preserveRangeOnNextRender = false
  await nextTick()
  renderChart(keep)
})
watch(() => themeStore.actualTheme, () => renderChart())
</script>

<template>
  <div class="strategy-curve-page">
    <!-- 顶部导航 -->
    <van-nav-bar :title="isNarrow ? 'R移动分位策略' : 'R移动分位策略 · 曲线分析'" :safe-area-inset-top="true" left-arrow @click-left="router.back()">
      <template #right>
        <span class="nav-action" @click="loadData(true)">刷新</span>
      </template>
    </van-nav-bar>

    <!-- 周期 TAB + 日期范围 -->
    <div class="sc-toolbar">
      <div class="sc-tabs">
        <button v-for="y in YEARS" :key="y" class="sc-tab" :class="{ active: years === y }" @click="years = y">{{ y }}年</button>
      </div>
      <div class="sc-range">{{ startDate }} ~ {{ endDate }}</div>
      <div class="sc-actions">
        <button class="sc-btn" @click="showAdd = true">+ 添加基金</button>
        <button class="sc-btn ghost" @click="resetDefault">恢复默认</button>
      </div>
    </div>

    <!-- 曲线图例（基金名点击切换显隐，含窗口收益、移除按钮） -->
    <div class="sc-legend" v-if="allRendered.length">
      <div v-for="r in allRendered" :key="r.config.key" class="sc-legend-item" :class="{ hidden: hiddenKeys.includes(r.config.key) }">
        <span class="sc-dot" :style="{ background: r.config.color }"></span>
        <span class="sc-legend-name" @click="toggleCurve(r.config.key)" :title="hiddenKeys.includes(r.config.key) ? '点击显示曲线' : '点击隐藏曲线'">{{ r.config.name }}</span>
        <span class="sc-legend-ret" :class="r.stats.totalReturn >= 0 ? 'up' : 'down'">
          {{ r.stats.totalReturn >= 0 ? '+' : '' }}{{ (r.stats.totalReturn * 100).toFixed(1) }}%
        </span>
        <span v-if="r.config.key !== 'strategy'" class="sc-remove" @click="removeCurve(r.config.key)" title="移除曲线">×</span>
      </div>
    </div>

    <!-- 图表主体 -->
    <div class="sc-chart-wrap">
      <div class="sc-chart" ref="chartEl"></div>
      <div v-if="loading" class="sc-mask">加载历史净值中...</div>
      <div v-else-if="loadError" class="sc-mask error">
        {{ loadError }} <span class="sc-retry" @click="loadData(true)">重试</span>
      </div>
      <!-- 悬停 tooltip -->
      <div v-if="tooltip" class="sc-tooltip" :style="{ left: tooltip.x + 'px', top: tooltip.y + 'px' }">
        <div class="sc-tt-date">{{ tooltip.date }}<span v-if="tooltip.sw" class="sc-tt-tag">仓位切换</span></div>
        <div v-for="row in tooltip.rows" :key="row.key" class="sc-tt-row">
          <span class="sc-dot" :style="{ background: row.color }"></span>
          <span class="sc-tt-name">{{ row.name }}</span>
          <span class="sc-tt-val">{{ row.value.toFixed(3) }}</span>
          <span class="sc-tt-ret" :class="row.ret >= 0 ? 'up' : 'down'">{{ row.ret >= 0 ? '+' : '' }}{{ row.ret.toFixed(1) }}%</span>
        </div>
        <div v-if="tooltip.percentile != null" class="sc-tt-pct">
          <span class="sc-tt-name">移动分位</span>
          <span class="sc-tt-pct-val" :class="tooltip.percentile <= 0.05 ? 'pct-cyb' : (tooltip.percentile >= 0.99 ? 'pct-hl' : '')">
            {{ (tooltip.percentile * 100).toFixed(1) }}%
          </span>
          <span class="sc-tt-pct-tag" v-if="tooltip.percentile <= 0.05">≤5% 创业板</span>
          <span class="sc-tt-pct-tag" v-else-if="tooltip.percentile >= 0.99">≥99% 红利</span>
        </div>
        <div v-if="tooltip.sw" class="sc-tt-sw">
          {{ tooltip.sw.from === 'cash' ? '空仓' : (tooltip.sw.from === 'cyb' ? '创业板' : '红利') }}
          → {{ tooltip.sw.to === 'cyb' ? '创业板 110026' : '红利 008163' }}
          · R {{ tooltip.sw.r.toFixed(4) }} · 分位 {{ (tooltip.sw.percentile * 100).toFixed(1) }}%
        </div>
      </div>
    </div>

    <!-- 窗口内策略切换明细 -->
    <div class="sc-switches" v-if="windowSwitches.length">
      <div class="sc-sw-title">窗口内仓位切换（点击定位）</div>
      <div class="sc-sw-list">
        <button v-for="s in windowSwitches" :key="s.execDate" class="sc-sw-item" @click="focusSwitch(s.execDate)">
          <span class="sc-sw-date">{{ s.execDate }}</span>
          <span class="sc-sw-dir">{{ s.from === 'cash' ? '空仓' : (s.from === 'cyb' ? '创业板' : '红利') }} → {{ s.to === 'cyb' ? '创业板' : '红利' }}</span>
          <span class="sc-sw-meta">R {{ s.r.toFixed(4) }} · 分位 {{ (s.percentile * 100).toFixed(1) }}%</span>
        </button>
      </div>
    </div>

    <div class="sc-footnote">
      规则：5年滚动分位 ≤5% 全仓创业板(110026) / ≥99% 全仓红利(008163)，周末确认、次交易日执行、中间保持原仓位，换仓扣 0.15% 申购费。<br>
      数据源：天天基金（分红再投资口径）· 腾讯财经指数 · 曲线起点归一化为 1.000。
    </div>

    <!-- 添加基金弹层 -->
    <van-popup v-model:show="showAdd" position="bottom" round :style="{ height: isNarrow ? '78%' : '62%' }">
      <div class="sc-add">
        <div class="sc-add-head">
          <span>自定义添加基金曲线</span>
          <span class="sc-add-close" @click="showAdd = false">×</span>
        </div>
        <div class="sc-add-input">
          <input v-model="addCode" type="text" inputmode="numeric" maxlength="6" placeholder="输入 6 位基金代码" @keyup.enter="addFund()" />
          <button :disabled="adding" @click="addFund()">{{ adding ? '加载中...' : '添加' }}</button>
        </div>
        <div class="sc-add-sub">持仓基金（点击直接添加，点后才拉历史数据）</div>
        <div class="sc-add-list">
          <button v-for="it in holdingPick" :key="it.code" class="sc-add-item" @click="addFund(it.code, it.name)">
            <span class="sc-add-code">{{ it.code }}</span>
            <span class="sc-add-name">{{ it.name }}</span>
            <span class="sc-add-plus">+</span>
          </button>
          <div v-if="!holdingPick.length" class="sc-add-empty">暂无可添加的持仓基金</div>
        </div>
        <div class="sc-add-sub" v-if="watchPick.length">自选基金</div>
        <div class="sc-add-list" v-if="watchPick.length">
          <button v-for="it in watchPick" :key="it.code" class="sc-add-item" @click="addFund(it.code, it.name)">
            <span class="sc-add-code">{{ it.code }}</span>
            <span class="sc-add-name">{{ it.name || '点击添加' }}</span>
            <span class="sc-add-plus">+</span>
          </button>
        </div>
      </div>
    </van-popup>
  </div>
</template>

<style scoped>
.strategy-curve-page {
  height: 100%;
  min-height: 100vh;
  background: var(--bg-primary);
  color: var(--text-primary);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.nav-action { font-size: 13px; color: var(--text-secondary); cursor: pointer; padding: 0 4px; }
.sc-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 10px 12px;
  background: var(--bg-secondary);
  border-bottom: 1px solid var(--border-light);
}
.sc-tabs { display: flex; gap: 4px; background: var(--bg-tertiary); padding: 3px; border-radius: 6px; }
.sc-tab {
  border: none;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 600;
  padding: 5px 13px;
  border-radius: 4px;
  cursor: pointer;
}
.sc-tab.active { background: var(--color-primary, #3b82f6); color: #fff; }
.sc-range { font-size: 11px; color: var(--text-muted); font-variant-numeric: tabular-nums; }
.sc-actions { margin-left: auto; display: flex; gap: 6px; }
.sc-btn {
  border: 1px solid var(--color-primary, #3b82f6);
  background: var(--color-primary, #3b82f6);
  color: #fff;
  font-size: 12px;
  padding: 5px 10px;
  border-radius: 5px;
  cursor: pointer;
}
.sc-btn.ghost { background: transparent; color: var(--text-secondary); border-color: var(--border-color); }
.sc-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 12px;
  background: var(--bg-secondary);
  border-bottom: 1px solid var(--border-light);
}
.sc-legend-item {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  background: var(--bg-primary);
  border: 1px solid var(--border-light);
  border-radius: 5px;
  padding: 4px 7px;
}
.sc-legend-item.hidden { opacity: 0.45; }
.sc-legend-item.hidden .sc-legend-name { text-decoration: line-through; }
.sc-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }
.sc-legend-name { color: var(--text-primary); font-weight: 600; cursor: pointer; user-select: none; }
.sc-legend-name:hover { text-decoration: underline; }
.sc-legend-ret { font-variant-numeric: tabular-nums; font-weight: 600; }
.up { color: #e5484d; }
.down { color: #0f9d8a; }
.sc-remove { color: var(--text-muted); cursor: pointer; font-size: 14px; line-height: 1; margin-left: 2px; }
.sc-remove:hover { color: #e5484d; }
.sc-chart-wrap { flex: 1; min-height: 260px; position: relative; }
.sc-chart { width: 100%; height: 100%; }
.sc-mask {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  background: var(--bg-primary);
  color: var(--text-muted);
  font-size: 13px;
}
.sc-mask.error { color: #e5484d; }
.sc-retry { text-decoration: underline; cursor: pointer; }
.sc-tooltip {
  position: absolute;
  z-index: 20;
  pointer-events: none;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  padding: 8px 10px;
  min-width: 205px;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.25);
  font-size: 11px;
}
.sc-tt-date { font-weight: 700; color: var(--text-primary); margin-bottom: 5px; display: flex; align-items: center; gap: 6px; }
.sc-tt-tag { background: #f5a623; color: #1a1a1a; border-radius: 3px; padding: 1px 4px; font-size: 10px; }
.sc-tt-row { display: flex; align-items: center; gap: 5px; margin: 3px 0; }
.sc-tt-name { flex: 1; color: var(--text-secondary); white-space: nowrap; }
.sc-tt-val { font-variant-numeric: tabular-nums; color: var(--text-primary); font-weight: 600; }
.sc-tt-ret { font-variant-numeric: tabular-nums; font-weight: 600; min-width: 46px; text-align: right; }
.sc-tt-pct {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: 6px;
  padding-top: 5px;
  border-top: 1px dashed var(--border-color);
  font-size: 11px;
}
.sc-tt-pct-val { font-weight: 700; font-variant-numeric: tabular-nums; color: var(--text-primary); }
.sc-tt-pct-val.pct-cyb { color: #0f9d8a; }
.sc-tt-pct-val.pct-hl { color: #6b56b8; }
.sc-tt-pct-tag { font-size: 10px; color: var(--text-muted); }
.sc-tt-sw { margin-top: 5px; color: var(--text-secondary); font-size: 10px; }
.sc-switches { padding: 8px 12px; background: var(--bg-secondary); border-top: 1px solid var(--border-light); }
.sc-sw-title { font-size: 11px; color: var(--text-muted); margin-bottom: 6px; }
.sc-sw-list { display: flex; flex-wrap: wrap; gap: 6px; }
.sc-sw-item {
  display: flex;
  align-items: center;
  gap: 6px;
  border: 1px solid var(--border-light);
  background: var(--bg-primary);
  color: var(--text-primary);
  border-radius: 5px;
  padding: 4px 8px;
  font-size: 11px;
  cursor: pointer;
}
.sc-sw-item:hover { border-color: #f5a623; }
.sc-sw-date { font-weight: 700; font-variant-numeric: tabular-nums; }
.sc-sw-dir { color: #f5a623; font-weight: 600; }
.sc-sw-meta { color: var(--text-muted); }
.sc-footnote { padding: 8px 12px 14px; font-size: 10px; line-height: 1.6; color: var(--text-muted); }
.sc-add { padding: 14px 16px 20px; height: 100%; display: flex; flex-direction: column; background: var(--bg-secondary); overflow-y: auto; }
.sc-add-head { display: flex; justify-content: space-between; align-items: center; font-size: 15px; font-weight: 700; margin-bottom: 12px; }
.sc-add-close { font-size: 22px; color: var(--text-muted); cursor: pointer; line-height: 1; }
.sc-add-input { display: flex; gap: 8px; }
.sc-add-input input {
  flex: 1;
  background: var(--bg-primary);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  padding: 8px 10px;
  color: var(--text-primary);
  font-size: 13px;
}
.sc-add-input button {
  background: var(--color-primary, #3b82f6);
  color: #fff;
  border: none;
  border-radius: 6px;
  padding: 0 18px;
  font-size: 13px;
  cursor: pointer;
}
.sc-add-input button:disabled { opacity: 0.6; }
.sc-add-sub { font-size: 11px; color: var(--text-muted); margin: 14px 0 8px; }
.sc-add-list { display: flex; flex-direction: column; gap: 6px; }
.sc-add-item {
  display: flex;
  align-items: center;
  gap: 10px;
  background: var(--bg-primary);
  border: 1px solid var(--border-light);
  border-radius: 6px;
  padding: 9px 12px;
  color: var(--text-primary);
  cursor: pointer;
  font-size: 12px;
}
.sc-add-code { color: var(--text-muted); font-variant-numeric: tabular-nums; }
.sc-add-name { flex: 1; text-align: left; }
.sc-add-plus { color: var(--color-primary, #3b82f6); font-size: 16px; }
.sc-add-empty { font-size: 12px; color: var(--text-muted); padding: 16px 0; text-align: center; }

/* ========== 手机端重排：紧凑工具栏 + 横滑图例 + 触摸友好图表 ========== */
@media (max-width: 767px) {
  .strategy-curve-page { overflow-y: auto; }
  .sc-toolbar {
    display: grid;
    grid-template-columns: 1fr;
    gap: 8px;
    padding: 8px 10px;
  }
  .sc-tabs {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 3px;
    width: 100%;
  }
  .sc-tab { padding: 7px 0; font-size: 12px; }
  .sc-range {
    order: 2;
    font-size: 10px;
    text-align: center;
  }
  .sc-actions {
    order: 3;
    margin-left: 0;
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px;
  }
  .sc-btn { padding: 7px 6px; text-align: center; font-size: 12px; }

  /* 图例紧凑折行：默认 3 条全部可见，点击名称显隐，添加更多自动换行 */
  .sc-legend { padding: 7px 10px; gap: 5px; }
  .sc-legend-item { padding: 4px 7px; font-size: 10px; gap: 4px; }
  .sc-legend-name { max-width: 132px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  .sc-chart-wrap { min-height: 300px; flex: 1 0 300px; }
  .sc-tooltip { min-width: 195px; padding: 7px 9px; font-size: 10px; box-shadow: 0 4px 16px rgba(0, 0, 0, 0.22); }
  .sc-tt-ret { min-width: 42px; }

  /* 切换明细横滑，避免多条时把页面撑长 */
  .sc-switches { padding: 8px 10px; }
  .sc-sw-list { flex-wrap: nowrap; overflow-x: auto; -webkit-overflow-scrolling: touch; scrollbar-width: none; }
  .sc-sw-list::-webkit-scrollbar { display: none; }
  .sc-sw-item { flex-shrink: 0; padding: 6px 9px; font-size: 10px; }
  .sc-sw-meta { display: none; }

  .sc-footnote { padding: 8px 10px 16px; font-size: 9px; }
}
</style>
