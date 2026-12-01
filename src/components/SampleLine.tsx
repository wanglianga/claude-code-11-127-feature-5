/**
 * SampleLine.tsx —— 样句排版。
 *
 * 严格按每个字形的 advance（字宽）推进，而不是按图形包围盒紧拼；
 * 负边距允许笔画伸出自己的推进框并与相邻字视觉交叠。
 * 使用已确认版本（project.glyphs），草稿未确认不会影响样句。
 * 提供小号与放大两档，检查孔洞是否在不同字号下都保留。
 */

import { useMemo } from 'react';
import type { Glyph } from '../core/geometry';
import { glyphBounds } from '../core/geometry';
import { glyphPathData } from '../core/svg';
import { svgMatrix } from '../core/transform';

export default function SampleLine({
  glyphs,
  text,
  height,
}: {
  glyphs: Glyph[];
  text: string;
  height: number;
}) {
  const { width, paths, minY, maxY } = useMemo(() => {
    const byName = new Map(glyphs.map((g) => [g.name, g]));
    const chosen = [...text].map((ch) => byName.get(ch)).filter((g): g is Glyph => Boolean(g));
    let pen = 0;
    let lo = Infinity;
    let hi = -Infinity;
    const laid = chosen.map((g) => {
      const x = pen;
      pen += g.advance;
      const b = glyphBounds(g);
      if (b) {
        lo = Math.min(lo, b.minY);
        hi = Math.max(hi, b.maxY);
      }
      return { g, x };
    });
    if (!isFinite(lo)) {
      lo = 0;
      hi = 1000;
    }
    return { width: pen, paths: laid, minY: lo, maxY: hi };
  }, [glyphs, text]);

  const pad = 6;
  const scale = (height - pad * 2) / Math.max(1, maxY - minY);
  const w = Math.ceil(width * scale + pad * 2);
  const originY = pad + maxY * scale;

  return (
    <svg width={w} height={height} viewBox={`0 0 ${w} ${height}`} style={{ background: '#0b1220', borderRadius: 4 }}>
      <g transform={svgMatrix({ scale, originX: pad, originY })}>
        {paths.map(({ g, x }, i) => (
          <g key={`${g.id}-${i}`} transform={`translate(${x} 0)`}>
            <path d={glyphPathData(g)} fill="#e2e8f0" fillRule="nonzero" />
          </g>
        ))}
      </g>
    </svg>
  );
}
