import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildNativeMermaidConfig,
  renderWithBeautifulMermaid,
  supportsBeautifulMermaid,
} from './mermaid-beautiful.ts';
import {
  clearMermaidSvgCache,
  peekMermaidSvg,
  renderMermaidCached,
  setMermaidRenderStyle,
} from './mermaid-lazy.ts';

test('supportsBeautifulMermaid 准确识别支持的 6 类图表与需降级的图表', () => {
  assert.equal(supportsBeautifulMermaid('flowchart TD\n  A --> B'), true);
  assert.equal(supportsBeautifulMermaid('%% 注释\ngraph LR\n  A --> B'), true);
  assert.equal(supportsBeautifulMermaid('sequenceDiagram\n  Alice->>Bob: Hi'), true);
  assert.equal(supportsBeautifulMermaid('stateDiagram-v2\n  [*] --> Active'), true);
  assert.equal(supportsBeautifulMermaid('classDiagram\n  Animal <|-- Duck'), true);
  assert.equal(supportsBeautifulMermaid('erDiagram\n  USER ||--o{ ORDER : places'), true);
  assert.equal(supportsBeautifulMermaid('xychart-beta\n  x-axis [a, b]\n  bar [1, 2]'), true);

  // 不支持的图表类型 -> 直接走原生 Mermaid v11 降级
  assert.equal(supportsBeautifulMermaid('gantt\n  title Demo'), false);
  assert.equal(supportsBeautifulMermaid('pie\n  "A" : 40'), false);
  assert.equal(supportsBeautifulMermaid('mindmap\n  root((中心))'), false);
  assert.equal(supportsBeautifulMermaid('timeline\n  2026 : Release'), false);

  // 含 YAML frontmatter / v11 shape 语法 / click 交互回调 -> 走原生 Mermaid v11
  assert.equal(supportsBeautifulMermaid('---\nconfig:\n  theme: dark\n---\nflowchart TD\n  A-->B'), false);
  assert.equal(supportsBeautifulMermaid('flowchart TD\n  A@{ shape: cyl, label: "DB" }'), false);
  assert.equal(supportsBeautifulMermaid('flowchart TD\n  A --> B\n  click A "https://example.com"'), false);
});

test('renderWithBeautifulMermaid 生成柔和现代卡片风自包含 SVG（无 color-mix 与外链字体）', async () => {
  const code = `flowchart TD
    A[Markdown 文档] --> B{Beautiful Mermaid 是否支持}
    B -->|支持| C[柔和渲染]
    B -->|不支持| D[原生降级]
  `;
  const lightSvg = await renderWithBeautifulMermaid('default', code, 'soft');
  assert.match(lightSvg, /^<svg /);
  assert.match(lightSvg, /rx="12" ry="12"/);
  assert.match(lightSvg, /stroke-dasharray="4 3"/);
  assert.match(lightSvg, /<path class="edge"/);
  assert.doesNotMatch(lightSvg, /color-mix\(/);
  assert.doesNotMatch(lightSvg, /fonts\.googleapis\.com/);

  const darkSvg = await renderWithBeautifulMermaid('dark', code, 'soft');
  assert.match(darkSvg, /^<svg /);
  assert.doesNotMatch(darkSvg, /color-mix\(/);

  // sharp 离线模式同样零 color-mix()，且在剥离 <svg style="..."> 后 <style> 块内仍完整保留根颜色变量
  const sharpSvg = await renderWithBeautifulMermaid('default', code, 'sharp');
  assert.doesNotMatch(sharpSvg, /color-mix\(/);
  const stripped = sharpSvg.replace(/<svg([^>]*)\s+style="[^"]*"/, '<svg$1');
  assert.match(stripped, /--bg:\s*#FFFFFF;/);
  assert.match(stripped, /--fg:\s*#27272A;/);
});

test('renderMermaidCached 按风格隔离缓存并成功走 Beautiful Mermaid 通道', async () => {
  clearMermaidSvgCache();
  const code = 'flowchart TD\n  Start[开始] --> End[结束]';

  setMermaidRenderStyle('soft');
  const softRes = await renderMermaidCached('default', code);
  assert.equal(softRes.error, null);
  assert.ok(softRes.svg?.includes('rx="12" ry="12"'));
  assert.ok(peekMermaidSvg('default', code, 'soft')?.svg);
  assert.equal(peekMermaidSvg('default', code, 'sharp'), undefined);

  setMermaidRenderStyle('sharp');
  const sharpRes = await renderMermaidCached('default', code);
  assert.equal(sharpRes.error, null);
  assert.ok(sharpRes.svg?.includes('rx="0" ry="0"'));

  setMermaidRenderStyle('soft');
});

test('buildNativeMermaidConfig 在 soft 降级时注入同色系主题变量，native 模式保持原版', () => {
  const softLight = buildNativeMermaidConfig('default', 'soft');
  assert.equal(softLight.theme, 'base');
  assert.ok(softLight.themeVariables);

  const nativeLight = buildNativeMermaidConfig('default', 'native');
  assert.equal(nativeLight.theme, 'default');
  assert.equal(nativeLight.themeVariables, undefined);
});
