/**
 * rasterize.ts —— 非零绕数扫描线填充，两种策略共用同一填充规则。
 *
 * 共同规则：
 *  - 像素中心采样（row+0.5, col+0.5）；
 *  - 半开区间：有向边 (A→B) 仅在 min(yA,yB) <= y < max(yA,yB) 时命中扫描线，
 *    扫描线恰好经过端点/极值时不会被重复计数；
 *  - 切触（极值点）被切成两个 y 单调片，两片在极值 y 上的贡献一正一负，
 *    互相抵消，绕数不额外改变；
 *  - 绕数非零即填充；嵌套反向内轮廓在孔内把绕数抵消为 0。
 *
 * 两种策略只在“交点怎么求”上不同：
 *  direct —— 每个采样行直接对二次曲线求根（重复求根，无缓存几何）；
 *  flat   —— 对误差约束下的折线求交（复用同一字号几何，放大须重新细分）。
 */

import type { Glyph } from './geometry';
import { contourSignedArea, quadAt, quadRoots, solveY, yExtremaT } from './geometry';
import { toScreen, type ViewTransform } from './transform';
import type { FlattenResult } from './flatten';

export type RasterStrategy = 'direct' | 'flat';

export interface RasterStats {
  strategy: RasterStrategy;
  /** 命中的交点总数 */
  crossings: number;
  /** 扫描线行数 */
  rows: number;
  /** 直接法：曲线求根调用次数；折线法：边区间判定次数 */
  evaluations: number;
  /** 直接法：y 单调片数量（切触拆分后的片数） */
  monotonePieces?: number;
  /** 折线法：参与判定的边数 */
  edges?: number;
  /** 填充像素数 */
  filledPixels: number;
}

export interface RasterResult {
  width: number;
  height: number;
  /** 长度 width*height 的覆盖掩码（0/1），行优先 */
  mask: Uint8Array;
  stats: RasterStats;
}

interface Crossing {
  x: number;
  /** 该有向交点对绕数的贡献 ±1 */
  delta: number;
}

interface ScreenPt {
  x: number;
  y: number;
}

interface MonotonePiece {
  p0: ScreenPt;
  c: ScreenPt;
  p2: ScreenPt;
}

/**
 * 半开区间判定 + 绕数符号。
 * 屏幕坐标 y 向下：有向边朝屏幕上方（y 减小）行进记 +1，朝下记 -1。
 */
function halfOpenHit(yA: number, yB: number, y: number): number {
  const lo = Math.min(yA, yB);
  const hi = Math.max(yA, yB);
  if (y < lo || y >= hi) return 0;
  return yA > yB ? 1 : -1;
}

/** 由排序后的交点区间生成覆盖掩码（像素中心落入绕数非零区间即填充） */
function paintCrossings(crossings: Crossing[], width: number, row: number, mask: Uint8Array): number {
  if (crossings.length === 0) return 0;
  crossings.sort((a, b) => a.x - b.x);
  let winding = 0;
  let filled = 0;
  for (let i = 0; i < crossings.length; i++) {
    const cur = crossings[i]!;
    const next = crossings[i + 1];
    winding += cur.delta;
    if (!next) break;
    if (winding !== 0) {
      // 像素中心 col+0.5 落在 [cur.x, next.x) 的列范围
      const c0 = Math.ceil(cur.x - 0.5);
      const c1 = Math.floor(next.x - 0.5 - 1e-12);
      for (let col = Math.max(0, c0); col <= Math.min(width - 1, c1); col++) {
        mask[row * width + col] = 1;
        filled++;
      }
    }
  }
  return filled;
}

/** 把一条二次段在 y 极值处拆成 y 单调片（屏幕坐标；切触一分为二） */
function splitAtYExtrema(p0: ScreenPt, c: ScreenPt, p2: ScreenPt, extrema: number[]): MonotonePiece[] {
  if (extrema.length === 0) return [{ p0, c, p2 }];
  const t = extrema[0]!;
  const lerp = (a: ScreenPt, b: ScreenPt) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  const p01 = lerp(p0, c);
  const p12 = lerp(c, p2);
  const m = lerp(p01, p12);
  return [
    { p0, c: p01, p2: m },
    { p0: m, c: p12, p2 },
  ];
}

/**
 * 直接法：每行对每个 y 单调片做二次求根。
 * 单调片在帧首预计算（含切触拆分），求根每行重复进行，不缓存跨帧几何。
 */
