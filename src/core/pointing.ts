// Pointing: what the person points at while they speak.
//
// The canvas tab reports the pointer in scene coordinates. A spoken request
// covers a time window. Three gestures can name the target in that window:
// a circle (a pencil stroke or a mouse loop around a shape), the selection,
// and the shape under the pointer. A circle wins over the selection, and the
// selection wins over hover, because hover is the least deliberate.

export interface PointerSample {
  x: number;
  y: number;
  at: number; // epoch ms, the browser clock
  button: 'up' | 'down';
}

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export type PointingVia = 'circle' | 'selection' | 'hover' | 'none';

export interface PointedElement {
  id: string;
  type: string;
  label: string;
}

export interface Pointing {
  via: PointingVia;
  target: PointedElement[];
  circled: PointedElement[];
  selected: PointedElement[];
  hovered: PointedElement[];
  trail: PointerSample[];
}

type SceneElement = Record<string, any>;

const TRAIL_RETENTION_MS = 120_000;
const FULL_TURN = 2 * Math.PI;
const CIRCLE_SWEEP = (300 / 360) * FULL_TURN;
const SHAPE_TYPES = new Set(['rectangle', 'ellipse', 'diamond', 'text', 'image', 'frame', 'embeddable']);

export class PointerTrail {
  private samples: PointerSample[] = [];

  add(sample: PointerSample): void {
    this.samples.push(sample);
    const horizon = sample.at - TRAIL_RETENTION_MS;
    const firstKept = this.samples.findIndex((s) => s.at >= horizon);
    if (firstKept > 0) this.samples.splice(0, firstKept);
  }

  // The samples in the window. The pointer reports only when it moves, so the
  // last sample before the window gives where it rested when the window began.
  between(since: number, until: number): PointerSample[] {
    const inside = this.samples.filter((s) => s.at >= since && s.at <= until);
    const before = this.samples.filter((s) => s.at < since).pop();
    return before ? [{ ...before, at: since }, ...inside] : inside;
  }

  latest(): PointerSample | undefined {
    return this.samples[this.samples.length - 1];
  }
}

export function boxOf(el: SceneElement): Box {
  if (Array.isArray(el.points) && el.points.length > 0) {
    const xs = el.points.map((p: number[]) => el.x + (p[0] ?? 0));
    const ys = el.points.map((p: number[]) => el.y + (p[1] ?? 0));
    return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
  }
  return { x0: el.x, y0: el.y, x1: el.x + (el.width ?? 0), y1: el.y + (el.height ?? 0) };
}

function contains(box: Box, x: number, y: number): boolean {
  return x >= box.x0 && x <= box.x1 && y >= box.y0 && y <= box.y1;
}

function center(box: Box): [number, number] {
  return [(box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2];
}

// The largest angle any part of the path turns around a point. A loop around
// the point turns a full circle; a pass beside it turns less than half a
// circle. Taking the range of the running angle, and not the total, keeps a
// loop when the path first jumps across the point to reach it.
export function sweepAround(path: ReadonlyArray<readonly [number, number]>, cx: number, cy: number): number {
  let running = 0;
  let low = 0;
  let high = 0;
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = path[i - 1]!;
    const [bx, by] = path[i]!;
    let delta = Math.atan2(by - cy, bx - cx) - Math.atan2(ay - cy, ax - cx);
    if (delta > Math.PI) delta -= FULL_TURN;
    if (delta < -Math.PI) delta += FULL_TURN;
    running += delta;
    low = Math.min(low, running);
    high = Math.max(high, running);
  }
  return high - low;
}

function freedrawPath(el: SceneElement): Array<[number, number]> {
  return (el.points ?? []).map((p: number[]) => [el.x + (p[0] ?? 0), el.y + (p[1] ?? 0)] as [number, number]);
}

function changedAt(el: SceneElement): number {
  if (typeof el.updated === 'number') return el.updated;
  const parsed = Date.parse(el.updatedAt ?? '');
  return Number.isNaN(parsed) ? 0 : parsed;
}

function live(elements: SceneElement[]): SceneElement[] {
  return elements.filter((e) => !e.isDeleted);
}

function shapes(elements: SceneElement[]): SceneElement[] {
  return elements.filter((e) => SHAPE_TYPES.has(e.type) && !(e.type === 'text' && e.containerId));
}

function labelOf(el: SceneElement, elements: SceneElement[]): string {
  if (el.type === 'text') return el.text ?? '';
  const bound = elements.find((e) => e.type === 'text' && e.containerId === el.id);
  return bound?.text ?? el.label?.text ?? el.text ?? '';
}

function describe(el: SceneElement, elements: SceneElement[]): PointedElement {
  return { id: el.id, type: el.type, label: labelOf(el, elements) };
}

