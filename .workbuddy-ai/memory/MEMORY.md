# 项目长期笔记：AI百万实盘（MillionfundN）

## localStorage 与数据结构
- 用户数据 key 集中在 `src/utils/storage.ts`；`checkVersionAndClearCache()` 会删命中 `CACHE_PREFIXES`（`fund_`/`api_`/`market_`/`estimate_`）且不在 `preservedKeys` 的 key。新 UI 偏好用无前缀名；前缀开头的用户 key 必须进白名单（事故：`fund_t_trades` 被清空）。白名单：watchlist/holdings/trades/t_trades/net_values/source_filter/app_version/starred_funds/panorama_col_widths/panorama_account_order/panorama_account_heights/intraday_return_series。
- 普通交易 `fund_trades`；做T `fund_t_trades`（一买一卖配对归档）。`TradeType='buy'|'sell'|'dividend'|'auto_invest'`：绝不写 `type==='buy'?A:B`；展示 `tradeTypeLabel(type)`，资金/份额方向 `isBuySide(type)`（buy||auto_invest）；画K线买卖点须白名单 `buy`/`sell`（定投不画）。
- 定投：刷新时 `executeDueDCAs(today)`，同日不重扣，不补过去交易日。`getTodayFirstBuyCorrection` 整体覆盖 holding.shares，必须保留 `if(trades.some(t=>t.type==='auto_invest'))return null` 守卫。

## 定投云端 + 备份/恢复
- 定投云 = 独立 gist `dca-sync.json`（`src/api/dcaCloud.ts`），整库备份云 = `fund-holdings-backup.json`（`gist.ts`），两端须配同一 Token。唯一入口 `executeDueDCAsCloud(today)`；确定性 id `dcaTradeId(planId,date)`（planId 本身以 `dca_` 开头，禁反解）是幂等基石。四分支：云端 done→恢复；claimed 未超时(5min)→退避；无/过期→认领→二次校验→本地执行→发 done；本机已执行云端无台账→补发。`reconcilePlans` TODAY-GUARD：updatedAt 较新者胜、执行标记取较大日期；add/update 打 `updatedAt`。`findDcaGist` 三态 + `bootstrapDcaCloudState` 解决新 Token 永久卡「本地」死锁（`per_page=100` 边角风险）。
- `BackupActions.vue`（全景/持仓共用，props 全默认 true，恢复 `emit('restored')`）。payload v1.2：holdings/summary/aiTracking/baiduOcrConfig/trades/tTrades/starredFunds/watchlist/dcaPlans/dcaDailyRates；云备份额外 `fundNetValues`；市值运行时字段永不进备份。恢复铁律：`applyBackupData` 先写回全部数据（新字段 `if(Array.isArray(jsonData.x)) saveX(...)`），**最后** `holdingStore.initHoldings()`。`findBackupGist` 精确文件名优先、排除定投 gist。现金对象整对象覆盖；市值恢复后手机联网重算。

## 估值与刷新短路
- `useFundValuation`=估值层，`holdingStore.updateHoldingWithAccurateData`=收益层；勿内联估值。
- `navIsCurrent` 决定今天交易能否用此净值确认（绝不能用 `dataSource!=='nav'` 代替）；`isNav` 决定 currentValue 是净值/估值。交易时段估值失败强制 `currentValue=0`；净值快照只在价格>0 时写入，`currentValue<=0` 且本地无有效价时用 `data.nav` 兜底（不覆盖有效价）。
- 两个「今天」：`getCalendarDateStr()` 自然日（估值/交易守卫/缓存新鲜度）；`getProgressDateStr()` 仅进度条（9点前/非交易日归属上一工作日）。净值缓存窗口 `hour<18`。`holdingNavIsCurrent()` 必须同时判 `h.isNav===true`（holding.ts/useFundValuation.ts 两处）。
- 买入口径双模式（`src/composables/useFundPurchase.ts`）：批量录入「今天买入」勾选→`commitFundPurchase`（买点=今天、盘中标 estimated，净值出后重算份额）；不勾→`commitHistoricalHolding`（`data.nav` 算份额、navDate 买点、不动现金）。`resolveAddValue()` 无估值也标 estimated。Detail/全景「调成本」独立。
- QDII「已更新但 0%」：`pingzhongdata` 时间戳早一交易日且 QDII JZZZL 空→`reconcileSuspiciousNavChange` 先相邻净值反算涨幅，再走 `fetchNetValueHistory`（f10/lsjz JSONP，Referer 仅 localhost/capacitor://localhost/东财）；`officialnav_<code>` 缓存 10min；`shouldRecheckZeroChange()` 每基金每日放行一次重拉。
- 刷新短路排查：①`isUpdated` 粘性布尔，跳过条件用 `holdingNavIsCurrent(h)` 不传 today，快路径按进度条口径重算写回；②`fetchFundEstimateFast` 非交易时间且非 force 直接返缓存；③`fetchFundAccurateData` 估值分支须带 `inTradingTime` 守卫；④QDII 开关手动，不自动推导。

