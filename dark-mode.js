/* Preferencia de tema: no depende de la sesión ni del backend. */
(() => {
  'use strict';
  const KEY = 'bolsa-theme';
  const root = document.documentElement;
  const button = document.getElementById('theme-toggle');
  if (!button) return;
  const readTheme = () => {
    try { return localStorage.getItem(KEY); } catch (_) { return null; }
  };
  const saveTheme = value => {
    try { localStorage.setItem(KEY, value); } catch (_) { /* almacenamiento deshabilitado */ }
  };
  const applyTheme = value => {
    const dark = value === 'dark';
    root.dataset.theme = dark ? 'dark' : 'light';
    button.setAttribute('aria-label', dark ? 'Activar modo claro' : 'Activar modo oscuro');
    button.setAttribute('title', dark ? 'Activar modo claro' : 'Activar modo oscuro');
    button.setAttribute('aria-pressed', String(dark));
    const themeColor = document.querySelector('meta[name="theme-color"]');
    if (themeColor) themeColor.content = dark ? '#1C192D' : '#27235B';
  };
  applyTheme(readTheme() === 'dark' ? 'dark' : 'light');
  button.addEventListener('click', () => {
    const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    saveTheme(next);
  });
})();
