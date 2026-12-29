import { t, useLanguage } from '../lib/language';
import { useLayoutEffect, useRef, useState } from 'react';
import { intersectionError, parseLessonPlot, type LessonPlotData } from '../../../server/src/shared/lesson-plot';
import '../styles/lesson-plot.css';

function axis(values: number[], schematic = false) {
  if (schematic) {
    const bound = Math.max(...values) || 1;
    return { ticks: [], baseline: 0, labelWidth: 0, fraction: (v: number) => (v / bound) * 0.97 };
  }
  let low = Math.min(...values);
  let high = Math.max(...values);
  const range = high - low;
  // 通常保留零点。年份等远离零点的数据按自身范围展开，避免整条线挤成一点。
  if (!range || low <= 2 * range) low = Math.min(0, low);
  if (!range || high >= -2 * range) high = Math.max(0, high);
  if (low === high) {
    low = -1;
    high = 1;
  }

  const target = Math.max(Number.MIN_VALUE, (high - low) / 4);
  const unit = 10 ** Math.floor(Math.log10(target)) || Number.MIN_VALUE;
  const step = [1, 2, 2.5, 5, 10].map((n) => n * unit).find((n) => n >= target) ?? target;
  const first = Math.floor(low / step);
  const last = Math.ceil(high / step);
  const scientific = step < 0.0001 || step >= 100000;
  let valuesAtTicks = Array.from({ length: last - first + 1 }, (_, i) =>
    Number(((first + i) * step).toPrecision(14)),
  );
  // 若消除浮点尾数后刻度重合或不再包含全部数据，直接用原始边界。
  if (
    valuesAtTicks[0]! > low ||
    valuesAtTicks.at(-1)! < high ||
    valuesAtTicks.some((n, i) => i > 0 && n <= valuesAtTicks[i - 1]!)
  ) {
    valuesAtTicks = [low, high];
  }
  const start = valuesAtTicks[0]!,
    end = valuesAtTicks.at(-1)!;
  const ticks = valuesAtTicks.map((value) => {
    const text = value && scientific ? value.toExponential().replace('e+', 'e') : String(value);
    return { value, text };
  });
  return {
    ticks,
    baseline: Math.min(end, Math.max(start, 0)),
    labelWidth: Math.max(...ticks.map((t) => t.text.length)) * 7.5,
    fraction: (value: number) => (value - start) / (end - start),
  };
}

type Position = { x: number; y: number };

function coversLine(p: Position, line: Position[]) {
  return line.some((b, i) => {
    if (!i) return false;
    const a = line[i - 1]!;
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const projection = ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1);
    const t = Math.max(0, Math.min(1, projection));
    return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy) < 11;
  });
}

// 只移动编号，不挪动真实数据点。附近没有完全空白的位置时，优先保证编号和标记不重叠。
function placeBadges(
  marks: Position[],
  lines: Position[][],
  left: number,
  top: number,
  right: number,
  bottom: number,
) {
  if (marks.length < 2) return [];
  const slots: Position[] = [];
  for (let y = top + 11; y <= bottom - 11; y += 22) {
    for (let x = left + 11; x <= right - 11; x += 22) {
      if (marks.every((m) => Math.hypot(m.x - x, m.y - y) > 17)) slots.push({ x, y });
    }
  }
  return marks.map((mark) => {
    const distance = (p: Position) => Math.hypot(mark.x - p.x, mark.y - p.y);
    slots.sort((a, b) => distance(a) - distance(b));
    const clear = slots.findIndex((p) => distance(p) <= 55 && !lines.some((line) => coversLine(p, line)));
    return slots.splice(Math.max(clear, 0), 1)[0]!;
  });
}

function markCaption({ label, x, y }: LessonPlotData['marks'][number]) {
  // Models often put an exact fraction in the label as well as its decimal in the data.
  const pair = /\s*[(（]\s*([+-]?[\d.]+(?:\/\d+)?)\s*[,，]\s*([+-]?[\d.]+(?:\/\d+)?)\s*[)）]$/.exec(label);
  const value = (s: string) => {
    const [a, b = '1'] = s.split('/');
    return Number(a) / Number(b);
  };
  const name = pair ? label.slice(0, pair.index) : label;
  if (pair && value(pair[1]!) === x && value(pair[2]!) === y) {
    return (
      <>
        <b>{name}</b> ({pair[1]}, {pair[2]})
      </>
    );
  }
  const shown = [x, y].map((v) => (String(v).length <= 10 ? v : Number(v.toPrecision(6))));
  const approx = shown[0] !== x || shown[1] !== y;
  return (
    <>
      <b>{name}</b> {approx ? '≈ ' : ''}({shown.join(', ')})
    </>
  );
}

