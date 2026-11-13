<script setup lang="ts">
// [WHY] 美股产业板块行情页 - 展示北美各产业板块实时涨跌幅
// [WHAT] 顶部涨跌统计环形图 + 板块网格列表，支持下拉刷新

import { ref, onMounted, computed } from 'vue'
import { useRouter } from 'vue-router'
import { fetchUsSectorOverview, type UsSectorOverview, type UsSectorData } from '@/api/usSector'
import { cache } from '@/api/cache'
import { formatPercent, getChangeStatus } from '@/utils/format'
import { showToast } from 'vant'

const router = useRouter()

// ========== 数据状态 ==========
const overview = ref<UsSectorOverview | null>(null)
const loading = ref(true)
const isRefreshing = ref(false)

// [WHY] 缓存上次成功数据，避免刷新时空白
const cachedOverview = ref<UsSectorOverview | null>(null)

// ========== 板块详情弹窗 ==========
const showSectorPopup = ref(false)
const selectedSector = ref<UsSectorData | null>(null)

function openSectorDetail(sector: UsSectorData) {
  selectedSector.value = sector
  showSectorPopup.value = true
}

// ========== 计算属性 ==========
const totalSectors = computed(() => overview.value?.sectors.length || 0)

// [WHAT] 环形图渐变 - 上涨(红)/平盘(灰)/下跌(绿)
const donutGradient = computed(() => {
  const o = overview.value
  if (!o || totalSectors.value === 0) {
    return 'conic-gradient(var(--color-down) 0%, var(--color-down) 100%)'
  }
  const upPct = (o.totalUp / totalSectors.value) * 100
  const flatPct = (o.totalFlat / totalSectors.value) * 100
  const downPct = (o.totalDown / totalSectors.value) * 100

  // 红涨绿跌（与项目主题一致）
  return `conic-gradient(
    var(--color-up) 0% ${upPct}%,
    var(--text-muted) ${upPct}% ${upPct + flatPct}%,
    var(--color-down) ${upPct + flatPct}% ${upPct + flatPct + downPct}%
  )`
})

// [WHAT] 涨跌幅最大绝对值（用于进度条比例）
const maxAbsChange = computed(() => {
  const sectors = overview.value?.sectors || []
  if (sectors.length === 0) return 1
  return Math.max(...sectors.map(s => Math.abs(s.changePercent)), 0.01)
})

// ========== 数据加载 ==========
async function loadData() {
  if (cachedOverview.value) {
    overview.value = cachedOverview.value
    loading.value = false
  } else {
    loading.value = true
  }

  try {
    const data = await fetchUsSectorOverview()
    if (data && data.sectors.length > 0) {
      overview.value = data
      cachedOverview.value = data
    }
  } catch (e) {
    console.error('[US Sector] 加载失败:', e)
  } finally {
    loading.value = false
  }
}

// [WHAT] 下拉刷新
async function onRefresh() {
  isRefreshing.value = true
  try {
    // [WHY] 强制刷新时清除缓存
    cache.delete('us_sector_overview')
    cachedOverview.value = null
    await loadData()
    showToast('刷新成功')
  } finally {
    isRefreshing.value = false
  }
}

// [WHAT] 板块涨跌幅颜色
function sectorColor(change: number): string {
  if (change > 0.01) return 'var(--color-up)'
  if (change < -0.01) return 'var(--color-down)'
  return 'var(--text-secondary)'
}

// [WHAT] 进度条宽度百分比
function barWidth(change: number): number {
  return Math.min((Math.abs(change) / maxAbsChange.value) * 100, 100)
}

onMounted(() => {
  loadData()
})
</script>

