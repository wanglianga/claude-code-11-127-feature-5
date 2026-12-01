/**
 * GlyphSvg.tsx —— 真实二次曲线的内联 SVG 预览。
 * 与 Canvas 共用 ViewTransform 公式（matrix(s 0 0 -s ox oy)），
 * 任何预览都画真实 Q 曲线，不画折线截图。
 */

import type { Glyph } from '../core/geometry';
import { glyphBounds } from '../core/geometry';
import { glyphPathData } from '../core/svg';
import { svgMatrix, type ViewTransform } from '../core/transform';

export default function GlyphSvg({
  glyph,
  size = 96,
  fill = '#e2e8f0',
  showAdvance = false,
}: {
  glyph: Glyph;
  size?: number;
  fill?: string;
  showAdvance?: boolean;
}) {
  const b = glyphBounds(glyph) ?? { minX: 0, maxX: glyph.advance || 1000, minY: 0, maxY: 1000 };
  const pad = 8;
  const designW = Math.max(glyph.advance, b.maxX) - Math.min(0, b.minX) || 1000;
  const designH = b.maxY - b.minY || 1000;
  const scale = (size - pad * 2) / Math.max(designW, designH);
  const minX = Math.min(0, b.minX);
  const view: ViewTransform = {
    scale,
    originX: pad - minX * scale,
    originY: pad + b.maxY * scale,
  };
  const advX = view.originX + glyph.advance * view.scale;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
      <g transform={svgMatrix(view)}>
        <path d={glyphPathData(glyph)} fill={fill} fillRule="nonzero" />
      </g>
      {showAdvance && (
        <line x1={advX} y1={2} x2={advX} y2={size - 2} stroke="#475569" strokeWidth={1} strokeDasharray="3 3" />
      )}
    </svg>
  );
}
