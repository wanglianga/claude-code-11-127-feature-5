/**
 * transform.ts —— 设计空间（y 向上）到显示坐标（y 向下）的统一轴向变换。
 *
 * Canvas 与 SVG 必须共用同一变换：
 *   sx = originX + x * scale
 *   sy = originY - y * scale
 * 只翻转 y 轴、不含旋转/斜切，导出的 SVG 用同一公式写 transform，
 * 保证画布预览与矢量导出的轴向一致。
 */

export interface ViewTransform {
  /** 设计原点 (0,0) 在显示坐标中的像素位置 */
  originX: number;
  originY: number;
  /** 显示像素 / 设计单位，恒正 */
  scale: number;
}

export function makeTransform(originX: number, originY: number, scale: number): ViewTransform {
  return { originX, originY, scale: scale > 0 ? scale : 1 };
}

/** 设计点 -> 显示点 */
export function toScreen(t: ViewTransform, p: { x: number; y: number }): { x: number; y: number } {
  return { x: t.originX + p.x * t.scale, y: t.originY - p.y * t.scale };
}

/** 显示点 -> 设计点（编辑器反向拾取用） */
export function toDesign(t: ViewTransform, s: { x: number; y: number }): { x: number; y: number } {
  return { x: (s.x - t.originX) / t.scale, y: (t.originY - s.y) / t.scale };
}

/**
 * 在 Canvas 上下文上安装该变换（替代 ctx.scale(1,-1) 的隐式做法，
 * 显式矩阵更易与 SVG 对照）。
 * 矩阵：[s 0 0 -s ox oy]
 */
export function applyToCanvas(ctx: CanvasRenderingContext2D, t: ViewTransform): void {
  ctx.setTransform(t.scale, 0, 0, -t.scale, t.originX, t.originY);
}

/** 生成等价的 SVG transform 字符串（用 matrix，与 Canvas 同系数） */
export function svgMatrix(t: ViewTransform): string {
  return `matrix(${t.scale} 0 0 ${-t.scale} ${t.originX} ${t.originY})`;
}

/** 按字形包围盒与字宽计算适配到画布的变换（Canvas/SVG/光栅共用） */
export function fitGlyphView(
  b: { minX: number; maxX: number; minY: number; maxY: number },
  advance: number,
  w: number,
  h: number,
  pad = 12,
): ViewTransform {
  const minX = Math.min(0, b.minX);
  const maxX = Math.max(advance, b.maxX);
  const designW = maxX - minX || 1000;
  const designH = b.maxY - b.minY || 1000;
  const scale = Math.min((w - pad * 2) / designW, (h - pad * 2) / designH);
  const cx = (minX + maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  return {
    scale: Math.max(1e-6, scale),
    originX: w / 2 - cx * scale,
    originY: h / 2 + cy * scale,
  };
}
