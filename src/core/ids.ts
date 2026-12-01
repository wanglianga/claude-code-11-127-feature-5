/**
 * ids.ts —— 稳定 id 生成。
 * 点与段在创建时获得 id，移动/拆分/撤销都尽量保留既有 id（稳定段身份）。
 */

let counter = 0;

export function uid(prefix: 'pt' | 'seg' | 'ct' | 'g'): string {
  counter += 1;
  return `${prefix}_${Date.now().toString(36)}_${counter}_${Math.floor(Math.random() * 1e6).toString(36)}`;
}

/** 测试/内置字样用的可复现 id */
export function seededId(prefix: string, n: number): string {
  return `${prefix}_${n}`;
}
