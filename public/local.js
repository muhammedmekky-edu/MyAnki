(() => {
  'use strict';
  window.MyAnkiLocal = {
    read(key, fallback) {
      try {
        return JSON.parse(localStorage.getItem(`myanki.${key}`)) ?? fallback;
      } catch {
        return fallback;
      }
    },
    write(key, value) {
      try {
        localStorage.setItem(`myanki.${key}`, JSON.stringify(value));
        return true;
      } catch {
        return false;
      }
    },
  };
})();