export function rasterizeDirect(glyph: Glyph, view: ViewTransform, width: number, height: number): RasterResult {
  const mask = new Uint8Array(width * height);
  const pieces: MonotonePiece[] = [];

  for (const contour of glyph.contours) {
    for (const seg of contour.segments) {
      const p0 = toScreen(view, glyph.points[seg.aId]!);
      const c = toScreen(view, seg.c);
      const p2 = toScreen(view, glyph.points[seg.bId]!);
      // 极值参数在设计空间求解（仿射变换不改变参数 t）
      const extrema = yExtremaT(glyph.points[seg.aId]!, seg.c, glyph.points[seg.bId]!);
      pieces.push(...splitAtYExtrema(p0, c, p2, extrema));
    }
  }

  let rootCalls = 0;
  let crossingsTotal = 0;
  let filledPixels = 0;

  for (let row = 0; row < height; row++) {
    const y = row + 0.5;
    const crossings: Crossing[] = [];
    for (const piece of pieces) {
      const delta = halfOpenHit(piece.p0.y, piece.p2.y, y);
      if (delta === 0) continue;
      rootCalls++;
      // B(t).y = y 的求根；y 单调片至多一个内部根
      const roots = quadRoots(
        piece.p0.y - 2 * piece.c.y + piece.p2.y,
        2 * (piece.c.y - piece.p0.y),
        piece.p0.y - y,
      );
      for (const t of roots) {
        if (t <= 1e-9 || t >= 1 - 1e-9) continue;
        const x = quadAt(piece.p0, piece.c, piece.p2, t).x;
        crossings.push({ x, delta });
        crossingsTotal++;
      }
    }
    filledPixels += paintCrossings(crossings, width, row, mask);
  }

  return {
    width,
    height,
    mask,
    stats: {
      strategy: 'direct',
      crossings: crossingsTotal,
      rows: height,
      evaluations: rootCalls,
      monotonePieces: pieces.length,
      filledPixels,
    },
  };
}

/** 折线法：对细分后的多边形边做线性扫描线，规则与直接法完全一致 */
export function rasterizeFlat(flat: FlattenResult, width: number, height: number): RasterResult {
  const mask = new Uint8Array(width * height);
  const rows: Crossing[][] = Array.from({ length: height }, () => []);
  let edgeTests = 0;
  let crossingsTotal = 0;
  let edgeCount = 0;

  for (const fc of flat.contours) {
    const n = fc.pts.length;
    edgeCount += n;
    for (let i = 0; i < n; i++) {
      const a = fc.pts[i]!;
      const b = fc.pts[(i + 1) % n]!;
      // 只遍历该边 y 范围覆盖的行
      const rowLo = Math.max(0, Math.ceil(Math.min(a.y, b.y) - 0.5));
      const rowHi = Math.min(height - 1, Math.ceil(Math.max(a.y, b.y) - 0.5 - 1e-12));
      for (let row = rowLo; row <= rowHi; row++) {
        const y = row + 0.5;
        const delta = halfOpenHit(a.y, b.y, y);
        if (delta === 0) continue;
        edgeTests++;
        const t = (y - a.y) / (b.y - a.y);
        const x = a.x + t * (b.x - a.x);
        rows[row]!.push({ x, delta });
        crossingsTotal++;
      }
    }
  }

  let filledPixels = 0;
  for (let row = 0; row < height; row++) {
    filledPixels += paintCrossings(rows[row]!, width, row, mask);
  }

  return {
    width,
    height,
    mask,
    stats: {
      strategy: 'flat',
      crossings: crossingsTotal,
      rows: height,
      evaluations: edgeTests,
      edges: edgeCount,
      filledPixels,
    },
  };
}

/** 点是否在折线多边形内（射线法，同样的半开约定） */
export function pointInFlatPolygon(p: ScreenPt, poly: ScreenPt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (halfOpenHit(a.y, b.y, p.y) === 0) continue;
    const t = (p.y - a.y) / (b.y - a.y);
    const x = a.x + t * (b.x - a.x);
    if (x < p.x) inside = !inside;
  }
  return inside;
}

/** 在参数区间 [t0,t1] 上取二次段的子段（屏幕坐标） */
function subQuadScreen(p0: ScreenPt, c: ScreenPt, p2: ScreenPt, t0: number, t1: number): MonotonePiece {
  const q0 = quadAt(p0, c, p2, t0);
  const q1 = quadAt(p0, c, p2, t1);
  // 子段控制点 = q0 + B'(t0)·(t1-t0)/2
  const dx = 2 * ((1 - t0) * (c.x - p0.x) + t0 * (p2.x - c.x));
  const dy = 2 * ((1 - t0) * (c.y - p0.y) + t0 * (p2.y - c.y));
  const dt = t1 - t0;
  return {
    p0: q0,
    c: { x: q0.x + (dx * dt) / 2, y: q0.y + (dy * dt) / 2 },
    p2: q1,
  };
}

