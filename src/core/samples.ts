/**
 * samples.ts —— 自带几何字样。
 *
 * 设计空间：1000 单位字身，y 向上，基线 y=0。
 * 圆/弧用 4 段二次贝塞尔近似，控制系数 q = √2 − 0.5 ≈ 0.9142，
 * 使每段中点精确落在圆弧上。
 * 环形字样：外框逆时针（CCW，正面积），内框顺时针（CW，负面积），
 * 非零绕数填充后内框自然形成孔洞；反转内框则孔洞填实。
 */

import type { Contour, Glyph, Pt, QuadSeg } from './geometry';
import { mid } from './geometry';
import { seededId } from './ids';

export const UPM = 1000;
const Q = Math.SQRT2 - 0.5; // 二次贝塞尔圆弧控制系数

interface LoopSpec {
  /** 轮廓起点（on-curve） */
  start: Pt;
  /** 按顺序的段：控制点 + 终点 */
  segs: { c: Pt; b: Pt }[];
  /** 期望绕向，仅用于构造后自检注释 */
  orientation: 'ccw' | 'cw';
}

let idCounter = 0;
function nextId(prefix: string): string {
  idCounter += 1;
  return seededId(prefix, idCounter);
}

/** 由环规格构造字形（点表去重、相邻段共用点 id） */
function buildGlyph(name: string, loops: LoopSpec[], advance: number): Glyph {
  const points: Record<string, Pt> = {};
  const contours: Contour[] = [];

  for (const loop of loops) {
    const startId = nextId('pt');
    points[startId] = loop.start;
    const segments: QuadSeg[] = [];
    let prevId = startId;
    loop.segs.forEach((s, i) => {
      const isLast = i === loop.segs.length - 1;
      const endId = isLast ? startId : nextId('pt');
      if (!isLast) points[endId] = s.b;
      const chordMid = mid(points[prevId]!, points[endId]!);
      const isLine = Math.hypot(s.c.x - chordMid.x, s.c.y - chordMid.y) < 1e-9;
      segments.push({
        id: nextId('seg'),
        aId: prevId,
        bId: endId,
        c: isLine ? chordMid : s.c,
        kind: isLine ? 'line' : 'curve',
      });
      prevId = endId;
    });
    contours.push({ id: nextId('ct'), startId, segments });
  }

  return { id: nextId('g'), name, points, contours, advance, version: 1 };
}

/** 圆环（环形字样）：外 CCW + 内 CW，默认中心 (500,520) */
export function makeRing(name = 'O', rOuter = 380, rInner = 205, advance = 900): Glyph {
  const cx = 500;
  const cy = 520;
  const outer: LoopSpec = {
    orientation: 'ccw',
    start: { x: cx + rOuter, y: cy },
    segs: [
      { c: { x: cx + Q * rOuter, y: cy + Q * rOuter }, b: { x: cx, y: cy + rOuter } },
      { c: { x: cx - Q * rOuter, y: cy + Q * rOuter }, b: { x: cx - rOuter, y: cy } },
      { c: { x: cx - Q * rOuter, y: cy - Q * rOuter }, b: { x: cx, y: cy - rOuter } },
      { c: { x: cx + Q * rOuter, y: cy - Q * rOuter }, b: { x: cx + rOuter, y: cy } },
    ],
  };
  const ri = rInner;
  const inner: LoopSpec = {
    orientation: 'cw',
    start: { x: cx + ri, y: cy },
    segs: [
      { c: { x: cx + Q * ri, y: cy - Q * ri }, b: { x: cx, y: cy - ri } },
      { c: { x: cx - Q * ri, y: cy - Q * ri }, b: { x: cx - ri, y: cy } },
      { c: { x: cx - Q * ri, y: cy + Q * ri }, b: { x: cx, y: cy + ri } },
      { c: { x: cx + Q * ri, y: cy + Q * ri }, b: { x: cx + ri, y: cy } },
    ],
  };
  return buildGlyph(name, [outer, inner], advance);
}

