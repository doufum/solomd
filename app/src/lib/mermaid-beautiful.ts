/**
 * Beautiful Mermaid 双引擎路由与柔和现代主题适配层。
 *
 * 设计目标：
 * 1. 懒加载 beautiful-mermaid（不阻塞冷启动首屏 chunk）；
 * 2. 支持的 6 类图表（flowchart/graph、stateDiagram、sequenceDiagram、classDiagram、
 *    erDiagram、xychart）默认走改造后的柔和现代卡片风（style: 'soft'）；
 * 3. 不支持的图表（gantt、mindmap、pie、timeline、gitGraph 等）或含交互指令/新语法的图表
 *    自动平滑降级到原生 Mermaid v11，并注入同色系柔和 themeVariables 避免画风割裂；
 * 4. 所有颜色均以标准 Hex 内联在 SVG 内部，零外部 CSS 变量与 color-mix() 依赖，
 *    确保 Safari 15 WKWebView 及 PNG/HTML/PDF 离线导出完全一致。
 */

export type MermaidRenderStyle = 'soft' | 'sharp' | 'native';
export type MermaidThemeName = 'dark' | 'default';

let currentMermaidRenderStyle: MermaidRenderStyle = 'soft';

export function getMermaidRenderStyle(): MermaidRenderStyle {
  return currentMermaidRenderStyle;
}

export function setMermaidRenderStyle(style: MermaidRenderStyle): void {
  if (style === 'soft' || style === 'sharp' || style === 'native') {
    currentMermaidRenderStyle = style;
  }
}

export function isMermaidRenderStyle(v: unknown): v is MermaidRenderStyle {
  return v === 'soft' || v === 'sharp' || v === 'native';
}

type BeautifulMermaidModule = typeof import('beautiful-mermaid');
let bmLoading: Promise<BeautifulMermaidModule> | null = null;

function loadBeautifulMermaid(): Promise<BeautifulMermaidModule> {
  if (!bmLoading) bmLoading = import('beautiful-mermaid');
  return bmLoading;
}

/**
 * 检测给定 Mermaid 源码是否适合交由 Beautiful Mermaid 渲染。
 * 返回 false 时将直接走 SoloMD 原生 Mermaid v11 引擎。
 */
export function supportsBeautifulMermaid(code: string): boolean {
  const trimmed = code.trim();
  if (!trimmed) return false;

  // 带 YAML frontmatter 配置块（如 --- config: ... ---）交给原生 Mermaid 完整解析
  if (trimmed.startsWith('---')) return false;

  // 包含 Mermaid v11 扩展节点形状语法（A@{ shape: ... }）或点击交互回调时走原生引擎以保留完整交互
  if (/@\{\s*shape\s*:/.test(trimmed)) return false;
  if (/^\s*click\s+\S+/m.test(trimmed)) return false;

  const lines = trimmed
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('%%'));

  if (lines.length === 0) return false;
  const firstLine = lines[0]!.split(';')[0]?.trim() ?? '';

  return (
    /^(?:flowchart|graph)\s+(?:TD|TB|LR|BT|RL)\b/i.test(firstLine) ||
    /^stateDiagram(?:-v2)?\s*$/i.test(firstLine) ||
    /^sequenceDiagram\s*$/i.test(firstLine) ||
    /^classDiagram\s*$/i.test(firstLine) ||
    /^erDiagram\s*$/i.test(firstLine) ||
    /^xychart(?:-beta)?\b/i.test(firstLine)
  );
}

/**
 * 使用本地改造版 Beautiful Mermaid 渲染自包含 SVG。
 * `transparent: true` 让预览自动融入 SoloMD 的任意主题纸张底色（亮色/暗色/护眼绿/Solarized 等），
 * 导出 PNG 时则由 `mermaid-export.ts` 填充对应明暗背景色。
 */
export async function renderWithBeautifulMermaid(
  theme: MermaidThemeName,
  code: string,
  style: 'soft' | 'sharp',
): Promise<string> {
  const bm = await loadBeautifulMermaid();
  const isDark = theme === 'dark';

  if (style === 'soft') {
    const palette = isDark ? bm.THEMES['soft-dark'] : bm.THEMES['soft-light'];
    return bm.renderMermaidSVG(code, {
      ...palette,
      style: 'soft',
      decisionStyle: 'dashed-card',
      edgeRadius: 10,
      embedFonts: false,
      transparent: true,
    });
  }

  const palette = isDark ? bm.THEMES['zinc-dark'] : bm.THEMES['zinc-light'];
  return bm.renderMermaidSVG(code, {
    ...palette,
    style: 'sharp',
    embedFonts: false,
    transparent: true,
  });
}

