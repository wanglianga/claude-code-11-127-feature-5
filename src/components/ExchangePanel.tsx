/**
 * ExchangePanel.tsx —— 轮廓交换包（刻绘接收端协议）面板。
 *
 * 面向“刻绘接收端只接受直线闭环”的场景，让设计者清楚看到折线化损失了多少：
 *  ① 作者参数：每字最大顶点数、设计单位误差上限；策略（rescan / priority）。
 *  ② 实时分析：状态（complete / budget_exceeded / topology_rejected / depth_capped）、
 *     实际顶点与所需顶点、两路策略的段评估工作量对比。
 *  ③ 逐段报告：实际保守上界、真实最大偏差、所需点数、是否退化弦。
 *  ④ 拓扑：绕向、自交、孔嵌套、窄孔闭合（拒绝原因 + 出错段）。
 *  ⑤ 交换包：确认导出（固定轮廓与参数、重读后叠到源字形校验）、导出/导入 JSON。
 *  ⑥ 演示：长平边夹小急弯 / 几乎接触内外轮廓 / 恰好用满预算。
 *
 * 任何参数或字形改动都会使已确认的交换包过期（签名不一致），需重新生成；
 * 预算不足时保持未完成候选，**绝不为交付而私放宽误差**。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import type { Glyph } from '../core/geometry';
import type { Workbench } from '../hooks/useWorkbench';
import {
  DEFAULT_EXCHANGE_PARAMS,
  analyzeGlyph,
  buildPackage,
  exchangeSignature,
  packageToJson,
  parsePackage,
  verifyPackage,
  type CandidateStrategy,
  type ExchangePackage,
  type ExchangeParams,
  type ExchangeResult,
  type PackageVerifyReport,
} from '../core/exchange';
import { downloadText } from '../core/svg';
import { exchangeDemoGlyphs } from '../core/samples';

const STRATEGY_LABEL: Record<CandidateStrategy, string> = {
  rescan: '反复扫描（rescan）',
  priority: '优先队列（priority）',
};

const STATUS_LABEL: Record<ExchangeResult['status'], string> = {
  complete: '完成',
  budget_exceeded: '未完成：顶点预算不足',
  topology_rejected: '拒绝：未保持拓扑',
  depth_capped: '未完成：触及细分上限',
};

const STATUS_PILL: Record<ExchangeResult['status'], string> = {
  complete: 'ok',
  budget_exceeded: 'warn',
  topology_rejected: 'err',
  depth_capped: 'warn',
};

/** 飘线预览：把交换包折线直接画在源字形轮廓上，核对偏差位置 */
function OverlayPreview({ result, size = 260 }: { result: ExchangeResult; size?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, size, size);
    // 计算并集包围盒（含所有折线点）
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of result.polylines) {
      for (const q of p.points) {
        minX = Math.min(minX, q.x);
        maxX = Math.max(maxX, q.x);
        minY = Math.min(minY, q.y);
        maxY = Math.max(maxY, q.y);
      }
    }
    if (!isFinite(minX)) return;
    const pad = 14;
    const s = Math.min((size - pad * 2) / (maxX - minX || 1), (size - pad * 2) / (maxY - minY || 1));
    const ox = size / 2 - ((minX + maxX) / 2) * s;
    const oy = size / 2 + ((minY + maxY) / 2) * s;
    const tx = (p: { x: number; y: number }) => ({ x: ox + p.x * s, y: oy - p.y * s });

    // 折线：完成=绿色，拒绝/未完成=橙色
    const okColor = result.status === 'complete' ? '#16a34a' : '#d97706';
    for (const poly of result.polylines) {
      if (poly.points.length === 0) continue;
      ctx.beginPath();
      poly.points.forEach((p, i) => {
        const q = tx(p);
        if (i === 0) ctx.moveTo(q.x, q.y);
        else ctx.lineTo(q.x, q.y);
      });
      ctx.closePath();
      ctx.strokeStyle = okColor;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = 'rgba(37,99,235,0.10)';
      ctx.fill('nonzero');
    }
    // 顶点小点
    ctx.fillStyle = '#93c5fd';
    for (const poly of result.polylines) {
      for (const p of poly.points) {
        const q = tx(p);
        ctx.beginPath();
        ctx.arc(q.x, q.y, 1.4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }, [result, size]);
  return <canvas ref={ref} style={{ width: size, height: size, background: '#0b1220', borderRadius: 6 }} />;
}