<template>
  <div class="us-sector-page">
    <!-- 顶部导航 -->
    <van-nav-bar title="北美产业" :safe-area-inset-top="true">
      <template #left>
        <van-icon name="arrow-left" size="18" @click="router.back()" />
      </template>
      <template #right>
        <van-icon name="replay" size="18" @click="onRefresh" />
      </template>
    </van-nav-bar>

    <van-pull-refresh v-model="isRefreshing" @refresh="onRefresh" class="page-content">

      <!-- 涨跌统计卡 -->
      <div class="stat-card">
        <!-- 环形图 -->
        <div class="donut-wrapper">
          <div class="donut" :style="{ background: donutGradient }">
            <div class="donut-inner">
              <div class="donut-total">{{ totalSectors }}</div>
              <div class="donut-label">板块</div>
            </div>
          </div>
        </div>

        <!-- 涨跌统计 -->
        <div class="stat-items">
          <div class="stat-item up">
            <div class="stat-count">{{ overview?.totalUp ?? 0 }}</div>
            <div class="stat-label">上涨</div>
            <div class="stat-pct">{{ totalSectors > 0 ? Math.round((overview?.totalUp ?? 0) / totalSectors * 100) : 0 }}%</div>
          </div>
          <div class="stat-item down">
            <div class="stat-count">{{ overview?.totalDown ?? 0 }}</div>
            <div class="stat-label">下跌</div>
            <div class="stat-pct">{{ totalSectors > 0 ? Math.round((overview?.totalDown ?? 0) / totalSectors * 100) : 0 }}%</div>
          </div>
          <div class="stat-item flat">
            <div class="stat-count">{{ overview?.totalFlat ?? 0 }}</div>
            <div class="stat-label">平盘</div>
            <div class="stat-pct">{{ totalSectors > 0 ? Math.round((overview?.totalFlat ?? 0) / totalSectors * 100) : 0 }}%</div>
          </div>
        </div>
      </div>

      <!-- 板块列表 -->
      <div class="section">
        <div class="section-header">
          <span class="section-title">北美产业数据</span>
          <span class="update-time" v-if="overview">更新: {{ overview.updateTime }}</span>
        </div>

        <div v-if="!loading && overview" class="sector-grid">
          <div
            v-for="sector in overview.sectors"
            :key="sector.key"
            class="sector-card"
            @click="openSectorDetail(sector)"
          >
            <div class="sector-top">
              <span class="sector-icon" :style="{ color: sector.color }">{{ sector.icon }}</span>
              <span class="sector-name">{{ sector.name }}</span>
            </div>
            <div class="sector-change" :style="{ color: sectorColor(sector.changePercent) }">
              {{ formatPercent(sector.changePercent) }}
            </div>
            <div class="sector-bar">
              <div
                class="sector-bar-fill"
                :class="getChangeStatus(sector.changePercent)"
                :style="{
                  width: barWidth(sector.changePercent) + '%',
                  background: sectorColor(sector.changePercent)
                }"
              ></div>
            </div>
          </div>
        </div>

        <van-loading v-else class="loading-box" />
      </div>

      <div class="bottom-spacer"></div>
    </van-pull-refresh>

    <!-- 板块详情弹窗：列出该板块下所有代表标的的实时行情 -->
    <van-popup
      v-model:show="showSectorPopup"
      position="bottom"
      round
      :style="{ maxHeight: '70%' }"
      closeable
    >
      <div class="sector-popup" v-if="selectedSector">
        <div class="popup-header">
          <div class="popup-title">
            <span class="popup-icon" :style="{ color: selectedSector.color }">{{ selectedSector.icon }}</span>
            <span>{{ selectedSector.name }}</span>
            <span
              class="popup-change"
              :style="{ color: sectorColor(selectedSector.changePercent) }"
            >{{ formatPercent(selectedSector.changePercent) }}</span>
          </div>
          <div class="popup-sub">共 {{ selectedSector.quotes.length }} 只代表标的</div>
        </div>

        <div class="popup-list">
          <div
            v-for="quote in [...selectedSector.quotes].sort((a, b) => b.changePercent - a.changePercent)"
            :key="quote.code"
            class="popup-item"
          >
            <div class="popup-item-info">
              <span class="popup-item-name">{{ quote.name }}</span>
              <span class="popup-item-code">{{ quote.code }}</span>
            </div>
            <div class="popup-item-right">
              <span class="popup-item-price">{{ quote.price.toFixed(2) }}</span>
              <span
                class="popup-item-change"
                :class="getChangeStatus(quote.changePercent)"
              >{{ formatPercent(quote.changePercent) }}</span>
            </div>
          </div>
        </div>
      </div>
    </van-popup>
  </div>
</template>

<style scoped>
.us-sector-page {
  height: 100%;
  background: var(--bg-primary);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.page-content {
  flex: 1;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  overscroll-behavior-y: contain;
  touch-action: pan-y;
  padding: 12px;
}

.bottom-spacer {
  height: calc(70px + env(safe-area-inset-bottom, 0px));
}

/* ========== 统计卡 ========== */
.stat-card {
  display: flex;
  align-items: center;
  gap: 16px;
  background: var(--bg-secondary);
  border-radius: var(--radius-md);
  padding: 16px;
  margin-bottom: 12px;
}

.donut-wrapper {
  flex-shrink: 0;
}

.donut {
  width: 90px;
  height: 90px;
  border-radius: 50%;
  position: relative;
  transition: background 0.6s ease;
}

.donut-inner {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: 62px;
  height: 62px;
  border-radius: 50%;
  background: var(--bg-secondary);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
}

.donut-total {
  font-size: 22px;
  font-weight: 700;
  color: var(--text-primary);
  line-height: 1;
}

.donut-label {
  font-size: 11px;
  color: var(--text-muted);
  margin-top: 2px;
}

.stat-items {
  flex: 1;
  display: flex;
  justify-content: space-around;
}

.stat-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 8px 12px;
  border-radius: var(--radius-sm);
  min-width: 64px;
}

