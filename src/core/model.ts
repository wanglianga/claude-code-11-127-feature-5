/**
 * model.ts —— 字形数据模型与保持闭合/稳定段身份的编辑操作。
 *
 * 不变量：
 *  - 相邻段共用同一个点 id（points 表为唯一坐标来源），移动端点不会留细缝；
 *  - 每个轮廓段首尾相接、末段回到 startId，任何编辑后仍闭合；
 *  - 段 id 在移动、拆分、反向、撤销中尽量保留（拆分保留原 id 给左段，
 *    删除顶点保留前驱段 id 给合并段）；
 *  - line 段控制点恒为两端点中点，端点移动时自动跟随；curve 段控制点自由。
 */

import type { Glyph, Pt, QuadSeg } from './geometry';
import {
  checkClosure,
  contourSignedArea,
  glyphBounds,
  isZeroArea,
  mergeControl,
  mid,
  quadAt,
  splitQuad,
} from './geometry';
import { uid } from './ids';

export function cloneGlyph(g: Glyph): Glyph {
  return structuredClone(g);
}

/** 移动端点：更新点表，并让相邻 line 段控制点跟随中点 */
export function movePoint(glyph: Glyph, pointId: string, p: Pt): Glyph {
  const next = cloneGlyph(glyph);
  if (!next.points[pointId]) return next;
  next.points[pointId] = { x: p.x, y: p.y };
  for (const contour of next.contours) {
    for (const seg of contour.segments) {
      if (seg.kind !== 'line') continue;
      if (seg.aId === pointId || seg.bId === pointId) {
        seg.c = mid(next.points[seg.aId]!, next.points[seg.bId]!);
      }
    }
  }
  assertValid(next);
  return next;
}

/** 移动控制点：脱离中点即转为 curve 段（真实二次曲线） */
export function moveControl(glyph: Glyph, segId: string, c: Pt): Glyph {
  const next = cloneGlyph(glyph);
  for (const contour of next.contours) {
    const seg = contour.segments.find((s) => s.id === segId);
    if (seg) {
      seg.c = { x: c.x, y: c.y };
      seg.kind = 'curve';
    }
  }
  assertValid(next);
  return next;
}

/**
 * 拆分曲线：在参数 t 处一分为二，插入新端点。
 * 左段保留原段 id（稳定身份），右段获得新 id；新点被两段共用。
 */
export function splitSegment(glyph: Glyph, contourId: string, segId: string, t: number): Glyph {
  const next = cloneGlyph(glyph);
  const contour = next.contours.find((c) => c.id === contourId);
  if (!contour) return next;
  const idx = contour.segments.findIndex((s) => s.id === segId);
  if (idx < 0) return next;
  const seg = contour.segments[idx]!;
  const p0 = next.points[seg.aId]!;
  const p2 = next.points[seg.bId]!;
  const { left, right, mid: m } = splitQuad(p0, seg.c, p2, t);

  const newPointId = uid('pt');
  next.points[newPointId] = m;

  const rightSeg: QuadSeg = {
    id: uid('seg'),
    aId: newPointId,
    bId: seg.bId,
    c: right[1],
    // 任一子段控制点不再是中点即视为曲线；直线细分后仍是直线
    kind: seg.kind === 'line' ? 'line' : 'curve',
  };
  // 左段沿用原 id
  seg.c = left[1];
  seg.bId = newPointId;
  if (seg.kind === 'line') seg.c = mid(p0, m);
  contour.segments.splice(idx + 1, 0, rightSeg);
  assertValid(next);
  return next;
}

/**
 * 删除顶点：合并其前后两段为一段，轮廓保持闭合。
 * 合并段保留前驱段 id，删除后继段 id 与该点 id。
 * 轮廓只剩唯一顶点（单段自闭合）时，整体删除该轮廓。
 */
