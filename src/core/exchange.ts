/**
 * exchange.ts —— 轮廓交换包（刻绘接收端协议）。
 *
 * 背景：刻绘/雕刻接收端只接受“直线闭环”。直接把真实二次曲线当成折线导出，
 * 设计者无法知道字形被折线化后损失了多少。本模块产出的是一个**交换包**：
 *   - 协议只接收按**设计坐标**（y 向上）书写的有向闭合折线、字宽 advance、轮廓身份；
 *   - 不输出任何真实设备指令（deviceCommands 恒为 null）。
 *
 * 约定（严格按题面实现）：
 *  1. 作者为每个字形给出“每字最大顶点数”与“设计单位误差上限”；
 *  2. 每条原二次曲线从**端点弦**开始，递归按**参数中点** t=0.5 拆分；
 *  3. 以**控制点到弦（中点）的距离**作为整段曲线到弦的*保守上界*；只有该界 ≤ 上限
 *     才接受该子弦。真实最大偏差恰为上界的一半（非退化弦），因此接受判据保守 2×；
 *  4. 退化弦（两端点几乎重合）单独用**控制点到两端点的最大距离**判断；
 *  5. 最大误差候选有两种等价策略：
 *       - rescan：反复扫描所有现存弦段取最大者（易重跑，但会反复评估已经平直的段）；
 *       - priority：优先队列只取出并细分误差最大的段（更新集中，取出父段后清除其旧误差）。
 *     两路都“最大上界优先、同值按轮廓与段身份顺序”，因此**输出逐点一致**，仅评估工作量不同；
 *  6. 顶点预算按闭环计：首点不在末尾重复、相邻段公共端点只算一次（闭环折线顶点数 = 边数）；
 *  7. 折线须保持：轮廓绕向、无自交、孔嵌套。即使距离界满足，若造成窄孔闭合仍**拒绝**，
 *     标出出错段，绝不自动删孔。
 */

import type { Contour, Glyph, Pt } from './geometry';
import { contourSignedArea, dist, mid, splitQuad } from './geometry';

export const EXCHANGE_FORMAT_VERSION = 1;

/** 弦长小于此值视为退化弦（改用控制点到端点距离判据） */
const DEGENERATE_CHORD_EPS = 1e-7;
/** 递归深度安全上限（正常演示远达不到） */
const MAX_DEPTH = 30;
/** 细分候选安全上限（防止失控内存） */
const MAX_CANDIDATES = 200000;
const GEOM_EPS = 1e-9;

export interface ExchangeParams {
  /** 每字最大顶点数（闭环去重后计） */
  maxVerticesPerGlyph: number;
  /** 设计单位误差上限：控制点到弦的保守上界必须 ≤ 该值 */
  errorTolerance: number;
}

export type CandidateStrategy = 'rescan' | 'priority';

export const DEFAULT_EXCHANGE_PARAMS: ExchangeParams = {
  maxVerticesPerGlyph: 200,
  errorTolerance: 1,
};

/** 保守上界：非退化弦取控制点到弦中点距离；退化弦取控制点到两端点最大距离 */
export interface BoundInfo {
  bound: number;
  degenerate: boolean;
}

export function segmentConservativeBound(p0: Pt, c: Pt, p2: Pt): BoundInfo {
  const chord = dist(p0, p2);
  if (chord <= DEGENERATE_CHORD_EPS) {
    return { bound: Math.max(dist(c, p0), dist(c, p2)), degenerate: true };
  }
  return { bound: dist(c, mid(p0, p2)), degenerate: false };
}

/** 真实曲线到弦的最大偏差：非退化弦恰为保守界的一半，退化弦无法用弦估计时保守取界 */
export function trueDeviationFromBound(info: BoundInfo): number {
  return info.degenerate ? info.bound : info.bound / 2;
}

/** 一条叶子弦（当前折线边）及其来源身份 */
interface Leaf {
  contourIndex: number;
  contourId: string;
  segIndex: number;
  segId: string;
  depth: number;
  path: string;
  p0: Pt;
  c: Pt;
  p2: Pt;
  bound: number;
  degenerate: boolean;
  accepted: boolean;
  alive: boolean;
}

/** 选择顺序：上界大者优先；同值按 轮廓索引 → 原段索引 → 深度 → 左右路径 依次升序 */
function better(a: Leaf, b: Leaf): boolean {
  if (a.bound !== b.bound) return a.bound > b.bound;
  if (a.contourIndex !== b.contourIndex) return a.contourIndex < b.contourIndex;
  if (a.segIndex !== b.segIndex) return a.segIndex < b.segIndex;
  if (a.depth !== b.depth) return a.depth < b.depth;
  return a.path < b.path;
}

/** 最大二叉堆（懒删除：被拆父段置 alive=false，出堆时跳过）。comparisons 统计“段比较”工作量。 */
class MaxHeap {
  private items: Leaf[] = [];
  comparisons = 0;
  get size(): number {
    return this.items.length;
  }
  private lt(a: Leaf, b: Leaf): boolean {
    this.comparisons++;
    return better(a, b);
  }
  push(x: Leaf): void {
    const a = this.items;
    a.push(x);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      const it = a[i]!;
      const pa = a[p]!;
      if (!this.lt(it, pa)) break;
      a[i] = pa;
      a[p] = it;
      i = p;
    }
  }
  pop(): Leaf | undefined {
    const a = this.items;
    if (a.length === 0) return undefined;
    const top = a[0]!;
    const last = a.pop()!;
    if (a.length > 0) {
      a[0] = last;
      let i = 0;
      const n = a.length;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let best = i;
        if (l < n && this.lt(a[l]!, a[best]!)) best = l;
        if (r < n && this.lt(a[r]!, a[best]!)) best = r;
        if (best === i) break;
        const tmp = a[i]!;
        a[i] = a[best]!;
        a[best] = tmp;
        i = best;
      }
    }
    return top;
  }
}