/** 实心方框（单 CCW 直线环） */
export function makeSquare(name = '■', half = 360, advance = 880): Glyph {
  const cx = 500;
  const cy = 500;
  const x0 = cx - half;
  const x1 = cx + half;
  const y0 = cy - half;
  const y1 = cy + half;
  const loop: LoopSpec = {
    orientation: 'ccw',
    start: { x: x0, y: y0 },
    segs: [
      { c: mid({ x: x0, y: y0 }, { x: x0, y: y1 }), b: { x: x0, y: y1 } },
      { c: mid({ x: x0, y: y1 }, { x: x1, y: y1 }), b: { x: x1, y: y1 } },
      { c: mid({ x: x1, y: y1 }, { x: x1, y: y0 }), b: { x: x1, y: y0 } },
      { c: mid({ x: x1, y: y0 }, { x: x0, y: y0 }), b: { x: x0, y: y0 } },
    ],
  };
  return buildGlyph(name, [loop], advance);
}

/**
 * 曲线菱形（4 个轴向端点 + 外凸二次弧，单 CCW 环）。
 * 用于“控制点拉出端点包围盒，真实曲线极值决定边界”的检验：
 * 控制点沿对角线外推到系数 k>1，超出四个尖点构成的端点包围盒，
 * 真实曲线的内部极值因此比任何端点都更靠外。
 */
export function makeCurvedDiamond(name = '◇', r = 360, k = 1.15, advance = 900): Glyph {
  const cx = 500;
  const cy = 500;
  const east = { x: cx + r, y: cy };
  const north = { x: cx, y: cy + r };
  const west = { x: cx - r, y: cy };
  const south = { x: cx, y: cy - r };
  const e = k * r;
  // 每段控制点沿该象限对角线外推到端点包围盒之外
  const loop: LoopSpec = {
    orientation: 'ccw',
    start: east,
    segs: [
      { c: { x: cx + e, y: cy + e }, b: north },
      { c: { x: cx - e, y: cy + e }, b: west },
      { c: { x: cx - e, y: cy - e }, b: south },
      { c: { x: cx + e, y: cy - e }, b: east },
    ],
  };
  return buildGlyph(name, [loop], advance);
}

/** 双环相叠字样：两个部分重叠的 CCW 圆，检验重叠区域非零绕数仍填充 */
export function makeOverlap(name = '8', advance = 980): Glyph {
  const left = makeCircleLoop(380, 560, 240);
  const right = makeCircleLoop(640, 460, 240);
  return buildGlyph(name, [left, right], advance);
}

/**
 * 长平边夹小急弯（交换包演示①「长平边夹小急弯」）。
 *
 * 一个近矩形的闭环：底部是一条极长的近直平边（控制点仅离弦 0.8 设计单位），
 * 顶边中部夹一个半径仅 14 的小急弯（约 180° 的小凸起）。用于展示：
 *  - 长平边保守界 0.8 ≤ 误差上限，一条弦即可通过，几乎零损失；
 *  - 小急弯半径远小于误差上限，保守界 5.8 逼出多次细分，消耗绝大多数顶点。
 * “最大上界优先”策略会先处理急弯、最后才碰长平边，工作量集中可观察。
 */
export function makeLongFlatSharpBend(name = '⌐', advance = 1000): Glyph {
  const A = { x: 120, y: 140 }; // 左下
  const B = { x: 880, y: 140 }; // 右下（长平边控制点仅抬高 0.8）
  const C = { x: 880, y: 600 }; // 右上
  const D = { x: 120, y: 600 }; // 左上
  const bendR = 14;
  const bcx = 546; // 急弯圆心 x（顶边中部偏右）
  const bcy = 600;
  const br = bendR;
  const mid = (a: Pt, b: Pt) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const L = (a: Pt, b: Pt) => ({ c: mid(a, b), b });
  const loop: LoopSpec = {
    orientation: 'ccw',
    start: A,
    segs: [
      // 底部：长平边（近直，1 弦可过）
      { c: { x: 500, y: 140.8 }, b: B },
      // 右边：直线向上
      L(B, C),
      // 顶边：向右到急弯起点、小半圆凸起、再向左到 D
      L(C, { x: bcx + br, y: bcy }),
      { c: { x: bcx + Q * br, y: bcy + Q * br }, b: { x: bcx, y: bcy + br } }, // 急弯 1/4
      { c: { x: bcx - Q * br, y: bcy + Q * br }, b: { x: bcx - br, y: bcy } }, // 急弯 2/4
      L({ x: bcx - br, y: bcy }, D),
      // 左边：直线向下回 A
      L(D, A),
    ],
  };
  return buildGlyph(name, [loop], advance);
}

