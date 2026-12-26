import { createContext } from 'react';
import type { Settings, Theme } from './api';

export const skins = [
  {id:'glass', name:'液态玻璃', tagline:'三人横幅 · 透明磨砂'},
  {id:'expo', name:'云端世博', tagline:'空中展馆 · 珐琅仪表'},
  {id:'night', name:'午夜航线', tagline:'夜航飞艇 · 黄铜刻度'},
] as const;
export type Skin = typeof skins[number]['id'];
export const ActiveSkin = createContext<Skin>('glass');

export function activeTheme(settings: Settings): Theme {
  const {appearance} = settings;
  return appearance.skin === 'glass' ? settings.theme : appearance[appearance.skin];
}

export function withTheme(settings: Settings, theme: Theme): Settings {
  const {appearance} = settings;
  return appearance.skin === 'glass' ? {...settings, theme}
    : {...settings, appearance:{...appearance, [appearance.skin]:theme}};
}
