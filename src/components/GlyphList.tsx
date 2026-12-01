/**
 * GlyphList.tsx —— 左侧字形列表（已确认版本 + 草稿脏标记）。
 */

import { useState } from 'react';
import type { Workbench } from '../hooks/useWorkbench';
import GlyphSvg from './GlyphSvg';

export default function GlyphList({ wb }: { wb: Workbench }) {
  const [name, setName] = useState('');
  return (
    <div className="sidebar">
      <div className="section-title">字形（已确认版本）</div>
      {wb.project.glyphs.map((g) => {
        const isActive = g.id === wb.selectedId;
        const isDirty = isActive && wb.draft.dirty;
        return (
          <div
            key={g.id}
            className={`glyph-item ${isActive ? 'active' : ''}`}
            onClick={() => wb.selectGlyph(g.id)}
          >
            <GlyphSvg glyph={g} size={84} />
            <div className="meta">
              {g.name || '(无名)'} · v{g.version}
              {isDirty && <span className="dirty-dot"> ●未确认</span>}
            </div>
          </div>
        );
      })}

      <div className="section-title">新建字形</div>
      <div className="field">
        <input
          value={name}
          maxLength={2}
          placeholder="输入 1 个字符名"
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <button
        style={{ width: '100%' }}
        onClick={() => {
          wb.addGlyph(name.trim());
          setName('');
        }}
      >
        + 空白字形
      </button>
      <button
        className="danger"
        style={{ width: '100%', marginTop: 8 }}
        onClick={() => {
          if (confirm(`删除字形 ${wb.project.glyphs.find((g) => g.id === wb.selectedId)?.name ?? ''}？`)) {
            wb.deleteGlyph(wb.selectedId);
          }
        }}
        disabled={wb.project.glyphs.length <= 1}
      >
        删除当前字形
      </button>
    </div>
  );
}