export function deleteVertex(glyph: Glyph, contourId: string, pointId: string): Glyph {
  const next = cloneGlyph(glyph);
  const ci = next.contours.findIndex((c) => c.id === contourId);
  if (ci < 0) return next;
  const contour = next.contours[ci]!;

  if (contour.segments.length === 1 && contour.startId === pointId) {
    next.contours.splice(ci, 1);
    delete next.points[pointId];
    return next;
  }

  // 找到以该点为终点的段（前驱）和以该点为起点的段（后继）
  const prevIdx = contour.segments.findIndex((s) => s.bId === pointId);
  const nextIdx = contour.segments.findIndex((s) => s.aId === pointId);
  if (prevIdx < 0 || nextIdx < 0) return next;
  const prevSeg = contour.segments[prevIdx]!;
  const nextSeg = contour.segments[nextIdx]!;
  const a = next.points[prevSeg.aId]!;
  const b = next.points[nextSeg.bId]!;
  const mergedC = mergeControl(a, prevSeg.c, nextSeg.c, b);

  prevSeg.bId = nextSeg.bId;
  prevSeg.c = mergedC;
  // 合并后若两段原本都是直线（控制点都在各自中点），结果仍是直线
  prevSeg.kind = prevSeg.kind === 'line' && nextSeg.kind === 'line' ? 'line' : 'curve';
  if (prevSeg.kind === 'line') prevSeg.c = mid(a, b);

  contour.segments.splice(nextIdx, 1);
  delete next.points[pointId];
  if (contour.startId === pointId) {
    // 起点被删：新起点取合并段起点，并把以它为首的段旋转到数组首位，
    // 维持 segments[0].aId === startId 的闭合不变量
    contour.startId = prevSeg.aId;
    const k = contour.segments.findIndex((s) => s.aId === contour.startId);
    if (k > 0) contour.segments = [...contour.segments.slice(k), ...contour.segments.slice(0, k)];
  }
  assertValid(next);
  return next;
}

/** 删除整个轮廓（其余轮廓仍闭合） */
export function removeContour(glyph: Glyph, contourId: string): Glyph {
  const next = cloneGlyph(glyph);
  const ci = next.contours.findIndex((c) => c.id === contourId);
  if (ci < 0) return next;
  const contour = next.contours[ci]!;
  const used = new Set<string>();
  for (const c of next.contours)
    if (c.id !== contourId) for (const s of c.segments) used.add(s.aId).add(s.bId);
  for (const seg of contour.segments) {
    for (const pid of [seg.aId, seg.bId]) if (!used.has(pid)) delete next.points[pid];
  }
  next.contours.splice(ci, 1);
  return next;
}

/**
 * 反转轮廓绕向：段顺序反转、每段首尾互换（二次曲线反向后控制点坐标不变），
 * 段 id 全部保留，startId 不变。外框 CCW ↔ 内框 CW。
 */
export function reverseContour(glyph: Glyph, contourId: string): Glyph {
  const next = cloneGlyph(glyph);
  const contour = next.contours.find((c) => c.id === contourId);
  if (!contour) return next;
  const old = contour.segments;
  const reversed: QuadSeg[] = [];
  for (let i = old.length - 1; i >= 0; i--) {
    const seg = old[i]!;
    reversed.push({ ...seg, aId: seg.bId, bId: seg.aId });
  }
  // 反转后首段必须从 startId 出发：循环转动段数组
  const k = reversed.findIndex((s) => s.aId === contour.startId);
  contour.segments = k <= 0 ? reversed : [...reversed.slice(k), ...reversed.slice(0, k)];
  assertValid(next);
  return next;
}

export interface GlyphMetrics {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  /** 左边距 = 轮廓最小 x */
  leftSideBearing: number;
  /** 右边距 = 字宽 - 最大 x */
  rightSideBearing: number;
  advance: number;
}

export function metricsOf(glyph: Glyph): GlyphMetrics | null {
  const b = glyphBounds(glyph);
  if (!b) return null;
  return {
    minX: b.minX,
    maxX: b.maxX,
    minY: b.minY,
    maxY: b.maxY,
    leftSideBearing: b.minX,
    rightSideBearing: glyph.advance - b.maxX,
    advance: glyph.advance,
  };
}

