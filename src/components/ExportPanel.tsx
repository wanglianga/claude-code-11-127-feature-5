/**
 * ExportPanel.tsx —— 导出真实曲线 SVG 与工程文件。
 *  - 单字形 SVG：Q 指令保留真实二次贝塞尔，fill-rule=nonzero；
 *  - 样句 SVG：按 advance 排版；
 *  - 工程 JSON：含点表/段 id/度量/版本，可重新导入且填充与曲线不变。
 */

import { useRef } from 'react';
import type { Workbench } from '../hooks/useWorkbench';
import { downloadText, exportGlyphSvg, exportLineSvg } from '../core/svg';
import * as storage from '../core/storage';

export default function ExportPanel({ wb }: { wb: Workbench }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const glyph = wb.project.glyphs.find((g) => g.id === wb.selectedId) ?? wb.project.glyphs[0]!;

  return (
    <div>
      <div className="section-title">导出 SVG（真实曲线，非截图）</div>
      <div className="check-card pass">
        <h4>当前选中：{glyph.name} · v{glyph.version}</h4>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
          <button onClick={() => downloadText(`${glyph.name}.svg`, exportGlyphSvg(glyph, { scale: 1 }), 'image/svg+xml')}>
            导出单字形 SVG
          </button>
          <button
            onClick={() =>
              downloadText(`line.svg`, exportLineSvg(wb.project.glyphs, wb.sampleText, { scale: 1 }), 'image/svg+xml')
            }
          >
            导出样句 SVG
          </button>
          <button onClick={() => downloadText(`${glyph.name}@3x.svg`, exportGlyphSvg(glyph, { scale: 3 }), 'image/svg+xml')}>
            导出 3× SVG（验证矢量无损）
          </button>
        </div>
        <pre
          style={{
            background: '#0b1220',
            padding: 8,
            borderRadius: 6,
            fontSize: 10,
            overflow: 'auto',
            maxHeight: 180,
            color: '#93c5fd',
          }}
        >
          {exportGlyphSvg(glyph, { scale: 1 }).slice(0, 600)}
        </pre>
        <div style={{ color: 'var(--muted)', fontSize: 11 }}>
          路径含 Q（二次贝塞尔）指令与 fill-rule="nonzero"，放大不产生折线化或孔洞填死。
        </div>
      </div>

      <div className="section-title">工程文件（交印刷方 / 再编辑）</div>
      <div className="check-card pass">
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
          <button className="primary" onClick={wb.exportProject}>
            导出工程 JSON
          </button>
          <button onClick={() => fileRef.current?.click()}>导入工程 JSON</button>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) wb.importProject(f);
            e.target.value = '';
          }}
        />
        <div style={{ color: 'var(--muted)', fontSize: 11, marginTop: 6 }}>
          工程同时自动保存在浏览器 IndexedDB（库 glyph-workbench）。重新打开页面填充与曲线保持不变。
        </div>
      </div>

      <div className="section-title">持久化状态</div>
      <div className="check-card pass">
        自动保存：
        <span className={`pill ${wb.saveState === 'saved' ? 'ok' : wb.saveState === 'error' ? 'err' : 'warn'}`}>
          {wb.saveState === 'saved' ? '已落盘' : wb.saveState === 'saving' ? '保存中…' : wb.saveState === 'error' ? '失败' : '空闲'}
        </span>
        <button
          style={{ marginTop: 8, width: '100%' }}
          onClick={() =>
            storage
              .saveProject(wb.project)
              .then(() => wb.showToast('已手动保存到 IndexedDB'))
              .catch(() => wb.showToast('保存失败'))
          }
        >
          立即保存
        </button>
      </div>
    </div>
  );
}
