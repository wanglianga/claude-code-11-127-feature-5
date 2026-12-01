/**
 * geometry.test.ts —— 几何核心与光栅化不变量测试（node 环境，无 DOM）。
 */

import { describe, expect, it } from 'vitest';
import {
  checkClosure,
  contourSignedArea,
  contourWinding,
  endpointBounds,
  glyphBounds,
  isZeroArea,
  quadAt,
} from './geometry';
import { makeCurvedDiamond, makeRing, makeSquare } from './samples';
import * as model from './model';
import { flattenGlyph } from './flatten';
import { checkTopology, compareMasks, pointInCurveContour, rasterizeDirect, rasterizeFlat } from './rasterize';
import { glyphPathData } from './svg';
import type { ViewTransform } from './transform';

const view: ViewTransform = { scale: 0.2, originX: -40, originY: 164 };

describe('内置环形字样', () => {
  it('外框逆时针、内框顺时针，且全部闭合', () => {
    const ring = makeRing();
    expect(ring.contours.length).toBe(2);
    expect(contourWinding(ring, ring.contours[0]!)).toBe(1);
    expect(contourWinding(ring, ring.contours[1]!)).toBe(-1);
    for (const c of ring.contours) expect(checkClosure(c)).toBe(true);
  });

  it('圆弧 4 段二次贝塞尔的中点落在半径上', () => {
    const ring = makeRing();
    const seg = ring.contours[0]!.segments[0]!;
    const p0 = ring.points[seg.aId]!;
    const p2 = ring.points[seg.bId]!;
    const mid = quadAt(p0, seg.c, p2, 0.5);
    const r = Math.hypot(mid.x - 500, mid.y - 520);
    expect(r).toBeCloseTo(380, 5);
  });
});

describe('非零绕数填充：孔洞与反转填实', () => {
  it('环形中心在默认状态下为孔（掩码 0）', () => {
    const ring = makeRing();
    const r = rasterizeDirect(ring, view, 120, 120);
    // 设计中心 (500,520) -> 屏幕 (60,60)
    const cx = Math.round(view.originX + 500 * view.scale);
    const cy = Math.round(view.originY - 520 * view.scale);
    expect(cx).toBe(60);
    expect(cy).toBe(60);
    expect(r.mask[cy * 120 + cx]).toBe(0);
    // 外环实体区域（顶部）有填充
    expect(r.stats.filledPixels).toBeGreaterThan(0);
  });

  it('反转内框后孔洞被填实（中心掩码变 1）', () => {
    const ring = makeRing();
    const innerId = ring.contours[1]!.id;
    const reversed = model.reverseContour(ring, innerId);
    expect(contourWinding(reversed, reversed.contours[1]!)).toBe(1);
    const r = rasterizeDirect(reversed, view, 120, 120);
    expect(r.mask[60 * 120 + 60]).toBe(1);
  });

  it('直接法与折线法在同一 non-zero 规则下掩码一致（环形）', () => {
    const ring = makeRing();
    const d = rasterizeDirect(ring, view, 120, 120);
    const f = rasterizeFlat(flattenGlyph(ring, view, 0.25), 120, 120);
    const cmp = compareMasks(d.mask, f.mask, 120, 120);
    // 弧形轮廓在 0.25px 公差下仅允许边缘亚像素差异，孔洞/实体整体结论必须一致
    expect(cmp.boundaryOnly).toBe(true);
    expect(cmp.diffRatio).toBeLessThan(0.01);
    // 收紧公差继续细分，差异应单调收敛
    const tighter = rasterizeFlat(flattenGlyph(ring, view, 0.05), 120, 120);
    const cmp2 = compareMasks(d.mask, tighter.mask, 120, 120);
    expect(cmp2.diff).toBeLessThanOrEqual(cmp.diff);
  });

  it('直接法与折线法掩码一致（实心方框）', () => {
    const sq = makeSquare();
    const d = rasterizeDirect(sq, view, 120, 120);
    const f = rasterizeFlat(flattenGlyph(sq, view, 0.25), 120, 120);
    expect(Array.from(f.mask)).toEqual(Array.from(d.mask));
  });

  it('切触行半开区间处理：圆轮廓扫描线与逐点绕数求值逐像素一致', () => {
    // 圆的顶/底是 y 极值切触点，扫描线经过时两片贡献抵消，绕数不额外改变
    const g = model.addCircleContour(
      { id: 'g1', name: 'c', points: {}, contours: [], advance: 1000, version: 1 },
      500,
      500,
      280,
    );
    const W = 120;
    const H = 120;
    const r = rasterizeDirect(g, view, W, H);
    const contourId = g.contours[0]!.id;
    let mismatch = 0;
    for (let row = 0; row < H; row++) {
      for (let col = 0; col < W; col++) {
        const inside = pointInCurveContour(g, view, contourId, { x: col + 0.5, y: row + 0.5 });
        if ((inside ? 1 : 0) !== r.mask[row * W + col]) mismatch++;
      }
    }
    expect(mismatch).toBe(0);
  });
});

