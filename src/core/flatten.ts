/**
 * flatten.ts —— 受误差约束的二次贝塞尔折线细分（显示坐标空间）。
 *
 * 误差口径：折线上的点到原曲线的偏差，单位为当前显示坐标像素，阈值 0.25px。
 * 二次贝塞尔到弦的偏差有解析结论：
 *   B(t) 与弦线 (1-t)P0+tP2 的差 = 2t(1-t)(C - M)，M 为弦中点，
 *   2t(1-t) 最大值 0.5（t=0.5 处取得），故最大偏差 = 0.5·|C-M|，恰在中点。
 * 实现上仍额外采样 t=0.25/0.5/0.75 三个位置（不只检查两端），
 * 中点给出二次曲线的精确最大值，其余采样用于防御性复核与统计。
 *
 * 细分在显示坐标进行，因此放大后必须以新缩放重新细分（不缓存跨字号几何）。
 */

import type { Contour, Glyph, Pt } from './geometry';
import { contourSignedArea, quadAt, splitQuad } from './geometry';
import { toScreen, type ViewTransform } from './transform';

export interface ScreenPt {
  x: number;
  y: number;
}

export interface FlatContour {
  contourId: string;
  /** 闭合折线点（不含重复的收尾点），显示坐标 */
  pts: ScreenPt[];
  /** 折线有向面积（屏幕坐标，y 向下） */
  screenArea: number;
}

export interface FlattenResult {
  contours: FlatContour[];
  /** 折线顶点总数（工作量指标） */
  vertices: number;
  /** 实际执行的细分次数 */
  subdivisions: number;
  /** 达到的最大递归深度 */
  maxDepth: number;
  /** 实测最大偏差（px） */
  maxError: number;
  /** 本次使用的公差（px） */
  tolerance: number;
  /** 是否在深度上限处仍未达标 */
  depthCapped: boolean;
}

const MAX_DEPTH = 24;

/** 点到线段的距离（显示像素） */
function pointToSegmentDistance(p: ScreenPt, a: ScreenPt, b: ScreenPt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-12) return Math.hypot(p.x - a.x, p.y - a.y);
  let u = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  u = u < 0 ? 0 : u > 1 ? 1 : u;
  const cx = a.x + u * dx;
  const cy = a.y + u * dy;
  return Math.hypot(p.x - cx, p.y - cy);
}

interface SubdivState {
  subdivisions: number;
  maxDepth: number;
  maxError: number;
  depthCapped: boolean;
}

/**
 * 递归细分一条二次段，把通过公差的折线终点追加到 out。
 * 调用前 out 已含本段起点 p0。
 */
function flattenSegment(
  p0: ScreenPt,
  c: ScreenPt,
  p2: ScreenPt,
  tolerance: number,
  depth: number,
  state: SubdivState,
  out: ScreenPt[],
): void {
  const chordMid: ScreenPt = { x: (p0.x + p2.x) / 2, y: (p0.y + p2.y) / 2 };
  // 解析精确最大偏差（t=0.5）
  const exactMax = 0.5 * Math.hypot(c.x - chordMid.x, c.y - chordMid.y);
  // 多点采样复核（不只两端）：0.25 / 0.5 / 0.75
  let sampledMax = 0;
  for (const t of [0.25, 0.5, 0.75]) {
    const q = quadAt(p0, c, p2, t);
    const d = pointToSegmentDistance(q, p0, p2);
    if (d > sampledMax) sampledMax = d;
  }
  const dev = Math.max(exactMax, sampledMax);

  if (dev <= tolerance) {
    // 仅把“被接受的叶子段”的偏差计入最大误差，细分前的大偏差不计
    if (dev > state.maxError) state.maxError = dev;
    out.push(p2);
    return;
  }
  if (depth >= MAX_DEPTH) {
    // 深度耗尽仍未达标：记录未完成，强制收尾避免无限递归
    state.depthCapped = true;
    if (dev > state.maxError) state.maxError = dev;
    out.push(p2);
    return;
  }

  state.subdivisions++;
  const { left, right } = splitQuad(p0, c, p2, 0.5);
  const next = depth + 1;
  if (next > state.maxDepth) state.maxDepth = next;
  flattenSegment(left[0], left[1], left[2], tolerance, next, state, out);
  flattenSegment(right[0], right[1], right[2], tolerance, next, state, out);
}

function polygonScreenArea(pts: ScreenPt[]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
}

/**
 * 把整个字形细分为折线（显示坐标）。
 * 轮廓身份与顺序保持不变，嵌套/重叠关系原样保留，交给非零绕数填充裁决。
 */
export function flattenGlyph(glyph: Glyph, view: ViewTransform, tolerance = 0.25): FlattenResult {
  const state: SubdivState = { subdivisions: 0, maxDepth: 0, maxError: 0, depthCapped: false };
  const contours: FlatContour[] = [];
  let vertices = 0;

  for (const contour of glyph.contours) {
    const pts: ScreenPt[] = [];
    const start = toScreen(view, glyph.points[contour.startId]!);
    pts.push(start);
    for (const seg of contour.segments) {
      const p0 = toScreen(view, glyph.points[seg.aId]!);
      const c = toScreen(view, seg.c);
      const p2 = toScreen(view, glyph.points[seg.bId]!);
      flattenSegment(p0, c, p2, tolerance, 0, state, pts);
    }
    // 末点与起点重合（闭合），去掉重复收尾点
    const last = pts[pts.length - 1]!;
    if (Math.hypot(last.x - start.x, last.y - start.y) < 1e-9) pts.pop();
    contours.push({ contourId: contour.id, pts, screenArea: polygonScreenArea(pts) });
    vertices += pts.length;
  }

  return {
    contours,
    vertices,
    subdivisions: state.subdivisions,
    maxDepth: state.maxDepth,
    maxError: state.maxError,
    tolerance,
    depthCapped: state.depthCapped,
  };
}

/** 轮廓在屏幕坐标下的参考面积（曲线设计面积 × scale²，符号因 y 翻转而取反） */
export function expectedScreenArea(glyph: Glyph, contour: Contour, view: ViewTransform): number {
  return -contourSignedArea(glyph, contour) * view.scale * view.scale;
}

/** 设计点转屏幕点的独立导出（供测试与渲染复用） */
export function designToScreen(view: ViewTransform, p: Pt): ScreenPt {
  return toScreen(view, p);
}
