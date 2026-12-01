/**
 * useWorkbench.ts —— 工作台全局状态与动作。
 * 负责工程持久化、草稿/已确认版本、撤销栈、缩放、渲染策略与样句。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Glyph, Pt } from '../core/geometry';
import * as model from '../core/model';
import {
  confirmGlyph,
  createBlankGlyph,
  createProject,
  newDraft,
  redo as redoDraft,
  removeGlyph,
  revertDraft,
  undo as undoDraft,
  type DraftState,
  type Project,
} from '../core/project';
import * as storage from '../core/storage';
import { downloadText } from '../core/svg';

export type Strategy = 'direct' | 'flat';
export type DisplayMode = 'vector' | 'flat' | 'mask';

export interface Workbench {
  ready: boolean;
  project: Project;
  draft: DraftState;
  selectedId: string;
  zoom: number;
  strategy: Strategy;
  displayMode: DisplayMode;
  sampleText: string;
  rasterScale: number;
  saveState: 'idle' | 'saving' | 'saved' | 'error';
  toast: string | null;
  setZoom: (z: number) => void;
  setStrategy: (s: Strategy) => void;
  setDisplayMode: (m: DisplayMode) => void;
  setSampleText: (t: string) => void;
  setRasterScale: (s: number) => void;
  selectGlyph: (id: string) => void;
  /** 交互期间直接改草稿（不入历史），配合 endInteraction 一次入账 */
  beginInteraction: () => void;
  applyInteraction: (g: Glyph) => void;
  endInteraction: () => void;
  /** 离散编辑（按钮类），立即入历史 */
  edit: (fn: (g: Glyph) => Glyph) => void;
  undo: () => void;
  redo: () => void;
  confirm: () => void;
  revert: () => void;
  addGlyph: (name: string) => void;
  /** 直接加入一个现成字形（演示样字/交换热线用），并选中为草稿 */
  addGlyphObject: (glyph: Glyph) => void;
  deleteGlyph: (id: string) => void;
  exportProject: () => void;
  importProject: (file: File) => void;
  showToast: (msg: string) => void;
}

