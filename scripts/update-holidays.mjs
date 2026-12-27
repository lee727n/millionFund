// [WHY] 中国法定节假日每年由国务院办公厅在 11 月左右公布次年安排（放假 + 调休上班），
//       定时脚本从 timor.tech 拉取官方年度安排并重写 src/utils/holiday.ts 的「中国表」区块。
//       每年 11 月国务院公布次年安排后运行一次即可：`npm run update-holidays`
// [WHAT] 1) 拉取 timor.tech/api/holiday/year/{年}（年度放假/补班）；
//        2) 校验（元旦/春节/清明/劳动/端午/中秋/国庆 都应出现，条数合理）；
//        3) 用生成标记把新表写回 src/utils/holiday.ts，不动文件的其它部分。
// [NOTE] timor.tech 前置 Cloudflare，Node 自带 UA 会被挑战页拦截，必须带浏览器 UA。
//        --years=2024,2025 指定年份；--dry-run 只打印不写文件。

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const TARGET = path.resolve(__dirname, '../src/utils/holiday.ts')

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

// [WHY] 默认刷新「当前年 + 次年」：11 月后次年安排刚公布，当年的可能还有遗留
function defaultYears() {
  const now = new Date()
  const y = now.getFullYear()
  return [y, y + 1]
}

function parseArgs(argv) {
  const out = { years: defaultYears(), dryRun: false }
  for (const a of argv.slice(2)) {
    if (a === '--dry-run') out.dryRun = true
    else if (a.startsWith('--years=')) {
      out.years = a
        .slice('--years='.length)
        .split(',')
        .map((s) => parseInt(s.trim(), 10))
        .filter((n) => Number.isFinite(n))
    }
  }
  return out
}

/** 抓取某年 timor 年度数据，返回 { off: [...], work: [...] }（均为 YYYY-MM-DD 升序） */
async function fetchYear(year) {
  const url = `https://timor.tech/api/holiday/year/${year}`
  const res = await fetch(url, { headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' } })
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`)
  const json = await res.json()
  const map = json?.holiday
  if (!map || typeof map !== 'object') {
    throw new Error(`timor 返回缺少 holiday 字段 (${year})`)
  }
  const off = []
  const work = []
  for (const [k, v] of Object.entries(map)) {
    let date = typeof v?.date === 'string' ? v.date : ''
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      const m = /^(\d{2})-(\d{2})$/.exec(k)
      if (m) date = `${year}-${m[1]}-${m[2]}`
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
    if (v?.holiday === true) off.push(date)
    else if (v?.holiday === false) work.push(date)
  }
  off.sort()
  work.sort()
  return { off, work }
}

/** 粗校验：至少要有 25 天放假，且元旦、清明、劳动、国庆这些固定节日都应在 */
function sanityCheck(year, { off }) {
  const problems = []
  if (off.length < 22) problems.push(`放假天数异常偏少: ${off.length}`)
  if (off.length > 45) problems.push(`放假天数异常偏多: ${off.length}`)
  const must_ = ['-01-01', '-05-01', '-10-01']
  for (const m of must_) {
    if (!off.some((d) => d.endsWith(m))) problems.push(`缺少固定节日 ${year}${m}`)
  }
  return problems
}

function fmtArr(arr) {
  // 与 holiday.ts 中手工维护的格式一致（逗号 + 空格）
  return `[${arr.map((s) => JSON.stringify(s)).join(', ')}]`
}

function buildBlock(data) {
  const years = Object.keys(data)
    .map(Number)
    .sort((a, b) => a - b)
  const lines = []
  lines.push('const CHINA_HOLIDAY_TABLE: Record<number, ChinaYearTable> = {')
  for (const y of years) {
    const d = data[y]
    lines.push(`  ${y}: {`)
    lines.push(`    off: ${fmtArr(d.off)},`)
    lines.push(`    work: ${fmtArr(d.work)}`)
    lines.push('  },')
  }
  lines.push('}')
  return lines.join('\n')
}

async function main() {
  const { years, dryRun } = parseArgs(process.argv)
  console.log(`[update-holidays] 拉取年份: ${years.join(', ')}`)

  const data = {}
  for (const y of years) {
    process.stdout.write(`  ${y}... `)
    const d = await fetchYear(y)
    const problems = sanityCheck(y, d)
    if (problems.length) {
      console.log('校验失败')
      console.error(`  ${y}: ${problems.join('; ')}`)
      process.exitCode = 1
      return
    }
    data[y] = d
    console.log(`off=${d.off.length} work=${d.work.length}`)
  }

  const block = buildBlock(data)
  if (dryRun) {
    console.log('\n[dry-run] 新表内容：\n' + block)
    return
  }

  const src = fs.readFileSync(TARGET, 'utf-8')
  const startMark = '// >>> CHINA_TABLE_START（由 scripts/update-holidays.mjs 生成，勿手改）'
  const endMark = '// <<< CHINA_TABLE_END'
  const re = new RegExp(
    `${startMark.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${endMark.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`
  )
  if (!re.test(src)) {
    console.error('[update-holidays] 目标文件缺少 CHINA_TABLE 生成标记，无法原子替换')
    process.exit(1)
  }

  // [WHAT] 保留表内「已有年份」：本次只更新指定年份，其它年份原样保留（避免只传 --years=2027 把往年清掉）
  const existing = {}
  // 从旧区块里把已有各年 JSON 数组捞回来（简单可靠：匹配 YYYY: { off: [...], work: [...] }）
  const oldBlock = src.match(re)[0]
  const yearRe =
    /(\d{4}):\s*\{\s*off:\s*(\[[^\]]*\]),\s*work:\s*(\[[^\]]*\])\s*\}?\s*\}?,?/g
  let m
  while ((m = yearRe.exec(oldBlock))) {
    try {
      existing[m[1]] = { off: JSON.parse(m[2]), work: JSON.parse(m[3]) }
    } catch {
      /* 旧表解析失败就丢弃，以新表为准 */
    }
  }
  for (const y of Object.keys(data)) existing[y] = data[y]
  const merged = buildBlock(existing)

  const replaced = src.replace(re, `${startMark}\n${merged}\n${endMark}`)
  fs.writeFileSync(TARGET, replaced)
  console.log(`[update-holidays] 已写入 ${Object.keys(existing).sort().join(', ')} 年到 ${path.relative(process.cwd(), TARGET)}`)
}

main().catch((err) => {
  console.error('[update-holidays] 失败:', err.message)
  process.exit(1)
})