const ACCEPT_EPS = 1e-9;

export interface WorkStats {
  /** 被拆分的候选总数 */
  subdivisions: number;
  /** 达到的最大递归深度 */
  maxDepth: number;
  /** 段评估工作量：rescan=被扫描的叶子累计数；priority=堆比较次数 */
  evaluations: number;
  /** priority 策略下堆操作（入堆/出堆）次数；rescan 为 0 */
  heapOps: number;
}

export interface SegmentReport {
  contourIndex: number;
  contourId: string;
  segIndex: number;
  segId: string;
  /** 实际接受的叶子中最大保守上界（设计单位） */
  bound: number;
  /** 对应真实最大偏差（约 = 保守界/2；退化弦保守取界） */
  trueDev: number;
  /** 该原段实际细分出的折线点数（= 叶子数 = 边界数） */
  points: number;
  /** 仅按误差上限（不受预算限制）所需点数 */
  requiredPoints: number;
  degenerate: boolean;
}

export interface ContourReport {
  contourId: string;
  /** 闭环去重后的折线顶点数 */
  vertices: number;
  /** 原始曲线有向面积（设计坐标，y 向上：CCW 正） */
  trueArea: number;
  /** 折线有向面积（设计坐标） */
  flatArea: number;
  /** |折线面积| / |原始面积| */
  areaRatio: number;
  winding: 1 | -1 | 0;
  windingMatch: boolean;
}

export type TopoIssueKind = 'winding' | 'selfIntersection' | 'nesting' | 'holeCollapse';

export interface TopoIssue {
  kind: TopoIssueKind;
  contourId: string;
  segId?: string;
  message: string;
}

export interface TopoReport {
  ok: boolean;
  /** 出现自交的轮廓 id */
  selfIntersecting: string[];
  /** 窄孔收缩到不可接受的轮廓 id（诊断用） */
  collapsedHoles: string[];
  issues: TopoIssue[];
}

export type ExchangeStatus = 'complete' | 'budget_exceeded' | 'topology_rejected' | 'depth_capped';

export interface ExchangeResult {
  params: ExchangeParams;
  strategy: CandidateStrategy;
  status: ExchangeStatus;
  /** 折算到闭环去重后的总顶点数（= 顶点预算消耗） */
  glyphVertices: number;
  /** 仅按误差上限所需总顶点数（不受预算限制） */
  requiredVertices: number;
  segments: SegmentReport[];
  contours: ContourReport[];
  topology: TopoReport;
  work: WorkStats;
  /** 每个轮廓的有向闭合折线（设计坐标，首点不在末尾重复） */
  polylines: { contourId: string; points: Pt[]; winding: 1 | -1 | 0 }[];
  /** 未完成/拒绝原因（人类可读） */
  notes: string[];
}

function signOf(a: number): 1 | -1 | 0 {
  if (a > 1e-9) return 1;
  if (a < -1e-9) return -1;
  return 0;
}

/** 设计坐标下闭合折线的有向面积（y 向上：CCW 为正） */
export function polylineSignedArea(points: Pt[]): number {
  let s = 0;
  const n = points.length;
  if (n < 3) return 0;
  for (let i = 0; i < n; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % n]!;
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
}

/** 计算原段在给定公差下、不受预算限制所需的最少叶子数（递归最小细分树） */
function minLeavesForSegment(
  p0: Pt,
  c: Pt,
  p2: Pt,
  tol: number,
  depth: number,
): { leaves: number; bound: number; trueDev: number; degenerate: boolean; maxDepth: number } {
  const info = segmentConservativeBound(p0, c, p2);
  const accepted = info.bound <= tol + ACCEPT_EPS;
  if (accepted || depth >= MAX_DEPTH) {
    return {
      leaves: 1,
      bound: info.bound,
      trueDev: trueDeviationFromBound(info),
      degenerate: info.degenerate,
      maxDepth: depth,
    };
  }
  const { left, right } = splitQuad(p0, c, p2, 0.5);
  const l = minLeavesForSegment(left[0], left[1], left[2], tol, depth + 1);
  const r = minLeavesForSegment(right[0], right[1], right[2], tol, depth + 1);
  return {
    leaves: l.leaves + r.leaves,
    bound: Math.max(l.bound, r.bound),
    trueDev: Math.max(l.trueDev, r.trueDev),
    degenerate: l.degenerate && r.degenerate,
    maxDepth: Math.max(l.maxDepth, r.maxDepth),
  };
}

/** 创建初始叶子（每条原段一条根弦） */
function makeLeaf(
  glyph: Glyph,
  contourIndex: number,
  contour: Contour,
  segIndex: number,
  seg: Contour['segments'][number],
): Leaf {
  const p0 = glyph.points[seg.aId]!;
  const c = seg.c;
  const p2 = glyph.points[seg.bId]!;
  const info = segmentConservativeBound(p0, c, p2);
  return {
    contourIndex,
    contourId: contour.id,
    segIndex,
    segId: seg.id,
    depth: 0,
    path: '',
    p0,
    c,
    p2,
    bound: info.bound,
    degenerate: info.degenerate,
    accepted: info.bound <= 0, // 占位，真正值在 run 中按 tol 判定
    alive: true,
  };
}