## 口径铁律
- 累计/收益率一律 `addedGain=(现价-买价)/买价`（利润÷成本），**禁用 `profitRate`**（利润÷市值），`profitRate=1-1/(1+addedGain/100)`。注意 `holdingStore.profitRate` 是÷市值；Detail.holdingDetails.profitRate 本地重算成÷买价。Holding 顶部「收益率」=真组合ROI。

## 星标K线（StarKLinePanel，3处复用）
- 独立页 StarKLine.vue、全景第二列（传 `liveFundData`）、手机版 MobileStarKLine.vue；增删靠 window `starred-funds-changed`。`MiniKLineChart.realtime` 父传则不自取；估值只认 `isNav`。
- 点击命中：与 `drawChart` 共用 `extendedPerfData`/`hasExtension`/`todayStr`，统一 `resolveTradePointIndex()`：①精确匹配 filtered→②今天用延伸点（无延伸点不画，禁 7 天兜底）→③仅过去日期允许 `findDateIndex` 兜底。买卖点与 T 紫点同池按距离竞争，等距紫点优先。Y范围 `toY` 必须含 HS300 与成本线返回。
- `STARRED_FUNDS` 为 `StarredFundMeta[]` 快照，删持仓后 fundInfoMap 兜底仍显示；`updateStarredFundMeta()` 不广播事件。窄图两行信息条用 `computeLayout`；`topRightReserve` 让开右上按钮。

## 全景大屏 / 账户曲线 / 观察账户
- `PanoramaDashboard.vue` 4列：0=Portfolio 1=K线全景 2=策略分析+北美产业+量化观察 3=AI追踪+交易记录；「AI交易分析」及 `analyzeTrades` 已 `[TEMP-DISABLED]`。flex+百分比 flexBasis、列间 resizer 总和100%、`MIN_WIDTH=15%`、默认 `[37,28,35]`；col4 2段默认 `[44,56]`；左列账户块拖拽排序 `panorama_account_order`、块间 resizer `panorama_account_heights`（`MIN_ACCOUNT_HEIGHT=80`）。隐藏底栏含 panorama；交易记录按实际交易自然日倒序。
- `AccountReturnCurve.vue` sparkline 读 `getIntradaySeries`；`src/utils/intradayReturn.ts` 仅交易时段（工作日 570~900 分钟）落盘 `intraday_return_series`，每天每账户≤320点、保留5天；钩子在 `stores/holding.ts refreshEstimates()` finally。
- 量化观察=`source==='observe'` 持仓。删基金=持仓+自选一起清（`removeHolding` ↔ `fundStore.removeFund` 互调幂等）。

## QDII 重仓股
- DEV 走 `/fund-detail/{code}.html`（Vite 代理），线上走 `FundMNInverstPosition`，改规则须两边同步。韩股/台股无 `<a href>`，从 `stockcode="stock_XXXXXX"`+`title` 取，市场号取 href `0./1./116./105./106.`。
- `resolveHoldingMarket()` 无明确市场号绝不按 6 位数字猜 A 股（韩股 000660、台股 2308）。韩/台涨跌幅走 `push2.eastmoney.com/api/qt/stock/get` 单只查，KRX=`177`、TWSE=`178`，`f170`÷100；须用 `f58` 名称+`f57` 代码双重校验。持久化缓存 `topholdings_persist_v3_*`，改解析须升版。

