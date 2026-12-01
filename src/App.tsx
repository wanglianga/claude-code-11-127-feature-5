/**
 * App.tsx —— 工作台总装：顶栏（撤销/确认/缩放/显示/策略）+ 左字形列表
 * + 中编辑画布 + 右四个标签页（度量/样句/自检/导出）+ 状态栏。
 */

import { useEffect, useState } from 'react';
import { useWorkbench } from './hooks/useWorkbench';
import GlyphList from './components/GlyphList';
import EditorCanvas from './components/EditorCanvas';
import MetricsPanel from './components/MetricsPanel';
import SamplePanel from './components/SamplePanel';
import CheckPanel from './components/CheckPanel';
import ExportPanel from './components/ExportPanel';
import ExchangePanel from './components/ExchangePanel';
import * as model from './core/model';

type Tab = 'metrics' | 'sample' | 'check' | 'export' | 'exchange';

const TABS: { key: Tab; label: string }[] = [
  { key: 'metrics', label: '度量/轮廓' },
  { key: 'sample', label: '样句' },
  { key: 'check', label: '自检' },
  { key: 'exchange', label: '交换包' },
  { key: 'export', label: '导出' },
];

export default function App() {
  const wb = useWorkbench();
  const [tab, setTab] = useState<Tab>('metrics');
  const g = wb.draft.glyph;
  const m = model.metricsOf(g);
  const issues = model.validateForPublish(g);
  const hasError = issues.some((i) => i.level === 'error');

  // 键盘快捷键：Ctrl/Cmd+Z 撤销，Ctrl/Cmd+Shift+Z / Ctrl+Y 重做
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        wb.undo();
      } else if ((e.key.toLowerCase() === 'z' && e.shiftKey) || e.key.toLowerCase() === 'y') {
        e.preventDefault();
        wb.redo();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [wb]);

  if (!wb.ready) {
    return <div style={{ padding: 40, color: 'var(--muted)' }}>正在从 IndexedDB 恢复工程…</div>;
  }

  return (
    <div className="app">
      <header className="header">
        <h1>字形工作台</h1>
        <div className="group">
          <button onClick={wb.undo} disabled={wb.draft.past.length === 0} title="Ctrl+Z">
            ↶ 撤销
          </button>
          <button onClick={wb.redo} disabled={wb.draft.future.length === 0} title="Ctrl+Shift+Z">
            ↷ 重做
          </button>
          <button className="primary" onClick={wb.confirm} disabled={!wb.draft.dirty}>
            确认版本 v{g.version}→{g.version + 1}
          </button>
          <button onClick={wb.revert} disabled={!wb.draft.dirty}>
            回到已确认
          </button>
        </div>

        <div className="group">
          <label>缩放</label>
          <input
            type="range"
            min={0.3}
            max={4}
            step={0.05}
            value={wb.zoom}
            style={{ width: 110 }}
            onChange={(e) => wb.setZoom(Number(e.target.value))}
          />
          <span style={{ color: 'var(--muted)', width: 42 }}>{wb.zoom.toFixed(2)}×</span>
        </div>

        <div className="group">
          <label>显示</label>
          {(['vector', 'flat', 'mask'] as const).map((mode) => (
            <button
              key={mode}
              className={wb.displayMode === mode ? 'toggled' : ''}
              onClick={() => wb.setDisplayMode(mode)}
            >
              {mode === 'vector' ? '真实曲线' : mode === 'flat' ? '细分折线' : 'non-zero 掩码'}
            </button>
          ))}
          {wb.displayMode === 'mask' && (
            <select
              value={wb.strategy}
              style={{ width: 150 }}
              onChange={(e) => wb.setStrategy(e.target.value as 'direct' | 'flat')}
            >
              <option value="direct">直接法（逐行求根）</option>
              <option value="flat">折线法（细分）</option>
            </select>
          )}
        </div>

        <div className="spacer" />
        <span className={`pill ${hasError ? 'err' : 'ok'}`}>{hasError ? '不可发布' : '可发布'}</span>
      </header>

      <div className="body">
        <GlyphList wb={wb} />

        <main className="center">
          <div className="toolbar">
            <span style={{ color: 'var(--muted)' }}>
              字符 {g.name || '(无名)'} · {g.contours.length} 轮廓 · {Object.keys(g.points).length} 端点 ·{' '}
              {g.contours.reduce((n, c) => n + c.segments.length, 0)} 段
            </span>
            <span style={{ flex: 1 }} />
            <span style={{ color: 'var(--muted)' }}>
              {wb.displayMode === 'vector'
                ? '渲染：真实二次贝塞尔'
                : wb.displayMode === 'flat'
                  ? '渲染：0.25px 误差自适应折线'
                  : `渲染：non-zero 扫描线 / ${wb.strategy === 'direct' ? '直接求根' : '折线'}`}
            </span>
          </div>
          <EditorCanvas wb={wb} />
          <div className="statusbar">
            <span>
              字宽 advance <b className="ok">{g.advance.toFixed(1)}</b>
            </span>
            <span>左边距 {m ? m.leftSideBearing.toFixed(1) : '—'}</span>
            <span>右边距 {m ? m.rightSideBearing.toFixed(1) : '—'}</span>
            <span>
              历史栈 {wb.draft.past.length}/{wb.draft.future.length}
            </span>
            <span className={wb.draft.dirty ? 'warn' : 'ok'}>{wb.draft.dirty ? '草稿未确认' : '已确认版本'}</span>
            <span>坐标系：y 向上（设计空间）</span>
          </div>
        </main>

        <aside className="sidebar right">
          <div className="tabs">
            {TABS.map((t) => (
              <button key={t.key} className={tab === t.key ? 'active' : ''} onClick={() => setTab(t.key)}>
                {t.label}
              </button>
            ))}
          </div>
          <div className="tab-panel">
            {tab === 'metrics' && <MetricsPanel wb={wb} />}
            {tab === 'sample' && <SamplePanel wb={wb} />}
            {tab === 'check' && <CheckPanel wb={wb} />}
            {tab === 'exchange' && <ExchangePanel wb={wb} />}
            {tab === 'export' && <ExportPanel wb={wb} />}
          </div>
        </aside>
      </div>

      {wb.toast && <div className="toast">{wb.toast}</div>}
    </div>
  );
}
