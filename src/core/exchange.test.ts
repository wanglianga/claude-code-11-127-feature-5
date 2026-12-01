/**
 * exchange.test.ts —— 轮廓交换包核心不变量测试（node 环境，无 DOM）。
 *
 * 覆盖题面要求：
 *  - 保守上界（控制点到弦中点；退化弦改用控制点到端点最大距离）；
 *  - 顶点预算按闭环计（首点不重复、公共端点只算一次）；
 *  - rescan 与 priority 两路输出逐点一致，仅评估工作量不同；
 *  - 长平边夹小急弯 / 几乎接触内外轮廓 / 恰好用满预算 三类演示；
 *  - 窄孔闭合被拒绝并标出出错段，绝不自动删孔；
 *  - 交换包只含设计坐标折线/字宽/轮廓身份，不含设备指令；
 *  - 导出后重读并叠到源字形校验；参数/字形变更使旧包过期。
 */

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_EXCHANGE_PARAMS,
  analyzeGlyph,
  buildPackage,
  exchangeSignature,
  packageToJson,
  parsePackage,
  polylineSignedArea,
  segmentConservativeBound,
  verifyPackage,
  type ExchangeParams,
} from './exchange';
import { contourSignedArea } from './geometry';
import * as model from './model';
import { makeBudgetLens, makeLongFlatSharpBend, makeNearTouch, makeRing } from './samples';

const params: ExchangeParams = { maxVerticesPerGlyph: 400, errorTolerance: 1 };

function pointsEqual(a: { x: number; y: number }[], b: { x: number; y: number }[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (Math.abs(a[i]!.x - b[i]!.x) > 1e-9 || Math.abs(a[i]!.y - b[i]!.y) > 1e-9) return false;
  }
  return true;
}

describe('保守上界口径', () => {
  it('非退化弦：控制点到弦中点距离；真实偏差为其一半', () => {
    // 一条普通二次弧
    const info = segmentConservativeBound({ x: 0, y: 0 }, { x: 50, y: 80 }, { x: 100, y: 0 });
    // 弦中点 (50,0)，控制点 (50,80) => 80
    expect(info.degenerate).toBe(false);
    expect(info.bound).toBeCloseTo(80, 9);
  });

  it('退化弦（两端几乎重合）：取控制点到两端最大距离', () => {
    const info = segmentConservativeBound({ x: 10, y: 10 }, { x: 10, y: 60 }, { x: 10.00000001, y: 10 });
    expect(info.degenerate).toBe(true);
    expect(info.bound).toBeCloseTo(50, 6);
  });
});

describe('顶点预算按闭环计', () => {
  it('公共端点只算一次：顶点数 = 折线边数（首点不重复）', () => {
    const g = makeLongFlatSharpBend();
    const res = analyzeGlyph(g, { maxVerticesPerGlyph: 1000, errorTolerance: 0.5 });
    for (const poly of res.polylines) {
      // 首点不在末尾重复
      const first = poly.points[0]!;
      const last = poly.points[poly.points.length - 1]!;
      expect(Math.hypot(first.x - last.x, first.y - last.y)).toBeGreaterThan(1e-9);
    }
    const sum = res.polylines.reduce((n, p) => n + p.points.length, 0);
    expect(res.glyphVertices).toBe(sum);
  });

  it('恰好用满预算：预算等于所需顶点数时 complete；少 1 点即 budget_exceeded', () => {
    const g = makeBudgetLens();
    const need = analyzeGlyph(g, { maxVerticesPerGlyph: 100000, errorTolerance: 1 });
    const required = need.requiredVertices;
    const exact = analyzeGlyph(g, { maxVerticesPerGlyph: required, errorTolerance: 1 });
    expect(exact.status).toBe('complete');
    expect(exact.glyphVertices).toBe(required);
    const short = analyzeGlyph(g, { maxVerticesPerGlyph: required - 1, errorTolerance: 1 });
    expect(short.status).toBe('budget_exceeded');
    expect(short.glyphVertices).toBeLessThanOrEqual(required); // 未完成候选停在预算内
  });
});

describe('rescan 与 priority 两路一致', () => {
  const cases = [makeRing(), makeLongFlatSharpBend(), makeBudgetLens()];
  for (let i = 0; i < cases.length; i++) {
    it(`字形 #${i} 两策略折线逐点一致，仅工作量不同`, () => {
      const g = cases[i]!;
      const a = analyzeGlyph(g, params, 'rescan');
      const b = analyzeGlyph(g, params, 'priority');
      expect(a.status).toBe(b.status);
      expect(a.requiredVertices).toBe(b.requiredVertices);
      expect(a.glyphVertices).toBe(b.glyphVertices);
      expect(a.polylines.length).toBe(b.polylines.length);
      for (let k = 0; k < a.polylines.length; k++) {
        expect(pointsEqual(a.polylines[k]!.points, b.polylines[k]!.points)).toBe(true);
      }
      // 两路各有非零评估工作量（数值不必相等）
      expect(a.work.evaluations).toBeGreaterThan(0);
      expect(b.work.evaluations).toBeGreaterThan(0);
    });
  }
});

