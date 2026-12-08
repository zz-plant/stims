type IconNode = {
  tag: 'circle' | 'path' | 'rect';
  attrs: Record<string, number | string>;
};

const ICON_NODES = {
  'arrow-left': [
    { tag: 'path', attrs: { d: 'M19 12H5' } },
    { tag: 'path', attrs: { d: 'm12 19-7-7 7-7' } },
  ],
  'arrow-right': [
    { tag: 'path', attrs: { d: 'M5 12h14' } },
    { tag: 'path', attrs: { d: 'm12 5 7 7-7 7' } },
  ],
  close: [
    { tag: 'path', attrs: { d: 'm6 6 12 12' } },
    { tag: 'path', attrs: { d: 'M18 6 6 18' } },
  ],
  bookmark: [
    {
      tag: 'path',
      attrs: {
        d: 'm19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2Z',
      },
    },
  ],
  share: [
    { tag: 'circle', attrs: { cx: 18, cy: 5, r: 3 } },
    { tag: 'circle', attrs: { cx: 6, cy: 12, r: 3 } },
    { tag: 'circle', attrs: { cx: 18, cy: 19, r: 3 } },
    { tag: 'path', attrs: { d: 'm8.6 13.5 6.8 4' } },
    { tag: 'path', attrs: { d: 'm15.4 6.5-6.8 4' } },
  ],
  upload: [
    { tag: 'path', attrs: { d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' } },
    { tag: 'path', attrs: { d: 'm17 8-5-5-5 5' } },
    { tag: 'path', attrs: { d: 'M12 3v12' } },
  ],
  download: [
    { tag: 'path', attrs: { d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' } },
    { tag: 'path', attrs: { d: 'm7 10 5 5 5-5' } },
    { tag: 'path', attrs: { d: 'M12 15V3' } },
  ],
  error: [
    { tag: 'circle', attrs: { cx: 12, cy: 12, r: 10 } },
    { tag: 'path', attrs: { d: 'm15 9-6 6' } },
    { tag: 'path', attrs: { d: 'm9 9 6 6' } },
  ],
  expand: [
    { tag: 'path', attrs: { d: 'M8 3H5a2 2 0 0 0-2 2v3' } },
    { tag: 'path', attrs: { d: 'M21 8V5a2 2 0 0 0-2-2h-3' } },
    { tag: 'path', attrs: { d: 'M3 16v3a2 2 0 0 0 2 2h3' } },
    { tag: 'path', attrs: { d: 'M16 21h3a2 2 0 0 0 2-2v-3' } },
  ],
  // Exit full screen: the expand corners turned inward, so the button shows
  // which way it goes rather than one glyph for both states.
  shrink: [
    { tag: 'path', attrs: { d: 'M8 3v3a2 2 0 0 1-2 2H3' } },
    { tag: 'path', attrs: { d: 'M21 8h-3a2 2 0 0 1-2-2V3' } },
    { tag: 'path', attrs: { d: 'M3 16h3a2 2 0 0 1 2 2v3' } },
    { tag: 'path', attrs: { d: 'M16 21v-3a2 2 0 0 1 2-2h3' } },
  ],
  gauge: [
    { tag: 'path', attrs: { d: 'M4.5 14a7.5 7.5 0 1 1 15 0' } },
    { tag: 'path', attrs: { d: 'm12 14 4-4' } },
    { tag: 'path', attrs: { d: 'M12 14h.01' } },
  ],
  info: [
    { tag: 'circle', attrs: { cx: 12, cy: 12, r: 10 } },
    { tag: 'path', attrs: { d: 'M12 16v-4' } },
    { tag: 'path', attrs: { d: 'M12 8h.01' } },
  ],
  link: [
    {
      tag: 'path',
      attrs: {
        d: 'M10.8 13.2a4.5 4.5 0 0 0 6.36 0l2.12-2.12a4.5 4.5 0 1 0-6.36-6.36L11.4 6.2',
      },
    },
    {
      tag: 'path',
      attrs: {
        d: 'M13.2 10.8a4.5 4.5 0 0 0-6.36 0l-2.12 2.12a4.5 4.5 0 1 0 6.36 6.36l1.4-1.4',
      },
    },
  ],
  megaphone: [
    { tag: 'path', attrs: { d: 'm3 11 18-5v12L3 14v-3Z' } },
    { tag: 'path', attrs: { d: 'M11.6 16.8a3 3 0 1 1-5.8-1.6' } },
  ],
  menu: [
    { tag: 'path', attrs: { d: 'M4 7h16' } },
    { tag: 'path', attrs: { d: 'M4 12h16' } },
    { tag: 'path', attrs: { d: 'M4 17h16' } },
  ],
  moon: [
    {
      tag: 'path',
      attrs: { d: 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z' },
    },
  ],
  'picture-in-picture': [
    { tag: 'rect', attrs: { x: 3, y: 5, width: 18, height: 14, rx: 2 } },
    { tag: 'rect', attrs: { x: 13, y: 13, width: 5, height: 4, rx: 0.8 } },
  ],
  pulse: [{ tag: 'path', attrs: { d: 'M3 12h4l2-5 4 10 2-5h6' } }],
  compass: [
    { tag: 'circle', attrs: { cx: 12, cy: 12, r: 9 } },
    { tag: 'path', attrs: { d: 'm15.5 8.5-2 5-5 2 2-5 5-2Z' } },
  ],
  sparkles: [
    {
      tag: 'path',
      attrs: {
        d: 'm12 3 1.25 3.75L17 8l-3.75 1.25L12 13l-1.25-3.75L7 8l3.75-1.25L12 3Z',
      },
    },
    {
      tag: 'path',
      attrs: {
        d: 'm18.5 13.5.7 2.1 2.1.7-2.1.7-.7 2.1-.7-2.1-2.1-.7 2.1-.7.7-2.1Z',
      },
    },
    {
      tag: 'path',
      attrs: {
        d: 'm5.5 14 .55 1.65 1.65.55-1.65.55-.55 1.65-.55-1.65-1.65-.55 1.65-.55.55-1.65Z',
      },
    },
  ],
  sliders: [
    { tag: 'path', attrs: { d: 'M4 6h6' } },
    { tag: 'path', attrs: { d: 'M14 6h6' } },
    { tag: 'circle', attrs: { cx: 12, cy: 6, r: 2 } },
    { tag: 'path', attrs: { d: 'M4 12h10' } },
    { tag: 'path', attrs: { d: 'M18 12h2' } },
    { tag: 'circle', attrs: { cx: 16, cy: 12, r: 2 } },
    { tag: 'path', attrs: { d: 'M4 18h2' } },
    { tag: 'path', attrs: { d: 'M10 18h10' } },
    { tag: 'circle', attrs: { cx: 8, cy: 18, r: 2 } },
  ],
  warning: [
    { tag: 'path', attrs: { d: 'm12 4 10 17H2L12 4Z' } },
    { tag: 'path', attrs: { d: 'M12 9v5' } },
    { tag: 'path', attrs: { d: 'M12 17h.01' } },
  ],
  sun: [
    { tag: 'circle', attrs: { cx: 12, cy: 12, r: 4 } },
    { tag: 'path', attrs: { d: 'M12 2.5v2.25' } },
    { tag: 'path', attrs: { d: 'M12 19.25v2.25' } },
    { tag: 'path', attrs: { d: 'm4.93 4.93 1.6 1.6' } },
    { tag: 'path', attrs: { d: 'm17.47 17.47 1.6 1.6' } },
    { tag: 'path', attrs: { d: 'M2.5 12h2.25' } },
    { tag: 'path', attrs: { d: 'M19.25 12h2.25' } },
    { tag: 'path', attrs: { d: 'm4.93 19.07 1.6-1.6' } },
    { tag: 'path', attrs: { d: 'm17.47 6.53 1.6-1.6' } },
  ],
  github: [
    {
      tag: 'path',
      attrs: {
        d: 'M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4',
      },
    },
    { tag: 'path', attrs: { d: 'M9 18c-4.51 2-5-2-7-2' } },
  ],
  spinner: [{ tag: 'path', attrs: { d: 'M21 12a9 9 0 1 1-6.219-8.56' } }],
  /* Nearby: a filled centre with a ring around it — "this one, and what
     sits next to it", distinct from shuffle's crossed arrows. */
  nearby: [
    { tag: 'circle', attrs: { cx: 12, cy: 12, r: 2.5 } },
    { tag: 'path', attrs: { d: 'M12 4.5a7.5 7.5 0 0 1 7.5 7.5' } },
    { tag: 'path', attrs: { d: 'M12 19.5A7.5 7.5 0 0 1 4.5 12' } },
  ],
  /* Stay here: a pin, matching the "pinned parameter" language the perform
     surface already uses for "held in place on purpose". */
  pin: [
    { tag: 'path', attrs: { d: 'M12 17v4' } },
    { tag: 'path', attrs: { d: 'M9 3h6l-1 6 3 3v2H7v-2l3-3-1-6Z' } },
  ],
  shuffle: [
    {
      tag: 'path',
      attrs: { d: 'M3 19h4a4 4 0 0 0 3.2-1.6l3.6-4.8A4 4 0 0 1 17 11h4' },
    },
    { tag: 'path', attrs: { d: 'm18 6 3 3-3 3' } },
    {
      tag: 'path',
      attrs: { d: 'M3 5h4a4 4 0 0 1 3.2 1.6l3.6 4.8A4 4 0 0 0 17 13h4' },
    },
    { tag: 'path', attrs: { d: 'm18 14 3 3-3 3' } },
  ],
  eye: [
    {
      tag: 'path',
      attrs: { d: 'M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z' },
    },
    { tag: 'circle', attrs: { cx: 12, cy: 12, r: 3 } },
  ],
  wand: [
    { tag: 'path', attrs: { d: 'm10 10-8 8V22h4l8-8' } },
    { tag: 'path', attrs: { d: 'm14 6 4 4' } },
    { tag: 'path', attrs: { d: 'M18 2h.01' } },
    { tag: 'path', attrs: { d: 'M22 6h.01' } },
    { tag: 'path', attrs: { d: 'M22 2h.01' } },
  ],
  pencil: [
    {
      tag: 'path',
      attrs: {
        d: 'M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z',
      },
    },
    { tag: 'path', attrs: { d: 'm15 5 4 4' } },
  ],
  video: [
    {
      tag: 'path',
      attrs: {
        d: 'm16 13 5.22 3.48a.5.5 0 0 0 .78-.42V7.94a.5.5 0 0 0-.78-.42L16 11',
      },
    },
    { tag: 'rect', attrs: { x: 2, y: 6, width: 14, height: 12, rx: 2 } },
  ],
  'volume-off': [
    { tag: 'path', attrs: { d: 'M11 5 6 9H2v6h4l5 4z' } },
    { tag: 'path', attrs: { d: 'm22 9-6 6' } },
    { tag: 'path', attrs: { d: 'm16 9 6 6' } },
  ],
  /* Transport pair for the dock's hold/release toggle. Drawn as outlines
     like every other glyph here, so the pause bars and the play wedge read
     at the same weight as the arrows beside them. */
  pause: [
    { tag: 'rect', attrs: { x: 6, y: 5, width: 4, height: 14 } },
    { tag: 'rect', attrs: { x: 14, y: 5, width: 4, height: 14 } },
  ],
  play: [{ tag: 'path', attrs: { d: 'M7 4.5v15l12-7.5z' } }],
  star: [
    {
      tag: 'path',
      attrs: {
        d: 'm12 2.75 2.95 5.94 6.55.95-4.75 4.62 1.12 6.52L12 17.7l-5.87 3.08 1.12-6.52L2.5 9.64l6.55-.95Z',
      },
    },
  ],
  'external-link': [
    { tag: 'path', attrs: { d: 'M15 3h6v6' } },
    { tag: 'path', attrs: { d: 'M10 14 21 3' } },
    {
      tag: 'path',
      attrs: {
        d: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6',
      },
    },
  ],
  'chevron-up': [{ tag: 'path', attrs: { d: 'm6 15 6-6 6 6' } }],
  grid: [
    { tag: 'rect', attrs: { x: 3, y: 3, width: 7, height: 7, rx: 1.5 } },
    { tag: 'rect', attrs: { x: 14, y: 3, width: 7, height: 7, rx: 1.5 } },
    { tag: 'rect', attrs: { x: 3, y: 14, width: 7, height: 7, rx: 1.5 } },
    { tag: 'rect', attrs: { x: 14, y: 14, width: 7, height: 7, rx: 1.5 } },
  ],
  trash: [
    { tag: 'path', attrs: { d: 'M3 6h18' } },
    { tag: 'path', attrs: { d: 'M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6' } },
    { tag: 'path', attrs: { d: 'M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2' } },
  ],
  image: [
    { tag: 'rect', attrs: { x: 3, y: 3, width: 18, height: 18, rx: 2, ry: 2 } },
    { tag: 'circle', attrs: { cx: 8.5, cy: 8.5, r: 1.5 } },
    { tag: 'path', attrs: { d: 'M21 15l-5-5L5 17' } },
  ],
  music: [
    { tag: 'path', attrs: { d: 'M9 18V5l12-2v13' } },
    { tag: 'circle', attrs: { cx: 6, cy: 18, r: 3 } },
    { tag: 'circle', attrs: { cx: 18, cy: 16, r: 3 } },
  ],
  mic: [
    {
      tag: 'rect',
      attrs: { x: 9, y: 2, width: 6, height: 11, rx: 3, ry: 3 },
    },
    { tag: 'path', attrs: { d: 'M5 10v1a7 7 0 0 0 14 0v-1' } },
    { tag: 'path', attrs: { d: 'M12 18v4' } },
  ],
  refresh: [
    { tag: 'path', attrs: { d: 'M21 12a9 9 0 1 1-2.64-6.36L21 8' } },
    { tag: 'path', attrs: { d: 'M21 3v5h-5' } },
  ],
} as const satisfies Record<string, readonly IconNode[]>;

export type UiIconName = keyof typeof ICON_NODES;

type RenderIconOptions = {
  className?: string;
  title?: string;
};

function escapeAttribute(value: string) {
  return value.replace(/[&<>"']/g, (match) => {
    switch (match) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      case "'":
        return '&#39;';
      default:
        return match;
    }
  });
}

export function renderIconSvg(
  name: UiIconName,
  options: RenderIconOptions = {},
) {
  const body = ICON_NODES[name]
    .map(
      ({ tag, attrs }) =>
        `<${tag}${Object.entries(attrs)
          .map(([key, value]) => ` ${key}="${escapeAttribute(String(value))}"`)
          .join('')} />`,
    )
    .join('');
  const className = options.className
    ? ` class="${escapeAttribute(options.className)}"`
    : '';
  const title = options.title
    ? `<title>${escapeAttribute(options.title)}</title>`
    : '';

  return `<svg${className} xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square" stroke-linejoin="miter" focusable="false" aria-hidden="true" data-icon="${escapeAttribute(name)}">${title}${body}</svg>`;
}

export function getIconNodes(name: UiIconName) {
  return ICON_NODES[name];
}
