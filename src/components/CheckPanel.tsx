/**
 * CheckPanel.tsx —— 可检查的验证面板。
 *
 * 覆盖题面要求的可观察结论：
 *  1) 直接法 vs 折线法在同一 non-zero 规则下的掩码与工作量（求根/边判定次数）；
 *  2) 自适应细分误差 ≤0.25px、深度、顶点数、拓扑保持；窄孔消失则收紧公差继续细分；
 *  3) 环形字样外 CCW 内 CW 有孔，反转内框后孔被填实；
 *  4) 曲线控制点拉出端点包围盒时，真实曲线极值决定字形边界；
 *  5) 发布校验（零面积/未闭合拦截）。
 */

import { useEffect, useMemo, useRef } from 'react';
import type { Glyph } from '../core/geometry';
import { endpointBounds, glyphBounds } from '../core/geometry';
import { fitGlyphView, type ViewTransform } from '../core/transform';
import { flattenGlyph, type FlattenResult } from '../core/flatten';
import { checkTopology, compareMasks, rasterizeDirect, rasterizeFlat, type RasterResult, type TopologyReport } from '../core/rasterize';
import { drawMask } from '../core/canvasRender';
import * as model from '../core/model';
import { makeCurvedDiamond, makeRing } from '../core/samples';
import type { Workbench } from '../hooks/useWorkbench';

function MaskCanvas({ raster, title }: { raster: RasterResult; title: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    c.width = raster.width;
    c.height = raster.height;
    drawMask(c.getContext('2d')!, raster);
  }, [raster]);
  return (
    <div className="raster-cell">
      <canvas ref={ref} />
      <div className="cap">{title}</div>
    </div>
  );
}

/** 自适应：0.25 不满足拓扑就收紧公差继续细分，仍失败标记未完成 */
function adaptiveFlatten(glyph: Glyph, view: ViewTransform) {
  const attempts: { tol: number; flat: FlattenResult; topo: TopologyReport }[] = [];
  for (const tol of [0.25, 0.125, 0.0625, 0.03]) {
    const flat = flattenGlyph(glyph, view, tol);
    const topo = checkTopology(glyph, view, flat);
    attempts.push({ tol, flat, topo });
    if (topo.ok && !flat.depthCapped && flat.maxError <= 0.25 + 1e-9) break;
  }
  const last = attempts[attempts.length - 1]!;
  const complete = last.topo.ok && !last.flat.depthCapped;
  return { attempts, chosen: last, complete };
}