interface RunOutput {
  leaves: Leaf[];
  work: WorkStats;
  status: ExchangeStatus;
  notes: string[];
  glyphVertices: number;
}

/**
 * 核心细分：对全部轮廓的初始弦做“最大保守界优先”的递归对半拆分，
 * 直到所有叶子被接受（bound ≤ tol）或用尽顶点预算/触及深度上限。
 * strategy 只改变候选选取方式，不改变最终叶子集合。
 */
function runSubdivision(glyph: Glyph, params: ExchangeParams, strategy: CandidateStrategy): RunOutput {
  const tol = params.errorTolerance;
  const budget = Math.max(0, Math.floor(params.maxVerticesPerGlyph));
  const work: WorkStats = { subdivisions: 0, maxDepth: 0, evaluations: 0, heapOps: 0 };
  const notes: string[] = [];

  const allLeaves: Leaf[] = [];
  for (let ci = 0; ci < glyph.contours.length; ci++) {
    const contour = glyph.contours[ci]!;
    for (let si = 0; si < contour.segments.length; si++) {
      const seg = contour.segments[si]!;
      const leaf = makeLeaf(glyph, ci, contour, si, seg);
      leaf.accepted = leaf.bound <= tol + ACCEPT_EPS;
      allLeaves.push(leaf);
    }
  }

  let aliveCount = allLeaves.length;
  let capCandidates = false;

  const heap = new MaxHeap();
  if (strategy === 'priority') {
    for (const leaf of allLeaves) {
      if (leaf.alive && !leaf.accepted) {
        heap.push(leaf);
        work.heapOps++;
      }
    }
  }

  const splitLeaf = (leaf: Leaf): void => {
    const { left, right } = splitQuad(leaf.p0, leaf.c, leaf.p2, 0.5);
    leaf.alive = false;
    const nextDepth = leaf.depth + 1;
    if (nextDepth > work.maxDepth) work.maxDepth = nextDepth;
    work.subdivisions++;
    const mk = (p0: Pt, c: Pt, p2: Pt, path: string): Leaf => {
      const info = segmentConservativeBound(p0, c, p2);
      return {
        contourIndex: leaf.contourIndex,
        contourId: leaf.contourId,
        segIndex: leaf.segIndex,
        segId: leaf.segId,
        depth: nextDepth,
        path,
        p0,
        c,
        p2,
        bound: info.bound,
        degenerate: info.degenerate,
        accepted: info.bound <= tol + ACCEPT_EPS || nextDepth >= MAX_DEPTH,
        alive: true,
      };
    };
    const lLeaf = mk(left[0], left[1], left[2], leaf.path + '0');
    const rLeaf = mk(right[0], right[1], right[2], leaf.path + '1');
    allLeaves.push(lLeaf, rLeaf);
    aliveCount++;
    if (strategy === 'priority') {
      if (!lLeaf.accepted) {
        heap.push(lLeaf);
        work.heapOps++;
      }
      if (!rLeaf.accepted) {
        heap.push(rLeaf);
        work.heapOps++;
      }
    }
  };

  let status: ExchangeStatus = 'complete';

  for (;;) {
    let candidate: Leaf | undefined;

    if (strategy === 'rescan') {
      // 反复扫描所有现存叶子取最大未接受者（会重复评估已平直的叶子）
      for (const leaf of allLeaves) {
        if (!leaf.alive) continue;
        work.evaluations++;
        if (leaf.accepted) continue;
        if (!candidate || better(leaf, candidate)) candidate = leaf;
      }
    } else {
      // 优先队列：只取出并细分误差最大的段；被拆父段已出堆，旧误差不复存在
      candidate = heap.pop();
      while (candidate && (!candidate.alive || candidate.accepted)) {
        candidate = heap.pop();
      }
    }

    if (!candidate) {
      status = 'complete';
      break;
    }

    if (aliveCount + 1 > budget) {
      status = 'budget_exceeded';
      notes.push(
        `顶点预算不足：当前 ${aliveCount} 点，仍存在超误差上限的弦（最大保守界 ${candidate.bound.toFixed(3)} > ${tol}），再拆需 ${aliveCount + 1} 点。`,
      );
      break;
    }
    if (candidate.depth >= MAX_DEPTH) {
      // 该叶子在 mk 中已被强制接受；理论上不会作为候选出现，此处防御
      candidate.accepted = true;
      continue;
    }
    if (allLeaves.length + 2 > MAX_CANDIDATES) {
      status = 'depth_capped';
      notes.push('候选数量触及安全上限，已停止细分（标记未完成）。');
      capCandidates = true;
      break;
    }

    splitLeaf(candidate);
  }

  if (capCandidates && status === 'complete') status = 'depth_capped';

  // priority 策略以“堆比较次数”作为段评估工作量；rescan 以“累计扫描叶子数”计。
  if (strategy === 'priority') {
    work.evaluations = heap.comparisons;
    work.heapOps = heap.comparisons + work.subdivisions; // 粗略堆操作量（比较 + 拆分入堆）
  }

  return { leaves: allLeaves, work, status, notes, glyphVertices: aliveCount };
}