/** 点是否在原始曲线轮廓内（直接求根射线法，拓扑校验的“真值”来源） */
export function pointInCurveContour(
  glyph: Glyph,
  view: ViewTransform,
  contourId: string,
  pScreen: ScreenPt,
): boolean {
  const contour = glyph.contours.find((c) => c.id === contourId);
  if (!contour) return false;
  let winding = 0;
  for (const seg of contour.segments) {
    const p0 = toScreen(view, glyph.points[seg.aId]!);
    const c = toScreen(view, seg.c);
    const p2 = toScreen(view, glyph.points[seg.bId]!);
    const extrema = yExtremaT(glyph.points[seg.aId]!, seg.c, glyph.points[seg.bId]!);
    const cuts = [0, ...extrema, 1];
    for (let k = 0; k < cuts.length - 1; k++) {
      const sub = subQuadScreen(p0, c, p2, cuts[k]!, cuts[k + 1]!);
      const delta = halfOpenHit(sub.p0.y, sub.p2.y, pScreen.y);
      if (delta === 0) continue;
      const roots = solveY(sub.p0, sub.c, sub.p2, pScreen.y);
      for (const t of roots) {
        if (t <= 1e-9 || t >= 1 - 1e-9) continue;
        const x = quadAt(sub.p0, sub.c, sub.p2, t).x;
        if (x < pScreen.x) winding += delta;
      }
    }
  }
  return winding !== 0;
}

export interface TopologyReport {
  ok: boolean;
  /** 每个轮廓的面积保持比例（折线面积/解析面积，屏幕坐标同号相比） */
  areaRatios: { contourId: string; ratio: number; signMatch: boolean }[];
  /** 嵌套关系是否与原始曲线一致 */
  nestingMatch: boolean;
  /** 不达标原因（未完成标记） */
  reasons: string[];
}

/**
 * 拓扑保持校验：
 * 1) 每个轮廓折线面积符号与解析面积一致，且面积比不低于 0.8（窄孔塌缩会被抓住）；
 * 2) 轮廓间嵌套关系与对原始曲线直接求根的结论一致。
 * 任一项不满足即未保持——调用方应继续细分；仍失败则标记未完成。
 */
export function checkTopology(glyph: Glyph, view: ViewTransform, flat: FlattenResult): TopologyReport {
  const reasons: string[] = [];
  const areaRatios: TopologyReport['areaRatios'] = [];

  for (const fc of flat.contours) {
    const contour = glyph.contours.find((c) => c.id === fc.contourId)!;
    const analytic = -contourSignedArea(glyph, contour) * view.scale * view.scale;
    const ratio = Math.abs(analytic) < 1e-12 ? 1 : fc.screenArea / analytic;
    const signMatch = Math.abs(analytic) < 1e-12 || Math.sign(analytic) === Math.sign(fc.screenArea);
    areaRatios.push({ contourId: fc.contourId, ratio: Math.abs(ratio), signMatch });
    if (!signMatch) reasons.push(`轮廓 ${fc.contourId} 折线绕向反转`);
    // 屏幕面积 >= 1px² 的轮廓才做比例门槛，避免对亚像素轮廓误报
    if (Math.abs(analytic) >= 1 && Math.abs(ratio) < 0.8) {
      reasons.push(`轮廓 ${fc.contourId} 面积收缩至 ${(Math.abs(ratio) * 100).toFixed(1)}%（窄孔/细笔可能消失）`);
    }
  }

  // 嵌套关系：每个轮廓取首段中点作为代表点，比对“曲线真值”与“折线结论”
  let nestingMatch = true;
  for (const fc of flat.contours) {
    const contour = glyph.contours.find((c) => c.id === fc.contourId)!;
    const seg0 = contour.segments[0]!;
    const repDesign = quadAt(glyph.points[seg0.aId]!, seg0.c, glyph.points[seg0.bId]!, 0.5);
    const rep = toScreen(view, repDesign);
    for (const other of flat.contours) {
      if (other.contourId === fc.contourId) continue;
      const inCurve = pointInCurveContour(glyph, view, other.contourId, rep);
      const inFlat = pointInFlatPolygon(rep, other.pts);
      if (inCurve !== inFlat) {
        nestingMatch = false;
        reasons.push(`轮廓 ${fc.contourId} 相对 ${other.contourId} 的嵌套关系改变`);
      }
    }
  }

  return { ok: reasons.length === 0 && nestingMatch, areaRatios, nestingMatch, reasons };
}

export interface MaskComparison {
  diff: number;
  total: number;
  /** 不同像素占比 */
  diffRatio: number;
  equal: boolean;
  /** 差异是否只出现在轮廓边缘像素（任一策略该像素 4 邻域存在 0/1 跳变） */
  boundaryOnly: boolean;
}

/** 对比两套掩码：统计差异占比，并确认差异仅为边缘亚像素而非整片孔洞/实体错误 */
export function compareMasks(a: Uint8Array, b: Uint8Array, width: number, height: number): MaskComparison {
  let diff = 0;
  const diffIdx: number[] = [];
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      diff++;
      diffIdx.push(i);
    }
  }
  const boundaryOnly = diffIdx.every((i) => {
    const r = Math.floor(i / width);
    const c = i % width;
    const n = [
      r > 0 ? a[i - width] : a[i],
      r < height - 1 ? a[i + width] : a[i],
      c > 0 ? a[i - 1] : a[i],
      c < width - 1 ? a[i + 1] : a[i],
    ];
    // 该像素邻域既有填充又有空白 => 位于轮廓边缘
    return n.some((v) => v !== a[i]);
  });
  return { diff, total: a.length, diffRatio: diff / a.length, equal: diff === 0, boundaryOnly };
}
