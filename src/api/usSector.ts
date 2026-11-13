// [WHY] 美股产业板块行情 - 通过腾讯行情接口获取美股行业/主题ETF及龙头股实时涨跌幅
// [WHAT] 提供北美产业板块涨跌数据，供行情页展示
// [DEPS] 腾讯 qt.gtimg.cn（脚本注入 v_s_usXXXX 全局变量，规避跨域）

import { cache, CACHE_TTL } from './cache'

// ========== 板块配置 ==========
// [WHAT] 每个板块配置名称、图标(emoji)、主题色、代表标的(ETF或龙头股)
// [NOTE] 标的写成 {市场}.{代码} 形式（105=NASDAQ, 106=NYSE, 107=AMEX），
//        实际取 "." 后的代码，经腾讯 s_us<代码> 查询实时行情
export interface UsSectorConfig {
  key: string
  name: string
  icon: string        // emoji 图标
  color: string       // 主题色
  secids: string[]    // 代表标的 secid 列表
}

// [WHY] 覆盖截图中的主要北美产业板块，用代表性 ETF/龙头股近似板块涨跌
// [NOTE] 标的写成 {市场}.{代码} 形式（105=NASDAQ, 106=NYSE, 107=AMEX），
//        实际取 "." 后的代码，经腾讯 s_us<代码> 查询实时行情
export const US_SECTOR_CONFIG: UsSectorConfig[] = [
  { key: 'semiconductor',  name: '半导体',     icon: '🔲', color: '#4FC3F7', secids: ['105.SOXX', '105.SMH', '105.NVDA', '105.AMD', '105.INTC', '106.TSM', '105.ASML', '105.QCOM'] },
  { key: 'semi_equipment', name: '半导体设备', icon: '⚙️', color: '#FF8A65', secids: ['105.AMAT', '105.LRCX', '105.KLAC', '105.ASML', '105.TER'] },
  { key: 'storage',        name: '存储',       icon: '💾', color: '#BA68C8', secids: ['105.MU', '105.WDC', '105.STX', '105.SNDK'] },
  { key: 'cpo',            name: 'CPO',        icon: '🔆', color: '#F06292', secids: ['106.COHR', '105.LITE', '105.AAOI'] },
  { key: 'cloud',          name: '云计算',     icon: '☁️', color: '#4DD0E1', secids: ['105.SKYY', '105.AMZN', '105.MSFT', '105.GOOGL', '106.CRM'] },
  { key: 'software',       name: '软件',       icon: '💻', color: '#FFB74D', secids: ['107.IGV', '105.MSFT', '106.ORCL', '106.CRM', '105.ADBE', '106.NOW'] },
  { key: 'security',       name: '网络安全',   icon: '🛡️', color: '#81C784', secids: ['107.HACK', '105.CIBR', '105.PANW', '105.CRWD', '106.S'] },
  { key: 'ai',             name: '人工智能',   icon: '🤖', color: '#AED581', secids: ['105.BOTZ', '105.AIQ', '105.NVDA', '105.GOOGL', '105.MSFT', '105.META'] },
  { key: 'datacenter',     name: '数据中心',   icon: '🗄️', color: '#7986CB', secids: ['106.DLR', '105.EQIX'] },
  { key: 'quantum',        name: '量子计算',   icon: '⚛️', color: '#9575CD', secids: ['105.QTUM', '106.IONQ', '105.QUBT'] },
  { key: '5g',             name: '5G通信',     icon: '📡', color: '#4FC3F7', secids: ['105.QCOM', '105.AVGO', '105.MRVL', '105.ERIC'] },
  { key: 'robotics',       name: '工业机器人', icon: '🦾', color: '#4DB6AC', secids: ['107.ROBO', '105.ISRG'] },
  { key: 'humanoid',       name: '人形机器人', icon: '🧍', color: '#4DD0E1', secids: ['105.TSLA', '105.ISRG', '105.RKLB', '105.PLTR'] },
  { key: 'autonomous',     name: '自动驾驶',   icon: '🚗', color: '#EF5350', secids: ['105.DRIV', '105.TSLA', '105.NVDA', '105.GOOGL'] },
  { key: 'space',          name: '太空经济',   icon: '🚀', color: '#FFA726', secids: ['105.UFO', '107.ARKX', '105.RKLB', '106.SPCE', '106.BA', '106.LMT'] },
  { key: 'blockchain',     name: '区块链',     icon: '⛓️', color: '#FFD54F', secids: ['107.BLOK', '105.COIN', '105.MSTR', '105.MARA', '105.RIOT'] },
  { key: 'biotech',        name: '生物科技',   icon: '🧬', color: '#EC407A', secids: ['107.XBI', '105.IBB', '105.GILD', '105.BIIB', '105.AMGN', '105.REGN'] },
  { key: 'med_device',     name: '医疗器械',   icon: '🩺', color: '#AB47BC', secids: ['107.IHI', '105.ISRG', '106.MDT', '106.SYK', '106.DHR'] },
]

