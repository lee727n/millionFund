<script setup lang="ts">
// [WHY] 行情页 - 展示市场概况、板块总览
// [WHAT] 涨跌分布、板块总览

import { ref, onMounted, computed } from 'vue'
import { useRouter } from 'vue-router'
import { 
  fetchMarketOverview, fetchSectorFunds,
  type MarketOverview, type SectorInfo, type FundDistribution
} from '@/api/tiantianApi'
import { formatPercent, getChangeStatus } from '@/utils/format'
import { showToast } from 'vant'

const router = useRouter()

// ========== 下拉刷新 ==========
const isRefreshing = ref(false)

// ========== 市场概况 ==========
const overview = ref<MarketOverview | null>(null)
const overviewLoading = ref(true)

// [WHY] 缓存上次成功获取的数据，避免每次加载都显示空白
const cachedOverview = ref<MarketOverview | null>(null)

// ========== 板块 ==========
const sectors = ref<SectorInfo[]>([])
const sectorsLoading = ref(true)

// ========== 板块详情弹窗 ==========
const showSectorPopup = ref(false)
const selectedSector = ref<SectorInfo | null>(null)

// [WHAT] 计算柱状图最大值（用于比例）
const maxDistCount = computed(() => {
  if (!overview.value) return 1
  return Math.max(...overview.value.distribution.map(d => d.count), 1)
})

// [WHAT] 加载市场概况
async function loadOverview() {
  // [WHY] 如果有缓存，先显示缓存数据，不显示 loading
  if (cachedOverview.value) {
    overview.value = cachedOverview.value
    overviewLoading.value = false
  } else {
    overviewLoading.value = true
  }
  
  try {
    const data = await fetchMarketOverview()
    if (data) {
      overview.value = data
      cachedOverview.value = data // 更新缓存
    }
  } catch {
    // [EDGE] 失败时使用默认数据
    if (!overview.value) {
      overview.value = {
        updateTime: '--',
        totalUp: 0,
        totalDown: 0,
        distribution: [
          { range: '≤-5', count: 0, min: -Infinity, max: -5 },
          { range: '-5~-3', count: 0, min: -5, max: -3 },
          { range: '-3~-1', count: 0, min: -3, max: -1 },
          { range: '-1~0', count: 0, min: -1, max: 0 },
          { range: '0~1', count: 0, min: 0, max: 1 },
          { range: '1~3', count: 0, min: 1, max: 3 },
          { range: '3~5', count: 0, min: 3, max: 5 },
          { range: '≥5', count: 0, min: 5, max: Infinity }
        ]
      }
    }
  } finally {
    overviewLoading.value = false
  }
}

// [WHAT] 加载板块
async function loadSectors() {
  sectorsLoading.value = true
  try {
    sectors.value = await fetchSectorFunds()
  } catch {
    // 静默失败
  } finally {
    sectorsLoading.value = false
  }
}

// [WHAT] 刷新所有数据
async function onRefresh() {
  isRefreshing.value = true
  try {
    await Promise.all([
      loadOverview(),
      loadSectors()
    ])
    showToast('刷新成功')
  } finally {
    isRefreshing.value = false
  }
}

// [WHAT] 跳转到基金详情
function goToDetail(code: string) {
  router.push(`/detail/${code}`)
}

// [WHAT] 显示板块详情弹窗
function goToSector(sector: SectorInfo) {
  selectedSector.value = sector
  showSectorPopup.value = true
}

// [WHAT] 搜索板块相关基金
function searchSectorFunds() {
  if (!selectedSector.value) return
  // [WHY] 跳转到搜索页并传入板块名称
  showSectorPopup.value = false
  router.push({ path: '/search', query: { q: selectedSector.value.name } })
}

// [WHAT] 点击涨跌分布柱子
function onDistributionClick(item: FundDistribution) {
  // [WHY] 显示该涨跌区间的基金数量
  if (item.count > 0) {
    showToast(`${item.range}: ${item.count} 只基金`)
  }
}

// [WHAT] 获取柱状颜色
function getBarColor(range: string): string {
  if (range.includes('-')) return 'down'
  if (range === '0~1') return 'neutral'
  return 'up'
}

onMounted(() => {
  loadOverview()
  loadSectors()
})
</script>

