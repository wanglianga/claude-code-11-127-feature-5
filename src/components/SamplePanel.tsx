/**
 * SamplePanel.tsx —— 样句检验：按字宽推进，小号与放大两档检查孔洞/边缘。
 * 使用已确认字形版本；可编辑样句并即时重排。
 */

import type { Workbench } from '../hooks/useWorkbench';
import SampleLine from './SampleLine';

export default function SamplePanel({ wb }: { wb: Workbench }) {
  const confirmed = wb.project.glyphs;
  return (
    <div>
      <div className="section-title">样句（按字宽 advance 推进）</div>
      <div className="field">
        <label>可用字符：{confirmed.map((g) => g.name).join(' ')}</label>
        <input value={wb.sampleText} onChange={(e) => wb.setSampleText(e.target.value)} />
      </div>

      <div className="check-card pass">
        <h4>小号预览（高 36px）——检查小孔是否被填死</h4>
        <div style={{ overflowX: 'auto' }}>
          <SampleLine glyphs={confirmed} text={wb.sampleText} height={36} />
        </div>
      </div>

      <div className="check-card pass">
        <h4>放大预览（高 160px）——检查边缘与孔洞，折线此时须重新细分</h4>
        <div style={{ overflowX: 'auto' }}>
          <SampleLine glyphs={confirmed} text={wb.sampleText} height={160} />
        </div>
      </div>

      <div style={{ color: 'var(--muted)', fontSize: 11, lineHeight: 1.7 }}>
        排版规则：每个字形占用自身 advance 宽度，相邻字不按图形包围盒紧拼；
        负边距下笔画会伸出推进框并与邻字交叠。当前显示的是“已确认版本”，
        草稿需点击顶部“确认版本”后才会反映到样句。
      </div>
    </div>
  );
}
