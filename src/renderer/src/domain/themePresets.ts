import { DEFAULT_THEME_PALETTE } from '../../../shared/constants'
import { normalizeThemeAppearance } from '../../../shared/normalizers/theme'

function theme(zh: string, en: string, color: string, base: string, mode: 'light' | 'dark' = 'light') {
  const appearance = normalizeThemeAppearance({ base, mode })
  return { zh, en, palette: { ...DEFAULT_THEME_PALETTE, color, appearance } }
}

const defaultTheme = theme('移山', 'Yishan', '#168f83', '#f8f9fa')
export const defaultThemeTemplate = defaultTheme.palette

export const themeGroups = [
  { zh: '东方山水', en: 'Ink & landscape', items: [
    theme('宣纸', 'Rice paper', '#88704c', '#f7f5ef'),
    theme('朱墙', 'Red walls', '#ae3427', '#faf2df'),
    theme('青瓷', 'Celadon', '#397c82', '#f2f7f7'),
    theme('远山', 'Mountain', '#5478a7', '#f3f5f8'),
    theme('石青', 'Azurite', '#176094', '#f5f3e7'),
    theme('漆金', 'Lacquer', '#eac173', '#211b1a', 'dark')
  ] },
  { zh: '雾面静物', en: 'Muted still life', items: [
    theme('陶土', 'Clay', '#984f40', '#f5eee9'),
    theme('灰杏', 'Oat', '#886242', '#f1eee7'),
    theme('苔原', 'Moss', '#596840', '#eff0e9'),
    theme('烟蓝', 'Haze', '#486678', '#e9edf0'),
    theme('藕粉', 'Lotus', '#8b5466', '#f3eded'),
    theme('藤花', 'Lilac', '#7552b3', '#f4f0fc')
  ] },
  { zh: '古典居室', en: 'Heritage interiors', items: [
    theme('橡木', 'Oak', '#855129', '#faf2e3'),
    theme('松石', 'Pine', '#32806b', '#f3f7f5'),
    theme('蔷薇', 'Rose', '#a73e6b', '#fdf0f5'),
    theme('靛绒', 'Velvet', '#503e85', '#f5f1eb'),
    theme('杏茶', 'Apricot', '#af591b', '#fff3e3'),
    theme('琥珀', 'Amber', '#f6c365', '#282119', 'dark')
  ] },
  { zh: '明快几何', en: 'Clear geometry', items: [
    defaultTheme,
    theme('海盐', 'Lagoon', '#00769b', '#eaf7fb'),
    theme('石墨', 'Graphite', '#424242', '#f7f7f7'),
    theme('晴橙', 'Citrus', '#d24e0a', '#fff9e9'),
    theme('电蓝', 'Cobalt', '#214dea', '#f3f6ff'),
    theme('银灰', 'Silver', '#c4cedb', '#15171b', 'dark')
  ] },
  { zh: '夜色微光', en: 'After dark', items: [
    theme('暮色', 'Dusk', '#a5a1f5', '#202127', 'dark'),
    theme('墨夜', 'Ink', '#62c4ab', '#17191b', 'dark'),
    theme('深海', 'Abyss', '#67cafa', '#101e31', 'dark'),
    theme('夜林', 'Grove', '#a6d977', '#15231c', 'dark'),
    theme('余烬', 'Ember', '#ff9174', '#291c1b', 'dark'),
    theme('桑葚', 'Berry', '#f29bc1', '#281a29', 'dark')
  ] }
]
