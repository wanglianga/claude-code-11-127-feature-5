/**
 * storage.ts —— IndexedDB 持久化。
 *
 * 库名 glyph-workbench，对象库 projects（keyPath=id）。
 * 整个工程（含已确认字形、点表、段 id、度量、版本号）结构化克隆落盘，
 * 重新打开后曲线与填充结果不发生任何改变。
 */

import type { Project } from './project';

const DB_NAME = 'glyph-workbench';
const DB_VERSION = 1;
const STORE = 'projects';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(STORE, mode);
        const req = run(t.objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

export async function saveProject(project: Project): Promise<void> {
  const record: Project = { ...project, updatedAt: Date.now() };
  await tx('readwrite', (s) => s.put(record));
}

export async function loadAllProjects(): Promise<Project[]> {
  return tx('readonly', (s) => s.getAll() as IDBRequest<Project[]>);
}

export async function loadProject(id: string): Promise<Project | undefined> {
  return tx('readonly', (s) => s.get(id) as IDBRequest<Project | undefined>);
}

export async function deleteProject(id: string): Promise<void> {
  await tx('readwrite', (s) => s.delete(id));
}

/** 工程文件导出为 JSON（含格式版本，供印刷方/再编辑使用） */
export function projectToJson(project: Project): string {
  return JSON.stringify({ kind: 'glyph-workbench-project', ...project }, null, 2);
}

/** 工程文件导入（做最基本的结构校验） */
export function projectFromJson(text: string): Project {
  const data = JSON.parse(text) as Project & { kind?: string };
  if (!data.id || !Array.isArray(data.glyphs)) {
    throw new Error('不是有效的字形工作台工程文件');
  }
  return {
    id: data.id,
    name: data.name ?? '导入的工程',
    glyphs: data.glyphs,
    formatVersion: data.formatVersion ?? 1,
    updatedAt: data.updatedAt ?? Date.now(),
  };
}