describe('长平边夹小急弯', () => {
  it('长平边仅一段叶子、急弯消耗多数预算', () => {
    const g = makeLongFlatSharpBend();
    const res = analyzeGlyph(g, { maxVerticesPerGlyph: 4000, errorTolerance: 1 });
    expect(res.status).toBe('complete');
    // 找到底部那条近直长边（控制点 y≈140.8，真实偏差≈0.4），应为 1 点
    const flat = res.segments.find((s) => s.segIndex === 0);
    expect(flat).toBeTruthy();
    expect(flat!.points).toBe(1);
    // 急弯段所需点数远多于平边
    const maxSeg = [...res.segments].sort((a, b) => b.points - a.points)[0]!;
    expect(maxSeg.points).toBeGreaterThan(3);
    expect(maxSeg.points).toBeGreaterThan(flat!.points);
  });
});

describe('几乎接触的内外轮廓', () => {
  it('保守界达标但折线化会闭合细孔时拒绝，并标出错段、不删孔', () => {
    const g = makeNearTouch('◎', 1, 3); // gap=1, 顶弧真实凸起 bulge=3
    expect(g.contours.length).toBe(2); // 内外轮廓都在
    // tol=4 ≥ bulge：顶边一条弦即达标，但弦下沉 3 > gap 1，细孔被闭合 => 拒绝
    const bad = analyzeGlyph(g, { maxVerticesPerGlyph: 4000, errorTolerance: 4 });
    expect(bad.status).toBe('topology_rejected');
    expect(bad.topology.ok).toBe(false);
    // 出错段被标出（holeCollapse）
    expect(bad.topology.issues.some((i) => i.kind === 'holeCollapse')).toBe(true);
    expect(bad.topology.issues.some((i) => i.segId)).toBe(true);
    // 绝不自动删孔：轮廓数不变
    expect(bad.polylines.length).toBe(2);
    // 收紧公差让顶边被细分贴合真实弧后，孔得以保留
    const good = analyzeGlyph(g, { maxVerticesPerGlyph: 4000, errorTolerance: 0.5 });
    expect(good.status).toBe('complete');
    expect(good.polylines.length).toBe(2);
  });
});

describe('交换包协议与重读校验', () => {
  it('包只含设计坐标折线/字宽/轮廓身份，不含设备指令', () => {
    const g = makeRing();
    const res = analyzeGlyph(g, params);
    const pkg = buildPackage(g, res);
    expect(pkg.deviceCommands).toBeNull();
    expect(pkg.kind).toBe('glyph-exchange');
    expect(pkg.advance).toBe(g.advance);
    // 两个轮廓，身份保留
    expect(pkg.contours.map((c) => c.id)).toEqual(g.contours.map((c) => c.id));
    // JSON 往返
    const back = parsePackage(packageToJson(pkg));
    expect(back.contours.length).toBe(2);
  });

  it('拒绝携带设备命令的包', () => {
    const g = makeRing();
    const pkg = buildPackage(g, analyzeGlyph(g, params));
    const tampered = { ...pkg, deviceCommands: ['PEN_DOWN'] };
    expect(() => parsePackage(JSON.stringify(tampered))).toThrow(/设备指令/);
  });

  it('重读并叠到源字形校验通过；参数变更使旧包过期', () => {
    const g = makeRing();
    const res = analyzeGlyph(g, params);
    const pkg = buildPackage(g, res);
    const reparsed = parsePackage(packageToJson(pkg));
    const ver = verifyPackage(reparsed, g);
    expect(ver.ok).toBe(true);
    expect(ver.signatureMatch).toBe(true);
    expect(ver.advanceMatch).toBe(true);

    // 改误差上限后，旧包签名与“新参数下的字形签名”不一致 => 过期
    const changed: ExchangeParams = { ...params, errorTolerance: 0.25 };
    expect(exchangeSignature(g, changed)).not.toBe(pkg.signature);
  });

  it('改动字形几何（移动端点）后旧包过期，重读校验标记签名不一致', () => {
    const g = makeRing();
    const pkg = buildPackage(g, analyzeGlyph(g, params));
    // 移动外框起点，使几何签名改变
    const moved = model.movePoint(g, g.contours[0]!.startId, { x: 1, y: 2 });
    expect(exchangeSignature(moved, params)).not.toBe(pkg.signature);
    const ver = verifyPackage(parsePackage(packageToJson(pkg)), moved);
    expect(ver.signatureMatch).toBe(false);
    expect(ver.ok).toBe(false);
    expect(ver.issues.some((s) => s.includes('过期'))).toBe(true);
  });

  it('折线保持绕向且顶点不超预算', () => {
    const g = makeRing();
    const res = analyzeGlyph(g, params);
    const pkg = buildPackage(g, res);
    for (let i = 0; i < pkg.contours.length; i++) {
      const c = pkg.contours[i]!;
      const src = g.contours[i]!;
      const srcArea = contourSignedArea(g, src);
      const flatArea = polylineSignedArea(c.closed);
      expect(Math.sign(flatArea)).toBe(Math.sign(srcArea));
    }
    expect(pkg.vertexCount).toBeLessThanOrEqual(params.maxVerticesPerGlyph);
  });
});

describe('默认参数合法', () => {
  it('DEFAULT_EXCHANGE_PARAMS 为正', () => {
    expect(DEFAULT_EXCHANGE_PARAMS.maxVerticesPerGlyph).toBeGreaterThan(0);
    expect(DEFAULT_EXCHANGE_PARAMS.errorTolerance).toBeGreaterThan(0);
  });
});