<template>
  <div class="market-page">
    <!-- 顶部导航 -->
    <van-nav-bar title="行情" :safe-area-inset-top="true">
      <template #right>
        <van-icon name="replay" size="18" @click="onRefresh" />
      </template>
    </van-nav-bar>

    <van-pull-refresh v-model="isRefreshing" @refresh="onRefresh" class="market-content">
      
      <!-- 基金涨跌分布 -->
      <div class="section">
        <div class="section-header">
          <span class="section-title">基金涨跌分布</span>
          <span class="update-time" v-if="overview">更新: {{ overview.updateTime }}</span>
        </div>
        
        <div class="distribution-chart" v-if="!overviewLoading && overview">
          <!-- 柱状图 -->
          <div class="chart-bars">
            <div 
              v-for="item in overview.distribution" 
              :key="item.range"
              class="bar-item"
              @click="onDistributionClick(item)"
            >
              <div class="bar-value">{{ item.count || '' }}</div>
              <div 
                class="bar" 
                :class="getBarColor(item.range)"
                :style="{ height: `${(item.count / maxDistCount) * 100}px` }"
              ></div>
              <div class="bar-label">{{ item.range }}</div>
            </div>
          </div>
          
          <!-- 涨跌统计条 -->
          <div class="updown-bar">
            <div class="down-section">
              <span class="label">下跌</span>
              <span class="count">{{ overview.totalDown }}</span>
            </div>
            <div 
              class="progress-bar"
              :style="{ 
                background: `linear-gradient(to right, var(--color-down) ${overview.totalDown / (overview.totalDown + overview.totalUp) * 100}%, var(--color-up) ${overview.totalDown / (overview.totalDown + overview.totalUp) * 100}%)`
              }"
            ></div>
            <div class="up-section">
              <span class="count">{{ overview.totalUp }}</span>
              <span class="label">上涨</span>
            </div>
          </div>
        </div>
        <van-loading v-else class="loading-box" />
      </div>

      <!-- 板块总览 -->
      <div class="section">
        <div class="section-header">
          <span class="section-title">板块总览</span>
          <span class="us-sector-entry" @click="router.push('/us-sector')">
            北美产业
            <van-icon name="arrow" size="12" />
          </span>
        </div>
        
        <div class="sector-list" v-if="!sectorsLoading">
          <div 
            v-for="sector in sectors" 
            :key="sector.code || sector.name"
            class="sector-item"
          >
            <div class="sector-info">
              <div class="sector-name">{{ sector.name }}</div>
              <div class="sector-meta" v-if="sector.streak">{{ sector.streak }}</div>
            </div>
            <div class="sector-change" :class="getChangeStatus(sector.dayReturn)">
              {{ formatPercent(sector.dayReturn) }}
            </div>
            <van-icon name="arrow" class="sector-arrow" />
          </div>
        </div>
        <van-loading v-else class="loading-box" />
      </div>

      <!-- 底部占位 -->
      <div class="bottom-spacer"></div>

    </van-pull-refresh>
    
    <!-- 板块详情弹窗 -->
    <van-popup 
      v-model:show="showSectorPopup" 
      position="bottom" 
      round
      :style="{ maxHeight: '60%' }"
    >
      <div class="sector-popup" v-if="selectedSector">
        <div class="sector-popup-header">
          <div class="sector-popup-title">{{ selectedSector.name }}</div>
          <van-icon name="cross" @click="showSectorPopup = false" />
        </div>
        
        <div class="sector-popup-content">
          <div class="sector-popup-info">
            <div class="info-row">
              <span class="label">今日涨幅</span>
              <span class="value" :class="getChangeStatus(selectedSector.dayReturn)">
                {{ formatPercent(selectedSector.dayReturn) }}
              </span>
            </div>
            <div class="info-row" v-if="selectedSector.streak">
              <span class="label">连续表现</span>
              <span class="value streak">{{ selectedSector.streak }}</span>
            </div>
            <div class="info-row" v-if="selectedSector.funds && selectedSector.funds.length > 0">
              <span class="label">领涨基金</span>
              <span class="value">{{ selectedSector.funds[0].name }}</span>
            </div>
          </div>
          
          <div class="sector-popup-actions">
            <van-button type="primary" block round @click="searchSectorFunds">
              搜索相关基金
            </van-button>
          </div>
        </div>
      </div>
    </van-popup>
  </div>
</template>

<style scoped>
.market-page {
  /* [WHY] 使用 100% 高度适配 flex 布局 */
  height: 100%;
  background: var(--bg-primary);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.market-content {
  /* [WHY] 使用 flex: 1 自动撑满剩余空间 */
  flex: 1;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  overscroll-behavior-y: contain;
  /* [WHY] Android WebView 需要明确的触摸行为 */
  touch-action: pan-y;
}

/* [WHY] 底部占位确保最后一个元素可以滚动到可见区域 */
.bottom-spacer {
  height: calc(70px + env(safe-area-inset-bottom, 0px));
}

.section {
  background: var(--bg-secondary);
  margin-bottom: 12px;
}

.section-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 14px 16px;
  border-bottom: 1px solid var(--border-color);
}