// Center the unlabeled direction. Preserve arrowheads on narrow figures
// without stretching a small decorative offset into a full-height curve.
function layoutOffset(values: number[], pixels: number, scale: number) {
  const min = Math.min(...values), max = Math.max(...values);
  const middle = (min + max) / 2;
  const unit = Math.min(scale, pixels / Math.max(1, max - min));
  return (v: number) => pixels / 2 + (v - middle) * unit;
}

function PlotFigure({ plot }: { plot: LessonPlotData }) {
  const [active, setActive] = useState<number | null>(null);
  const toggle = (i: number) => setActive(active === i ? null : i);
  const svg = useRef<SVGSVGElement>(null);
  const [available, setAvailable] = useState(480);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0) setAvailable(Math.round(entry.contentRect.width));
    });
    observer.observe(svg.current!);
    return () => observer.disconnect();
  }, []);

  const { series, marks } = plot;
  const points = series.flatMap((line) => line.points);
  const xValues = [...points.map(p => p[0]), ...marks.map(m => m.x)];
  const yValues = [...points.map(p => p[1]), ...marks.map(m => m.y)];
  const xAxis = axis(xValues, plot.schematic);
  const yAxis = axis(yValues, plot.schematic);
  const left = Math.max(yAxis.labelWidth + 10, xAxis.labelWidth / 2 + 2);
  const paddingRight = Math.max(14, xAxis.labelWidth / 2 + 2);
  const width = Math.max(available, left + Math.max(110, xAxis.labelWidth + 8) + paddingRight);
  const singleAxis = !plot.xLabel || !plot.yLabel;
  // A compact diagram needs at least eight badge columns to leave space
  // for all six marks. In a narrower panel use the full-height grid.
  const height = !plot.yLabel && width >= 200 ? 132 : Math.max(208, Math.min(318, Math.round(width * 0.62)));
  const right = width - paddingRight;
  const top = 14;
  const bottom = height - 28;
  const offsetX = plot.xLabel ? (v: number) => xAxis.fraction(v) * (right - left)
    : layoutOffset(xValues, right - left, (bottom - top) / 100);
  const offsetY = plot.yLabel ? (v: number) => yAxis.fraction(v) * (bottom - top)
    : layoutOffset(yValues, bottom - top, Math.min(3, (right - left) / 100));
  const x = (n: number) => left + offsetX(n);
  const y = (n: number) => bottom - offsetY(n);
  const axisX = x(xAxis.baseline),
    axisY = y(yAxis.baseline);
  const intervals = xAxis.ticks.length - 1;
  const stride = Math.ceil(((xAxis.labelWidth + 4) * intervals) / (right - left));
  const lines = series.map((line) => line.points.map(([a, b]) => ({ x: x(a), y: y(b) })));
  const dots = marks.map((m) => ({ x: x(m.x), y: y(m.y) }));
  const badges = placeBadges(dots, lines, left, top, right, bottom);

  return (
    <figure className="study-card lesson-plot">
      <figcaption>
        <strong>{plot.title}</strong>
        <div className="lesson-plot__legend" role="group" aria-label={t('选择要突出的折线', 'Choose a line to highlight')}>
          {series.map((line, i) => (
            <button key={i} type="button" data-series={i} aria-pressed={active === i} onClick={() => toggle(i)}>
              <span aria-hidden="true" />
              {line.name}
            </button>
          ))}
        </div>
      </figcaption>
      {plot.schematic && <div className="lesson-plot__note">{t('示意图 · 只看相对位置和变化方向', 'Schematic · Shows relative positions and trends only')}</div>}
      {plot.yLabel && <div className="lesson-plot__y">↑ {plot.yLabel}</div>}
      <svg
        ref={svg}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={singleAxis ? [plot.title, plot.xLabel || plot.yLabel].join(' · ') : t(`${plot.title}，横轴为${plot.xLabel}，纵轴为${plot.yLabel}`, `${plot.title}, horizontal axis ${plot.xLabel}, vertical axis ${plot.yLabel}`)}
      >
        <g className="lesson-plot__grid">
          {xAxis.ticks.map((t, i) => (
            <g key={t.value}>
              <line x1={x(t.value)} x2={x(t.value)} y1={top} y2={bottom} />
              {(i === intervals || (i % stride === 0 && i <= intervals - stride)) && (
                <text x={x(t.value)} y={bottom + 21} textAnchor="middle">
                  {t.text}
                </text>
              )}
            </g>
          ))}
          {yAxis.ticks.map((t) => (
            <g key={t.value}>
              <line x1={left} x2={right} y1={y(t.value)} y2={y(t.value)} />
              <text x={left - 8} y={y(t.value) + 4} textAnchor="end">
                {t.text}
              </text>
            </g>
          ))}
        </g>
        {!singleAxis && <g className="lesson-plot__axes">
          <path d={`M${left} ${axisY} H${right + 10} m-5 -3 l5 3 -5 3`} />
          <path d={`M${axisX} ${bottom} V${top - 10} m-3 5 l3 -5 3 5`} />
        </g>}
        {!singleAxis && dots.map((dot, i) => (
          <path
            key={i}
            className="lesson-plot__projection"
            strokeDasharray="4 4"
            d={`M${axisX} ${dot.y} H${dot.x} V${axisY}`}
          />
        ))}
        {lines.map((coords, i) => {
          const vertices = coords.map((p) => `${p.x},${p.y}`).join(' ');
          return (
            <g
              key={i}
              className="lesson-plot__line"
              data-series={i}
              onClick={() => toggle(i)}
              opacity={active === null || active === i ? 1 : 0.22}
            >
              <path d={'M' + vertices} stroke="transparent" strokeWidth={18} fill="none" />
              <polyline points={vertices} fill="none" strokeWidth={active === i ? 3.5 : 2.5} />
              {!singleAxis && coords.map((p, j) => (
                <circle key={j} cx={p.x} cy={p.y} r={active === i ? 3 : 2.3} />
              ))}
            </g>
          );
        })}
        <g pointerEvents="none">
          {badges.map((badge, i) => (
            <line key={i} className="lesson-plot__leader" x1={dots[i]!.x} y1={dots[i]!.y} x2={badge.x} y2={badge.y} />
          ))}
          {dots.map((dot, i) => (
            <circle className="lesson-plot__mark" key={i} cx={dot.x} cy={dot.y} r={5} />
          ))}
          {badges.map((badge, i) => (
            <g key={i} className="lesson-plot__badge" transform={`translate(${badge.x} ${badge.y})`}>
              <circle r={9} />
              <text textAnchor="middle" y={4}>
                {i + 1}
              </text>
            </g>
          ))}
        </g>
      </svg>
      {plot.xLabel && <div className="lesson-plot__x">{plot.xLabel} →</div>}
      {marks.length > 0 && (
        <div className="lesson-plot__marks">
          {marks.map((m, i) => (
            <span key={i}>
              {badges.length > 0 && <span className="lesson-plot__number">{i + 1}</span>}
              {plot.schematic ? <b>{m.label}</b> : markCaption(m)}
            </span>
          ))}
        </div>
      )}
      {!plot.schematic && (
        <details>
          <summary>{t('查看原始数据', 'View data')}</summary>
          {marks.length > 0 && (
            <ul>
              {marks.map((mark, i) => (
                <li key={i}>
                  {t(`点 ${i + 1} · ${plot.xLabel} = ${mark.x}，${plot.yLabel} = ${mark.y}`, `Point ${i + 1} · ${plot.xLabel} = ${mark.x}, ${plot.yLabel} = ${mark.y}`)}
                </li>
              ))}
            </ul>
          )}
          {series.map((line, i) => (
            <table key={i}>
              <caption>{line.name}</caption>
              <thead>
                <tr>
                  <th scope="col">{plot.xLabel}</th>
                  <th scope="col">{plot.yLabel}</th>
                </tr>
              </thead>
              <tbody>
                {line.points.map(([a, b], j) => (
                  <tr key={j}>
                    <td>{a}</td>
                    <td>{b}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ))}
        </details>
      )}
    </figure>
  );
}

export function LessonPlot({ raw, deferRender }: { raw: string; deferRender?: boolean }) {
  useLanguage();
  if (deferRender)
    return (
      <div role="status" className="study-card study-card--skeleton lesson-plot">
        <span className="study-card__label">{t('正在绘制图解…', 'Drawing chart…')}</span>
      </div>
    );
  const plot = parseLessonPlot(raw);
  const issue = plot && intersectionError(plot);
  if (!plot || issue)
    return (
      <div className="study-card lesson-plot">
        <div className="study-diagram__fallback-note">{issue
          ? t(issue, 'The marked intersection is not on both lines. Check the coordinates and axes.')
          : t('图解数据格式有误，暂时无法绘图。', 'Can’t draw the chart because the data format is invalid.')}</div>
        <details>
          <summary>{t('查看原始内容', 'View original content')}</summary>
          <pre className="study-diagram__source">{raw}</pre>
        </details>
      </div>
    );
  return <PlotFigure key={raw} plot={plot} />;
}
