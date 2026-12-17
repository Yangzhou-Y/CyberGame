export const skins = [
  {
    id: 'manga',
    name: '漫画游戏厅',
    en: 'MANGA POP',
    tagline: '粗墨线 · 硬投影 · 撞色贴纸',
    description: '高饱和、粗描边的二次元游戏厅，带对白与漫画网点。',
  },
  {
    id: 'glass',
    name: '液态玻璃',
    en: 'LIQUID GLASS',
    tagline: '通透 · 克制 · 流动高光',
    description: '苹果式液态玻璃极简：通透层板、柔和曲线与系统蓝。',
  },
  {
    id: 'aurora',
    name: '极光星云',
    en: 'AURORA MIST',
    tagline: '极光渐变 · 柔雾辉光 · 衬线标题',
    description: '深空极光与磨砂玻璃的柔和碰撞，适合夜间沉浸。',
  },
  {
    id: 'cobalt',
    name: '钴蓝纸页',
    en: 'COBALT PAPER',
    tagline: '印刷纸感 · 钴蓝朱红 · 编辑排印',
    description: '杂志式平面设计：暖纸、钴蓝与衬线字，安静而锐利。',
  },
] as const;

export type Skin = typeof skins[number]['id'];

export function isSkin(value: unknown): value is Skin {
  return typeof value === 'string' && skins.some(item => item.id === value);
}

/**
 * Native Windows title-bar colours for each theme. Every skin keeps its own
 * masthead tone in both light and dark mode, so the OS caption bar reads as
 * the top edge of the app instead of an unthemed system strip.
 */
export type WindowChrome = { caption: string; text: string; border: string; dark: boolean };
const windowChromes: Record<Skin, { light: WindowChrome; dark: WindowChrome }> = {
  manga: {
    light: { caption: '#FFF1CE', text: '#2A215E', border: '#211B57', dark: false },
    dark: { caption: '#1F1848', text: '#FFF4D6', border: '#4B417E', dark: true },
  },
  glass: {
    light: { caption: '#F2F7FF', text: '#1C2430', border: '#C9D9EC', dark: false },
    dark: { caption: '#0B1220', text: '#F5F7FA', border: '#222E44', dark: true },
  },
  aurora: {
    light: { caption: '#F2EEFF', text: '#241E4B', border: '#CFC5F2', dark: false },
    dark: { caption: '#0D0B24', text: '#F7F3FF', border: '#2B2553', dark: true },
  },
  cobalt: {
    light: { caption: '#F4F0E6', text: '#171A22', border: '#1B2238', dark: false },
    dark: { caption: '#0F131C', text: '#F3EEE0', border: '#3B4252', dark: true },
  },
};

export function windowChrome(skin: Skin, dark: boolean): WindowChrome {
  return windowChromes[skin][dark ? 'dark' : 'light'];
}