.section-header.clickable {
  cursor: pointer;
}

.section-title {
  font-size: 16px;
  font-weight: 600;
  color: var(--text-primary);
}

.update-time {
  font-size: 12px;
  color: var(--text-muted);
}

.us-sector-entry {
  font-size: 13px;
  color: var(--color-secondary);
  display: flex;
  align-items: center;
  gap: 2px;
  cursor: pointer;
}

.us-sector-entry:active {
  opacity: 0.7;
}

/* ========== 涨跌分布图 ========== */
.distribution-chart {
  padding: 16px;
}

.chart-bars {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  height: 140px;
  padding: 0 8px;
  margin-bottom: 12px;
}

.bar-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  flex: 1;
  cursor: pointer;
  padding: 4px 2px;
  border-radius: 4px;
  transition: background 0.2s;
}

.bar-item:active {
  background: var(--bg-card-hover);
}

.bar-value {
  font-size: 11px;
  color: var(--text-secondary);
  margin-bottom: 4px;
  min-height: 16px;
}

.bar {
  width: 24px;
  min-height: 4px;
  border-radius: 2px 2px 0 0;
  transition: height 0.3s;
}

.bar.down { background: var(--color-down); }
.bar.up { background: var(--color-up); }
.bar.neutral { background: var(--text-muted); }

.bar-label {
  font-size: 10px;
  color: var(--text-muted);
  margin-top: 6px;
  white-space: nowrap;
}

.updown-bar {
  display: flex;
  align-items: center;
  gap: 12px;
}

.down-section, .up-section {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  white-space: nowrap;
}

.down-section .label { color: var(--color-down); }
.down-section .count { color: var(--color-down); font-weight: 600; }
.up-section .label { color: var(--color-up); }
.up-section .count { color: var(--color-up); font-weight: 600; }

.progress-bar {
  flex: 1;
  height: 6px;
  border-radius: 3px;
}

/* ========== 板块列表 ========== */
.sector-list {
  padding: 0;
}

.sector-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 16px;
  border-bottom: 1px solid var(--border-color);
  cursor: pointer;
  transition: background 0.15s;
}
.sector-item:active {
  background: var(--bg-secondary);
}

.sector-arrow {
  color: var(--text-secondary);
  margin-left: 8px;
}

.sector-item:last-child {
  border-bottom: none;
}

.sector-info {
  flex: 1;
}

.sector-name {
  font-size: 15px;
  color: var(--text-primary);
  margin-bottom: 2px;
}

.sector-meta {
  font-size: 12px;
  color: var(--color-up);
}

.sector-change {
  font-size: 15px;
  font-weight: 600;
  font-family: -apple-system, 'SF Mono', monospace;
}

.sector-change.up { color: var(--color-up); }
.sector-change.down { color: var(--color-down); }
.sector-change.flat { color: var(--text-secondary); }

/* ========== 通用 ========== */
.loading-box {
  padding: 40px 0;
  text-align: center;
}

/* 移动端适配 */
@media (max-width: 360px) {
  .bar {
    width: 18px;
  }
  
  .bar-label {
    font-size: 9px;
  }
  
  .fund-value, .etf-price {
    width: 60px;
    font-size: 14px;
  }
  
  .fund-change, .etf-change {
    width: 60px;
    font-size: 14px;
  }
}

/* ========== 板块详情弹窗 ========== */
.sector-popup {
  padding: 16px;
  background: var(--bg-secondary);
}

.sector-popup-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding-bottom: 16px;
  border-bottom: 1px solid var(--border-color);
}

.sector-popup-title {
  font-size: 18px;
  font-weight: 600;
  color: var(--text-primary);
}

.sector-popup-content {
  padding-top: 16px;
}

.sector-popup-info {
  margin-bottom: 24px;
}

.info-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 0;
  border-bottom: 1px solid var(--border-color);
}

.info-row:last-child {
  border-bottom: none;
}

.info-row .label {
  color: var(--text-secondary);
  font-size: 14px;
}

.info-row .value {
  font-size: 15px;
  font-weight: 500;
  color: var(--text-primary);
}

.info-row .value.up { color: var(--color-up); }
.info-row .value.down { color: var(--color-down); }
.info-row .value.streak { color: var(--color-up); }

.sector-popup-actions {
  padding-top: 8px;
}
</style>
