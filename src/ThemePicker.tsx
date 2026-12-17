import { Check } from 'lucide-react';
import { skins, type Skin } from './themes';

export function ThemePicker({value, busy, onSelect}: {value: Skin; busy: boolean; onSelect: (skin: Skin) => void}) {
  return <div className="theme-picker">
    <div className="theme-picker-head">
      <b>界面主题</b>
      <small>切换整套视觉风格；每种主题都支持明暗模式</small>
    </div>
    <div className="theme-gallery" role="radiogroup" aria-label="界面主题">
      {skins.map(item => {
        const selected = value === item.id;
        return <button key={item.id} type="button" role="radio" aria-checked={selected}
          aria-label={`${item.name} · ${item.en}`} title={item.description} disabled={busy}
          className={`theme-card${selected ? ' active' : ''}`} onClick={() => onSelect(item.id)}>
          <span className={`theme-preview theme-preview-${item.id}`} aria-hidden="true">
            <span className="theme-preview-side"><i/><i/><i/><i/></span>
            <span className="theme-preview-main">
              <span className="theme-preview-top"><i/><i/></span>
              <span className="theme-preview-title">设备总览</span>
              <span className="theme-preview-pills"><i/><i/></span>
              <span className="theme-preview-cards"><i/><i/><i/></span>
            </span>
          </span>
          <span className="theme-card-copy">
            <span className="theme-card-head"><b>{item.name}</b><em>{item.en}</em></span>
            <small>{item.tagline}</small>
          </span>
          {selected && <span className="theme-card-check" aria-hidden="true"><Check size={13}/></span>}
        </button>;
      })}
    </div>
  </div>;
}
