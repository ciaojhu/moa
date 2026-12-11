// v1.3.5：全專案品牌圖示統一（靜態檢查：不得殘留舊版綠色三道資金流標誌）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const walk = (d) => fs.readdirSync(path.join(root, d), { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const SOURCES = ['index.html', 'styles.css', 'manifest.webmanifest', 'sw.js', ...walk('src'), ...walk('icons').filter((f) => f.endsWith('.svg'))];
// 舊版標誌的顏色與 SVG 路徑特徵
const OLD = [/#?1f5f4a/i, /#?9fd4bc/i, /#?f6f5f1/i, /M\s*120[ ,]+170/i, /M\s*120[ ,]+342/i, /M\s*120[ ,]+256/i, /330[ ,]+256/, /三道資金流/];

test('全專案原始碼不含舊版品牌標誌的顏色或 SVG 路徑', () => {
  const hits = [];
  for (const f of SOURCES) { const s = read(f); for (const re of OLD) if (re.test(s)) hits.push(`${f}: ${re}`); }
  assert.deepEqual(hits, []);
});

test('brand.js 使用正式 App Icon 圖片，不再以程式繪製 SVG', () => {
  const s = read('src/ui/brand.js');
  assert.match(s, /BRAND_ICON_SRC = 'icons\/icon-192\.png'/);
  assert.doesNotMatch(s, /createElementNS|<svg|viewBox|<path|fill:|stroke:/);
  for (const name of ['brandMark', 'brandLockup', 'brandBadge']) assert.match(s, new RegExp(`export function ${name}\\(`), name);
});

test('品牌圖示與 manifest、apple-touch-icon 為同一組正式圖示，且已列入預快取', () => {
  const m = JSON.parse(read('manifest.webmanifest'));
  assert.ok(m.icons.some((i) => i.src === 'icons/icon-192.png'));
  assert.match(read('index.html'), /<link rel="apple-touch-icon" href="icons\/apple-touch-icon\.png">/);
  assert.match(read('sw.js'), /'\.\/icons\/icon-192\.png'/);
  assert.ok(fs.existsSync(path.join(root, 'icons/icon-192.png')));
});

test('.brand-mark 樣式：等比例、不裁切、不另加背景／描邊／陰影', () => {
  const rule = read('styles.css').match(/\.brand-mark\s*\{([^}]*)\}/)[1];
  assert.match(rule, /aspect-ratio:\s*1\s*\/\s*1/);
  assert.match(rule, /object-fit:\s*contain/);
  assert.doesNotMatch(rule, /background|border:|outline|box-shadow|filter|object-fit:\s*cover/);
});