// ========== 数据类型 ==========
export interface UsSectorQuote {
  secid: string
  code: string
  name: string
  price: number       // 最新价
  change: number      // 涨跌额
  changePercent: number // 涨跌幅(%)
}

export interface UsSectorData {
  key: string
  name: string
  icon: string
  color: string
  changePercent: number   // 板块平均涨跌幅(%)
  quotes: UsSectorQuote[] // 该板块下所有标的行情
}

export interface UsSectorOverview {
  updateTime: string
  totalUp: number
  totalDown: number
  totalFlat: number
  sectors: UsSectorData[]
}

// ========== 行情获取 ==========

/**
 * 批量获取美股标的行情（腾讯 qt.gtimg.cn）
 * [WHY] 东方财富 ulist.np/get 已不再返回美股 secid 行情（返回空），
 *       改用腾讯行情接口，已在持仓美股报价中验证可用。
 * [HOW] 脚本注入方式请求 qt.gtimg.cn，行情以 v_s_usXXXX 全局变量返回，
 *       字段以 ~ 分隔，形如：状态码~名称~代码~现价~涨跌额~涨跌幅(%)~成交量~...
 */
function fetchUsQuotes(secids: string[]): Promise<UsSectorQuote[]> {
  const codes = Array.from(
    new Set(secids.map(s => s.split('.')[1]).filter(Boolean))
  ) as string[]

  if (codes.length === 0) return Promise.resolve([])

  const tencentCodes = codes.map(c => `s_us${c}`).join(',')
  const url = `https://qt.gtimg.cn/q=${tencentCodes}`

  return new Promise<UsSectorQuote[]>((resolve) => {
    const varNames = codes.map(c => `v_s_us${c}`)
    const script = document.createElement('script')
    let settled = false
    const timeoutId = setTimeout(() => finish([]), 10000)

    function finish(result: UsSectorQuote[]) {
      if (settled) return
      settled = true
      clearTimeout(timeoutId)
      if (script.parentNode) script.parentNode.removeChild(script)
      resolve(result)
    }

    script.onload = () => {
      const quotes: UsSectorQuote[] = []
      varNames.forEach((vn, i) => {
        const raw = (window as any)[vn] as string | undefined
        if (!raw) return
        const parts = raw.split('~')
        if (parts.length < 6) return
        const code = codes[i].toUpperCase()
        quotes.push({
          secid: '',
          code,
          name: parts[1] || code,
          price: parseFloat(parts[3]) || 0,
          change: parseFloat(parts[4]) || 0,
          changePercent: parseFloat(parts[5]) || 0,
        })
      })
      finish(quotes)
    }
    script.onerror = () => finish([])

    script.src = url
    ;(document.head || document.body).appendChild(script)
  })
}

/**
 * 获取美股板块涨跌概览
 * [WHY] 汇总所有板块的平均涨跌幅，并统计上涨/下跌/平盘数量
 * [WHAT] 返回板块列表 + 涨跌统计 + 更新时间
 */
export async function fetchUsSectorOverview(): Promise<UsSectorOverview> {
  const cacheKey = 'us_sector_overview'
  const cached = cache.get<UsSectorOverview>(cacheKey)
  if (cached) return cached

  // [WHAT] 收集所有 secid 并去重
  const allSecids = Array.from(new Set(US_SECTOR_CONFIG.flatMap(s => s.secids)))

  // [WHAT] 腾讯接口单次可承载较多代码，按 50 个一批请求
  const batchSize = 50
  const allQuotes: UsSectorQuote[] = []

  for (let i = 0; i < allSecids.length; i += batchSize) {
    const batch = allSecids.slice(i, i + batchSize)
    const quotes = await fetchUsQuotes(batch)
    allQuotes.push(...quotes)
  }

  // [WHAT] 按代码建立索引
  const quoteMap = new Map<string, UsSectorQuote>()
  allQuotes.forEach(q => quoteMap.set(q.code, q))

  // [WHAT] 计算每个板块的平均涨跌幅
  const sectors: UsSectorData[] = US_SECTOR_CONFIG.map(config => {
    const quotes: UsSectorQuote[] = []
    let sum = 0
    let count = 0

    config.secids.forEach(secid => {
      const code = secid.split('.')[1]
      const quote = quoteMap.get(code)
      if (quote) {
        quotes.push({ ...quote, secid })
        sum += quote.changePercent
        count++
      }
    })

    return {
      key: config.key,
      name: config.name,
      icon: config.icon,
      color: config.color,
      changePercent: count > 0 ? sum / count : 0,
      quotes,
    }
  })

  // [WHAT] 统计涨跌（按板块维度，也可按标的维度）
  let totalUp = 0
  let totalDown = 0
  let totalFlat = 0

  sectors.forEach(s => {
    if (s.changePercent > 0.01) totalUp++
    else if (s.changePercent < -0.01) totalDown++
    else totalFlat++
  })

  const now = new Date()
  const result: UsSectorOverview = {
    updateTime: `${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, '0')}/${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`,
    totalUp,
    totalDown,
    totalFlat,
    sectors,
  }

  cache.set(cacheKey, result, CACHE_TTL.MARKET_INDEX)
  return result
}
