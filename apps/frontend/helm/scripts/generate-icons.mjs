// Draws the console's icons and its preview picture: the brand's square on its
// ground, in the colours of @tropis/design-tokens, the same as harbor's and the
// desktop app's.
// Run: node scripts/generate-icons.mjs   (writes to public/, android/ and ios/)
// It draws with the browser of the e2e workspace:
//   pnpm --filter ./e2e exec playwright install chromium
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const root = join(import.meta.dirname, '../../../..');
const out = (path) => join(import.meta.dirname, '..', path);
const { chromium } = createRequire(join(root, 'e2e/package.json'))(
  '@playwright/test',
);

const css = readFileSync(
  join(root, 'packages/design-tokens/src/tokens.css'),
  'utf8',
);
// The first of each is the light theme's.
const token = (name) =>
  css.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`))[1];
const [ground, square, heading, body] = [
  token('background'),
  token('primary'),
  token('heading'),
  token('body'),
];

/**
 * `part`: how much of the width the square takes. A phone cuts an icon to its
 * own shape, a circle of 80% at the smallest, and the square stays inside.
 */
const icon = (part, corner = 0, behind = ground) => {
  const side = 32 * part;
  const at = (32 - side) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <rect width="32" height="32" rx="${corner}" fill="${behind}" />
  <rect x="${at}" y="${at}" width="${side}" height="${side}" rx="${side * 0.3}" fill="${square}" />
</svg>
`;
};

const preview = `
  <div style="height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:44px;background:${ground};font-family:Inter,system-ui,sans-serif;text-align:center">
    <div style="display:flex;align-items:center;gap:34px;font-size:120px;font-weight:700;letter-spacing:-0.045em;color:${heading}">
      <span style="width:112px;height:112px;border-radius:34px;background:${square}"></span>Tropis
    </div>
    <div style="font-size:40px;line-height:1.4;letter-spacing:-0.01em;color:${body}">See what happens in your product,<br>and look after its people</div>
  </div>`;

writeFileSync(out('public/favicon.svg'), icon(0.625, 7));

/** What a phone shows while the app starts. */
const splash = (width, height) => {
  const side = Math.min(width, height) * 0.2;
  return `<div style="height:100%;display:grid;place-items:center;background:${ground}"><span style="width:${side}px;height:${side}px;border-radius:${side * 0.3}px;background:${square}"></span></div>`;
};

const res = 'android/app/src/main/res';
const assets = 'ios/App/App/Assets.xcassets';
/** Android's screen densities, as a part of the plainest one. */
const densities = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
const screens = {
  mdpi: [320, 480],
  hdpi: [480, 800],
  xhdpi: [720, 1280],
  xxhdpi: [960, 1600],
  xxxhdpi: [1280, 1920],
};

const pictures = [
  ['public/pwa-192x192.png', 192, 192, icon(0.625, 7)],
  ['public/pwa-512x512.png', 512, 512, icon(0.625, 7)],
  ['public/pwa-maskable-512x512.png', 512, 512, icon(0.5)],
  ['public/apple-touch-icon.png', 180, 180, icon(0.5)],
  ['public/og-default.png', 1200, 630, preview],
  [`${assets}/AppIcon.appiconset/AppIcon-512@2x.png`, 1024, 1024, icon(0.5)],
  ...['', '-1', '-2'].map((copy) => [
    `${assets}/Splash.imageset/splash-2732x2732${copy}.png`,
    2732,
    2732,
    splash(1366, 1366),
  ]),
  [`${res}/drawable/splash.png`, 480, 320, splash(480, 320)],
  ...Object.entries(screens).flatMap(([density, [short, long]]) => [
    [
      `${res}/drawable-port-${density}/splash.png`,
      short,
      long,
      splash(short, long),
    ],
    [
      `${res}/drawable-land-${density}/splash.png`,
      long,
      short,
      splash(long, short),
    ],
  ]),
  ...Object.entries(densities).flatMap(([density, by]) => {
    const [whole, layer] = [48 * by, 108 * by];
    const at = (name) => `${res}/mipmap-${density}/${name}.png`;
    return [
      [at('ic_launcher'), whole, whole, icon(0.55, 7)],
      [at('ic_launcher_round'), whole, whole, icon(0.45, 16)],
      // Only the middle two thirds of the layer are ever shown; its ground is
      // values/ic_launcher_background.xml.
      [at('ic_launcher_foreground'), layer, layer, icon(0.34, 0, 'none')],
    ];
  }),
];
writeFileSync(
  out(`${res}/values/ic_launcher_background.xml`),
  `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">${ground.toUpperCase()}</color>
</resources>
`,
);

const browser = await chromium.launch();
const page = await browser.newPage();
for (const [path, width, height, html] of pictures) {
  await page.setViewportSize({ width, height });
  await page.setContent(
    `<style>html,body{margin:0;height:100%}svg{display:block}</style>${html}`,
  );
  await page.screenshot({ path: out(path), omitBackground: true });
  console.log(`wrote ${path}`);
}
await browser.close();