export default function CheckPanel({ wb }: { wb: Workbench }) {
  const glyph = wb.draft.glyph;
  const W = 200;
  const H = 200;

  const view = useMemo(() => {
    const b = glyphBounds(glyph) ?? { minX: 0, maxX: 1000, minY: 0, maxY: 1000 };
    return fitGlyphView(b, Math.max(glyph.advance, b.maxX), W, H, 10);
  }, [glyph]);

  // 双策略光栅
  const direct = useMemo(() => rasterizeDirect(glyph, view, W, H), [glyph, view]);
  const adaptive = useMemo(() => adaptiveFlatten(glyph, view), [glyph, view]);
  const flatRaster = useMemo(
    () => rasterizeFlat(adaptive.chosen.flat, W, H),
    [adaptive],
  );

  const masksEqual = useMemo(() => {
    const cmp = compareMasks(direct.mask, flatRaster.mask, W, H);
    // 弧形在 0.25px 公差下允许边缘亚像素差异；只要差异仅在边缘即视为同形
    return { ...cmp, sameShape: cmp.equal || (cmp.boundaryOnly && cmp.diffRatio < 0.01) };
  }, [direct, flatRaster]);

  // 环形：默认 vs 反转内框
  const ringTest = useMemo(() => {
    const ring = makeRing();
    const innerId = ring.contours[1]!.id;
    const rv = fitGlyphView(glyphBounds(ring)!, ring.advance, 120, 120, 8);
    const normal = rasterizeDirect(ring, rv, 120, 120);
    const reversed = model.reverseContour(ring, innerId);
    const filled = rasterizeDirect(reversed, rv, 120, 120);
    // 孔区域像素数 ≈ 反转后增加的填充像素
    const holeFilled = filled.stats.filledPixels - normal.stats.filledPixels;
    const innerWinding = model.contourSummary(ring).find((c) => c.id === innerId)!.winding;
    return { normal, filled, holeFilled, innerWinding };
  }, []);

  // 真实极值 vs 端点包围盒
  const extremaTest = useMemo(() => {
    const d = makeCurvedDiamond();
    const eb = endpointBounds(d)!;
    const rb = glyphBounds(d)!;
    return {
      endpoint: eb,
      real: rb,
      exceeds: rb.maxX > eb.maxX || rb.maxY > eb.maxY || rb.minX < eb.minX || rb.minY < eb.minY,
    };
  }, []);

  const publishIssues = useMemo(() => model.validateForPublish(glyph), [glyph]);
  const hasError = publishIssues.some((i) => i.level === 'error');

  return (
    <div>
      <div className="section-title">① 双策略 non-zero 填充对比（当前字形）</div>
      <div className="raster-grid">
        <MaskCanvas raster={direct} title="直接法（逐行二次求根）" />
        <MaskCanvas raster={flatRaster} title="折线法（自适应细分）" />
      </div>
      <table className="stat-table" style={{ marginTop: 8 }}>
        <tbody>
          <tr>
            <th>指标</th>
            <th>直接法</th>
            <th>折线法</th>
          </tr>
          <tr>
            <td>填充像素</td>
            <td>{direct.stats.filledPixels}</td>
            <td>{flatRaster.stats.filledPixels}</td>
          </tr>
          <tr>
            <td>交点数</td>
            <td>{direct.stats.crossings}</td>
            <td>{flatRaster.stats.crossings}</td>
          </tr>
          <tr>
            <td>求值工作量</td>
            <td>{direct.stats.evaluations} 次求根</td>
            <td>{flatRaster.stats.evaluations} 次边判定</td>
          </tr>
          <tr>
            <td>几何规模</td>
            <td>{direct.stats.monotonePieces} 单调片</td>
            <td>{flatRaster.stats.edges} 折线边</td>
          </tr>
        </tbody>
      </table>
      <div style={{ marginTop: 6 }}>
        掩码一致性：
        <span className={`pill ${masksEqual.sameShape ? 'ok' : 'err'}`}>
          {masksEqual.equal
            ? '逐像素完全一致'
            : masksEqual.sameShape
              ? `同形（仅 ${masksEqual.diff}px 边缘亚像素差异，占比 ${(masksEqual.diffRatio * 100).toFixed(2)}%）`
              : `实质差异 ${masksEqual.diff}px`}
        </span>
      </div>

      <div className="section-title">② 细分误差与拓扑保持（公差 0.25px）</div>
      <div className={`check-card ${adaptive.complete ? 'pass' : 'fail'}`}>
        <h4>
          状态：
          {adaptive.complete ? (
            <span className="pill ok">已保持</span>
          ) : (
            <span className="pill err">未完成（拓扑/深度不达标）</span>
          )}
        </h4>
        <table className="stat-table">
          <tbody>
            <tr>
              <th>尝试公差</th>
              <th>顶点</th>
              <th>细分次数</th>
              <th>最大误差</th>
              <th>深度</th>
              <th>拓扑</th>
            </tr>
            {adaptive.attempts.map((a) => (
              <tr key={a.tol}>
                <td>{a.tol}px</td>
                <td>{a.flat.vertices}</td>
                <td>{a.flat.subdivisions}</td>
                <td>{a.flat.maxError.toFixed(3)}</td>
                <td>{a.flat.maxDepth}</td>
                <td>{a.topo.ok ? '✓' : '✗'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {adaptive.attempts.length > 1 && (
          <div style={{ color: 'var(--muted)', fontSize: 11, marginTop: 5 }}>
            0.25px 下拓扑未保持，已自动收紧公差继续细分以恢复窄孔/相交关系。
          </div>
        )}
        {adaptive.chosen.topo.reasons.map((r) => (
          <div className="reason" key={r}>
            {r}
          </div>
        ))}
      </div>

      <div className="section-title">③ 环形字样：孔洞与反转填实</div>
      <div className="check-card pass">
        <h4>
          内框绕向 <span className="pill warn">{ringTest.innerWinding}</span>（外框 CCW + 内框 CW）
        </h4>
        <div className="raster-grid">
          <MaskCanvas raster={ringTest.normal} title="默认：内框 CW，中心为孔" />
          <MaskCanvas raster={ringTest.filled} title="反转内框为 CCW：孔填实" />
        </div>
        <div style={{ marginTop: 6, fontSize: 11 }}>
          反转后新增填充（即原孔洞像素）：<b>{ringTest.holeFilled}</b> px
          {ringTest.holeFilled > 0 ? '，孔洞确实被填实 ✓' : '（异常：未观察到填实）'}
        </div>
      </div>

      <div className="section-title">④ 真实曲线极值决定边界</div>
      <div className="check-card pass">
        <table className="stat-table">
          <tbody>
            <tr>
              <th>包围盒</th>
              <th>minX</th>
              <th>maxX</th>
              <th>minY</th>
              <th>maxY</th>
            </tr>
            <tr>
              <td>仅端点</td>
              <td>{extremaTest.endpoint.minX.toFixed(1)}</td>
              <td>{extremaTest.endpoint.maxX.toFixed(1)}</td>
              <td>{extremaTest.endpoint.minY.toFixed(1)}</td>
              <td>{extremaTest.endpoint.maxY.toFixed(1)}</td>
            </tr>
            <tr>
              <td>真实曲线</td>
              <td>{extremaTest.real.minX.toFixed(1)}</td>
              <td>{extremaTest.real.maxX.toFixed(1)}</td>
              <td>{extremaTest.real.minY.toFixed(1)}</td>
              <td>{extremaTest.real.maxY.toFixed(1)}</td>
            </tr>
          </tbody>
        </table>
        <div style={{ marginTop: 6, fontSize: 11 }}>
          {extremaTest.exceeds
            ? '真实曲线超出端点包围盒 ✓（边界由曲线内部极值决定，而非控制点/端点本身）'
            : '未超出'}
        </div>
      </div>

      <div className="section-title">⑤ 发布校验（零面积轮廓不能发布）</div>
      <div className={`check-card ${hasError ? 'fail' : 'pass'}`}>
        {publishIssues.length === 0 ? (
          <h4>
            <span className="pill ok">可发布</span> 所有轮廓闭合且面积非零
          </h4>
        ) : (
          publishIssues.map((i, k) => (
            <div key={k} className={i.level === 'error' ? 'reason' : ''}>
              [{i.level === 'error' ? '错误' : '警告'}] {i.message}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