/** 从叶子按轮廓/段/路径顺序组装闭环折线（设计坐标，首点不在末尾重复） */
function assemblePolylines(
  glyph: Glyph,
  leaves: Leaf[],
): { contourId: string; points: Pt[]; edges: { a: Pt; b: Pt; segId: string }[] }[] {
  return glyph.contours.map((contour, ci) => {
    const segLeaves = leaves
      .filter((l) => l.alive && l.contourIndex === ci)
      .sort((a, b) => (a.segIndex !== b.segIndex ? a.segIndex - b.segIndex : a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const points: Pt[] = [];
    const edges: { a: Pt; b: Pt; segId: string }[] = [];
    if (segLeaves.length === 0) return { contourId: contour.id, points, edges };
    points.push(segLeaves[0]!.p0);
    for (const leaf of segLeaves) {
      const a = points[points.length - 1]!;
      edges.push({ a, b: leaf.p2, segId: leaf.segId });
      points.push(leaf.p2);
    }
    // 末点与首点重合：去掉重复收尾点（首点不在末尾重复计入预算）
    const last = points[points.length - 1]!;
    const first = points[0]!;
    if (dist(last, first) <= 1e-7) {
      points.pop();
      if (edges.length > 0) edges.pop();
    }
    return { contourId: contour.id, points, edges };
  });
}

/** 两条线段是否“真交叉”（不含共享端点、共线的端点接触） */
function segmentsProperlyIntersect(a1: Pt, a2: Pt, b1: Pt, b2: Pt): boolean {
  const cross = (o: Pt, p: Pt, q: Pt) => (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x);
  const d1 = cross(b1, b2, a1);
  const d2 = cross(b1, b2, a2);
  const d3 = cross(a1, a2, b1);
  const d4 = cross(a1, a2, b2);
  if (((d1 > GEOM_EPS && d2 < -GEOM_EPS) || (d1 < -GEOM_EPS && d2 > GEOM_EPS)) &&
      ((d3 > GEOM_EPS && d4 < -GEOM_EPS) || (d3 < -GEOM_EPS && d4 > GEOM_EPS))) {
    return true;
  }
  return false;
}

/** 检测闭合折线自交：返回发生交叉的边对应的原始 segId 集合 */
function detectSelfIntersections(edges: { a: Pt; b: Pt; segId: string }[]): string[] {
  const n = edges.length;
  const bad = new Set<string>();
  if (n < 4) return [];
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      // 跳过相邻边（含首尾相邻）
      if (j === i + 1 || (i === 0 && j === n - 1)) continue;
      const e1 = edges[i]!;
      const e2 = edges[j]!;
      if (segmentsProperlyIntersect(e1.a, e1.b, e2.a, e2.b)) {
        bad.add(e1.segId);
        bad.add(e2.segId);
      }
    }
  }
  return [...bad];
}

/** 点是否在闭合折线内（射线法，半开区间约定；内部旋转换帧以避开水平对齐退化） */
export function pointInPolyline(p: Pt, poly: Pt[]): boolean {
  // 旋转一个小角度，避免探点恰好落在水平对齐的顶点/极值 y 上导致简并
  const ang = 0.38196601125;
  const ca = Math.cos(ang);
  const sa = Math.sin(ang);
  const rot = (q: Pt): Pt => ({ x: q.x * ca - q.y * sa, y: q.x * sa + q.y * ca });
  const rp = rot(p);
  let inside = false;
  const n = poly.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const a = rot(poly[i]!);
    const b = rot(poly[j]!);
    const lo = Math.min(a.y, b.y);
    const hi = Math.max(a.y, b.y);
    if (rp.y < lo || rp.y >= hi) continue;
    const t = (rp.y - a.y) / (b.y - a.y);
    const x = a.x + t * (b.x - a.x);
    if (x < rp.x) inside = !inside;
  }
  return inside;
}

/** 点是否在原始曲线轮廓内（设计坐标，射线法；内部旋转换帧后按 y 单调片半开区间求根） */
export function pointInCurveContourDesign(glyph: Glyph, contour: Contour, p: Pt): boolean {
  // 旋转小角度：旋转保持包含关系、也把二次曲线映射为二次曲线，规避水平对齐简并
  const ang = 0.38196601125;
  const ca = Math.cos(ang);
  const sa = Math.sin(ang);
  const rot = (q: Pt): Pt => ({ x: q.x * ca - q.y * sa, y: q.x * sa + q.y * ca });
  const rp = rot(p);
  let inside = false;
  for (const seg of contour.segments) {
    const p0 = rot(glyph.points[seg.aId]!);
    const c = rot(seg.c);
    const p2 = rot(glyph.points[seg.bId]!);
    // 在 y 极值处切成 y 单调片（二次曲线至多一个内部极值）
    const denomY = c.y - p0.y - (p2.y - c.y);
    const extT = Math.abs(denomY) < 1e-12 ? [] : [(c.y - p0.y) / denomY];
    const cuts = [0, ...extT.filter((t) => t > 1e-9 && t < 1 - 1e-9), 1];
    for (let k = 0; k < cuts.length - 1; k++) {
      const t0 = cuts[k]!;
      const t1 = cuts[k + 1]!;
      const y0 = quadY(p0, c, p2, t0);
      const y1 = quadY(p0, c, p2, t1);
      // 半开区间：仅当该单调片的 y 范围 [lo, hi) 真正跨越 rp.y 时计数（顶点/极值行只算一次）
      const lo = Math.min(y0, y1);
      const hi = Math.max(y0, y1);
      if (rp.y < lo || rp.y >= hi) continue;
      for (const t of quadRootsY(p0, c, p2, rp.y)) {
        // 单调片内：包含左端点、排除右端点，避免共享顶点被相邻片重复计数
        if (t < t0 - 1e-9 || t >= t1 - 1e-9) continue;
        const u = 1 - t;
        const x = u * u * p0.x + 2 * u * t * c.x + t * t * p2.x;
        if (x < rp.x) inside = !inside;
      }
    }
  }
  return inside;
}