.stat-item.up {
  background: var(--color-up-bg);
}

.stat-item.down {
  background: var(--color-down-bg);
}

.stat-item.flat {
  background: var(--bg-tertiary);
}

.stat-count {
  font-size: 22px;
  font-weight: 700;
  line-height: 1.2;
  font-family: var(--font-number);
}

.stat-item.up .stat-count { color: var(--color-up); }
.stat-item.down .stat-count { color: var(--color-down); }
.stat-item.flat .stat-count { color: var(--text-secondary); }

.stat-label {
  font-size: 12px;
  color: var(--text-secondary);
  margin-top: 2px;
}

.stat-pct {
  font-size: 11px;
  color: var(--text-muted);
  margin-top: 2px;
}

/* ========== 板块区 ========== */
.section {
  background: var(--bg-secondary);
  border-radius: var(--radius-md);
  overflow: hidden;
}

.section-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 14px 16px;
  border-bottom: 1px solid var(--border-color);
}

.section-title {
  font-size: 16px;
  font-weight: 600;
  color: var(--text-primary);
  display: flex;
  align-items: center;
  gap: 6px;
}

.section-title::before {
  content: '';
  display: inline-block;
  width: 3px;
  height: 16px;
  background: var(--color-primary);
  border-radius: 2px;
}

.update-time {
  font-size: 12px;
  color: var(--text-muted);
}

/* ========== 板块网格 ========== */
.sector-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 1px;
  background: var(--border-color);
}

.sector-card {
  background: var(--bg-secondary);
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  cursor: pointer;
  transition: background 0.15s;
}

.sector-card:active {
  background: var(--bg-tertiary);
}

.sector-top {
  display: flex;
  align-items: center;
  gap: 6px;
}

.sector-icon {
  font-size: 16px;
  line-height: 1;
}

.sector-name {
  font-size: 13px;
  color: var(--text-primary);
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sector-change {
  font-size: 17px;
  font-weight: 700;
  font-family: var(--font-number);
  line-height: 1.2;
}

.sector-bar {
  height: 4px;
  background: var(--bg-tertiary);
  border-radius: 2px;
  overflow: hidden;
}

.sector-bar-fill {
  height: 100%;
  border-radius: 2px;
  transition: width 0.4s ease;
  min-width: 2px;
}

.loading-box {
  padding: 40px 0;
  text-align: center;
}

/* ========== 响应式 ========== */
@media (min-width: 768px) {
  .sector-grid {
    grid-template-columns: repeat(3, 1fr);
  }
}

@media (min-width: 1024px) {
  .sector-grid {
    grid-template-columns: repeat(4, 1fr);
  }
}

/* ========== 板块详情弹窗 ========== */
.sector-popup {
  padding: 16px;
  background: var(--bg-secondary);
}

.popup-header {
  padding-bottom: 14px;
  border-bottom: 1px solid var(--border-color);
  margin-bottom: 8px;
}

.popup-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 18px;
  font-weight: 600;
  color: var(--text-primary);
}

.popup-icon {
  font-size: 20px;
}

.popup-change {
  font-size: 18px;
  font-weight: 700;
  font-family: var(--font-number);
  margin-left: auto;
}

.popup-sub {
  font-size: 12px;
  color: var(--text-muted);
  margin-top: 6px;
}

.popup-list {
  max-height: 50vh;
  overflow-y: auto;
}

.popup-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 4px;
  border-bottom: 1px solid var(--border-light);
}

.popup-item:last-child {
  border-bottom: none;
}

.popup-item-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.popup-item-name {
  font-size: 14px;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.popup-item-code {
  font-size: 11px;
  color: var(--text-muted);
  font-family: var(--font-mono);
}

.popup-item-right {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 2px;
  flex-shrink: 0;
}

.popup-item-price {
  font-size: 14px;
  color: var(--text-secondary);
  font-family: var(--font-number);
}

.popup-item-change {
  font-size: 15px;
  font-weight: 600;
  font-family: var(--font-number);
}

.popup-item-change.up { color: var(--color-up); }
.popup-item-change.down { color: var(--color-down); }
.popup-item-change.flat { color: var(--text-secondary); }
</style>