export function useWorkbench(): Workbench {
  const [ready, setReady] = useState(false);
  const [project, setProject] = useState<Project>(() => createProject('默认工程'));
  const [selectedId, setSelectedId] = useState<string>('');
  const [draft, setDraft] = useState<DraftState>(() => newDraft(createProject().glyphs[0]!));
  const [zoom, setZoom] = useState(1);
  const [strategy, setStrategy] = useState<Strategy>('direct');
  const [displayMode, setDisplayMode] = useState<DisplayMode>('vector');
  const [sampleText, setSampleText] = useState('O■◇8O');
  const [rasterScale, setRasterScale] = useState(1);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [toast, setToast] = useState<string | null>(null);
  const interactionBase = useRef<Glyph | null>(null);
  const saveTimer = useRef<number | undefined>(undefined);

  // 启动：从 IndexedDB 恢复，没有则建默认工程
  useEffect(() => {
    let alive = true;
    storage
      .loadAllProjects()
      .then((all) => {
        if (!alive) return;
        const p = all[0] ?? createProject('默认工程');
        setProject(p);
        const first = p.glyphs[0];
        if (first) {
          setSelectedId(first.id);
          setDraft(newDraft(first));
        }
        setReady(true);
      })
      .catch(() => {
        if (!alive) return;
        const p = createProject('默认工程');
        setProject(p);
        setSelectedId(p.glyphs[0]!.id);
        setDraft(newDraft(p.glyphs[0]!));
        setReady(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  // 工程变更后防抖落盘（只保存已确认版本）
  useEffect(() => {
    if (!ready) return;
    setSaveState('saving');
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      storage
        .saveProject(project)
        .then(() => setSaveState('saved'))
        .catch(() => setSaveState('error'));
    }, 500);
    return () => window.clearTimeout(saveTimer.current);
  }, [project, ready]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 2200);
  }, []);

  const selectGlyph = useCallback(
    (id: string) => {
      const g = project.glyphs.find((x) => x.id === id);
      if (!g) return;
      setSelectedId(id);
      setDraft(newDraft(g));
    },
    [project],
  );

  const beginInteraction = useCallback(() => {
    interactionBase.current = draft.glyph;
  }, [draft.glyph]);

  const applyInteraction = useCallback((g: Glyph) => {
    setDraft((d) => ({ ...d, glyph: g, dirty: true }));
  }, []);

  const endInteraction = useCallback(() => {
    const base = interactionBase.current;
    interactionBase.current = null;
    if (!base) return;
    setDraft((d) => {
      if (d.glyph === base) return d;
      return { glyph: d.glyph, past: [...d.past, base].slice(-100), future: [], dirty: true };
    });
  }, []);

  const edit = useCallback((fn: (g: Glyph) => Glyph) => {
    setDraft((d) => {
      const next = fn(d.glyph);
      return { glyph: next, past: [...d.past, d.glyph].slice(-100), future: [], dirty: true };
    });
  }, []);

  const undo = useCallback(() => setDraft((d) => undoDraft(d)), []);
  const redo = useCallback(() => setDraft((d) => redoDraft(d)), []);

  const confirm = useCallback(() => {
    const { project: np, draft: nd } = confirmGlyph(project, draft);
    setProject(np);
    setDraft(nd);
    showToast(`已确认：版本 v${nd.glyph.version}`);
  }, [project, draft, showToast]);

  const revert = useCallback(() => {
    const nd = revertDraft(project, selectedId);
    if (nd) {
      setDraft(nd);
      showToast('已回到已确认版本');
    }
  }, [project, selectedId, showToast]);

  const addGlyph = useCallback(
    (name: string) => {
      const g = createBlankGlyph(name || '?');
      setProject((p) => ({ ...p, glyphs: [...p.glyphs, g], updatedAt: Date.now() }));
      setSelectedId(g.id);
      setDraft(newDraft(g));
      showToast('新建空白字形，可在右侧添加轮廓');
    },
    [showToast],
  );

  const addGlyphObject = useCallback(
    (glyph: Glyph) => {
      setProject((p) => ({ ...p, glyphs: [...p.glyphs, glyph], updatedAt: Date.now() }));
      setSelectedId(glyph.id);
      setDraft(newDraft(glyph));
      showToast(`已载入演示字形 ${glyph.name}`);
    },
    [showToast],
  );

  const deleteGlyph = useCallback(
    (id: string) => {
      const np = removeGlyph(project, id);
      if (np.glyphs.length === 0) {
        const blank = createBlankGlyph('?');
        np.glyphs = [blank];
        setProject(np);
        setSelectedId(blank.id);
        setDraft(newDraft(blank));
      } else if (id === selectedId) {
        const first = np.glyphs[0]!;
        setProject(np);
        setSelectedId(first.id);
        setDraft(newDraft(first));
      } else {
        setProject(np);
      }
    },
    [project, selectedId],
  );

  const exportProject = useCallback(() => {
    storage.saveProject(project).finally(() => {
      downloadText(`${project.name}.gwproject.json`, storage.projectToJson(project), 'application/json');
      showToast('工程文件已导出');
    });
  }, [project, showToast]);

  const importProject = useCallback(
    (file: File) => {
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const p = storage.projectFromJson(String(reader.result));
          setProject(p);
          const first = p.glyphs[0]!;
          setSelectedId(first.id);
          setDraft(newDraft(first));
          showToast('工程已导入');
        } catch (e) {
          showToast(`导入失败：${(e as Error).message}`);
        }
      };
      reader.readAsText(file);
    },
    [showToast],
  );

  return useMemo(
    () => ({
      ready,
      project,
      draft,
      selectedId,
      zoom,
      strategy,
      displayMode,
      sampleText,
      rasterScale,
      saveState,
      toast,
      setZoom,
      setStrategy,
      setDisplayMode,
      setSampleText,
      setRasterScale,
      selectGlyph,
      beginInteraction,
      applyInteraction,
      endInteraction,
      edit,
      undo,
      redo,
      confirm,
      revert,
      addGlyph,
      addGlyphObject,
      deleteGlyph,
      exportProject,
      importProject,
      showToast,
    }),
    [
      ready,
      project,
      draft,
      selectedId,
      zoom,
      strategy,
      displayMode,
      sampleText,
      rasterScale,
      saveState,
      toast,
      selectGlyph,
      beginInteraction,
      applyInteraction,
      endInteraction,
      edit,
      undo,
      redo,
      confirm,
      revert,
      addGlyph,
      addGlyphObject,
      deleteGlyph,
      exportProject,
      importProject,
      showToast,
    ],
  );
}

/** 便捷：把设计点通过 edit 移动（离散场景） */
export function movePointEdit(wb: Workbench, pointId: string, p: Pt): void {
  wb.edit((g) => model.movePoint(g, pointId, p));
}
