<script setup lang="ts">
// [WHAT] 策略分析面板：展示 R 策略（滚动分位版）当前 R 值、5 年滚动分位与分位刻度条
// [WHY] 供全景大屏中列「R移动分位策略」模块复用，数据由 src/api/rStrategy.ts 计算
// [STYLE] 头部与卡片风格对齐「🌎 北美产业」模块（同一 panel-header / panel-title / 卡片色板）
import { ref, computed, onMounted, watch } from 'vue'
import { fetchRStrategySignal, type RStrategySignal } from '@/api/rStrategy'

const props = withDefaults(defineProps<{
  refreshTick?: number
  /** [WHAT] 手动强制刷新信号：自增时绕过同日缓存，重拉实时指数（解决收盘后 ↻ 不更新） */
  forceRefreshTick?: number
}>(), { refreshTick: 0, forceRefreshTick: 0 })

const signal = ref<RStrategySignal | null>(null)
const loading = ref(false)

async function load(force = false) {
  loading.value = true
  try {
    signal.value = await fetchRStrategySignal(force)
  } finally {
    loading.value = false
  }
}

onMounted(() => load(false))
watch(() => props.refreshTick, () => load(false))
watch(() => props.forceRefreshTick, () => load(true))

const pctText = computed(() => signal.value ? `${(signal.value.percentile * 100).toFixed(1)}%` : '--')
const rText = computed(() => signal.value ? signal.value.r.toFixed(4) : '--')
const pctPos = computed(() => signal.value ? Math.min(Math.max(signal.value.percentile * 100, 0), 100) : 0)

/** [WHAT] 与上一交易日比较的方向：'up' 涨红 / 'down' 跌绿 / 'flat' 持平灰色 - */
function compareDir(cur?: number, prev?: number): 'up' | 'down' | 'flat' {
  if (cur == null || prev == null) return 'flat'
  const delta = cur - prev
  if (Math.abs(delta) < 1e-9) return 'flat'
  return delta > 0 ? 'up' : 'down'
}
const rDir = computed(() => compareDir(signal.value?.r, signal.value?.prevR))
const cybDir = computed(() => compareDir(signal.value?.cybClose, signal.value?.cybPrevClose))
const hlDir = computed(() => compareDir(signal.value?.hlClose, signal.value?.hlPrevClose))
const pctDir = computed(() => compareDir(signal.value?.percentile, signal.value?.prevPercentile))
const arrowOf = (dir: 'up' | 'down' | 'flat') => dir === 'up' ? '↑' : (dir === 'down' ? '↓' : '-')
const dirClass = (dir: 'up' | 'down' | 'flat') => dir === 'up' ? 'sa-up' : (dir === 'down' ? 'sa-down' : 'sa-flat')
// 分位 = lessCount ÷ windowSize = pctText
const formulaText = computed(() => signal.value
  ? `分位 = ${signal.value.lessCount} ÷ ${signal.value.windowSize} = ${pctText.value}`
  : '')

// 新开浏览器标签页进入曲线详情页，不覆盖当前全景大屏
function openDetail() {
  window.open('/strategy-curve', '_blank')
}
</script>

<template>
  <div class="strategy-analysis">
    <div class="panel-header">
      <span class="panel-title">📊 R移动分位策略</span>
      <span class="panel-sub" v-if="signal">{{ signal.date }}</span>
      <span class="panel-link" @click="openDetail">详情 →</span>
    </div>

    <div class="sa-body" v-if="signal">
      <!-- 当前 R 与 5 年滚动分位 -->
      <div class="sa-metrics">
        <div class="sa-metric">
          <div class="sa-metric-label">当前 R 值</div>
          <div class="sa-metric-val">{{ rText }}<span class="sa-arrow" :class="dirClass(rDir)">{{ arrowOf(rDir) }}</span></div>
          <div class="sa-metric-sub sa-index-lines">
            <span>创业板 {{ signal.cybClose.toFixed(2) }}<span class="sa-arrow" :class="dirClass(cybDir)">{{ arrowOf(cybDir) }}</span></span>
            <span class="sa-index-sep">/</span>
            <span>红利 {{ signal.hlClose.toFixed(2) }}<span class="sa-arrow" :class="dirClass(hlDir)">{{ arrowOf(hlDir) }}</span></span>
          </div>
        </div>
        <div class="sa-metric">
          <div class="sa-metric-label">5 年滚动分位</div>
          <div class="sa-metric-val" :class="signal.percentile <= 0.05 ? 'sa-cyb' : (signal.percentile >= 0.99 ? 'sa-hl' : '')">{{ pctText }}<span class="sa-arrow" :class="dirClass(pctDir)">{{ arrowOf(pctDir) }}</span></div>
          <div class="sa-metric-sub">{{ formulaText }}</div>
        </div>
      </div>

      <!-- 分位刻度条（样式对齐设计稿） -->
      <div class="sa-scale">
        <div class="sa-scale-top">
          <span>≤5% 全仓创业板</span>
          <span>≥99% 全仓红利</span>
        </div>
        <div class="sa-scale-track">
          <div class="sa-scale-zone sa-zone-cyb"></div>
          <div class="sa-scale-zone sa-zone-hl"></div>
          <div class="sa-scale-cursor" :style="{ left: pctPos + '%' }"></div>
        </div>
        <div class="sa-scale-labels">
          <span class="sa-lb-0">0%</span>
          <span class="sa-lb-low">5% · R≤{{ signal.lowThreshold.toFixed(3) }}</span>
          <span class="sa-lb-cur" :style="{ left: pctPos + '%' }">{{ pctText }} 当前</span>
          <span class="sa-lb-high">99% · R≥{{ signal.highThreshold.toFixed(3) }}</span>
          <span class="sa-lb-100">100%</span>
        </div>
      </div>
    </div>

    <div class="empty-hint" v-else>{{ loading ? '计算中...' : '暂无策略信号' }}</div>
  </div>