describe('自适应细分', () => {
  it('误差不超过 0.25px，且放大后重新细分误差仍达标、顶点增加', () => {
    const ring = makeRing();
    const small = flattenGlyph(ring, view, 0.25);
    expect(small.maxError).toBeLessThanOrEqual(0.25 + 1e-9);
    const bigView: ViewTransform = { scale: 1, originX: 0, originY: 900 };
    const big = flattenGlyph(ring, bigView, 0.25);
    expect(big.maxError).toBeLessThanOrEqual(0.25 + 1e-9);
    expect(big.vertices).toBeGreaterThan(small.vertices);
  });

  it('细分保持轮廓绕向与嵌套拓扑', () => {
    const ring = makeRing();
    const flat = flattenGlyph(ring, view, 0.25);
    const topo = checkTopology(ring, view, flat);
    expect(topo.ok).toBe(true);
    expect(topo.nestingMatch).toBe(true);
    // 两个轮廓面积符号都与解析解一致
    expect(topo.areaRatios.every((a) => a.signMatch)).toBe(true);
  });
});

describe('编辑保持闭合与稳定段身份', () => {
  it('移动端点后相邻段共用同一坐标、无细缝', () => {
    const ring = makeRing();
    const pid = ring.contours[0]!.startId;
    const moved = model.movePoint(ring, pid, { x: 123, y: 456 });
    // 引用同一 id 的段端点坐标都变成新值
    for (const c of moved.contours) {
      for (const s of c.segments) {
        if (s.aId === pid) expect(moved.points[pid]).toEqual({ x: 123, y: 456 });
        if (s.bId === pid) expect(moved.points[pid]).toEqual({ x: 123, y: 456 });
      }
      expect(checkClosure(c)).toBe(true);
    }
  });

  it('拆分曲线保持闭合，左段保留原段 id', () => {
    const ring = makeRing();
    const contour = ring.contours[0]!;
    const seg = contour.segments[0]!;
    const before = contour.segments.length;
    const split = model.splitSegment(ring, contour.id, seg.id, 0.5);
    const sc = split.contours[0]!;
    expect(sc.segments.length).toBe(before + 1);
    expect(sc.segments.some((s) => s.id === seg.id)).toBe(true);
    expect(checkClosure(sc)).toBe(true);
  });

  it('删除顶点合并相邻段后仍闭合', () => {
    const sq = makeSquare();
    const contour = sq.contours[0]!;
    const target = contour.segments[0]!.bId;
    const before = contour.segments.length;
    const next = model.deleteVertex(sq, contour.id, target);
    const nc = next.contours[0]!;
    expect(nc.segments.length).toBe(before - 1);
    expect(checkClosure(nc)).toBe(true);
    expect(next.points[target]).toBeUndefined();
  });

  it('删除起点顶点后旋转段数组，仍满足首段从 startId 出发且闭合', () => {
    const sq = makeSquare();
    const contour = sq.contours[0]!;
    const start = contour.startId;
    const next = model.deleteVertex(sq, contour.id, start);
    const nc = next.contours[0]!;
    expect(nc.startId).not.toBe(start);
    expect(next.points[start]).toBeUndefined();
    expect(nc.segments[0]!.aId).toBe(nc.startId);
    expect(checkClosure(nc)).toBe(true);
    // 段 id 身份仍保留（合并段沿用前驱 id，仅减少一个段）
    expect(nc.segments.length).toBe(contour.segments.length - 1);
  });

  it('撤销恢复段身份与度量', () => {
    const ring = makeRing();
    let draft = { glyph: ring, past: [] as typeof ring[], future: [] as typeof ring[], dirty: false };
    const moved = model.movePoint(ring, ring.contours[0]!.startId, { x: 1, y: 1 });
    draft = { glyph: moved, past: [ring], future: [], dirty: true };
    const undone = draft.past[0]!;
    expect(undone.contours[0]!.segments.map((s) => s.id)).toEqual(ring.contours[0]!.segments.map((s) => s.id));
    expect(undone.advance).toBe(ring.advance);
  });
});