/**
 * 几乎接触的内外轮廓（交换包演示②「几乎接触的内外轮廓」）。
 *
 * 外框 CCW 近矩形，但**顶边是一条很浅的单段二次弧**（真实凸起 = bulge 设计单位），
 * 弧下方刚好 gap 处有一个小圆孔（CW）。
 *
 * 顶边若被接受为一条端点弦，整条弦会向下（向内）沉 bulge 个单位。
 * 当 bulge ≥ gap 时，这条弦恰好穿过小孔的上下之间，把细孔与外框的实体连起来——
 * 细孔被折线闭合。此时每段保守界都“达标”（bulge ≤ 误差上限），但本应用
 * 标记 holeCollapse 拒绝并标出出错段，绝不自动删孔。收紧误差上限让顶边被细分、
 * 贴合真实弧时，细孔得以保留。
 */
export function makeNearTouch(name = '◎', gap = 1, bulge = 3, advance = 900): Glyph {
  const x0 = 120;
  const x1 = 880;
  const yBot = 200;
  const yTop = 470;
  const rHole = 5;
  const mid = (a: Pt, b: Pt) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const L = (a: Pt, b: Pt) => ({ c: mid(a, b), b });
  // 顶边单段二次：控制点抬高 2·bulge，使 t=0.5 处真实顶点 = yTop+bulge，到弦的距离恰为 bulge
  const topControl = { x: (x0 + x1) / 2, y: yTop + 2 * bulge };
  const outer: LoopSpec = {
    orientation: 'ccw',
    start: { x: x0, y: yBot },
    segs: [
      L({ x: x0, y: yBot }, { x: x1, y: yBot }), // 底边
      L({ x: x1, y: yBot }, { x: x1, y: yTop }), // 右边
      { c: topControl, b: { x: x0, y: yTop } }, // 顶边（单段浅弧）
      L({ x: x0, y: yTop }, { x: x0, y: yBot }), // 左边
    ],
  };
  // 小圆孔：跨越弦线 y=yTop，使弦一旦下沉 bulge 就从孔中穿过（bulge ≥ gap 时闭合）
  const holeCy = yTop + bulge - gap - rHole; // 孔顶 = yTop+bulge-gap
  const hx = (x0 + x1) / 2;
  const innerCw: LoopSpec = {
    orientation: 'cw',
    start: { x: hx + rHole, y: holeCy },
    segs: [
      { c: { x: hx + Q * rHole, y: holeCy - Q * rHole }, b: { x: hx, y: holeCy - rHole } },
      { c: { x: hx - Q * rHole, y: holeCy - Q * rHole }, b: { x: hx - rHole, y: holeCy } },
      { c: { x: hx - Q * rHole, y: holeCy + Q * rHole }, b: { x: hx, y: holeCy + rHole } },
      { c: { x: hx + Q * rHole, y: holeCy + Q * rHole }, b: { x: hx + rHole, y: holeCy } },
    ],
  };
  return buildGlyph(name, [outer, innerCw], advance);
}

/**
 * 顶点预算校准字样（交换包演示③「恰好达到顶点预算」）。
 *
 * 4 段圆弧等半径，半角均分。给定误差上限后所需顶点数是 4·2^k，
 * 面板并排显示 requiredVertices 与预算：相等即“恰好用满预算”，
 * 再收紧一点误差上限就会越过预算、停在 budget_exceeded（保持未完成，绝不放宽误差）。
 */
export function makeBudgetLens(name = '◔', advance = 900): Glyph {
  return buildGlyph(name, [makeCircleLoop(500, 520, 300)], advance);
}

function makeCircleLoop(cx: number, cy: number, r: number): LoopSpec {
  return {
    orientation: 'ccw',
    start: { x: cx + r, y: cy },
    segs: [
      { c: { x: cx + Q * r, y: cy + Q * r }, b: { x: cx, y: cy + r } },
      { c: { x: cx - Q * r, y: cy + Q * r }, b: { x: cx - r, y: cy } },
      { c: { x: cx - Q * r, y: cy - Q * r }, b: { x: cx, y: cy - r } },
      { c: { x: cx + Q * r, y: cy - Q * r }, b: { x: cx + r, y: cy } },
    ],
  };
}

/** 内置字样工程的初始字形集 */
export function builtinGlyphs(): Glyph[] {
  return [makeRing(), makeSquare(), makeCurvedDiamond(), makeOverlap()];
}

/** 交换包演示字样（长平边夹小急弯 / 几乎接触的内外轮廓 / 预算校准） */
export function exchangeDemoGlyphs(): Glyph[] {
  return [makeLongFlatSharpBend(), makeNearTouch(), makeBudgetLens()];
}