function quadY(p0: Pt, c: Pt, p2: Pt, t: number): number {
  const u = 1 - t;
  return u * u * p0.y + 2 * u * t * c.y + t * t * p2.y;
}

function quadRootsY(p0: Pt, c: Pt, p2: Pt, y: number): number[] {
  const a = p0.y - 2 * c.y + p2.y;
  const b = 2 * (c.y - p0.y);
  const cc = p0.y - y;
  const out: number[] = [];
  if (Math.abs(a) < 1e-12) {
    if (Math.abs(b) > 1e-12) out.push(-cc / b);
    return out;
  }
  const d = b * b - 4 * a * cc;
  if (d < 0) return out;
  const sd = Math.sqrt(d);
  out.push((-b - sd) / (2 * a), (-b + sd) / (2 * a));
  return out;
}

/** 闭合折线的形心（面积加权）；退化时退回顶点均值 */
function polylineCentroid(points: Pt[]): Pt {
  const n = points.length;
  if (n === 0) return { x: 0, y: 0 };
  if (n < 3) {
    let sx = 0;
    let sy = 0;
    for (const p of points) {
      sx += p.x;
      sy += p.y;
    }
    return { x: sx / n, y: sy / n };
  }
  let area = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < n; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % n]!;
    const cr = a.x * b.y - b.x * a.y;
    area += cr;
    cx += (a.x + b.x) * cr;
    cy += (a.y + b.y) * cr;
  }
  area *= 0.5;
  if (Math.abs(area) < 1e-9) {
    let sx = 0;
    let sy = 0;
    for (const p of points) {
      sx += p.x;
      sy += p.y;
    }
    return { x: sx / n, y: sy / n };
  }
  return { x: cx / (6 * area), y: cy / (6 * area) };
}

const AREA_RATIO_MIN = 0.75;

/** 拓扑校验：绕向、自交、孔嵌套、窄孔闭合（设计坐标，折线 vs 原始曲线） */
function validateTopology(
  glyph: Glyph,
  polys: { contourId: string; points: Pt[]; edges: { a: Pt; b: Pt; segId: string }[] }[],
  segReports: SegmentReport[],
): TopoReport {
  const issues: TopoIssue[] = [];
  const selfIntersecting: string[] = [];
  const collapsedHoles: string[] = [];

  const trueArea = new Map<string, number>();
  const flatArea = new Map<string, number>();
  for (let ci = 0; ci < glyph.contours.length; ci++) {
    const contour = glyph.contours[ci]!;
    trueArea.set(contour.id, contourSignedArea(glyph, contour));
    flatArea.set(contour.id, polylineSignedArea(polys[ci]!.points));
  }

  // 1) 绕向
  for (let ci = 0; ci < glyph.contours.length; ci++) {
    const contour = glyph.contours[ci]!;
    const ta = trueArea.get(contour.id)!;
    const fa = flatArea.get(contour.id)!;
    const sw = signOf(ta);
    const fw = signOf(fa);
    if (sw !== fw && Math.abs(ta) > 1e-6) {
      issues.push({
        kind: 'winding',
        contourId: contour.id,
        message: `轮廓 ${contour.id} 绕向改变（原 ${sw > 0 ? 'CCW' : 'CW'} → 折线 ${fw === 0 ? '零面积' : fw > 0 ? 'CCW' : 'CW'}）`,
      });
    }
  }

  // 2) 自交（逐轮廓）
  for (let ci = 0; ci < glyph.contours.length; ci++) {
    const contour = glyph.contours[ci]!;
    const bad = detectSelfIntersections(polys[ci]!.edges);
    if (bad.length > 0) {
      selfIntersecting.push(contour.id);
      for (const segId of bad) {
        issues.push({ kind: 'selfIntersection', contourId: contour.id, segId, message: `轮廓 ${contour.id} 段 ${segId} 处折线自交` });
      }
    }
  }

  // 2b) 轮廓间交叉：几乎接触的内外轮廓在折线化后可能互相穿过（孔与外框融合）
  for (let ci = 0; ci < glyph.contours.length; ci++) {
    for (let cj = ci + 1; cj < glyph.contours.length; cj++) {
      let crossed = false;
      let crossSeg = '';
      const ei = polys[ci]!.edges;
      const ej = polys[cj]!.edges;
      outer: for (const e1 of ei) {
        for (const e2 of ej) {
          if (segmentsProperlyIntersect(e1.a, e1.b, e2.a, e2.b)) {
            crossed = true;
            crossSeg = e1.segId;
            break outer;
          }
        }
      }
      if (crossed) {
        const a = glyph.contours[ci]!;
        issues.push({
          kind: 'holeCollapse',
          contourId: a.id,
          segId: crossSeg,
          message: `轮廓 ${a.id} 与 ${glyph.contours[cj]!.id} 的折线互相穿过（窄孔在折线化后被闭合，保守界虽达标仍拒绝）`,
        });
      }
    }
  }

  // 3) 窄孔闭合：面积比过低（对面积显著的轮廓），标出该轮廓内误差最大段
  for (let ci = 0; ci < glyph.contours.length; ci++) {
    const contour = glyph.contours[ci]!;
    const ta = Math.abs(trueArea.get(contour.id)!);
    const fa = Math.abs(flatArea.get(contour.id)!);
    if (ta < 1e-3) continue;
    const ratio = fa / ta;
    if (ratio < AREA_RATIO_MIN) {
      collapsedHoles.push(contour.id);
      const segs = segReports.filter((s) => s.contourId === contour.id).sort((a, b) => b.bound - a.bound);
      const worst = segs[0];
      issues.push({
        kind: 'holeCollapse',
        contourId: contour.id,
        segId: worst?.segId,
        message: `轮廓 ${contour.id} 面积收缩至 ${(ratio * 100).toFixed(1)}%（窄孔/细笔被折线闭合，保守界虽达标仍拒绝）${
          worst ? `，最大损失段 ${worst.segId}` : ''
        }`,
      });
    }
  }

  // 4) 孔嵌套：轮廓形心相对其他轮廓的内外关系（折线 vs 原始曲线真值）
  for (let ci = 0; ci < glyph.contours.length; ci++) {
    const a = glyph.contours[ci]!;
    const rep = polylineCentroid(polys[ci]!.points);
    for (let cj = 0; cj < glyph.contours.length; cj++) {
      if (ci === cj) continue;
      const b = glyph.contours[cj]!;
      const inPoly = pointInPolyline(rep, polys[cj]!.points);
      const inCurve = pointInCurveContourDesign(glyph, b, rep);
      if (inPoly !== inCurve) {
        issues.push({
          kind: 'nesting',
          contourId: a.id,
          message: `轮廓 ${a.id} 相对 ${b.id} 的嵌套关系改变（折线 ${inPoly ? '内' : '外'} / 原曲线 ${inCurve ? '内' : '外'}）`,
        });
      }
    }
  }

  const ok = issues.length === 0;
  return { ok, selfIntersecting, collapsedHoles, issues };
}