export default function ExchangePanel({ wb }: { wb: Workbench }) {
  const glyph = wb.draft.glyph;
  const [params, setParams] = useState<ExchangeParams>(DEFAULT_EXCHANGE_PARAMS);
  const [strategy, setStrategy] = useState<CandidateStrategy>('rescan');
  const [frozen, setFrozen] = useState<{ pkg: ExchangePackage; result: ExchangeResult; signature: string } | null>(null);
  const [verify, setVerify] = useState<PackageVerifyReport | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // 当前字形 + 当前参数的分析（实时）
  const result = useMemo(() => analyzeGlyph(glyph, params, strategy), [glyph, params, strategy]);
  // 另一路策略，仅取工作量做对比
  const altWork = useMemo(() => {
    const alt = analyzeGlyph(glyph, params, strategy === 'rescan' ? 'priority' : 'rescan');
    return alt.work;
  }, [glyph, params, strategy]);

  const currentSignature = useMemo(() => exchangeSignature(glyph, params), [glyph, params]);
  const stale = frozen ? frozen.signature !== currentSignature : false;

  // 冻结导出：固定轮廓与参数，生成交换包并“重读后叠到源字形”校验
  function freezeExport() {
    const pkg = buildPackage(glyph, result);
    const roundTrip = parsePackage(packageToJson(pkg));
    const report = verifyPackage(roundTrip, glyph);
    setFrozen({ pkg, result, signature: currentSignature });
    setVerify(report);
    if (report.ok) wb.showToast('已确认交换包（complete），重读校验通过');
    else wb.showToast(`交换包已生成，但状态为「${STATUS_LABEL[result.status]}」`);
  }

  function loadDemo(kind: 'bend' | 'neartouch' | 'budget') {
    const [bend, neartouch, budget] = exchangeDemoGlyphs();
    const g = kind === 'bend' ? bend! : kind === 'neartouch' ? neartouch! : budget!;
    // 克隆并换新 id，避免与已有字形冲突
    const clone: Glyph = {
      ...structuredClone(g),
      id: `g_demo_${kind}_${Date.now().toString(36)}`,
      version: 0,
    };
    wb.addGlyphObject(clone);
    if (kind === 'neartouch') setParams({ maxVerticesPerGlyph: 4000, errorTolerance: 4 });
    else if (kind === 'budget') {
      const need = analyzeGlyph(clone, { maxVerticesPerGlyph: 100000, errorTolerance: 1 });
      setParams({ maxVerticesPerGlyph: need.requiredVertices, errorTolerance: 1 });
    } else setParams({ maxVerticesPerGlyph: 4000, errorTolerance: 1 });
    setFrozen(null);
    setVerify(null);
  }

  const work = result.work;
  const altLabel = strategy === 'rescan' ? 'priority' : 'rescan';
  const segSorted = [...result.segments].sort((a, b) => b.bound - a.bound);

  return (
    <div>
      <div className="section-title">轮廓交换包（刻绘接收端：只收直线闭环）</div>
      <div className="check-card">
        <div style={{ color: 'var(--muted)', fontSize: 11, lineHeight: 1.6 }}>
          协议只接收按设计坐标（y 向上）书写的有向闭合折线、字宽与轮廓身份，
          <b>不输出任何设备指令</b>。误差口径为“控制点到弦的保守上界”。
        </div>
      </div>

      <div className="section-title">① 作者参数</div>
      <div className="check-card">
        <div className="field">
          <label>每字最大顶点数（闭环去重后计）</label>
          <input
            type="number"
            min={3}
            value={params.maxVerticesPerGlyph}
            onChange={(e) => setParams((p) => ({ ...p, maxVerticesPerGlyph: Math.max(3, Math.floor(Number(e.target.value) || 3)) }))}
          />
        </div>
        <div className="field">
          <label>设计单位误差上限（保守上界必须 ≤ 此值）</label>
          <input
            type="number"
            min={0.001}
            step={0.1}
            value={params.errorTolerance}
            onChange={(e) => setParams((p) => ({ ...p, errorTolerance: Math.max(0.001, Number(e.target.value) || 0.001) }))}
          />
        </div>
        <div className="field">
          <label>候选选取策略（只影响评估工作量，不影响输出点集）</label>
          <select value={strategy} onChange={(e) => setStrategy(e.target.value as CandidateStrategy)}>
            <option value="rescan">{STRATEGY_LABEL.rescan}</option>
            <option value="priority">{STRATEGY_LABEL.priority}</option>
          </select>
        </div>
      </div>

      <div className="section-title">② 实时分析（{glyph.name || '当前字形'}）</div>
      <div className={`check-card ${result.status === 'complete' ? 'pass' : 'fail'}`}>
        <h4>
          状态：<span className={`pill ${STATUS_PILL[result.status]}`}>{STATUS_LABEL[result.status]}</span>
        </h4>
        <table className="stat-table">
          <tbody>
            <tr>
              <th>实际顶点 / 预算</th>
              <td>
                {result.glyphVertices} / {params.maxVerticesPerGlyph}
              </td>
            </tr>
            <tr>
              <th>仅按误差所需顶点</th>
              <td>{result.requiredVertices}</td>
            </tr>
            <tr>
              <th>细分次数 / 最大深度</th>
              <td>
                {work.subdivisions} / {work.maxDepth}
              </td>
            </tr>
            <tr>
              <th>段评估工作量（{strategy}）</th>
              <td>{work.evaluations}</td>
            </tr>
            <tr>
              <th>段评估工作量（{altLabel}）</th>
              <td>{altWork.evaluations}</td>
            </tr>
          </tbody>
        </table>
        <div style={{ color: 'var(--muted)', fontSize: 11, marginTop: 5 }}>
          两路按“最大上界优先、同值按轮廓与段身份顺序”选取，输出逐点一致，仅工作量不同。
          {result.requiredVertices > params.maxVerticesPerGlyph
            ? ' 预算不足以在给定误差下属交付，保持未完成候选；可调高预算或降低字形复杂度，绝不会私放宽误差。'
            : ''}
        </div>
        {result.notes.map((n, k) => (
          <div className="reason" key={k}>
            {n}
          </div>
        ))}
      </div>

      <div className="section-title">③ 逐段实际保守界（按上界降序）</div>
      <div className="check-card">
        {segSorted.length === 0 ? (
          <div style={{ color: 'var(--muted)' }}>当前字形没有轮廓。</div>
        ) : (
          <table className="stat-table">
            <tbody>
              <tr>
                <th>段</th>
                <th>保守界</th>
                <th>真实偏差</th>
                <th>点数</th>
                <th>所需</th>
              </tr>
              {segSorted.map((s) => (
                <tr key={`${s.contourId}:${s.segId}`}>
                  <td title={s.segId}>
                    C{s.contourIndex}·S{s.segIndex}
                    {s.degenerate ? '（退化）' : ''}
                  </td>
                  <td>{s.bound.toFixed(3)}</td>
                  <td>{s.trueDev.toFixed(3)}</td>
                  <td>{s.points}</td>
                  <td>{s.requiredPoints}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="section-title">④ 拓扑保持</div>
      <div className={`check-card ${result.topology.ok ? 'pass' : 'fail'}`}>
        <h4>
          {result.topology.ok ? (
            <span className="pill ok">绕向 / 无自交 / 孔嵌套 均保持</span>
          ) : (
            <span className="pill err">未保持（拒绝交付）</span>
          )}
        </h4>
        <table className="stat-table">
          <tbody>
            <tr>
              <th>轮廓</th>
              <th>绕向</th>
              <th>面积比</th>
            </tr>
            {result.contours.map((c) => (
              <tr key={c.contourId}>
                <td title={c.contourId}>{c.contourId.slice(0, 12)}…</td>
                <td>
                  {c.winding > 0 ? 'CCW' : c.winding < 0 ? 'CW' : '零'} {c.windingMatch ? '✓' : '✗'}
                </td>
                <td>{(c.areaRatio * 100).toFixed(1)}%</td>
              </tr>
            ))}
          </tbody>
        </table>
        {result.topology.issues.map((iss, k) => (
          <div className="reason" key={k}>
            [{iss.kind}] {iss.message}
          </div>
        ))}
        {!result.topology.ok && (
          <div style={{ color: 'var(--muted)', fontSize: 11, marginTop: 5 }}>
            未超距离界但造成窄孔闭合的转换也会被拒绝，并标出出错段；不会自动删孔。
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'center', marginTop: 8 }}>
          <OverlayPreview result={result} />
        </div>
      </div>

      <div className="section-title">⑤ 交换包：冻结导出 / 重读核对</div>
      <div className="check-card">
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
          <button className="primary" onClick={freezeExport} disabled={result.status !== 'complete'}>
            确认导出交换包
          </button>
          <button onClick={() => fileRef.current?.click()}>导入交换包核对</button>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            const reader = new FileReader();
            reader.onload = () => {
              try {
                const pkg = parsePackage(String(reader.result));
                setVerify(verifyPackage(pkg, glyph));
                setFrozen(null);
                wb.showToast('已重读交换包并叠到源字形核对');
              } catch (err) {
                wb.showToast(`交换包无效：${(err as Error).message}`);
              }
            };
            reader.readAsText(f);
            e.target.value = '';
          }}
        />
        {!frozen && !verify && (
          <div style={{ color: 'var(--muted)', fontSize: 11, marginTop: 6 }}>
            只有 complete 状态允许作为交付导出；预算不足/拓扑拒绝会保持未完成候选。
          </div>
        )}
        {frozen && (
          <div style={{ marginTop: 8, fontSize: 11 }}>
            <div>
              已冻结：{frozen.pkg.glyphName} · 顶点 {frozen.pkg.vertexCount} · 签名{' '}
              <code>{frozen.pkg.signature}</code>
            </div>
            {stale ? (
              <div className="reason">字形或参数已变更，旧交换包已过期，请重新确认导出。</div>
            ) : (
              <div style={{ color: '#4ade80' }}>与当前字形/参数一致，未过期。</div>
            )}
            <button
              style={{ marginTop: 6 }}
              onClick={() => downloadText(`${frozen.pkg.glyphName || 'glyph'}.exchange.json`, packageToJson(frozen.pkg), 'application/json')}
            >
              下载交换包 JSON
            </button>
            <pre
              style={{
                background: '#0b1220',
                padding: 8,
                borderRadius: 6,
                fontSize: 10,
                overflow: 'auto',
                maxHeight: 150,
                color: '#93c5fd',
                marginTop: 6,
              }}
            >
              {packageToJson(frozen.pkg).slice(0, 700)}
            </pre>
          </div>
        )}
        {verify && (
          <div style={{ marginTop: 10 }}>
            <h4>
              重读核对：
              <span className={`pill ${verify.ok ? 'ok' : 'err'}`}>{verify.ok ? '通过' : `未通过（${STATUS_LABEL[verify.status]}）`}</span>
            </h4>
            <table className="stat-table">
              <tbody>
                <tr>
                  <th>顶点数</th>
                  <td>{verify.vertexCount}</td>
                </tr>
                <tr>
                  <th>字宽一致</th>
                  <td>{verify.advanceMatch ? '是' : '否'}</td>
                </tr>
                <tr>
                  <th>签名一致（未过期）</th>
                  <td>{verify.signatureMatch ? '是' : '否'}</td>
                </tr>
              </tbody>
            </table>
            {verify.issues.map((iss, k) => (
              <div className="reason" key={k}>
                {iss}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="section-title">⑥ 题面样例</div>
      <div className="check-card">
        <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 6 }}>
          <button onClick={() => loadDemo('bend')}>载入「长平边夹小急弯」</button>
          <button onClick={() => loadDemo('neartouch')}>载入「几乎接触的内外轮廓」</button>
          <button onClick={() => loadDemo('budget')}>载入「恰好用满预算」</button>
        </div>
        <div style={{ color: 'var(--muted)', fontSize: 11, marginTop: 6, lineHeight: 1.6 }}>
          样例载入后会自动选为草稿并把参数调到最能展示现象的取值；
          可在 ①②③④ 中观察各段保守界、所需点数、拒绝原因与两种策略的评估工作量。
        </div>
      </div>
    </div>
  );
}
