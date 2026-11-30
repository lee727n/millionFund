// [WHY] 星标K线（MiniKLineChart，全景+手机共用）与 Detail（OKXChart）的买卖点/做T点 tooltip
//       原本是两套几乎一模一样的 canvas 手绘代码（构建文案→测量→画背景/边框→逐行染色），
//       各改各的必然口径漂移（这次「第三行净值改成本差」就要改两遍）。抽出来统一调用。
// [WHAT] 纯绘制工具：输入「行文案(含每行颜色) + 锚点 + 画布边界 + 样式」，输出画好的 tooltip。
//       不含任何业务字段，业务层只负责把要显示的行组装好传进来。

export interface TooltipLine {
  text: string
  /** 该行文字颜色；不传用默认白色 */
  color?: string
}

export interface TooltipStyle {
  /** 边框颜色（买卖点按涨跌/金额深浅，做T按紫） */
  borderColor: string
  /** 背景色，默认半透明黑 */
  bgColor?: string
  /** 字号 px，默认 11 */
  fontSize?: number
  /** 行高 px，默认 16 */
  lineHeight?: number
  /** 文字相对边框的左右内边距，默认 8 */
  paddingX?: number
  /** 圆角，默认 6 */
  cornerRadius?: number
}

export interface TooltipBounds {
  width: number
  height: number
  top: number
  right: number
  bottom: number
  left: number
}

/**
 * [WHAT] 在 canvas 上画一个 click/hover 提示框：测量 → 智能定位(优先右上，四边界夹紧) → 背景 → 边框 → 逐行染色。
 * [WHY] 定位用 MiniKLineChart 里更健壮的「主方向 + 四边界兜底」算法（OKXChart 原来只夹了右/上，点靠边会溢出被裁），
 *       两套图表统一用这套，任何角落点击都能完整看到。
 */
export function drawChartTooltip(
  ctx: CanvasRenderingContext2D,
  lines: TooltipLine[],
  anchor: { x: number; y: number },
  bounds: TooltipBounds,
  style: TooltipStyle
): void {
  if (!lines.length) return

  const fontSize = style.fontSize ?? 11
  const lineHeight = style.lineHeight ?? 16
  const paddingX = style.paddingX ?? 8
  const bgColor = style.bgColor ?? 'rgba(0, 0, 0, 0.85)'
  const cornerRadius = style.cornerRadius ?? 6

  ctx.font = `${fontSize}px Arial`
  const maxWidth = Math.max(...lines.map(l => ctx.measureText(l.text).width))
  const boxWidth = maxWidth + paddingX * 2
  const boxHeight = lines.length * lineHeight + (lineHeight - fontSize) + 4

  const { x, y } = anchor
  // 主方向：上方有空间放上方，否则放下方；右侧有空间放右侧，否则放左侧
  let boxY = (y > bounds.top + boxHeight + 8) ? y - boxHeight - 8 : y + 8
  let boxX = (x < bounds.width - bounds.right - boxWidth - 8) ? x + 8 : x - boxWidth - 8
  // 四边界兜底夹紧
  if (boxY < bounds.top) boxY = bounds.top
  if (boxY + boxHeight > bounds.height - bounds.bottom) boxY = bounds.height - bounds.bottom - boxHeight
  if (boxX < bounds.left) boxX = bounds.left
  if (boxX + boxWidth > bounds.width - bounds.right) boxX = bounds.width - bounds.right - boxWidth

  // 背景
  ctx.fillStyle = bgColor
  ctx.beginPath()
  ctx.roundRect(boxX, boxY, boxWidth, boxHeight, cornerRadius)
  ctx.fill()
  // 边框
  ctx.strokeStyle = style.borderColor
  ctx.lineWidth = 1
  ctx.stroke()

  // 逐行文字（颜色由业务层在构建行时就定好，绘制层不解析文案）
  ctx.textAlign = 'left'
  ctx.font = `${fontSize}px Arial`
  lines.forEach((line, i) => {
    ctx.fillStyle = line.color ?? '#ffffff'
    ctx.fillText(line.text, boxX + paddingX, boxY + fontSize + 2 + i * lineHeight)
  })
}

/**
 * [WHAT] 生成「本差」文案行：点位净值距离持仓成本线的百分比 —— 本差：+15.23%
 * [WHY] 用户要求把 tooltip 第三行的「净值」改成成本差，一眼看出该点位相对成本是赚还是亏。
 *       口径 = (点位净值 - 成本净值) / 成本净值 * 100，与累计收益 addedGain 同方向。
 * [RULE] 涨(高于成本)用红 upColor、跌(低于成本)用绿 downColor（中国习惯）。
 * [FALLBACK] 无成本净值（未出仓 / costNavValue<=0）返回 null，由调用方回退显示原「净值」行。
 */
export function buildCostDiffLine(
  pointNav: number,
  costNavValue: number | undefined | null,
  upColor: string,
  downColor: string
): TooltipLine | null {
  if (!(costNavValue && costNavValue > 0) || !(pointNav > 0)) return null
  const diff = ((pointNav - costNavValue) / costNavValue) * 100
  return {
    text: `本差：${diff >= 0 ? '+' : ''}${diff.toFixed(2)}%`,
    color: diff >= 0 ? upColor : downColor,
  }
}