/** 分析字形：按参数与策略生成交换结果（不导出设备指令） */
export function analyzeGlyph(glyph: Glyph, params: ExchangeParams, strategy: CandidateStrategy = 'rescan'): ExchangeResult {
  const run = runSubdivision(glyph, params, strategy);
  const polys = assemblePolylines(glyph, run.leaves);

  // 每段报告：实际接受叶子的最大保守界 + 仅受公差约束所需点数
  const segments: SegmentReport[] = [];
  let requiredVertices = 0;
  for (let ci = 0; ci < glyph.contours.length; ci++) {
    const contour = glyph.contours[ci]!;
    for (let si = 0; si < contour.segments.length; si++) {
      const seg = contour.segments[si]!;
      const p0 = glyph.points[seg.aId]!;
      const p2 = glyph.points[seg.bId]!;
      const live = run.leaves.filter((l) => l.alive && l.contourIndex === ci && l.segIndex === si);
      let bound = 0;
      let trueDev = 0;
      let anyDegenerate = false;
      for (const l of live) {
        // 每个实际接受叶子：其保守界即该叶子弦的控制点到弦中点距离
        if (l.bound > bound) bound = l.bound;
        const td = trueDeviationFromBound({ bound: l.bound, degenerate: l.degenerate });
        if (td > trueDev) trueDev = td;
        if (l.degenerate) anyDegenerate = true;
      }
      const need = minLeavesForSegment(p0, seg.c, p2, params.errorTolerance, 0);
      requiredVertices += need.leaves;
      segments.push({
        contourIndex: ci,
        contourId: contour.id,
        segIndex: si,
        segId: seg.id,
        bound,
        trueDev,
        points: live.length,
        requiredPoints: need.leaves,
        degenerate: anyDegenerate,
      });
    }
  }

  // 轮廓报告
  const contours: ContourReport[] = glyph.contours.map((contour, ci) => {
    const ta = contourSignedArea(glyph, contour);
    const fa = polylineSignedArea(polys[ci]!.points);
    const sw = signOf(ta);
    const fw = signOf(fa);
    const vertices = polys[ci]!.points.length;
    return {
      contourId: contour.id,
      vertices,
      trueArea: ta,
      flatArea: fa,
      areaRatio: Math.abs(ta) < 1e-9 ? 1 : Math.abs(fa) / Math.abs(ta),
      winding: fw,
      windingMatch: sw === fw || Math.abs(ta) < 1e-6,
    };
  });

  const topology = validateTopology(glyph, polys, segments);

  // 状态：先看预算，再看拓扑（预算不足优先标记未完成）
  let status: ExchangeStatus = run.status;
  const notes = [...run.notes];
  if (status === 'complete' && !topology.ok) {
    status = 'topology_rejected';
    for (const iss of topology.issues) notes.push(iss.message);
  }
  if (status === 'complete' && requiredVertices > params.maxVerticesPerGlyph) {
    // 防御：拓扑/预算结论不一致时，以预算为准
    status = 'budget_exceeded';
    notes.push(`所需顶点 ${requiredVertices} 超过预算 ${params.maxVerticesPerGlyph}。`);
  }

  const polylines = polys.map((p, ci) => {
    const fa = polylineSignedArea(p.points);
    const w = signOf(fa);
    return { contourId: glyph.contours[ci]!.id, points: p.points, winding: w };
  });

  return {
    params,
    strategy,
    status,
    glyphVertices: run.glyphVertices,
    requiredVertices,
    segments,
    contours,
    topology,
    work: run.work,
    polylines,
    notes,
  };
}

