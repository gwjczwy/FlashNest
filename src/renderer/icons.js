/* global window */
(function () {
  'use strict';

  const PATHS = {
    home: '<path d="M3 10.8 12 3.2l9 7.6"/><path d="M5.2 9.4V20a1 1 0 0 0 1 1h4V15h3.6v6h4a1 1 0 0 0 1-1V9.4"/>',
    grid: '<rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2"/><rect x="13.5" y="13.5" width="7" height="7" rx="2"/>',
    compass: '<circle cx="12" cy="12" r="9"/><path d="m15.6 8.4-2.1 5.1-5.1 2.1 2.1-5.1 5.1-2.1Z"/>',
    settings: '<path d="M4 7h7M15 7h5M4 12h2M10 12h10M4 17h9M17 17h3"/><circle cx="13" cy="7" r="2"/><circle cx="8" cy="12" r="2"/><circle cx="15" cy="17" r="2"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.6-3.6"/>',
    link: '<path d="M10.5 13.5a4 4 0 0 0 5.7 0l2.6-2.6a4 4 0 0 0-5.7-5.7l-1.3 1.3"/><path d="M13.5 10.5a4 4 0 0 0-5.7 0l-2.6 2.6a4 4 0 0 0 5.7 5.7l1.3-1.3"/>',
    play: '<path d="M8 5.2v13.6a.6.6 0 0 0 .9.5l11-6.8a.6.6 0 0 0 0-1l-11-6.8a.6.6 0 0 0-.9.5Z"/>',
    pause: '<rect x="6" y="4.5" width="4" height="15" rx="1"/><rect x="14" y="4.5" width="4" height="15" rx="1"/>',
    download: '<path d="M12 3.5v11"/><path d="m7.6 10.4 4.4 4.4 4.4-4.4"/><path d="M4 17.5v1.8A1.2 1.2 0 0 0 5.2 20.5h13.6a1.2 1.2 0 0 0 1.2-1.2v-1.8"/>',
    upload: '<path d="M12 15V4"/><path d="m7.6 8.4 4.4-4.4 4.4 4.4"/><path d="M4 17.5v1.8A1.2 1.2 0 0 0 5.2 20.5h13.6a1.2 1.2 0 0 0 1.2-1.2v-1.8"/>',
    external: '<path d="M13.5 4.5H20v6.5"/><path d="M20 4.5 10.5 14"/><path d="M9 6H5.5A1.5 1.5 0 0 0 4 7.5v11A1.5 1.5 0 0 0 5.5 20h11a1.5 1.5 0 0 0 1.5-1.5V15"/>',
    folder: '<path d="M3.5 7.5A1.5 1.5 0 0 1 5 6h4.2l2 2.4H19a1.5 1.5 0 0 1 1.5 1.5v7.6A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5v-10Z"/>',
    trash: '<path d="M4 7h16"/><path d="M9.5 7V4.8A.8.8 0 0 1 10.3 4h3.4a.8.8 0 0 1 .8.8V7"/><path d="M6.5 7 7.3 19a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4L17.5 7"/><path d="M10 11v5.5M14 11v5.5"/>',
    heart: '<path d="M12 20.2s-7.8-4.7-7.8-10.3A4.4 4.4 0 0 1 12 7.2a4.4 4.4 0 0 1 7.8 2.7c0 5.6-7.8 10.3-7.8 10.3Z"/>',
    more: '<circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none"/>',
    close: '<path d="m6 6 12 12M18 6 6 18"/>',
    chevronLeft: '<path d="m14.5 5.5-6.5 6.5 6.5 6.5"/>',
    chevronRight: '<path d="m9.5 5.5 6.5 6.5-6.5 6.5"/>',
    chevronDown: '<path d="m5.5 9 6.5 6.5L18.5 9"/>',
    refresh: '<path d="M20 11.5A8 8 0 0 0 6.2 6.2L4 8.5"/><path d="M4 4.5v4h4"/><path d="M4 12.5a8 8 0 0 0 13.8 5.3L20 15.5"/><path d="M20 19.5v-4h-4"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c2.6 2.4 4 5.6 4 9s-1.4 6.6-4 9c-2.6-2.4-4-5.6-4-9s1.4-6.6 4-9Z"/>',
    radar: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><path d="m12 12 6.2-6.2"/>',
    scan: '<path d="M4 8.5V5.5A1.5 1.5 0 0 1 5.5 4h3"/><path d="M15.5 4h3A1.5 1.5 0 0 1 20 5.5v3"/><path d="M20 15.5v3a1.5 1.5 0 0 1-1.5 1.5h-3"/><path d="M8.5 20h-3A1.5 1.5 0 0 1 4 18.5v-3"/><path d="M4 12h16"/>',
    shield: '<path d="M12 3.2 19.5 6v5.4c0 4.6-3 7.8-7.5 9.4-4.5-1.6-7.5-4.8-7.5-9.4V6L12 3.2Z"/><path d="m8.8 11.8 2.2 2.2 4.2-4.3"/>',
    sparkles: '<path d="m11 3.6 1.7 4.5 4.5 1.7-4.5 1.7L11 16l-1.7-4.5-4.5-1.7 4.5-1.7L11 3.6Z"/><path d="m18.2 14.2.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2Z"/>',
    check: '<path d="m5 12.5 4.4 4.4L19 6.8"/>',
    checkCircle: '<circle cx="12" cy="12" r="9"/><path d="m8.2 12.3 2.5 2.5 5.1-5.2"/>',
    alert: '<path d="M10.3 4.4 2.7 17.6A1.5 1.5 0 0 0 4 19.9h16a1.5 1.5 0 0 0 1.3-2.3L13.7 4.4a2 2 0 0 0-3.4 0Z"/><path d="M12 9.2v4.6"/><circle cx="12" cy="16.6" r=".9" fill="currentColor" stroke="none"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.2"/><circle cx="12" cy="7.8" r=".9" fill="currentColor" stroke="none"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7.2V12l3.2 2"/>',
    monitor: '<rect x="3" y="4.5" width="18" height="12.5" rx="2"/><path d="M8.5 20.5h7M12 17v3.5"/>',
    zap: '<path d="M13.2 2.8 4.6 13.4h6.1l-.9 7.8 8.6-10.6h-6.1l.9-7.8Z"/>',
    flame: '<path d="M12 21c3.8 0 6.5-2.5 6.5-6.2 0-2.6-1.3-4.7-3.4-6.4-.5 1.5-1.3 2.5-2.3 3.2.2-2.6-.9-5.2-3.6-7.1.2 2.8-1 4.4-2.1 6.1-.8 1.3-1.6 2.6-1.6 4.2C5.5 18.5 8.2 21 12 21Z"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    edit: '<path d="M4 20h4.2L19.4 8.8a1.8 1.8 0 0 0 0-2.5l-1.7-1.7a1.8 1.8 0 0 0-2.5 0L4 15.8V20Z"/><path d="m13.8 6 4.2 4.2"/>',
    lock: '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>',
    wifi: '<path d="M4 9.5a12 12 0 0 1 16 0"/><path d="M7 13a7.6 7.6 0 0 1 10 0"/><path d="M9.8 16.3a3.4 3.4 0 0 1 4.4 0"/><circle cx="12" cy="19.3" r=".9" fill="currentColor" stroke="none"/>',
    arrowRight: '<path d="M4.5 12h15"/><path d="m13.5 6 6 6-6 6"/>',
    arrowLeft: '<path d="M19.5 12h-15"/><path d="m10.5 6-6 6 6 6"/>',
    save: '<path d="M5 4.5h11l3 3V19a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5.5a1 1 0 0 1 1-1Z"/><path d="M7.5 4.5v5h8v-5"/><rect x="7.5" y="13" width="8" height="7" rx=".6"/>',
    archive: '<rect x="3.5" y="4" width="17" height="5" rx="1.5"/><path d="M5 9v9.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V9"/><path d="M10 13h4"/>',
    list: '<path d="M8 6h12M8 12h12M8 18h12"/><circle cx="4" cy="6" r="1" fill="currentColor" stroke="none"/><circle cx="4" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="4" cy="18" r="1" fill="currentColor" stroke="none"/>',
    copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5v-2a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2"/>',
    gift: '<rect x="4" y="8.5" width="16" height="4" rx="1"/><path d="M5.5 12.5V19a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-6.5"/><path d="M12 8.5V20"/><path d="M12 8.5H8.4a2 2 0 1 1 0-4c2.3 0 3.6 4 3.6 4Zm0 0h3.6a2 2 0 1 0 0-4c-2.3 0-3.6 4-3.6 4Z"/>',
    wechat: '<path d="M9.4 4.5c-3.6 0-6.4 2.4-6.4 5.3 0 1.7.9 3.2 2.4 4.1l-.6 2.4 2.7-1.4c.6.1 1.2.2 1.9.2 3.5 0 6.4-2.4 6.4-5.3S12.9 4.5 9.4 4.5Z"/><path d="M14.8 8.6c3.2.3 5.6 2.4 5.6 5 0 1.4-.7 2.6-1.8 3.5l.5 2-2.2-1.1c-.6.2-1.2.2-1.9.2-2 0-3.7-.8-4.8-2"/>',
    book: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15.5H6.5A2.5 2.5 0 0 0 4 21V5.5Z"/><path d="M4 18.5A2.5 2.5 0 0 1 6.5 16H20"/><path d="M8 7.5h8M8 11h5"/>',
  };

  window.FN_ICONS = PATHS;
  window.icon = function icon(name, size, className) {
    const s = size || 20;
    const p = PATHS[name] || PATHS.info;
    return `<svg class="ico ${className || ''}" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
  };
})();
