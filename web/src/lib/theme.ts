export type Theme = 'light' | 'dark';

const KEY = 'kargo.theme';

/** Tema, html öğesindeki data-theme özelliğiyle seçilir; renkler CSS değişkenleriyle değişir. */
export function currentTheme(): Theme {
  try {
    return localStorage.getItem(KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // Depolama kapalıysa tema yalnızca bu oturum için geçerlidir
  }
}