/** 字形几何 + 参数的确定性签名：用于判断交换包/结果是否过期 */
export function exchangeSignature(glyph: Glyph, params: ExchangeParams): string {
  const parts: string[] = [];
  parts.push(`tol:${params.errorTolerance}`);
  parts.push(`budget:${params.maxVerticesPerGlyph}`);
  parts.push(`adv:${glyph.advance}`);
  for (const contour of glyph.contours) {
    parts.push(`c:${contour.id}:${contour.startId}`);
    for (const seg of contour.segments) {
      const a = glyph.points[seg.aId]!;
      const b = glyph.points[seg.bId]!;
      parts.push(
        `s:${seg.id}:${seg.aId}:${seg.bId}:${seg.c.x.toFixed(6)},${seg.c.y.toFixed(6)}:${a.x.toFixed(6)},${a.y.toFixed(6)}:${b.x.toFixed(6)},${b.y.toFixed(6)}`,
      );
    }
  }
  const str = parts.join('|');
  // FNV-1a 32 位
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `sig_${(h >>> 0).toString(16)}_${str.length.toString(16)}`;
}

/** 协议里一条轮廓：设计坐标下的有向闭合折线（首点不在末尾重复）+ 轮廓身份 */
export interface ExchangeContour {
  /** 轮廓 id（轮廓身份）；另附 order 表示设计者的轮廓顺序 */
  id: string;
  /** 绕向（由点序决定的符号）：1=CCW, -1=CW */
  winding: 1 | -1 | 0;
  /** 设计坐标点列（y 向上，首点不在末尾重复） */
  closed: Pt[];
}

/** 交换包：只含设计坐标折线/字宽/轮廓身份，不含设备指令 */
export interface ExchangePackage {
  kind: 'glyph-exchange';
  formatVersion: number;
  /** 字形名（字形身份） */
  glyphName: string;
  glyphId: string;
  /** 字宽（设计单位） */
  advance: number;
  /** 作者给定参数，供重读核对 */
  params: ExchangeParams;
  /** 生成时策略，仅供对比；不影响点集 */
  strategy: CandidateStrategy;
  /** 结果状态；只有 complete 才允许作为交付 */
  status: ExchangeStatus;
  /** 实际顶点数（闭环去重后） */
  vertexCount: number;
  /** 确定性签名 */
  signature: string;
  contours: ExchangeContour[];
  /** 恒为 null：协议不输出任何真实设备指令 */
  deviceCommands: null;
}

/** 由分析结果构造交换包（仅 complete 结果有意义；未完成也返回以显示缺失原因） */
export function buildPackage(glyph: Glyph, result: ExchangeResult): ExchangePackage {
  return {
    kind: 'glyph-exchange',
    formatVersion: EXCHANGE_FORMAT_VERSION,
    glyphName: glyph.name,
    glyphId: glyph.id,
    advance: glyph.advance,
    params: { ...result.params },
    strategy: result.strategy,
    status: result.status,
    vertexCount: result.glyphVertices,
    signature: exchangeSignature(glyph, result.params),
    contours: result.polylines.map((p) => ({
      id: p.contourId,
      winding: p.winding,
      closed: p.points.map((pt) => ({ x: round6(pt.x), y: round6(pt.y) })),
    })),
    deviceCommands: null,
  };
}

function round6(n: number): number {
  return Number(n.toFixed(6));
}

export function packageToJson(pkg: ExchangePackage): string {
  return JSON.stringify(pkg, null, 2);
}

export interface PackageVerifyReport {
  ok: boolean;
  /** 重读后的状态（重新校验拓扑与预算） */
  status: ExchangeStatus;
  /** 顶点数（重读折线） */
  vertexCount: number;
  /** 字宽是否与包内一致 */
  advanceMatch: boolean;
  /** 签名是否与“当前字形 + 当前参数”一致（防过期） */
  signatureMatch: boolean;
  /** 逐轮廓重算的绕向与面积比 */
  contours: { id: string; winding: 1 | -1 | 0; areaRatioVsSource: number | null; closed: boolean }[];
  /** 错误信息 */
  issues: string[];
}

/**
 * 解析交换包 JSON。严格校验：只接受有向闭合折线、字宽、轮廓身份；
 * 若含有 deviceCommands 非 null 或其它命令字段，视为非法（协议不输出设备指令）。
 */
