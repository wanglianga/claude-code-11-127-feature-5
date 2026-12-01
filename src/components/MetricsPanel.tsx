/**
 * MetricsPanel.tsx —— 字宽与左右边距。
 *
 * 规则（题面）：
 *  - 左边距 = 轮廓最小 x；右边距 = 字宽 − 最大 x；
 *  - 改左边距：整体平移轮廓并保持字宽；
 *  - 改右边距：仅调整字宽，不缩放笔画；
 *  - 允许负边距，笔画可伸出推进框。
 */

import { useMemo } from 'react';
import type { Workbench } from '../hooks/useWorkbench';
import * as model from '../core/model';

function NumberField({
  label,
  value,
  onChange,
  hint,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  hint?: string;
}) {
  return (
    <div className="field">
      <label>{label}</label>
      <div className="row">
        <input
          type="number"
          value={Number.isFinite(value) ? Math.round(value * 100) / 100 : 0}
          onChange={(e) => onChange(Number(e.target.value))}
        />
      </div>
      {hint && <div style={{ color: 'var(--muted)', fontSize: 11, marginTop: 3 }}>{hint}</div>}
    </div>
  );
}

export default function MetricsPanel({ wb }: { wb: Workbench }) {
  const glyph = wb.draft.glyph;
  const m = useMemo(() => model.metricsOf(glyph), [glyph]);

  return (
    <div>
      <div className="section-title">度量（设计单位，y 向上）</div>
      {!m ? (
        <div style={{ color: 'var(--muted)' }}>当前字形没有轮廓，先在下方添加轮廓。</div>
      ) : (
        <>
          <table className="stat-table">
            <tbody>
              <tr>
                <th>minX</th>
                <td>{m.minX.toFixed(1)}</td>
                <th>maxX</th>
                <td>{m.maxX.toFixed(1)}</td>
              </tr>
              <tr>
                <th>minY</th>
                <td>{m.minY.toFixed(1)}</td>
                <th>maxY</th>
                <td>{m.maxY.toFixed(1)}</td>
              </tr>
            </tbody>
          </table>
          <div style={{ height: 8 }} />
          <NumberField
            label="字宽 advance（按此推进，非包围盒紧拼）"
            value={glyph.advance}
            onChange={(v) => wb.edit((g) => model.setAdvance(g, v))}
          />
          <NumberField
            label="左边距 = 轮廓最小 x（改动整体平移轮廓，字宽不变）"
            value={m.leftSideBearing}
            onChange={(v) => wb.edit((g) => model.setLeftSideBearing(g, v))}
            hint={m.leftSideBearing < 0 ? '负边距：笔画向左伸出推进框' : undefined}
          />
          <NumberField
            label="右边距 = 字宽 − 最大 x（仅改字宽，不缩放笔画）"
            value={m.rightSideBearing}
            onChange={(v) => wb.edit((g) => model.setRightSideBearing(g, v))}
            hint={m.rightSideBearing < 0 ? '负边距：笔画向右伸出推进框' : undefined}
          />
        </>
      )}

      <div className="section-title">轮廓操作</div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
        <button onClick={() => wb.edit((g) => model.addRectContour(g, 200, 200, 800, 800))}>+ 矩形轮廓</button>
        <button onClick={() => wb.edit((g) => model.addCircleContour(g, 500, 500, 280))}>+ 圆形轮廓</button>
      </div>
      <div style={{ color: 'var(--muted)', fontSize: 11, marginTop: 8, lineHeight: 1.6 }}>
        嵌套规则：外框逆时针(CCW)、内框顺时针(CW)形成孔洞；选中段后可在画布上“反转轮廓”，
        内框反转后孔洞将被填实。
      </div>

      <div className="section-title">轮廓清单</div>
      {model.contourSummary(glyph).map((c) => (
        <div key={c.id} className="check-card" style={{ padding: 6, marginBottom: 6 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span>{c.id.slice(0, 12)}…</span>
            <span className={`pill ${c.area > 0 ? 'ok' : c.area < 0 ? 'warn' : 'err'}`}>{c.winding}</span>
          </div>
          <div style={{ color: 'var(--muted)', fontSize: 11, marginTop: 3 }}>
            有向面积 {c.area.toFixed(1)} · {c.closed ? '已闭合' : '未闭合!'}
          </div>
        </div>
      ))}
    </div>
  );
}