// Shapes that a pencil stroke or a mouse loop goes around, best first. A
// stroke is more deliberate than a mouse loop, and the window can catch part
// of a loop from just before the dictation, so strokes come first, then the
// larger turn. Then smaller shapes come first, so a loop inside a frame
// names the shape and not the frame.
function circledShapes(
  strokes: Array<Array<[number, number]>>,
  mouseLoop: Array<[number, number]>,
  candidates: SceneElement[],
): SceneElement[] {
  const turn = (paths: Array<Array<[number, number]>>, shape: SceneElement) => {
    const [cx, cy] = center(boxOf(shape));
    return Math.max(0, ...paths.filter((p) => p.length > 2).map((p) => sweepAround(p, cx, cy)));
  };
  const area = (e: SceneElement) => (e.width ?? 0) * (e.height ?? 0);
  return candidates
    .map((el) => ({ el, stroke: turn(strokes, el), mouse: turn([mouseLoop], el) }))
    .filter((c) => c.stroke >= CIRCLE_SWEEP || c.mouse >= CIRCLE_SWEEP)
    .map((c) => ({ ...c, byStroke: c.stroke >= CIRCLE_SWEEP, sweep: Math.max(c.stroke, c.mouse) }))
    .sort((a, b) => Number(b.byStroke) - Number(a.byStroke)
      || Math.round((b.sweep - a.sweep) / (Math.PI / 4))
      || area(a.el) - area(b.el))
    .map((c) => c.el);
}

// The shape under the pointer for the most samples; the latest wins a tie.
// Later elements draw on top, so the topmost shape under a point wins.
function hoveredShape(trail: PointerSample[], candidates: SceneElement[]): SceneElement | undefined {
  const counts = new Map<string, { el: SceneElement; n: number; last: number }>();
  for (const s of trail) {
    const top = [...candidates].reverse().find((e) => contains(boxOf(e), s.x, s.y));
    if (!top) continue;
    const entry = counts.get(top.id) ?? { el: top, n: 0, last: 0 };
    entry.n += 1;
    entry.last = s.at;
    counts.set(top.id, entry);
  }
  return [...counts.values()].sort((a, b) => b.n - a.n || b.last - a.last)[0]?.el;
}

export function resolvePointing(
  allElements: SceneElement[],
  trail: PointerSample[],
  selectedIds: string[],
  since: number,
  until: number,
): Pointing {
  const elements = live(allElements);
  const candidates = shapes(elements);
  const strokes = elements
    .filter((e) => e.type === 'freedraw' && changedAt(e) >= since && changedAt(e) <= until)
    .map(freedrawPath);
  const mouseLoop = trail.map((s) => [s.x, s.y] as [number, number]);
  const circled = circledShapes(strokes, mouseLoop, candidates).map((e) => describe(e, elements));
  const byId = new Map(elements.map((e) => [e.id, e]));
  const selected = selectedIds
    .map((id) => byId.get(id))
    .filter((e): e is SceneElement => !!e && !(e.type === 'text' && e.containerId))
    .map((e) => describe(e, elements));
  const hover = hoveredShape(trail, candidates);
  const hovered = hover ? [describe(hover, elements)] : [];
  const [via, target]: [PointingVia, PointedElement[]] =
    circled.length > 0 ? ['circle', circled.slice(0, 1)]
      : selected.length > 0 ? ['selection', selected]
        : hovered.length > 0 ? ['hover', hovered]
          : ['none', []];
  return { via, target, circled, selected, hovered, trail };
}

// The area to show the agent: the target and the trail, with a margin.
export function focusBox(elements: SceneElement[], pointing: Pointing, margin = 120): Box | null {
  const byId = new Map(live(elements).map((e) => [e.id, e]));
  const boxes = pointing.target.map((t) => byId.get(t.id)).filter(Boolean).map((e) => boxOf(e!));
  for (const s of pointing.trail) boxes.push({ x0: s.x, y0: s.y, x1: s.x, y1: s.y });
  if (boxes.length === 0) return null;
  return {
    x0: Math.min(...boxes.map((b) => b.x0)) - margin,
    y0: Math.min(...boxes.map((b) => b.y0)) - margin,
    x1: Math.max(...boxes.map((b) => b.x1)) + margin,
    y1: Math.max(...boxes.map((b) => b.y1)) + margin,
  };
}

function overlaps(a: Box, b: Box): boolean {
  return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
}

// The scene the agent sees for a request: the elements in the focus box,
// the target outlined, and the pointer trail drawn as a dashed stroke.
// None of the added elements go into the canvas.
export function focusScene(elements: SceneElement[], pointing: Pointing): SceneElement[] {
  const visible = live(elements);
  const area = focusBox(visible, pointing);
  if (!area) return visible;
  const inArea = visible.filter((e) => overlaps(boxOf(e), area));
  const ids = new Set(inArea.map((e) => e.id));
  const boundText = visible.filter((e) => e.type === 'text' && e.containerId && ids.has(e.containerId) && !ids.has(e.id));
  const byId = new Map(visible.map((e) => [e.id, e]));
  const outlines = pointing.target.map((t, i) => {
    const b = boxOf(byId.get(t.id)!);
    return {
      id: `__pointing_target_${i}`, type: 'rectangle', x: b.x0 - 8, y: b.y0 - 8,
      width: b.x1 - b.x0 + 16, height: b.y1 - b.y0 + 16, strokeColor: '#f08c00',
      backgroundColor: 'transparent', strokeWidth: 3, strokeStyle: 'dashed', roundness: null,
    };
  });
  const trail = pointing.trail;
  const path = trail.length > 1 ? [{
    id: '__pointing_trail', type: 'line', x: trail[0]!.x, y: trail[0]!.y,
    points: trail.map((s) => [s.x - trail[0]!.x, s.y - trail[0]!.y]),
    width: 0, height: 0, strokeColor: '#e03131', strokeWidth: 2, strokeStyle: 'dotted', roundness: null,
  }] : [];
  return [...inArea, ...boundText, ...outlines, ...path];
}
