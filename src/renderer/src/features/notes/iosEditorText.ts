// The editor runs inside WKWebView, outside the desktop React language provider.
export function editorText(chinese: string, english: string): string {
  const language = document.documentElement.lang || navigator.language
  return language.toLowerCase().startsWith('zh') ? chinese : english
}