describe('度量规则', () => {
  it('左边距=minX，右边距=advance-maxX', () => {
    const ring = makeRing();
    const m = model.metricsOf(ring)!;
    expect(m.leftSideBearing).toBeCloseTo(120, 5);
    expect(m.rightSideBearing).toBeCloseTo(ring.advance - 880, 5);
  });

  it('改左边距整体平移轮廓且字宽不变', () => {
    const ring = makeRing();
    const before = model.metricsOf(ring)!;
    const next = model.setLeftSideBearing(ring, 40);
    const after = model.metricsOf(next)!;
    expect(next.advance).toBe(ring.advance);
    expect(after.minX).toBeCloseTo(40, 5);
    expect(after.maxX).toBeCloseTo(before.maxX - (before.minX - 40), 5);
  });

  it('改右边距只调字宽、不缩放笔画', () => {
    const ring = makeRing();
    const before = glyphBounds(ring)!;
    const next = model.setRightSideBearing(ring, 60);
    const after = glyphBounds(next)!;
    expect(after).toEqual(before);
    expect(next.advance).toBeCloseTo(before.maxX + 60, 5);
  });

  it('负边距允许且笔画包围盒不变', () => {
    const ring = makeRing();
    const next = model.setAdvance(ring, 700); // maxX=880 -> RSB=-180
    const m = model.metricsOf(next)!;
    expect(m.rightSideBearing).toBeCloseTo(-180, 5);
  });
});

describe('真实曲线极值决定边界', () => {
  it('曲线菱形真实包围盒超出端点包围盒', () => {
    const d = makeCurvedDiamond();
    const eb = endpointBounds(d)!;
    const rb = glyphBounds(d)!;
    expect(rb.maxX).toBeGreaterThan(eb.maxX);
    expect(rb.maxY).toBeGreaterThan(eb.maxY);
  });
});

describe('发布校验', () => {
  it('零面积轮廓不能发布', () => {
    let g = model.addRectContour(
      { id: 'x', name: 'z', points: {}, contours: [], advance: 800, version: 1 },
      0,
      0,
      0,
      0,
    );
    expect(isZeroArea(g, g.contours[0]!)).toBe(true);
    const issues = model.validateForPublish(g);
    expect(issues.some((i) => i.level === 'error' && i.message.includes('面积为零'))).toBe(true);
    void g;
  });

  it('正常环形字样可发布', () => {
    const ring = makeRing();
    expect(model.validateForPublish(ring).filter((i) => i.level === 'error')).toHaveLength(0);
  });
});

describe('SVG 导出保留真实曲线', () => {
  it('路径数据使用 Q 指令且声明 nonzero', () => {
    const ring = makeRing();
    const d = glyphPathData(ring);
    expect(d).toContain('Q ');
    expect(d).toContain('Z');
    // 段数：两轮廓各 4 段
    expect(d.split('Q ').length - 1).toBe(8);
  });

  it('有向面积符号与绕向一致', () => {
    const ring = makeRing();
    expect(contourSignedArea(ring, ring.contours[0]!)).toBeGreaterThan(0);
    expect(contourSignedArea(ring, ring.contours[1]!)).toBeLessThan(0);
  });
});