/** 改字宽（允许小于包围盒宽度——负边距让笔画伸出推进框） */
export function setAdvance(glyph: Glyph, advance: number): Glyph {
  const next = cloneGlyph(glyph);
  next.advance = Math.max(0, advance);
  return next;
}

/** 改左边距：整体平移轮廓，字宽保持不变 */
export function setLeftSideBearing(glyph: Glyph, lsb: number): Glyph {
  const m = metricsOf(glyph);
  if (!m) return cloneGlyph(glyph);
  const delta = lsb - m.leftSideBearing;
  const next = cloneGlyph(glyph);
  for (const id of Object.keys(next.points)) {
    const p = next.points[id]!;
    next.points[id] = { x: p.x + delta, y: p.y };
  }
  // 控制点同样平移（line 段中点平移后仍为中点）
  for (const contour of next.contours) for (const seg of contour.segments) seg.c = { x: seg.c.x + delta, y: seg.c.y };
  // advance 不变：平移后 maxX 同步变化，右边距自动保持
  assertValid(next);
  return next;
}

/** 改右边距：只调字宽，不动笔画 */
export function setRightSideBearing(glyph: Glyph, rsb: number): Glyph {
  const m = metricsOf(glyph);
  if (!m) return cloneGlyph(glyph);
  const next = cloneGlyph(glyph);
  next.advance = Math.max(0, m.maxX + rsb);
  return next;
}

export interface PublishIssue {
  level: 'error' | 'warning';
  message: string;
}

/** 发布前校验：零面积/未闭合轮廓不能发布 */
export function validateForPublish(glyph: Glyph): PublishIssue[] {
  const issues: PublishIssue[] = [];
  if (glyph.contours.length === 0) issues.push({ level: 'error', message: '字形没有任何轮廓' });
  for (const contour of glyph.contours) {
    if (!checkClosure(contour)) issues.push({ level: 'error', message: `轮廓 ${contour.id} 未闭合` });
    if (isZeroArea(glyph, contour)) issues.push({ level: 'error', message: `轮廓 ${contour.id} 面积为零，不能发布` });
  }
  if (glyph.advance <= 0) issues.push({ level: 'error', message: '字宽必须为正' });
  const m = metricsOf(glyph);
  if (m && (m.leftSideBearing < 0 || m.rightSideBearing < 0)) {
    issues.push({ level: 'warning', message: '存在负边距，笔画将伸出推进框（允许，请确认印刷方要求）' });
  }
  return issues;
}

/** 模型不变量断言（开发期防御，编辑操作后调用） */
export function assertValid(glyph: Glyph): void {
  for (const contour of glyph.contours) {
    if (!checkClosure(contour)) {
      throw new Error(`编辑破坏了轮廓 ${contour.id} 的闭合性`);
    }
    for (const seg of contour.segments) {
      if (seg.kind === 'line') {
        const expect = mid(glyph.points[seg.aId]!, glyph.points[seg.bId]!);
        if (Math.hypot(expect.x - seg.c.x, expect.y - seg.c.y) > 1e-6) {
          throw new Error(`line 段 ${seg.id} 控制点偏离中点`);
        }
      }
    }
  }
}

/** 在轮廓末尾追加一个二次段（用于手绘建字），终点为新点 */
export function appendCurveSegment(glyph: Glyph, contourId: string, control: Pt, end: Pt): Glyph {
  const next = cloneGlyph(glyph);
  const contour = next.contours.find((c) => c.id === contourId);
  if (!contour) return next;
  const last = contour.segments[contour.segments.length - 1]!;
  const newId = uid('pt');
  next.points[newId] = end;
  const m = mid(next.points[last.bId]!, end);
  const isLine = Math.hypot(control.x - m.x, control.y - m.y) < 1e-9;
  contour.segments.push({
    id: uid('seg'),
    aId: last.bId,
    bId: newId,
    c: isLine ? m : control,
    kind: isLine ? 'line' : 'curve',
  });
  assertValid(next);
  return next;
}

