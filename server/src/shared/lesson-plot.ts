export interface LessonPlotData {
  schematic?: true;
  title: string;
  xLabel: string;
  yLabel: string;
  series: { name: string; points: [number, number][] }[];
  marks: { label: string; x: number; y: number }[];
}

function label(value: unknown): string {
  return typeof value === 'string' && value.length <= 160 && !/[\u0000-\u001f]/.test(value) ? value.trim() : '';
}

function coordinate(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e9;
}

function point(value: unknown): value is [number, number] {
  return Array.isArray(value) && value.length === 2 && value.every(coordinate);
}

// A one-dimensional schematic still uses two layout coordinates, but only
// one has a meaning to the reader. Missing labels never excuse bad data.
function axisLabel(value: unknown, schematic: boolean): string | undefined {
  if (schematic && (value === undefined || (typeof value === 'string' && value.length <= 160 && /^ *$/.test(value)))) return '';
  return label(value) || undefined;
}

export function parseLessonPlot(raw: string): LessonPlotData | null {
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  const title = label(data?.title);
  const xLabel = axisLabel(data?.xLabel, data?.schematic === true);
  const yLabel = axisLabel(data?.yLabel, data?.schematic === true);
  if (!title || xLabel === undefined || yLabel === undefined || (!xLabel && !yLabel)) return null;
  if (!Array.isArray(data.series) || data.series.length < 1 || data.series.length > 4) return null;
  const { marks = [] } = data;
  if (!Array.isArray(marks) || marks.length > 6) return null;

  if (data.schematic !== undefined && typeof data.schematic !== 'boolean') return null;
  const plot: LessonPlotData = { title, xLabel, yLabel, series: [], marks: [] };
  if (data.schematic) plot.schematic = true;
  for (const line of data.series) {
    const name = label(line?.name);
    const points = line?.points;
    if (!name || !Array.isArray(points) || points.length < 2 || points.length > 32 || !points.every(point))
      return null;
    plot.series.push({ name, points });
  }
  for (const mark of marks) {
    const text = label(mark?.label);
    if (!text || !coordinate(mark.x) || !coordinate(mark.y)) return null;
    plot.marks.push({ label: text, x: mark.x, y: mark.y });
  }
  if (plot.schematic) {
    const layout = [...plot.series.flatMap((line) => line.points), ...plot.marks.map((m) => [m.x, m.y])];
    if (layout.some((p) => p.some((n) => n < 0 || n > 100))) return null;
  }
  return plot;
}

/** Only test a claim made by the label. A point of interest need not be a crossing.
 * Work in normalized plot coordinates, allowing for rounded display values. */
export function intersectionError(plot: LessonPlotData): string | undefined {
  if (plot.series.length < 2 || !plot.xLabel || !plot.yLabel) return;
  const points = plot.series.flatMap((line) => line.points);
  function range(index: 0 | 1) {
    const values = points.map((p) => p[index]);
    return Math.max(...values) - Math.min(...values) || 1;
  }
  const width = range(0),
    height = range(1);
  for (const m of plot.marks) {
    if (!/(?:交点|均衡点|intersection|equilibrium)/i.test(m.label) || /轴|截距|axis|intercept/i.test(m.label))
      continue;
    const hits = plot.series.filter((line) =>
      line.points.some(([x, y], i) => {
        const end = line.points[i + 1];
        if (!end) return false;
        const dx = (end[0] - x) / width,
          dy = (end[1] - y) / height;
        const px = (m.x - x) / width,
          py = (m.y - y) / height;
        const t = Math.min(1, Math.max(0, (px * dx + py * dy) / (dx * dx + dy * dy || 1)));
        return Math.hypot(px - t * dx, py - t * dy) < 0.0015;
      }),
    );
    if (hits.length < 2) return '图中标注的交点没有同时落在两条线上，请复算坐标并检查横纵轴。';
  }
}