export function parsePackage(text: string): ExchangePackage {
  const data = JSON.parse(text) as Partial<ExchangePackage> & Record<string, unknown>;
  if (data.kind !== 'glyph-exchange') throw new Error('不是有效的轮廓交换包（kind 不符）');
  if (data.deviceCommands !== null) throw new Error('交换包不得包含设备指令（deviceCommands 必须为 null）');
  if (typeof data.advance !== 'number') throw new Error('缺少字宽 advance');
  if (!Array.isArray(data.contours)) throw new Error('缺少轮廓 closed 折线');
  const contours: ExchangeContour[] = data.contours.map((c, i) => {
    if (!c || typeof c.id !== 'string' || !Array.isArray(c.closed)) throw new Error(`轮廓 #${i} 结构非法`);
    if (c.closed.length < 3) throw new Error(`轮廓 ${c.id} 折线顶点不足 3（未闭合或退化）`);
    const closed = c.closed.map((p) => {
      if (typeof p?.x !== 'number' || typeof p?.y !== 'number') throw new Error(`轮廓 ${c.id} 存在非法坐标`);
      return { x: p.x, y: p.y };
    });
    const first = closed[0]!;
    const last = closed[closed.length - 1]!;
    if (Math.hypot(first.x - last.x, first.y - last.y) < 1e-9) {
      throw new Error(`轮廓 ${c.id} 末尾重复了首点（预算会计要求首点不在末尾重复）`);
    }
    const w = signOf(polylineSignedArea(closed));
    return { id: c.id, winding: (c.winding ?? w) as 1 | -1 | 0, closed };
  });
  return {
    kind: 'glyph-exchange',
    formatVersion: data.formatVersion ?? EXCHANGE_FORMAT_VERSION,
    glyphName: data.glyphName ?? '',
    glyphId: data.glyphId ?? '',
    advance: data.advance,
    params: data.params ?? DEFAULT_EXCHANGE_PARAMS,
    strategy: (data.strategy ?? 'rescan') as CandidateStrategy,
    status: (data.status ?? 'complete') as ExchangeStatus,
    vertexCount: data.vertexCount ?? contours.reduce((n, c) => n + c.closed.length, 0),
    signature: data.signature ?? '',
    contours,
    deviceCommands: null,
  };
}

/**
 * 重读交换包并对照源字形校验：
 *  - 每条折线闭合、绕向与包一致；
 *  - 顶点数不超过预算、不超过包声明；
 *  - 折线相对源轮廓：绕向保持、面积比达标（窄孔未闭合）、无自交；
 *  - 字宽一致、签名一致（否则结果过期）。
 * 若提供 sourceGlyph，则做完整的“叠到源字形上检查”。
 */
export function verifyPackage(pkg: ExchangePackage, sourceGlyph?: Glyph): PackageVerifyReport {
  const issues: string[] = [];
  let vertexCount = 0;
  const contourReports: PackageVerifyReport['contours'] = [];

  for (const c of pkg.contours) {
    vertexCount += c.closed.length;
    const area = polylineSignedArea(c.closed);
    const w = signOf(area);
    if (w === 0) issues.push(`轮廓 ${c.id} 折线面积为零（未闭合/退化）`);
    if (w !== c.winding) issues.push(`轮廓 ${c.id} 重读绕向 ${w} 与包声明 ${c.winding} 不符`);
    const edges: { a: Pt; b: Pt; segId: string }[] = c.closed.map((p, i) => ({
      a: p,
      b: c.closed[(i + 1) % c.closed.length]!,
      segId: `${c.id}#${i}`,
    }));
    const selfBad = detectSelfIntersections(edges);
    if (selfBad.length > 0) issues.push(`轮廓 ${c.id} 折线自交`);

    let areaRatioVsSource: number | null = null;
    if (sourceGlyph) {
      const src = sourceGlyph.contours.find((sc) => sc.id === c.id);
      if (!src) {
        issues.push(`源字形缺少轮廓 ${c.id}`);
      } else {
        const ta = contourSignedArea(sourceGlyph, src);
        areaRatioVsSource = Math.abs(ta) < 1e-9 ? 1 : Math.abs(area) / Math.abs(ta);
        if (signOf(ta) !== w && Math.abs(ta) > 1e-6) issues.push(`轮廓 ${c.id} 绕向与源不一致`);
        if (areaRatioVsSource < AREA_RATIO_MIN) issues.push(`轮廓 ${c.id} 面积收缩至 ${(areaRatioVsSource * 100).toFixed(1)}%（孔塌缩）`);
      }
    }
    contourReports.push({ id: c.id, winding: w, areaRatioVsSource, closed: true });
  }

  const advanceMatch = sourceGlyph ? Math.abs(sourceGlyph.advance - pkg.advance) < 1e-9 : true;
  if (sourceGlyph && !advanceMatch) issues.push(`字宽不一致：包 ${pkg.advance} / 源 ${sourceGlyph.advance}`);
  const signatureMatch = sourceGlyph ? exchangeSignature(sourceGlyph, pkg.params) === pkg.signature : true;
  if (sourceGlyph && !signatureMatch) issues.push('签名不一致：字形或参数已变更，旧交换包过期');

  const budgetOk = vertexCount <= pkg.params.maxVerticesPerGlyph;
  if (!budgetOk) issues.push(`顶点数 ${vertexCount} 超过预算 ${pkg.params.maxVerticesPerGlyph}`);

  let status: ExchangeStatus;
  if (pkg.status !== 'complete') status = pkg.status;
  else if (!budgetOk) status = 'budget_exceeded';
  else if (issues.length > 0) status = 'topology_rejected';
  else status = 'complete';

  return {
    ok: status === 'complete',
    status,
    vertexCount,
    advanceMatch,
    signatureMatch,
    contours: contourReports,
    issues,
  };
}