interface SoftNativeCssTokens {
  clusterFill: string
  clusterStroke: string
  lineColor: string
  lineWidth: string
  labelFill: string
  labelStroke: string
  labelText: string
  pieStroke: string
  pieStrokeWidth: string
}

/** 统一生成原生 Mermaid v11 柔和模式内联 CSS（消除亮/暗双分支重复） */
function buildSoftNativeThemeCss(tk: SoftNativeCssTokens): string {
  return `
    .node rect, .node polygon, .basic.label-container { rx: 12px; ry: 12px; stroke-width: 1.2px; }
    .cluster rect { rx: 14px; ry: 14px; fill: ${tk.clusterFill} !important; stroke: ${tk.clusterStroke} !important; stroke-width: 1.15px !important; }
    .edgePath .path, .flowchart-link { stroke: ${tk.lineColor} !important; stroke-width: ${tk.lineWidth} !important; }
    .edgeLabel .labelBkg { background-color: transparent !important; border: none !important; padding: 0 !important; }
    .edgeLabel span.edgeLabel:not(:empty) { display: inline-block; background-color: ${tk.labelFill} !important; border: 1px solid ${tk.labelStroke}; border-radius: 999px; padding: 2px 10px; color: ${tk.labelText} !important; font-size: 11px !important; font-weight: 500 !important; }
    .edgeLabel rect { rx: 10px; ry: 10px; fill: ${tk.labelFill} !important; stroke: ${tk.labelStroke} !important; stroke-width: 1px !important; }
    .edgeLabel p { margin: 0 !important; color: ${tk.labelText} !important; font-size: 11px !important; font-weight: 500 !important; }
    .section-root rect, .mindmap-node rect { rx: 12px; ry: 12px; }
    .task { rx: 6px; ry: 6px; }
    .pieCircle { stroke: ${tk.pieStroke} !important; stroke-width: ${tk.pieStrokeWidth} !important; }
  `.trim();
}

/**
 * 为原生 Mermaid v11 构建初始化配置：
 * - 当渲染风格为 'soft' 且降级到原生 Mermaid（如 gantt / pie / mindmap / timeline /
 *   gitGraph 或含 click/frontmatter 的 flowchart）时，通过统一的 Pastel 主题变量 +
 *   themeCSS 将圆角卡片、柔和低饱和色板、胶囊标签、细腻线条与字体栈完全拉齐到与
 *   Beautiful Mermaid 柔和模式一致的视觉体系；
 * - 当渲染风格为 'native' 时，严格保持 SoloMD 原版默认行为。
 */
