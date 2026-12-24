// [WHY] 配置 Vue Router，定义页面路由
// [WHAT] 主要页面：首页、持仓、详情

import { createRouter, createWebHistory } from 'vue-router'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: '/',
      name: 'home',
      component: () => import('@/views/Home.vue'),
      meta: { title: '自选', keepAlive: true }
    },
    {
      path: '/holding',
      name: 'holding',
      component: () => import('@/views/Holding.vue'),
      meta: { title: '持仓' }
    },
    {
      path: '/search',
      name: 'search',
      component: () => import('@/views/Search.vue'),
      meta: { title: '搜索基金' }
    },
    {
      path: '/detail/:code',
      name: 'detail',
      component: () => import('@/views/Detail.vue'),
      meta: { title: '基金详情' }
    },
    {
      path: '/market',
      name: 'market',
      component: () => import('@/views/Market.vue'),
      meta: { title: '市场指数', keepAlive: true }
    },
    {
      path: '/us-sector',
      name: 'us-sector',
      component: () => import('@/views/USMarketSector.vue'),
      meta: { title: '北美产业' }
    },
    {
      path: '/ai-tracking',
      name: 'ai-tracking',
      component: () => import('@/views/AITracking.vue'),
      meta: { title: 'AI追踪', keepAlive: true }
    },
    {
      path: '/portfolio',
      name: 'portfolio',
      component: () => import('@/views/Portfolio.vue'),
      meta: { title: '持仓总览', keepAlive: true }
    },
    {
      path: '/panorama',
      name: 'panorama',
      component: () => import('@/views/PanoramaDashboard.vue'),
      meta: { title: '全景大屏' }
    },
    {
      path: '/star-kline',
      name: 'star-kline',
      component: () => import('@/views/StarKLine.vue'),
      meta: { title: '星标K线', keepAlive: true }
    },
    {
      // [WHAT] R移动分位策略曲线详情页（1/3/5/10年切换 + 自定义基金曲线）
      path: '/strategy-curve',
      name: 'strategy-curve',
      component: () => import('@/views/StrategyCurve.vue'),
      meta: { title: 'R策略曲线分析' }
    },
    {
      // [WHAT] 手机版专属星标K线页：一行两个图，顶部只留安全区 + 两行头部，其余全给 K 线
      path: '/m/star-kline',
      name: 'mobile-star-kline',
      component: () => import('@/views/MobileStarKLine.vue'),
      meta: { title: '星标K线' }
    },
    {
      path: '/trade-center',
      name: 'trade-center',
      component: () => import('@/views/TradeCenter.vue'),
      meta: { title: '交易中心' }
    },
    {
      // [WHAT] 定投管理页（桌面端独立页面，从全景「定投」按钮新开浏览器 tab 进入）
      path: '/dca',
      name: 'dca',
      component: () => import('@/views/DCAPage.vue'),
      meta: { title: '定投管理' }
    },
    {
      // [WHAT] 手机端专属定投管理页：竖屏重设计（顶部安全区 + 账户汇总卡 + 竖向计划卡 + 底部弹层表单）
      //       与桌面端 /dca 分开，避免横屏布局套到竖屏上格式错乱
      path: '/m/dca',
      name: 'mobile-dca',
      component: () => import('@/views/MobileDCAPage.vue'),
      meta: { title: '定投管理' }
    },
    {
      path: '/ai-tracking/detail/:sellCode/:sellName/:buyCode/:buyName/:sellNav/:buyNav/:sellPrice/:buyPrice/:sellChange/:buyChange/:date/:sellNavEstimated/:buyNavEstimated',
      name: 'ai-tracking-detail',
      component: () => import('@/views/AITrackingDetail.vue'),
      meta: { title: '调仓详情' }
    }
  ]
})

export default router
