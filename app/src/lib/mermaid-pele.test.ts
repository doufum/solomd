import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildNativeMermaidConfig,
  hasMermaidJsClickCallback,
  renderWithPele,
} from './mermaid-pele.ts';
import {
  clearMermaidSvgCache,
  peekMermaidSvg,
  renderMermaidCached,
  setMermaidRenderStyle,
} from './mermaid-lazy.ts';

test('renderWithPele 在 soft 模式下生成柔和现代自包含 SVG（圆角、开放 V 箭头、胶囊标签、零 color-mix、作用域隔离）', async () => {
  const code = `flowchart TB
    subgraph Outer["外层"]
      subgraph Inner["内层"]
        A["Markdown 文档"] --> B{"是否支持"}
      end
    end
    B -->|支持| C["柔和渲染"]
    B -->|降级| D["统一色板"]
  `;
  const lightSvg = await renderWithPele('default', code, 'soft');
  assert.match(lightSvg, /^<svg data-pele-scope="pele-soft-default"/);
  assert.match(lightSvg, /rx="12" ry="12"/);
  assert.match(lightSvg, /stroke-dasharray: 4 3/);
  // 开放式 V 型箭头（fill="none"）与胶囊边标签（stroke="#C6DCFA"）
  assert.match(lightSvg, /<path class="pele-marker"[^>]*fill="none"/);
  assert.match(lightSvg, /stroke="#C6DCFA"/);
  // 零 color-mix() 与零外链字体
  assert.doesNotMatch(lightSvg, /color-mix\(/);
  assert.doesNotMatch(lightSvg, /fonts\.googleapis\.com/);

  // 暗色模式携带独立作用域，避免同页多图 CSS 变量互相覆盖
  const darkSvg = await renderWithPele('dark', code, 'soft');
  assert.match(darkSvg, /^<svg data-pele-scope="pele-soft-dark"/);
  assert.match(darkSvg, /svg\[data-pele-scope="pele-soft-dark"\]/);
  assert.doesNotMatch(darkSvg, /color-mix\(/);

  // 模拟 DOCX/EPUB 导出剥离 <svg style="..."> 后，根颜色变量、16px 基准字号与标准 SVG rx 属性仍然完整保留
  const sharpSvg = await renderWithPele('default', code, 'sharp');
  assert.match(sharpSvg, /^<svg data-pele-scope="pele-sharp-default"/);
  assert.doesNotMatch(sharpSvg, /color-mix\(/);
  const stripped = sharpSvg.replace(/<svg([^>]*)\s+style="[^"]*"/, '<svg$1');
  assert.match(stripped, /--_bg:\s*#FFFFFF;/);
  assert.match(stripped, /--_fg:\s*#1F2328;/);
  assert.match(stripped, /font-size:\s*16px;/);
  assert.match(stripped, /rx="4" ry="4"/);
});

test('带自定义 style 的节点正确剥离 rx:var(--_r) 并写入标准 SVG rx/ry 属性', async () => {
  const styledCode = `flowchart TB
    A["主节点"] --> B["高亮节点"]
    style B fill:#E3F5EB,stroke:#7BC69B,color:#166534
  `;
  const svg = await renderWithPele('default', styledCode, 'soft');
  assert.doesNotMatch(svg, /rx\s*:\s*var\(--_r\)/);
  // 高亮节点保留自定义填充色的同时拥有标准 rx="12" ry="12"
  assert.match(svg, /<rect[^>]*rx="12" ry="12"[^>]*fill:#E3F5EB/);
});

test('hasMermaidJsClickCallback 准确区分 URL 链接与 JS 回调函数', () => {
  assert.equal(hasMermaidJsClickCallback('flowchart TD\n  A --> B\n  click A "https://example.com" "tip"'), false);
  assert.equal(hasMermaidJsClickCallback('flowchart TD\n  A --> B\n  click A href "https://example.com"'), false);
  assert.equal(hasMermaidJsClickCallback('flowchart TD\n  A --> B\n  click A myCallback "tip"'), true);
  assert.equal(hasMermaidJsClickCallback('flowchart TD\n  A --> B\n  click A call onNodeClick()'), true);
});

test('renderWithPele 原生统一支持多类图表（含 Class 泛型、ER 完整关系、Mindmap、Pie、Gantt 等）', async () => {
  const diagrams = [
    'sequenceDiagram\n  autonumber\n  Alice->>Bob: Request\n  Bob-->>Alice: Response',
    'classDiagram\n  class Cache {\n    -Map~string, string~ entries\n    +get(k) string\n  }',
    'erDiagram\n  A ||--o{ B : contains\n  B }o--|| C : hits',
    'mindmap\n  root((SoloMD))\n    Pele\n      Fast',
    'pie title 占比\n  "A" : 60\n  "B" : 40',
    'gantt\n  title 排期\n  dateFormat YYYY-MM-DD\n  section S\n  任务 :a1, 2026-12-01, 2d',
    'stateDiagram-v2\n  [*] --> Active\n  Active --> [*]',
    'timeline\n  title 里程碑\n  2026 : Pele 引擎上线',
    'gitGraph\n  commit\n  branch dev\n  commit\n  checkout main\n  merge dev',
    'xychart-beta\n  x-axis [Q1, Q2]\n  bar [10, 20]',
  ];

  for (const code of diagrams) {
    const svg = await renderWithPele('default', code, 'soft');
    assert.match(svg, /^<svg data-pele-scope="pele-soft-default"/);
    assert.doesNotMatch(svg, /color-mix\(/);
  }

  // 验证 Class 泛型正确渲染且 ER 全部关系线完整存在
  const clsSvg = await renderWithPele('default', diagrams[1]!, 'soft');
  assert.ok(clsSvg.includes('Map&lt;string, string&gt;'));
  const erSvg = await renderWithPele('default', diagrams[2]!, 'soft');
  assert.ok(erSvg.includes('contains') && erSvg.includes('hits'));
});

test('renderMermaidCached 按风格隔离缓存并保留 #600 行内粗体与 #276 未引号标签容错', async () => {
  clearMermaidSvgCache();
  const code = 'flowchart TD\n  Start[**开始** (v1)] --> End[结束]';

  setMermaidRenderStyle('soft');
  const softRes = await renderMermaidCached('default', code);
  assert.equal(softRes.error, null);
  assert.ok(softRes.svg?.includes('data-pele-scope="pele-soft-default"'));
  assert.ok(softRes.svg?.includes('rx="12" ry="12"'));
  assert.ok(peekMermaidSvg('default', code, 'soft')?.svg);
  assert.equal(peekMermaidSvg('default', code, 'sharp'), undefined);

  setMermaidRenderStyle('sharp');
  const sharpRes = await renderMermaidCached('default', code);
  assert.equal(sharpRes.error, null);
  assert.ok(sharpRes.svg?.includes('data-pele-scope="pele-sharp-default"'));
  assert.ok(sharpRes.svg?.includes('rx="4" ry="4"'));

  setMermaidRenderStyle('soft');
});

test('buildNativeMermaidConfig 在 soft 兜底时注入柔和变量，native 模式保持原版', () => {
  const softLight = buildNativeMermaidConfig('default', 'soft');
  assert.equal(softLight.theme, 'base');
  assert.ok(softLight.themeVariables);

  const nativeLight = buildNativeMermaidConfig('default', 'native');
  assert.equal(nativeLight.theme, 'default');
  assert.equal(nativeLight.themeVariables, undefined);
});
