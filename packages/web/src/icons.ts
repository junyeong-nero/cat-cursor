/**
 * Original SVG icon helpers for @pawkit/web.
 */

export function logoMarkSvg(size = 28): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 36 36" fill="none" aria-hidden="true" class="icon-logo-mark">
    <rect x="2" y="2" width="32" height="32" rx="10" fill="#0f172a"/>
    <ellipse cx="10.2" cy="14.6" rx="2.7" ry="3.5" transform="rotate(-18 10.2 14.6)" fill="#2dd4bf"/>
    <ellipse cx="15.3" cy="10.8" rx="2.5" ry="3.4" transform="rotate(-6 15.3 10.8)" fill="#2dd4bf"/>
    <ellipse cx="20.7" cy="10.8" rx="2.5" ry="3.4" transform="rotate(6 20.7 10.8)" fill="#2dd4bf"/>
    <ellipse cx="25.8" cy="14.6" rx="2.7" ry="3.5" transform="rotate(18 25.8 14.6)" fill="#2dd4bf"/>
    <path d="M18 16.6C13.6 16.6 10.5 20.2 10.9 23.7C11.2 26.2 13.3 27.6 15.6 27.1C17.1 26.8 18.9 26.8 20.4 27.1C22.7 27.6 24.8 26.2 25.1 23.7C25.5 20.2 22.4 16.6 18 16.6Z" fill="#f97316"/>
  </svg>`;
}

export function logoWordmarkSvg(): string {
  return `<span class="brand-lockup">${logoMarkSvg(28)}<span class="brand-text">PawKit</span></span>`;
}

export function pawSvg(size = 16): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <ellipse cx="5.1" cy="7.9" rx="1.9" ry="2.5" transform="rotate(-18 5.1 7.9)" fill="currentColor"/>
    <ellipse cx="8.4" cy="5.4" rx="1.8" ry="2.5" transform="rotate(-6 8.4 5.4)" fill="currentColor"/>
    <ellipse cx="11.9" cy="5.4" rx="1.8" ry="2.5" transform="rotate(6 11.9 5.4)" fill="currentColor"/>
    <ellipse cx="15.1" cy="7.9" rx="1.9" ry="2.5" transform="rotate(18 15.1 7.9)" fill="currentColor"/>
    <path d="M10 9.4C7.3 9.4 5.4 11.7 5.6 14C5.8 15.6 7.1 16.4 8.5 16.1C9.5 15.9 10.5 15.9 11.5 16.1C12.9 16.4 14.2 15.6 14.4 14C14.6 11.7 12.7 9.4 10 9.4Z" fill="currentColor"/>
  </svg>`;
}

export function windowsSvg(size = 16): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <rect x="2.5" y="2.8" width="6.7" height="6.4" rx="1" fill="currentColor"/>
    <rect x="10.8" y="2.8" width="6.7" height="6.4" rx="1" fill="currentColor"/>
    <rect x="2.5" y="10.8" width="6.7" height="6.4" rx="1" fill="currentColor"/>
    <rect x="10.8" y="10.8" width="6.7" height="6.4" rx="1" fill="currentColor"/>
  </svg>`;
}

export function macosSvg(size = 16): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M7.2 7.2V5.3C7.2 4.03 6.17 3 4.9 3C3.63 3 2.6 4.03 2.6 5.3C2.6 6.57 3.63 7.6 4.9 7.6H15.1C16.37 7.6 17.4 6.57 17.4 5.3C17.4 4.03 16.37 3 15.1 3C13.83 3 12.8 4.03 12.8 5.3V14.7C12.8 15.97 13.83 17 15.1 17C16.37 17 17.4 15.97 17.4 14.7C17.4 13.43 16.37 12.4 15.1 12.4H4.9C3.63 12.4 2.6 13.43 2.6 14.7C2.6 15.97 3.63 17 4.9 17C6.17 17 7.2 15.97 7.2 14.7V7.2Z" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
}

export function linuxSvg(size = 16): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <rect x="2.2" y="3.2" width="15.6" height="13.6" rx="2.6" stroke="currentColor" stroke-width="1.8"/>
    <path d="M6.2 8L9 10.2L6.2 12.4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M10.6 12.4H14" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
  </svg>`;
}

export function githubSvg(size = 17): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <circle cx="6.2" cy="5.2" r="2.1" stroke="currentColor" stroke-width="1.7"/>
    <circle cx="13.8" cy="5.2" r="2.1" stroke="currentColor" stroke-width="1.7"/>
    <circle cx="6.2" cy="14.8" r="2.1" stroke="currentColor" stroke-width="1.7"/>
    <path d="M6.2 7.3V12.7" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>
    <path d="M13.8 7.3V8.4C13.8 10.2 12.4 11.4 10.6 11.4H8.8C7.4 11.4 6.2 12.2 6.2 13.4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>
  </svg>`;
}

export function soundOnSvg(size = 18): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M3.2 7.6H6.2L10.3 4.2V15.8L6.2 12.4H3.2C2.65 12.4 2.2 11.95 2.2 11.4V8.6C2.2 8.05 2.65 7.6 3.2 7.6Z" fill="currentColor"/>
    <path d="M13.2 7.2C14.3 8.1 14.9 9 14.9 10C14.9 11 14.3 11.9 13.2 12.8" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>
    <path d="M15.4 5C17 6.3 17.8 8 17.8 10C17.8 12 17 13.7 15.4 15" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>
  </svg>`;
}