</template>

<style scoped>
/* 头部样式与全景大屏「🌎 北美产业」保持一致（scoped 不继承父级，需在此复刻） */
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
.empty-hint {
  padding: 30px;
  text-align: center;
  color: var(--text-muted);
  font-size: 13px;
}

.strategy-analysis {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--bg-secondary);
  border-radius: 8px;
  border: 1px solid var(--border-light);
  overflow: hidden;
  container-type: inline-size;
}
.sa-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 14px;
}
.sa-metrics {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
}
.sa-metric {
  background: var(--bg-primary);
  border: 1px solid var(--border-light);
  border-radius: 4px;
  padding: 5px 8px;
}
.sa-metric-label { font-size: 10px; color: var(--text-muted); }
.sa-metric-val {
  font-size: 18px;
  font-weight: 700;
  line-height: 1.25;
  font-variant-numeric: tabular-nums;
  color: var(--text-primary);
}
.sa-metric-val.sa-cyb { color: #0f9d8a; }
.sa-metric-val.sa-hl { color: #6b56b8; }
.sa-metric-sub { font-size: 10px; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sa-index-lines { display: flex; align-items: center; gap: 3px; white-space: nowrap; font-size: 9.5px; }
.sa-index-sep { opacity: 0.5; }
.sa-arrow { font-size: 11px; font-weight: 700; margin-left: 2px; vertical-align: 1px; }
.sa-up { color: var(--up-color); }
.sa-down { color: var(--down-color); }
.sa-flat { color: var(--text-muted); }

.sa-scale { padding: 6px 10px 0; }
.sa-scale-top {
  display: flex;
  justify-content: space-between;
  font-size: 11px;
  color: var(--text-primary);
  margin-bottom: 8px;
}
.sa-scale-track {
  position: relative;
  height: 16px;
  border-radius: 4px;
  background: var(--bg-tertiary);
  overflow: visible;
}
.sa-scale-zone { position: absolute; top: 0; bottom: 0; }
.sa-zone-cyb {
  left: 0;
  width: 5%;
  min-width: 24px;
  border-radius: 4px;
  background: #0f9d8a;
}
.sa-zone-hl {
  right: 0;
  width: 6px;
  border-radius: 2px;
  background: #6b56b8;
}
.sa-scale-cursor {
  position: absolute;
  top: -8px;
  width: 2px;
  height: 32px;
  background: var(--text-primary);
  transform: translateX(-50%);
}
.sa-scale-cursor::before {
  content: '';
  position: absolute;
  top: -3px;
  left: 50%;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--text-primary);
  transform: translateX(-50%);
}
.sa-scale-labels {
  position: relative;
  height: 22px;
  font-size: 10px;
  color: var(--text-muted);
  margin-top: 4px;
}
.sa-scale-labels span { position: absolute; white-space: nowrap; }
.sa-lb-0 { left: 0; }
.sa-lb-low { left: 7%; }
.sa-lb-cur { color: var(--text-primary); transform: translateX(-50%); }
.sa-lb-high { right: 42px; }
.sa-lb-100 { right: 0; }

/* 窄列自适应：全景第三列约 335px 宽时，5% 阈值与当前分位标签会重叠，拆成两行保持清晰 */
@container (max-width: 520px) {
  .sa-index-lines { font-size: 9px; gap: 2px; }
  .sa-scale-labels { height: 36px; }
  .sa-lb-0 { top: 0; left: 0; }
  .sa-lb-cur { top: 0; }
  .sa-lb-100 { top: 0; right: 0; }
  .sa-lb-low { top: 18px; left: 7%; }
  .sa-lb-high { top: 18px; right: 8px; }
  .sa-scale-cursor { height: 28px; }
}
</style>
