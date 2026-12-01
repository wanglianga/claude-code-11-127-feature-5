/**
 * svg.ts —— 真实曲线 SVG 导出。
 *
 * 关键要求：导出保留真实二次贝塞尔（Q 指令），而不是放大后的折线截图。
 * 设计空间 y 向上，SVG 用户坐标 y 向下，因此用与 Canvas 完全相同的
 * 轴向变换 matrix(s 0 0 -s ox oy)，路径数据直接写设计坐标。
 * 填充规则显式声明 fill-rule="nonzero"。
 */

import type { Glyph } from './geometry';
import { svgMatrix, type ViewTransform } from './transform';
import { glyphBounds } from './geometry';

function fmt(n: number): string {
  // 限制小数位，避免导出文件膨胀
  return Number(n.toFixed(3)).toString();
}

/** 单个字形的路径数据（设计坐标；M 起点，Q 控制 终点，Z 闭合） */
export function glyphPathData(glyph: Glyph): string {
  const parts: string[] = [];
  for (const contour of glyph.contours) {
    const start = glyph.points[contour.startId]!;
    parts.push(`M ${fmt(start.x)} ${fmt(start.y)}`);
    for (const seg of contour.segments) {
      const c = seg.c;
      const b = glyph.points[seg.bId]!;
      parts.push(`Q ${fmt(c.x)} ${fmt(c.y)} ${fmt(b.x)} ${fmt(b.y)}`);
    }
    parts.push('Z');
  }
  return parts.join(' ');
}

export interface SvgExportOptions {
  /** 显示/导出缩放（设计单位 -> px），与画布预览同系数 */
  scale?: number;
  /** 画布尺寸（px）；缺省按字宽与包围盒计算 */
  width?: number;
  height?: number;
  padding?: number;
  fill?: string;
}

/** 导出单字形 SVG 文档字符串 */
export function exportGlyphSvg(glyph: Glyph, opts: SvgExportOptions = {}): string {
  const padding = opts.padding ?? 24;
  const scale = opts.scale ?? 1;
  const b = glyphBounds(glyph);
  const designW = Math.max(glyph.advance, b ? b.maxX : glyph.advance);
  const designH = b ? b.maxY - b.minY : 1000;
  const width = opts.width ?? Math.ceil(designW * scale + padding * 2);
  const height = opts.height ?? Math.ceil(designH * scale + padding * 2);
  // 让设计 x=0、y=(顶) 落在 padding 附近
  const originX = padding;
  const originY = padding + (b ? b.maxY * scale : designH * scale);
  const view: ViewTransform = { originX, originY, scale };

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <g transform="${svgMatrix(view)}">
    <path d="${glyphPathData(glyph)}" fill="${opts.fill ?? '#111111'}" fill-rule="nonzero"/>
  </g>
</svg>
`;
}

/**
 * 按字宽（advance）排版的多字形样句 SVG。
 * 每个字形放在独立 <g> 里平移 pen，负边距允许笔画伸出自己的推进框。
 */
export function exportLineSvg(glyphs: Glyph[], text: string, opts: SvgExportOptions = {}): string {
  const scale = opts.scale ?? 1;
  const padding = opts.padding ?? 24;
  const byName = new Map(glyphs.map((g) => [g.name, g]));
  const chosen = [...text].map((ch) => byName.get(ch)).filter((g): g is Glyph => Boolean(g));
  if (chosen.length === 0) return exportGlyphSvg(glyphs[0]!, opts);

  let totalAdvance = 0;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const g of chosen) {
    totalAdvance += g.advance;
    const b = glyphBounds(g);
    if (b) {
      minY = Math.min(minY, b.minY);
      maxY = Math.max(maxY, b.maxY);
    }
  }
  if (!isFinite(minY)) {
    minY = 0;
    maxY = 1000;
  }
  const width = Math.ceil(totalAdvance * scale + padding * 2);
  const height = Math.ceil((maxY - minY) * scale + padding * 2);
  const originY = padding + maxY * scale;

  const bodies = chosen
    .map((g, pen) => {
      let x = 0;
      for (let i = 0; i < pen; i++) x += chosen[i]!.advance;
      return `    <g transform="translate(${fmt(x * scale)} 0)">\n      <path d="${glyphPathData(g)}" fill="${opts.fill ?? '#111111'}" fill-rule="nonzero"/>\n    </g>`;
    })
    .join('\n');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <g transform="matrix(${scale} 0 0 ${-scale} ${padding} ${originY})">
${bodies}
  </g>
</svg>
`;
}

/** 触发浏览器下载 */
export function downloadText(filename: string, content: string, mime = 'text/plain'): void {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