export function soundOffSvg(size = 18): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M3.2 7.6H6.2L10.3 4.2V15.8L6.2 12.4H3.2C2.65 12.4 2.2 11.95 2.2 11.4V8.6C2.2 8.05 2.65 7.6 3.2 7.6Z" fill="currentColor" opacity="0.55"/>
    <path d="M13.2 7.4L17.6 12.6M17.6 7.4L13.2 12.6" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"/>
  </svg>`;
}

export function playSvg(size = 16): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M6.2 4.3L16 10L6.2 15.7V4.3Z" fill="currentColor" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>
  </svg>`;
}

export function pauseSvg(size = 16): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <rect x="5" y="4.2" width="3.6" height="11.6" rx="1.1" fill="currentColor"/>
    <rect x="11.4" y="4.2" width="3.6" height="11.6" rx="1.1" fill="currentColor"/>
  </svg>`;
}

export function prevSvg(size = 16): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <rect x="4.2" y="4.5" width="2.2" height="11" rx="0.9" fill="currentColor"/>
    <path d="M15.4 4.8L8.4 10L15.4 15.2V4.8Z" fill="currentColor" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>
  </svg>`;
}

export function nextSvg(size = 16): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <rect x="13.6" y="4.5" width="2.2" height="11" rx="0.9" fill="currentColor"/>
    <path d="M4.6 4.8L11.6 10L4.6 15.2V4.8Z" fill="currentColor" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>
  </svg>`;
}

/**
 * Directional arrow rotated clockwise from North (0 deg = Up).
 */
export function dirArrowSvg(angleDeg: number, size = 14): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" aria-hidden="true" style="transform: rotate(${angleDeg}deg)">
    <path d="M8 12.6V3.6" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"/>
    <path d="M4.4 6.9L8 3.3L11.6 6.9" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
}

export function bonesSvg(size = 16): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M5.6 12.2L12.2 5.6C11.6 4.7 11.9 3.4 12.9 2.9C13.9 2.4 15.1 2.9 15.4 4C16.5 4.3 17 5.5 16.5 6.5C16 7.5 14.7 7.8 13.8 7.2L7.2 13.8C7.8 14.7 7.5 16 6.5 16.5C5.5 17 4.3 16.5 4 15.4C2.9 15.1 2.4 13.9 2.9 12.9C3.4 11.9 4.7 11.6 5.6 12.2Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>
  </svg>`;
}

export function closeSvg(size = 16): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M5.2 5.2L14.8 14.8M14.8 5.2L5.2 14.8" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>
  </svg>`;
}

export function sparkleSvg(size = 16): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M10 2.2L11.9 7.8L17.5 9.8L11.9 11.7L10 17.4L8.1 11.7L2.5 9.8L8.1 7.8L10 2.2Z" fill="currentColor"/>
  </svg>`;
}

export function copySvg(size = 15): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <rect x="7" y="6.8" width="9.5" height="10.2" rx="1.8" stroke="currentColor" stroke-width="1.7"/>
    <path d="M13 6.8V4.8C13 3.8 12.2 3 11.2 3H5.2C4.2 3 3.4 3.8 3.4 4.8V11.8C3.4 12.8 4.2 13.6 5.2 13.6H7" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>
  </svg>`;
}

export function checkSvg(size = 15): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M4.2 10.6L8 14.4L15.8 6.2" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
}

export function arrowRightSvg(size = 15): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M4.2 10H15.4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
    <path d="M11 5.6L15.6 10L11 14.4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
}

export function chevronDownSvg(size = 14): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M4.2 6.2L8 10L11.8 6.2" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
}

export function fileTextSvg(size = 44): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 48 48" fill="none" aria-hidden="true">
    <path d="M11 6.5C11 5.1 12.1 4 13.5 4H29L37.5 12.5V41.5C37.5 42.9 36.4 44 35 44H13.5C12.1 44 11 42.9 11 41.5V6.5Z" fill="#f6f6f3" stroke="#050505" stroke-width="2" stroke-linejoin="round"/>
    <path d="M29 4V10.5C29 11.6 29.9 12.5 31 12.5H37.5" fill="#eaeaea"/>
    <path d="M29 4V10.5C29 11.6 29.9 12.5 31 12.5H37.5" stroke="#050505" stroke-width="2" stroke-linejoin="round"/>
    <path d="M16.5 21H31.5M16.5 27H31.5M16.5 33H25.5" stroke="#4c4c4a" stroke-width="2" stroke-linecap="round"/>
    <circle cx="30.5" cy="33" r="2.2" fill="#e9b53a"/>
  </svg>`;
}

export function folderSvg(size = 44): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 48 48" fill="none" aria-hidden="true">
    <path d="M6 12.5C6 10.6 7.6 9 9.5 9H18.4C19.5 9 20.5 9.5 21.2 10.4L23.4 13H38.5C40.4 13 42 14.6 42 16.5V37.5C42 39.4 40.4 41 38.5 41H9.5C7.6 41 6 39.4 6 37.5V12.5Z" fill="#e9b53a" stroke="#050505" stroke-width="2" stroke-linejoin="round"/>
    <path d="M6 18.5H42" stroke="#050505" stroke-width="1.8" opacity="0.22"/>
    <path d="M24 23.2L25.4 26.8L29.1 28.1L25.4 29.4L24 33L22.6 29.4L18.9 28.1L22.6 26.8L24 23.2Z" fill="#050505"/>
  </svg>`;
}