/** 用新段闭合轮廓（末点 -> startId） */
export function closeContour(glyph: Glyph, contourId: string, control: Pt): Glyph {
  const next = cloneGlyph(glyph);
  const contour = next.contours.find((c) => c.id === contourId);
  if (!contour) return next;
  const last = contour.segments[contour.segments.length - 1]!;
  if (last.bId === contour.startId) return next;
  const a = next.points[last.bId]!;
  const b = next.points[contour.startId]!;
  const m = mid(a, b);
  const isLine = Math.hypot(control.x - m.x, control.y - m.y) < 1e-9;
  contour.segments.push({ id: uid('seg'), aId: last.bId, bId: contour.startId, c: isLine ? m : control, kind: isLine ? 'line' : 'curve' });
  assertValid(next);
  return next;
}

/** 取段上 t 处的点（交互高亮/拆分预览用） */
export function pointOnSegment(glyph: Glyph, seg: QuadSeg, t: number): Pt {
  return quadAt(glyph.points[seg.aId]!, seg.c, glyph.points[seg.bId]!, t);
}

/** 新建一个直线矩形轮廓（CCW），加入当前字形 */
export function addRectContour(glyph: Glyph, x0: number, y0: number, x1: number, y1: number): Glyph {
  const next = cloneGlyph(glyph);
  const ids = [uid('pt'), uid('pt'), uid('pt'), uid('pt')];
  const corners: Pt[] = [
    { x: x0, y: y0 },
    { x: x0, y: y1 },
    { x: x1, y: y1 },
    { x: x1, y: y0 },
  ];
  ids.forEach((id, i) => (next.points[id] = corners[i]!));
  const segments: QuadSeg[] = ids.map((aId, i) => {
    const bId = ids[(i + 1) % ids.length]!;
    return { id: uid('seg'), aId, bId, c: mid(next.points[aId]!, next.points[bId]!), kind: 'line' as const };
  });
  next.contours.push({ id: uid('ct'), startId: ids[0]!, segments });
  assertValid(next);
  return next;
}

/** 新建一个二次贝塞尔圆轮廓（4 段，CCW），加入当前字形 */
export function addCircleContour(glyph: Glyph, cx: number, cy: number, r: number): Glyph {
  const q = Math.SQRT2 - 0.5;
  const next = cloneGlyph(glyph);
  const cardinal: Pt[] = [
    { x: cx + r, y: cy },
    { x: cx, y: cy + r },
    { x: cx - r, y: cy },
    { x: cx, y: cy - r },
  ];
  const controls: Pt[] = [
    { x: cx + q * r, y: cy + q * r },
    { x: cx - q * r, y: cy + q * r },
    { x: cx - q * r, y: cy - q * r },
    { x: cx + q * r, y: cy - q * r },
  ];
  const ids = cardinal.map(() => uid('pt'));
  ids.forEach((id, i) => (next.points[id] = cardinal[i]!));
  const segments: QuadSeg[] = ids.map((aId, i) => ({
    id: uid('seg'),
    aId,
    bId: ids[(i + 1) % ids.length]!,
    c: controls[i]!,
    kind: 'curve' as const,
  }));
  next.contours.push({ id: uid('ct'), startId: ids[0]!, segments });
  assertValid(next);
  return next;
}

/** 找到包含某点的轮廓 id */
export function findContourOfPoint(glyph: Glyph, pointId: string): string | null {
  for (const c of glyph.contours) {
    if (c.startId === pointId || c.segments.some((s) => s.aId === pointId || s.bId === pointId)) return c.id;
  }
  return null;
}

/** 轮廓绕向摘要（自检面板用） */
export function contourSummary(glyph: Glyph): { id: string; area: number; winding: string; closed: boolean }[] {
  return glyph.contours.map((c) => {
    const area = contourSignedArea(glyph, c);
    return {
      id: c.id,
      area,
      winding: area > 0 ? 'CCW 逆时针' : area < 0 ? 'CW 顺时针' : '零面积',
      closed: checkClosure(c),
    };
  });
}
