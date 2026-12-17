import * as Alert from '@radix-ui/react-alert-dialog';
import { Check, Palette } from 'lucide-react';
import type { Settings, Theme } from './api';
import { activeTheme, skins, withTheme } from './themes';
import './ThemePicker.css';

export function ThemePicker({value, busy, save}: {
  value: Settings; busy: boolean; save: (settings: Settings) => void;
}) {
  const { appearance } = value;
  const current = skins.find(item => item.id === appearance.skin)!;
  return <div className="theme-row">
    <label htmlFor="theme-mode">主题<small>选择应用配色</small></label>
    <div className="theme-controls">
      <Alert.Root>
        <Alert.Trigger className="button theme-trigger" aria-label="界面主题" disabled={busy}>
          <Palette size={14}/>{current.name}
        </Alert.Trigger>
        <Alert.Portal>
          <Alert.Overlay className="overlay"/>
          <Alert.Content className="dialog theme-picker">
            <Alert.Title>界面主题</Alert.Title>
            <Alert.Description>选择后立即应用。每套主题会单独记住深色、浅色或跟随系统的设置。</Alert.Description>
            <div className="theme-gallery">
              {skins.map(item => {
                const selected = item.id === appearance.skin;
                return <Alert.Action key={item.id} className="theme-card" aria-pressed={selected}
                  aria-label={item.name} disabled={busy} onClick={() => {
                    if (!selected) save({...value, appearance:{...appearance, skin:item.id}});
                  }}>
                  <span className={'theme-preview ' + item.id} aria-hidden="true"/>
                  <b>{item.name}{selected && <Check size={16}/>}</b>
                  <small>{item.tagline}</small>
                </Alert.Action>;
              })}
            </div>
            <div className="row end"><Alert.Cancel className="button">取消</Alert.Cancel></div>
          </Alert.Content>
        </Alert.Portal>
      </Alert.Root>
      <select id="theme-mode" aria-label="主题" disabled={busy} value={activeTheme(value)}
        onChange={event => save(withTheme(value, event.target.value as Theme))}>
        <option value="dark">深色</option><option value="light">浅色</option><option value="system">跟随系统</option>
      </select>
    </div>
  </div>;
}