## 节假日双表 + QDII 定投门控（2026-12-25）
- `src/utils/holiday.ts`：`Market='CN'|'US'` 贯通；内置中国表 2024–2027（`// >>> CHINA_TABLE_START`…`END`），每年 11 月后跑 `npm run update-holidays` 刷新（`--years`/`--dry-run`）。美股 `computeUSOffDays(year)` 按 NYSE 规则自动生成任意年份 10 个休市日（复活节 Meeus 算法、`lastWeekday` 防月溢出、元旦逢周六顺延到上一年 12/31），内置表仅离线兜底。`refreshHolidayTable()` 拉 timor 当年+次年（Node 脚本必须浏览器 UA），缓存 key `holiday_cn_cache_v2`/`holiday_cn_cache_update_v2`，每天最多一次；手机与电脑同份 dist、算法一致。
- `navDate.ts isWorkday(dateStr, market='CN')` 透传；`dca.ts planMarket(plan)`（isQDII→'US'）；`isScheduledDay`/`nextScheduledDate`/云 `duePlans` 均带 market；QDII 遇美股休市 `skipped(market_closed)`（DCASkippedItem.reason 三值 `no_value|insufficient_cash|market_closed`），页面 pending 与「下次执行」同步改口径。

## R移动分位策略（rStrategy.ts）
- 行情源 `qt.gtimg.cn/q=sz399006,sh000922`（脚本注入，`parts[3]` 点位、`parts[30]` 时间戳 YYYYMMDDhhmmss）；种子 `rStrategySeed.ts` 末日之后按日追加/同日替换末值，R=创业板/红利，窗口 1250 交易日。
- **缓存冻结坑（12-25 修）**：旧逻辑非交易时段 + `fetchedDay===today` 直接复用同日缓存，导致 15:00 后永远停在 14:5x 盘中快照，两端各存不同盘中时刻→分位不一致；且面板 `refreshTick` 从不传 force，↻ 无效。现缓存带 `finalClose`（非交易时段 + 行情日<今天或已过 15:05 才算定稿），仅定稿同日缓存可复用；手动刷新经 `forceRefreshTick` → `load(true)` 强制重拉。新增缓存格式字段时旧缓存因无 `finalClose` 自动失效。
- **历史 R 补尾（12-25）**：种子静态 .ts 作兜底，60s 刷新只发 1 个 `qt.gtimg.cn` 实时报价、本地重算滚动分位（~5ms），**绝不拉 5 年历史**。种子末日 < 今天时，每日一次从 `web.ifzq.gtimg.cn/appstock/app/fqkline/get?param={sym},day,,,60,qfq`（CORS `*`，`bar[2]` 是收盘）拉两指数最近 60 根日 K，补齐漏掉交易日 R 到内存 series；模块级 `tailBackfillDay` 标记当日、失败 5min 冷却重试，不写 localStorage。
- **日环比箭头（12-28）**：`computeSignal` 里 `rArr[last-1]`→`prevR`、`pctArr[last-1]`→`prevPercentile`；`qt.gtimg.cn` 的 `parts[4]` 是昨收 → `cybPrevClose`/`hlPrevClose`（缺失时由每日补尾的日 K 收盘表 `prevCloseFromMap` 兜底）。全部零额外请求。`StrategyAnalysisPanel` 对 R 值、创业板、红利、5年滚动分位统一显示 ↑红/↓绿/持平灰色 `-`（主题变量）；创业板/红利单行展示；缓存 key 现为 `r_strategy_percentile_v3`，加字段必须升版强制失效。

## 通用坑
- Home.vue 桌面 `.home-holdings-desktop` 与手机 `.home-holdings-mobile` 两套 UI，改一端绝不动另一端；勿复用 `.web-only`/`.mobile-only`。
- `npm run build` 在 arm64 常因缺 x64 rollup 失败（与代码无关）；用 `npx vue-tsc -b` 验证。
- Vue3 Boolean prop 不带 `withDefaults` 未传解析为 false；「默认 true」须 `withDefaults(...,{x:true})`。父级 scoped CSS 写子组件内部须 `:deep()`。
- Playwright mock：`**/pingzhongdata/*.js`；fundgz 回调名运行时 `fundgz_<ts>`；`**/*.js*` 匹配带 `?v=`；`page.clock.install()` 须在 `goto` 前；探针改 60000→3000，完事 grep 确认无残留。