export function buildNativeMermaidConfig(
  theme: MermaidThemeName,
  style: MermaidRenderStyle,
): Record<string, unknown> {
  const base: Record<string, unknown> = {
    startOnLoad: false,
    securityLevel: 'strict',
  };

  if (style !== 'soft') {
    return { ...base, theme };
  }

  const isDark = theme === 'dark';
  const fontFamily =
    "Inter, -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif";
  const flowchart = {
    curve: 'basis',
    nodeSpacing: 36,
    rankSpacing: 52,
    padding: 16,
  };

  if (isDark) {
    return {
      ...base,
      theme: 'base',
      fontFamily,
      flowchart,
      themeVariables: {
        darkMode: true,
        background: '#161B22',
        primaryColor: '#1F2D42',
        primaryTextColor: '#E2E8F0',
        primaryBorderColor: '#3D6299',
        secondaryColor: '#1A2638',
        secondaryTextColor: '#CBD5E1',
        secondaryBorderColor: '#35527A',
        tertiaryColor: '#1B222D',
        tertiaryTextColor: '#CBD5E1',
        tertiaryBorderColor: '#334155',
        lineColor: '#64748B',
        textColor: '#E2E8F0',
        mainBkg: '#1F2D42',
        nodeBorder: '#3D6299',
        clusterBkg: '#1B222D',
        clusterBorder: '#334155',
        edgeLabelBackground: '#1A2638',
        fontFamily,
        fontSize: '13px',
        gridColor: '#263040',
        sectionBkgColor: '#1B222D',
        altSectionBkgColor: '#161B22',
        sectionBkgColor2: '#1B222D',
        taskBkgColor: '#243B5E',
        taskBorderColor: '#4A74B5',
        taskTextColor: '#E2E8F0',
        taskTextOutsideColor: '#CBD5E1',
        activeTaskBkgColor: '#1E4638',
        activeTaskBorderColor: '#3B8A6B',
        doneTaskBkgColor: '#253142',
        doneTaskBorderColor: '#475569',
        critBkgColor: '#4C252B',
        critBorderColor: '#B5525C',
        todayLineColor: '#60A5FA',
        pie1: '#3B66A8',
        pie2: '#2E7D63',
        pie3: '#A87932',
        pie4: '#6E56A8',
        pie5: '#A84E5A',
        pie6: '#2E7C8F',
        pie7: '#5A7838',
        pie8: '#64748B',
        pieTitleTextColor: '#E2E8F0',
        pieSectionTextColor: '#F8FAFC',
        pieLegendTextColor: '#CBD5E1',
        pieStrokeColor: '#161B22',
        pieOuterStrokeColor: '#334155',
        cScale0: '#1F2D42',
        cScale1: '#1B3830',
        cScale2: '#3B301E',
        cScale3: '#2E2547',
        cScale4: '#42222A',
        cScale5: '#1B343D',
        cScaleLabel0: '#E2E8F0',
        cScaleLabel1: '#A7F3D0',
        cScaleLabel2: '#FDE68A',
        cScaleLabel3: '#DDD6FE',
        cScaleLabel4: '#FECDD3',
        cScaleLabel5: '#A5F3FC',
      },
      themeCSS: buildSoftNativeThemeCss({
        clusterFill: '#1B222D',
        clusterStroke: '#334155',
        lineColor: '#64748B',
        lineWidth: '1.25px',
        labelFill: '#1A2638',
        labelStroke: '#35527A',
        labelText: '#93C5FD',
        pieStroke: '#161B22',
        pieStrokeWidth: '1.5px',
      }),
    };
  }

  return {
    ...base,
    theme: 'base',
    fontFamily,
    flowchart,
    themeVariables: {
      darkMode: false,
      background: '#FFFFFF',
      primaryColor: '#EAF2FF',
      primaryTextColor: '#1F2937',
      primaryBorderColor: '#A5C2F2',
      secondaryColor: '#F4F8FF',
      secondaryTextColor: '#1E508C',
      secondaryBorderColor: '#B8D1F7',
      tertiaryColor: '#F8FAFC',
      tertiaryTextColor: '#334155',
      tertiaryBorderColor: '#CBD5E1',
      lineColor: '#9CA3AF',
      textColor: '#1F2937',
      mainBkg: '#EAF2FF',
      nodeBorder: '#A5C2F2',
      clusterBkg: '#F8FAFC',
      clusterBorder: '#CBD5E1',
      edgeLabelBackground: '#F6FAFF',
      fontFamily,
      fontSize: '13px',
      gridColor: '#E2E8F0',
      sectionBkgColor: '#F8FAFC',
      altSectionBkgColor: '#FFFFFF',
      sectionBkgColor2: '#F4F8FF',
      taskBkgColor: '#DCEBFF',
      taskBorderColor: '#93B7F2',
      taskTextColor: '#1E3A5F',
      taskTextOutsideColor: '#334155',
      activeTaskBkgColor: '#DFF2E7',
      activeTaskBorderColor: '#7FC49E',
      doneTaskBkgColor: '#F1F5F9',
      doneTaskBorderColor: '#CBD5E1',
      critBkgColor: '#FDE8E8',
      critBorderColor: '#F2A2A2',
      todayLineColor: '#3B82F6',
      pie1: '#B8D4FE',
      pie2: '#B7E4CA',
      pie3: '#FCE1A8',
      pie4: '#D7C6FB',
      pie5: '#F9C4C4',
      pie6: '#B2E4EE',
      pie7: '#D5E5B0',
      pie8: '#CBD5E1',
      pieTitleTextColor: '#1F2937',
      pieSectionTextColor: '#1E293B',
      pieLegendTextColor: '#475569',
      pieStrokeColor: '#FFFFFF',
      pieOuterStrokeColor: '#E2E8F0',
      cScale0: '#EAF2FF',
      cScale1: '#DFF2E7',
      cScale2: '#FDF1D6',
      cScale3: '#EFE8FF',
      cScale4: '#FDE8E8',
      cScale5: '#E2F5F9',
      cScaleLabel0: '#1E508C',
      cScaleLabel1: '#166534',
      cScaleLabel2: '#854D0E',
      cScaleLabel3: '#5B21B6',
      cScaleLabel4: '#991B1B',
      cScaleLabel5: '#155E75',
    },
    themeCSS: buildSoftNativeThemeCss({
      clusterFill: '#F8FAFC',
      clusterStroke: '#CBD5E1',
      lineColor: '#9CA3AF',
      lineWidth: '1.2px',
      labelFill: '#F6FAFF',
      labelStroke: '#C6DCFA',
      labelText: '#1E508C',
      pieStroke: '#FFFFFF',
      pieStrokeWidth: '2px',
    }),
  };
}
