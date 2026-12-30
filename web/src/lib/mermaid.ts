/// <reference types="vite/client" />
import { t, uiLanguage } from './language';
import type { ThemeId } from '../types';
import katex from 'katex';
import { mathOptions } from './cardMath';
import { RenderCache } from './render-cache';

const svgCache = new RenderCache();
let releaseRenderer: number | undefined;
let renderQueue: Promise<unknown> = Promise.resolve();
let renderer: ReturnType<typeof createRenderer> | undefined;

function getThemeVariables(theme: ThemeId) {
  if (theme === 'obsidian') {
    return {
      darkMode: true,
      background: '#161928',
      primaryColor: '#1C2033',
      primaryTextColor: '#E2E6F2',
      primaryBorderColor: '#4ADE80',
      secondaryColor: '#1F2335',
      secondaryTextColor: '#E2E6F2',
      secondaryBorderColor: '#4A5170',
      tertiaryColor: '#141726',
      tertiaryTextColor: '#A6ACC4',
      tertiaryBorderColor: '#363B54',
      lineColor: '#8E96B4',
      textColor: '#E2E6F2',
      mainBkg: '#1C2033',
      nodeBorder: '#4A5170',
      clusterBkg: '#1F2335',
      clusterBorder: '#363B54',
      edgeLabelBackground: '#161928',
      actorBkg: '#1C2033',
      actorBorder: '#4ADE80',
      actorTextColor: '#E2E6F2',
      actorLineColor: '#4A5170',
      signalColor: '#A6ACC4',
      signalTextColor: '#E2E6F2',
      labelBoxBkgColor: '#1F2335',
      labelBoxBorderColor: '#363B54',
      labelTextColor: '#E2E6F2',
      noteBkgColor: '#262A3D',
      noteTextColor: '#E2E6F2',
      noteBorderColor: '#4A5170',
      fontSize: '14px',
      fontFamily: '"PingFang SC", "Microsoft YaHei UI", "Segoe UI", system-ui, sans-serif',
    };
  }
  if (theme === 'swiss') {
    return {
      darkMode: false,
      background: '#FFFFFF',
      primaryColor: '#FFFFFF',
      primaryTextColor: '#161922',
      primaryBorderColor: '#2248B8',
      secondaryColor: '#F5F6F8',
      secondaryTextColor: '#161922',
      secondaryBorderColor: '#C2C8D4',
      tertiaryColor: '#F8F9FB',
      tertiaryTextColor: '#4D5566',
      tertiaryBorderColor: '#E3E6EC',
      lineColor: '#4D5566',
      textColor: '#161922',
      mainBkg: '#FFFFFF',
      nodeBorder: '#C2C8D4',
      clusterBkg: '#F8F9FB',
      clusterBorder: '#E3E6EC',
      edgeLabelBackground: '#FFFFFF',
      actorBkg: '#FFFFFF',
      actorBorder: '#2248B8',
      actorTextColor: '#161922',
      actorLineColor: '#C2C8D4',
      signalColor: '#4D5566',
      signalTextColor: '#161922',
      noteBkgColor: '#F5F6F8',
      noteTextColor: '#161922',
      noteBorderColor: '#C2C8D4',
      fontSize: '14px',
      fontFamily: '"PingFang SC", "Microsoft YaHei UI", "Segoe UI", system-ui, sans-serif',
    };
  }
  // Default: folio (Archival Study Folio)
  return {
    darkMode: false,
    background: '#FBF9F4',
    primaryColor: '#FFFFFF',
    primaryTextColor: '#22201C',
    primaryBorderColor: '#1D5F63',
    secondaryColor: '#F3EFE7',
    secondaryTextColor: '#22201C',
    secondaryBorderColor: '#CEC5B4',
    tertiaryColor: '#F5F1E9',
    tertiaryTextColor: '#5B544A',
    tertiaryBorderColor: '#E6DFD2',
    lineColor: '#6C6459',
    textColor: '#22201C',
    mainBkg: '#FFFFFF',
    nodeBorder: '#CEC5B4',
    clusterBkg: '#F5F1E9',
    clusterBorder: '#E6DFD2',
    edgeLabelBackground: '#FBF9F4',
    actorBkg: '#FFFFFF',
    actorBorder: '#1D5F63',
    actorTextColor: '#22201C',
    actorLineColor: '#CEC5B4',
    signalColor: '#5B544A',
    signalTextColor: '#22201C',
    noteBkgColor: '#F3EFE7',
    noteTextColor: '#22201C',
    noteBorderColor: '#CEC5B4',
    fontSize: '14px',
    fontFamily: '"PingFang SC", "Microsoft YaHei UI", "Segoe UI", system-ui, sans-serif',
  };
}

export function readCurrentTheme(): ThemeId {
  const t = document.documentElement.dataset.theme;
  if (t === 'obsidian' || t === 'swiss') return t;
  return 'folio';
}

function diagramKey(code: string, theme: ThemeId) {
  return `${theme}\0${uiLanguage()}\0${code.trim()}`;
}

export function getCachedMermaidSvg(code: string, theme: ThemeId): string | null {
  return svgCache.get(diagramKey(code, theme)) ?? null;
}

export class MermaidChunkStaleError extends Error {
  constructor() {
    super('MERMAID_CHUNK_STALE');
    this.name = 'MermaidChunkStaleError';
  }
}

/**
 * Normalizes common Chinese-LLM Mermaid quirks before parsing:
 * - Typographic curly quotes (“ ”) wrapping node/edge labels -> ASCII straight quotes (" ")
 * - Full-width arrows (——>, —>) -> -->
 * - Full-width pipe edge labels (｜是｜) -> |是|
 */
function sanitizeMermaidCode(raw: string, imageLabel: string): string {
  return raw
    .trim()
    .replace(/\r\n?/g, '\n')
    .replace(/^---[ \t]*\n[\s\S]*?\n[ \t]*---[ \t]*(?:\n|$)/, '')
    .replace(/%%\s*\{[\s\S]*?\}\s*%%/g, '')
    // 保留常见图片的说明和相邻连线。无法识别的资源由沙箱的内容安全策略阻断。
    .replace(/([{,\n]\s*["']?img["']?\s*:\s*)(?:"[^"]*"|'[^']*'|[^,}\n]+)/gi, '$1""')
    .replace(/<(?:img|image|source)\b[^>]*>/gi, tag => {
      const alt = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
      return (alt?.[1] ?? alt?.[2] ?? alt?.[3] ?? imageLabel).replace(/[<>"']/g, '');
    })
    .replace(/[—–]{2,}>/g, '-->')
    .replace(/—>/g, '-->')
    .replace(/\[[“「]([^\]”」\n]+)[”」]\]/g, '["$1"]')
    .replace(/\{[“「]([^\}”」\n]+)[”」]\}/g, '{"$1"}')
    .replace(/\([“「]([^\)”」\n]+)[”」]\)/g, '("$1")')
    .replace(/[|｜]\s*[“「]?([^|｜”」\n]+)[”」]?\s*[|｜]/g, '|$1|');
}

// Mermaid 内置的 KaTeX 不接收排版上限。先生成受限的 MathML，时序图用空公式
// 标记让 Mermaid 按数学标签测量消息，否则它会把 MathML 当作普通文本。
function renderDiagramMath(source: string, mathError: string) {
  const marker = /^\s*sequenceDiagram\b/m.test(source) ? '$$$$' : '';
  return source.replace(/\$\$(.*?)\$\$/g, (_, expr: string) => {
    try {
      const math = katex.renderToString(expr, { ...mathOptions, displayMode: true, output: 'mathml' });
      return marker + math.replace(/<annotation.*?<\/annotation>/g, '').replaceAll('"', "'");
    } catch {
      // 原文留在源码视图，避免把错误表达式当成标签或交给 Mermaid 再排版。
      return mathError;
    }
  });
}

/**
 * Fallback repair pass if initial Mermaid parsing fails: quotes unquoted flowchart
 * node labels that contain parentheses, colons, or commas.
 */
function autoQuoteMermaidLabels(code: string): string {
  return code
    .replace(/(\b[A-Za-z0-9_-]+)\[([^"\[\]\n]+)\]/g, (_m, id: string, label: string) =>
      /[():,;，：；]/.test(label) ? `${id}["${label.replace(/"/g, "'")}"]` : `${id}[${label}]`,
    )
    .replace(/(\b[A-Za-z0-9_-]+)\{([^"\{\}\n]+)\}/g, (_m, id: string, label: string) =>
      /[():,;，：；？?]/.test(label) ? `${id}{"${label.replace(/"/g, "'")}"}` : `${id}{${label}}`,
    );
}

// 测量、布局和 SVG 的解析全部在无同源权限的文档中完成。只有本地脚本和
// 固定的引导代码持有 nonce，图的内容只能作为消息数据传入。
function createRenderer(script: string) {
  const frame = document.createElement('iframe');
  frame.sandbox.add('allow-scripts');
  frame.inert = true;
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;width:100%;height:0;border:0';
  const nonce = crypto.getRandomValues(new Uint32Array(4)).join('-');
  frame.srcdoc = String.raw`<!doctype html>
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
    <script nonce="${nonce}">
      const rendererNonce = document.currentScript.nonce;
      window.onmessage = ({source, ports, data}) => {
        if (source !== parent || !ports.length || typeof data !== 'string') return;
        window.onmessage = null;
        // Only the pinned renderer from the parent is executable. Diagram text arrives on the separate port.
        const library = document.createElement('script');
        library.nonce = rendererNonce;
        library.textContent = data;
        document.head.appendChild(library);
        if (window.mermaid) mermaid.startOnLoad = false;
        ports[0].onmessage = draw;
      };
      const SVG_NS = 'http://www.w3.org/2000/svg';
      const HTML_NS = 'http://www.w3.org/1999/xhtml';
      const MATH_NS = 'http://www.w3.org/1998/Math/MathML';
      const XLINK_NS = 'http://www.w3.org/1999/xlink';
      const XML_NS = 'http://www.w3.org/XML/1998/namespace';
      const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';

      // 严格按命名空间白名单重建独立 SVG 文档，彻底隔离脚本、事件、动画、导航和外链资源。
      const SVG_TAGS = new Set([
        'svg', 'g', 'defs', 'symbol', 'use', 'switch', 'title', 'desc', 'style', 'foreignObject',
        'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
        'text', 'tspan', 'textPath',
        'marker', 'linearGradient', 'radialGradient', 'stop', 'pattern', 'clipPath', 'mask',
        'filter', 'feBlend', 'feColorMatrix', 'feComponentTransfer', 'feFuncR', 'feFuncG', 'feFuncB', 'feFuncA',
        'feComposite', 'feConvolveMatrix', 'feDiffuseLighting', 'feDisplacementMap', 'feDistantLight',
        'feDropShadow', 'feFlood', 'feGaussianBlur', 'feMerge', 'feMergeNode', 'feMorphology',
        'feOffset', 'fePointLight', 'feSpecularLighting', 'feSpotLight', 'feTile', 'feTurbulence',
      ]);
      const HTML_TAGS = new Set([
        'div', 'span', 'p', 'br', 'hr',
        'b', 'strong', 'i', 'em', 'u', 's', 'del', 'ins', 'mark', 'small', 'sub', 'sup',
        'code', 'pre', 'kbd', 'samp', 'var', 'blockquote', 'q', 'cite', 'abbr',
        'ul', 'ol', 'li', 'dl', 'dt', 'dd',
        'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
        'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col',
        'figure', 'figcaption', 'bdi', 'bdo', 'wbr', 'ruby', 'rt', 'rp',
      ]);
      const MATH_TAGS = new Set([
        'math', 'semantics', 'mrow', 'mi', 'mn', 'mo', 'ms', 'mtext', 'mspace',
        'mfrac', 'msqrt', 'mroot', 'mstyle', 'merror', 'mpadded', 'mphantom',
        'mfenced', 'menclose', 'msub', 'msup', 'msubsup', 'munder', 'mover', 'munderover',
        'mmultiscripts', 'mprescripts', 'none', 'mtable', 'mtr', 'mtd', 'mlabeledtr',
      ]);
      const SVG_HREF_TAGS = new Set(['use', 'textPath', 'linearGradient', 'radialGradient', 'pattern']);
      const URL_PRESENTATION_ATTRS = new Set([
        'fill', 'stroke', 'clip-path', 'mask', 'mask-image', 'filter',
        'marker', 'marker-start', 'marker-mid', 'marker-end', 'cursor',
        'shape-outside', 'offset-path',
      ]);
      const SVG_ATTRS = new Set([
        'id', 'class', 'role', 'name', 'lang', 'dir', 'version', 'baseProfile', 'systemLanguage',
        'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'dx', 'dy', 'd', 'points',
        'width', 'height', 'viewBox', 'preserveAspectRatio', 'transform', 'transform-origin', 'pathLength', 'rotate',
        'refX', 'refY', 'markerWidth', 'markerHeight', 'markerUnits', 'orient',
        'gradientUnits', 'gradientTransform', 'spreadMethod', 'offset', 'fx', 'fy', 'fr',
        'patternUnits', 'patternContentUnits', 'patternTransform', 'clipPathUnits', 'maskUnits', 'maskContentUnits',
        'filterUnits', 'primitiveUnits', 'startOffset', 'method', 'spacing', 'side',
        'in', 'in2', 'result', 'stdDeviation', 'mode', 'type', 'values', 'operator', 'k1', 'k2', 'k3', 'k4',
        'scale', 'xChannelSelector', 'yChannelSelector', 'radius', 'surfaceScale', 'specularConstant',
        'specularExponent', 'diffuseConstant', 'azimuth', 'elevation', 'pointsAtX', 'pointsAtY', 'pointsAtZ',
        'limitingConeAngle', 'kernelMatrix', 'order', 'divisor', 'bias', 'targetX', 'targetY', 'edgeMode',
        'preserveAlpha', 'baseFrequency', 'numOctaves', 'seed', 'stitchTiles', 'tableValues',
        'slope', 'intercept', 'amplitude', 'exponent',
        'text-anchor', 'dominant-baseline', 'alignment-baseline', 'baseline-shift', 'font-family', 'font-size',
        'font-size-adjust', 'font-stretch', 'font-style', 'font-variant', 'font-weight', 'letter-spacing',
        'word-spacing', 'text-decoration', 'textLength', 'lengthAdjust', 'writing-mode', 'direction', 'unicode-bidi',
        'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap',
        'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray', 'stroke-dashoffset', 'opacity', 'color',
        'display', 'visibility', 'overflow', 'paint-order', 'shape-rendering', 'text-rendering', 'image-rendering',
        'color-interpolation', 'color-interpolation-filters', 'color-rendering', 'vector-effect',
        'mix-blend-mode', 'isolation', 'stop-color', 'stop-opacity', 'flood-color', 'flood-opacity',
        'lighting-color', 'clip-path', 'clip-rule', 'mask', 'mask-image', 'mask-type', 'filter',
        'marker', 'marker-start', 'marker-mid', 'marker-end', 'cursor', 'pointer-events',
        'shape-outside', 'offset-path',
      ]);
      const HTML_ATTRS = new Set([
        'id', 'class', 'dir', 'lang', 'title', 'role', 'colspan', 'rowspan',
        'scope', 'headers', 'align', 'valign', 'width', 'height',
      ]);
      const MATH_ATTRS = new Set([
        'id', 'class', 'dir', 'display', 'displaystyle', 'scriptlevel', 'mathvariant', 'mathsize',
        'mathcolor', 'mathbackground', 'stretchy', 'symmetric', 'maxsize', 'minsize', 'largeop',
        'movablelimits', 'accent', 'accentunder', 'lspace', 'rspace', 'fence', 'separator', 'form',
        'linethickness', 'numalign', 'denomalign', 'bevelled', 'width', 'height', 'depth', 'voffset',
        'lquote', 'rquote', 'notation', 'columnalign', 'rowalign', 'columnspacing', 'rowspacing',
        'columnlines', 'rowlines', 'frame', 'framespacing', 'equalrows', 'equalcolumns',
        'columnspan', 'rowspan', 'open', 'close', 'separators', 'align',
      ]);

      const SAFE_CUSTOM_PROP_RE = /^(?:#[a-f\d]{3,8}|[a-z]+|[-+.\d]+(?:[a-z]+|%)?|(?:rgba?|hsla?)\([-\d.,%+\s/]+\))$/i;
      const SAFE_FRAGMENT_RE = /^#[^\s"'<>()\\/*\u0000-\u001f\u007f]+$/;
      const SAFE_URL_TAIL_RE = /^\s*(?:"(#[^\s"'<>()\\/*\u0000-\u001f\u007f]+)"|'(#[^\s"'<>()\\/*\u0000-\u001f\u007f]+)'|(#[^\s"'<>()\\/*\u0000-\u001f\u007f]+))\s*\)/;
      const FORBIDDEN_CSS_FUNC_RE = /(?:^|[^a-z0-9_-])(?:-webkit-|-moz-)?(?:image-set|image|src|cross-fade|element|paint|expression|attr)\s*\(/i;
      const FORBIDDEN_SCHEME_RE = /(?:javascript|vbscript|data)\s*:/i;
      const FORBIDDEN_AT_RULE_RE = /@import\b/i;
      const ARIA_ATTR_RE = /^aria-[a-z-]+$/;
      const DATA_ATTR_RE = /^data-[a-z0-9_-]+$/i;

      const presentation = document.createElement('span').style;
      const inlineStyleHost = document.createElement('div');

      // 按 CSS Syntax §3.3 / §4.3 做单遍词法感知解码：
      // 先归一化 CRLF/CR/FF 与 NUL；识别字符串与未加引号的 url(...) 避免 /* 跨 token 吞噬；
      // 字符串外注释替换为空格防止相邻 token 粘连；单遍从左到右解码转义避免 \\ + 换行错配。
      function decodeCssText(input) {
        const src = input.replace(/\r\n?|\f/g, '\n').replace(/\u0000/g, '\ufffd');
        const len = src.length;
        let out = '';
        let i = 0;

        function readEscape() {
          i++;
          const hexStart = i;
          while (i < len && i - hexStart < 6 && /[0-9a-fA-F]/.test(src[i])) i++;
          if (i > hexStart) {
            const code = parseInt(src.slice(hexStart, i), 16);
            if (i < len && (src[i] === ' ' || src[i] === '\t' || src[i] === '\n')) i++;
            if (!Number.isFinite(code) || code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
              return '\ufffd';
            }
            return String.fromCodePoint(code);
          }
          return src[i++];
        }

        while (i < len) {
          const ch = src[i];
          if (ch === '/' && i + 1 < len && src[i + 1] === '*') {
            i += 2;
            while (i < len && !(src[i] === '*' && i + 1 < len && src[i + 1] === '/')) i++;
            if (i < len) i += 2;
            out += ' ';
            continue;
          }
          if (ch === '"' || ch === "'") {
            const quote = ch;
            out += quote;
            i++;
            while (i < len) {
              const c = src[i];
              if (c === quote) {
                out += quote;
                i++;
                break;
              }
              if (c === '\n') {
                out += quote;
                break;
              }
              if (c === '\\') {
                if (i + 1 >= len) {
                  i++;
                  break;
                }
                if (src[i + 1] === '\n') {
                  i += 2;
                  continue;
                }
                const decoded = readEscape();
                out += decoded === quote ? '\ufffd' : decoded;
                continue;
              }
              out += c;
              i++;
            }
            continue;
          }
          if (ch === '\\') {
            if (i + 1 >= len) {
              out += '\ufffd';
              i++;
            } else if (src[i + 1] === '\n') {
              out += '\\';
              i++;
            } else {
              out += readEscape();
            }
            continue;
          }
          out += ch;
          i++;
          // CSS Syntax §4.3.6: 未加引号的 url(...) 内部不把 /* 当作注释，避免 url(#a/*)...*/) 吞掉后续 token。
          if (ch === '(' && /(?:^|[^a-z0-9_-])url\($/i.test(out)) {
            let j = i;
            while (j < len && (src[j] === ' ' || src[j] === '\t' || src[j] === '\n')) j++;
            if (j < len && src[j] !== '"' && src[j] !== "'") {
              out += src.slice(i, j);
              i = j;
              while (i < len) {
                const c = src[i];
                if (c === ')') {
                  out += ')';
                  i++;
                  break;
                }
                if (c === '\\') {
                  if (i + 1 >= len) {
                    out += '\ufffd';
                    i++;
                    break;
                  }
                  if (src[i + 1] === '\n') {
                    out += '\\';
                    i++;
                    continue;
                  }
                  const decoded = readEscape();
                  out += decoded === ')' ? '\ufffd' : decoded;
                  continue;
                }
                out += c;
                i++;
              }
            }
          }
        }
        return out;
      }

      // 使用浏览器解析后的属性与解码后的文本双重核验，仅保留指向图内片段的 url(#id)。
      function hasUnsafeCssResource(value) {
        if (!value) return false;
        for (const text of [value, decodeCssText(value)]) {
          if (FORBIDDEN_CSS_FUNC_RE.test(text)) return true;
          const urlRe = /(?:^|[^a-z0-9_-])url\s*\(/gi;
          let match;
          while ((match = urlRe.exec(text))) {
            const tail = text.slice(match.index + match[0].length);
            if (!SAFE_URL_TAIL_RE.test(tail)) return true;
          }
        }
        return false;
      }

      function cleanStyle(style) {
        if (style.getPropertyValue('all').includes('(')) style.removeProperty('all');
        const initialCssText = style.cssText;
        for (const name of [...style]) {
          const lower = name.toLowerCase();
          const value = style.getPropertyValue(name);
          const trimmed = value.trim();
          if (name.startsWith('--')) {
            // Custom properties retain unparsed tokens. Only export simple colors and dimensions.
            if (!SAFE_CUSTOM_PROP_RE.test(trimmed)) style.removeProperty(name);
            continue;
          }
          if (lower === 'behavior' || lower === '-moz-binding' || lower === 'src' || lower === 'all' ||
              lower === 'animation' || lower.startsWith('animation-') || lower.startsWith('-webkit-animation') ||
              lower === 'transition' || lower.startsWith('transition-')) {
            style.removeProperty(name);
            continue;
          }
          if (lower === 'position') {
            const pos = trimmed.toLowerCase();
            if (!pos || pos === 'fixed' || pos === 'sticky' || pos.includes('(')) {
              style.removeProperty(name);
            }
            continue;
          }
          if ((lower === 'cursor' || lower === 'content') &&
              (/(?:url\s*\(|\\)/i.test(decodeCssText(value)) || hasUnsafeCssResource(value))) {
            style.removeProperty(name);
            continue;
          }
          // 带变量的简写在展开前，各子属性可能都是空值，只能从整条声明中看见引用。
          const probe = value || initialCssText;
          if (hasUnsafeCssResource(probe) || FORBIDDEN_SCHEME_RE.test(decodeCssText(probe))) {
            style.removeProperty(name);
          }
        }
        if (hasUnsafeCssResource(style.cssText) || FORBIDDEN_SCHEME_RE.test(decodeCssText(style.cssText))) {
          style.cssText = '';
        }
        return style.cssText;
      }

      function cleanInlineStyle(raw) {
        inlineStyleHost.setAttribute('style', raw);
        const cleaned = cleanStyle(inlineStyleHost.style);
        inlineStyleHost.removeAttribute('style');
        return cleaned;
      }

      function cleanRuleList(container) {
        const rules = container.cssRules;
        for (let i = rules.length - 1; i >= 0; i--) {
          const rule = rules[i];
          if (rule instanceof CSSStyleRule) {
            cleanStyle(rule.style);
            if (rule.cssRules && rule.cssRules.length) cleanRuleList(rule);
            if (!rule.style.length && (!rule.cssRules || !rule.cssRules.length)) {
              container.deleteRule(i);
            }
          } else if (typeof CSSNestedDeclarations !== 'undefined' && rule instanceof CSSNestedDeclarations) {
            cleanStyle(rule.style);
            if (!rule.style.length) container.deleteRule(i);
          } else if (rule instanceof CSSMediaRule || rule instanceof CSSSupportsRule) {
            cleanRuleList(rule);
            if (!rule.cssRules.length) container.deleteRule(i);
          } else {
            // 删除 @import、@font-face、@keyframes、@property、@counter-style、@page 等规则。
            container.deleteRule(i);
          }
        }
      }

      function cleanStylesheet(rawCss) {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(rawCss);
        cleanRuleList(sheet);
        const out = [...sheet.cssRules].map(rule => rule.cssText).join('');
        if (!out) return '';
        if (hasUnsafeCssResource(out) || FORBIDDEN_AT_RULE_RE.test(decodeCssText(out))) return '';
        return out;
      }

      function isSafePresentationAttr(name, value) {
        const decoded = decodeCssText(value);
        if (FORBIDDEN_SCHEME_RE.test(decoded)) return false;
        if (name === 'cursor' && (/[(:\\]/.test(decoded) || /(?:url|image|src)\s*\(/i.test(decoded))) {
          return false;
        }
        if (hasUnsafeCssResource(value)) return false;
        presentation.removeProperty(name);
        presentation.setProperty(name, value);
        const parsed = presentation.getPropertyValue(name);
        presentation.removeProperty(name);
        if (hasUnsafeCssResource(parsed) || FORBIDDEN_SCHEME_RE.test(decodeCssText(parsed))) {
          return false;
        }
        return true;
      }

      function parseSvgXml(source) {
        const doc = new DOMParser().parseFromString(source, 'image/svg+xml');
        if (doc.querySelector('parsererror')) return null;
        const root = doc.documentElement;
        if (!root || root.namespaceURI !== SVG_NS || root.localName !== 'svg') return null;
        return doc;
      }

      function parseInputToXml(rawSvg) {
        const direct = parseSvgXml(rawSvg);
        if (direct) return direct;
        // Mermaid 的 htmlLabels 可能包含未闭合的 <br> 等 HTML 片段，先经 inert template 规范化再重新按 XML 解析。
        const template = document.createElement('template');
        template.innerHTML = rawSvg;
        const root = template.content.querySelector('svg');
        if (!root) return null;
        root.querySelectorAll('script, template, noscript, iframe, object, embed, textarea, xmp, plaintext').forEach(el => el.remove());
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_COMMENT | NodeFilter.SHOW_PROCESSING_INSTRUCTION);
        const nonElements = [];
        while (walker.nextNode()) nonElements.push(walker.currentNode);
        for (const node of nonElements) node.remove();
        function stripUnboundPrefixes(el, boundPrefixes) {
          const nextBound = new Set(boundPrefixes);
          for (const attr of [...el.attributes]) {
            if (attr.name.startsWith('xmlns:')) nextBound.add(attr.name.slice(6));
          }
          for (const attr of [...el.attributes]) {
            const colon = attr.name.indexOf(':');
            if (colon > 0 && !attr.namespaceURI && !attr.name.startsWith('xmlns:')) {
              const prefix = attr.name.slice(0, colon);
              if (prefix !== 'xml' && !nextBound.has(prefix)) el.removeAttributeNode(attr);
            }
          }
          for (const child of [...el.children]) {
            const colon = child.localName.indexOf(':');
            if (colon > 0 && !child.prefix) {
              const prefix = child.localName.slice(0, colon);
              if (!nextBound.has(prefix)) {
                child.remove();
                continue;
              }
            }
            stripUnboundPrefixes(child, nextBound);
          }
        }
        stripUnboundPrefixes(root, new Set());
        return parseSvgXml(new XMLSerializer().serializeToString(root));
      }

      function copyCleanAttributes(source, target, ns, tag) {
        let pendingXlinkHref = null;
        const sourceId = source.getAttribute('id');
        for (const attr of source.attributes) {
          const attrNs = attr.namespaceURI;
          const name = attr.localName;
          const lower = name.toLowerCase();
          const value = attr.value;
          if (attrNs === XMLNS_NS || attr.name === 'xmlns' || attr.name.startsWith('xmlns:')) continue;
          if (lower.startsWith('on') || attr.name.toLowerCase().startsWith('on')) continue;
          if (attrNs === XML_NS) {
            if (name === 'space' && (value === 'preserve' || value === 'default')) {
              target.setAttributeNS(XML_NS, 'xml:space', value);
            }
            continue;
          }
          if (attrNs === XLINK_NS) {
            if (ns === SVG_NS && name === 'href' && SVG_HREF_TAGS.has(tag) && SAFE_FRAGMENT_RE.test(value)) {
              if (tag !== 'use' || !sourceId || value !== '#' + sourceId) pendingXlinkHref = value;
            }
            continue;
          }
          if (attrNs || name.includes(':')) continue;
          if (lower === 'href') {
            if (ns === SVG_NS && SVG_HREF_TAGS.has(tag) && SAFE_FRAGMENT_RE.test(value)) {
              if (tag !== 'use' || !sourceId || value !== '#' + sourceId) target.setAttribute('href', value);
            }
            continue;
          }
          if (lower === 'style') {
            const cleaned = cleanInlineStyle(value);
            if (cleaned) target.setAttribute('style', cleaned);
            continue;
          }
          if (ns === SVG_NS) {
            if (!SVG_ATTRS.has(name) && !ARIA_ATTR_RE.test(name) && !DATA_ATTR_RE.test(name)) continue;
            if (URL_PRESENTATION_ATTRS.has(lower) && !isSafePresentationAttr(lower, value)) continue;
            target.setAttribute(name, value);
          } else if (ns === HTML_NS) {
            if (!HTML_ATTRS.has(lower) && !ARIA_ATTR_RE.test(lower) && !DATA_ATTR_RE.test(lower)) continue;
            target.setAttribute(lower, value);
          } else if (ns === MATH_NS) {
            if (!MATH_ATTRS.has(lower) && !ARIA_ATTR_RE.test(lower)) continue;
            target.setAttribute(lower, value);
          }
        }
        if (pendingXlinkHref && !target.hasAttribute('href')) {
          target.setAttribute('href', pendingXlinkHref);
        }
      }

      function copyChildren(source, target, outDoc, inForeignObject) {
        for (const child of source.childNodes) {
          if (child.nodeType === Node.TEXT_NODE || child.nodeType === Node.CDATA_SECTION_NODE) {
            target.appendChild(outDoc.createTextNode(child.data));
          } else if (child.nodeType === Node.ELEMENT_NODE) {
            const clean = cloneCleanElement(child, outDoc, inForeignObject);
            if (clean) target.appendChild(clean);
          }
        }
      }

      function cloneCleanElement(source, outDoc, inForeignObject) {
        const ns = source.namespaceURI;
        const tag = source.localName;
        // HTML 标签用行内元素保留可见文字，SVG 节点用分组保留定位，移除所有链接属性。
        if (tag === 'a') {
          if (ns === SVG_NS) {
            const group = outDoc.createElementNS(SVG_NS, 'g');
            for (const attrName of ['id', 'class', 'transform']) {
              const val = source.getAttribute(attrName);
              if (val !== null) group.setAttribute(attrName, val);
            }
            copyChildren(source, group, outDoc, inForeignObject);
            return group;
          }
          if (ns === HTML_NS && inForeignObject) {
            const span = outDoc.createElementNS(HTML_NS, 'span');
            for (const attrName of ['id', 'class']) {
              const val = source.getAttribute(attrName);
              if (val !== null) span.setAttribute(attrName, val);
            }
            copyChildren(source, span, outDoc, inForeignObject);
            return span;
          }
          return null;
        }
        if (ns === SVG_NS) {
          if (!SVG_TAGS.has(tag)) return null;
        } else if (ns === HTML_NS) {
          if (!inForeignObject || !HTML_TAGS.has(tag)) return null;
        } else if (ns === MATH_NS) {
          if (!inForeignObject || !MATH_TAGS.has(tag)) return null;
        } else {
          return null;
        }
        if (ns === SVG_NS && tag === 'style') {
          let rawCss = '';
          for (const child of source.childNodes) {
            if (child.nodeType === Node.TEXT_NODE || child.nodeType === Node.CDATA_SECTION_NODE) rawCss += child.data;
          }
          const cleanedCss = cleanStylesheet(rawCss);
          if (!cleanedCss) return null;
          const styleEl = outDoc.createElementNS(SVG_NS, 'style');
          styleEl.appendChild(outDoc.createTextNode(cleanedCss));
          return styleEl;
        }
        const target = outDoc.createElementNS(ns, tag);
        copyCleanAttributes(source, target, ns, tag);
        if (ns === SVG_NS && (tag === 'title' || tag === 'desc')) {
          for (const child of source.childNodes) {
            if (child.nodeType === Node.TEXT_NODE || child.nodeType === Node.CDATA_SECTION_NODE) {
              target.appendChild(outDoc.createTextNode(child.data));
            }
          }
          return target;
        }
        const childInForeign = ns === SVG_NS
          ? (tag === 'foreignObject' ? true : tag === 'svg' ? false : inForeignObject)
          : inForeignObject;
        copyChildren(source, target, outDoc, childInForeign);
        return target;
      }

      function isCleanStylesheet(css) {
        if (hasUnsafeCssResource(css) || FORBIDDEN_SCHEME_RE.test(decodeCssText(css)) || FORBIDDEN_AT_RULE_RE.test(decodeCssText(css))) {
          return false;
        }
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(css);
        function checkRules(rules) {
          for (const rule of rules) {
            if (rule instanceof CSSStyleRule) {
              if (hasUnsafeCssResource(rule.style.cssText) || FORBIDDEN_SCHEME_RE.test(decodeCssText(rule.style.cssText))) {
                return false;
              }
              if (rule.cssRules && !checkRules(rule.cssRules)) return false;
            } else if (typeof CSSNestedDeclarations !== 'undefined' && rule instanceof CSSNestedDeclarations) {
              if (hasUnsafeCssResource(rule.style.cssText) || FORBIDDEN_SCHEME_RE.test(decodeCssText(rule.style.cssText))) {
                return false;
              }
            } else if (rule instanceof CSSMediaRule || rule instanceof CSSSupportsRule) {
              if (!checkRules(rule.cssRules)) return false;
            } else {
              return false;
            }
          }
          return true;
        }
        return checkRules(sheet.cssRules);
      }

      function verifyCleanSvgXml(output) {
        const checkDoc = parseSvgXml(output);
        if (!checkDoc) return false;
        for (const node of checkDoc.childNodes) {
          if (node.nodeType !== Node.ELEMENT_NODE) return false;
        }
        function verifyNode(node, inForeignObject) {
          if (node.nodeType === Node.TEXT_NODE) return true;
          if (node.nodeType !== Node.ELEMENT_NODE) return false;
          const ns = node.namespaceURI;
          const tag = node.localName;
          if (node.prefix) return false;
          if (ns === SVG_NS) {
            if (!SVG_TAGS.has(tag)) return false;
          } else if (ns === HTML_NS) {
            if (!inForeignObject || !HTML_TAGS.has(tag)) return false;
          } else if (ns === MATH_NS) {
            if (!inForeignObject || !MATH_TAGS.has(tag)) return false;
          } else {
            return false;
          }
          for (const attr of node.attributes) {
            if (attr.namespaceURI === XMLNS_NS || attr.name === 'xmlns' || attr.name.startsWith('xmlns:')) {
              if (attr.name !== 'xmlns' || attr.value !== ns) return false;
              continue;
            }
            if (attr.namespaceURI === XML_NS) {
              if (attr.localName !== 'space' || (attr.value !== 'preserve' && attr.value !== 'default')) return false;
              continue;
            }
            if (attr.namespaceURI) return false;
            const name = attr.localName;
            const lower = name.toLowerCase();
            if (lower.startsWith('on') || name.includes(':')) return false;
            if (lower === 'href') {
              if (ns !== SVG_NS || !SVG_HREF_TAGS.has(tag) || !SAFE_FRAGMENT_RE.test(attr.value)) return false;
            } else if (lower === 'style') {
              if (hasUnsafeCssResource(attr.value) || FORBIDDEN_SCHEME_RE.test(decodeCssText(attr.value))) return false;
            } else if (ns === SVG_NS) {
              if (!SVG_ATTRS.has(name) && !ARIA_ATTR_RE.test(name) && !DATA_ATTR_RE.test(name)) return false;
              if (URL_PRESENTATION_ATTRS.has(lower) && !isSafePresentationAttr(lower, attr.value)) return false;
            } else if (ns === HTML_NS) {
              if (!HTML_ATTRS.has(lower) && !ARIA_ATTR_RE.test(lower) && !DATA_ATTR_RE.test(lower)) return false;
            } else if (ns === MATH_NS) {
              if (!MATH_ATTRS.has(lower) && !ARIA_ATTR_RE.test(lower)) return false;
            }
          }
          if (ns === SVG_NS && tag === 'style') {
            if (!isCleanStylesheet(node.textContent || '')) return false;
          }
          const childInForeign = ns === SVG_NS
            ? (tag === 'foreignObject' ? true : tag === 'svg' ? false : inForeignObject)
            : inForeignObject;
          for (const child of node.childNodes) {
            if (!verifyNode(child, childInForeign)) return false;
          }
          return true;
        }
        return verifyNode(checkDoc.documentElement, false);
      }

      async function draw({target: reply, data}) {
        if (!window.mermaid) return reply.postMessage({ stale: true });
        try {
          const {config, code} = data;
          config.secure = [...Object.keys(mermaid.mermaidAPI.defaultConfig), ...Object.keys(config), 'themeCSS'];
          mermaid.initialize(config);
          const {svg} = await mermaid.render('study_mmd', code);
          const sourceDoc = parseInputToXml(svg);
          if (!sourceDoc) return reply.postMessage({});
          const outDoc = document.implementation.createDocument(SVG_NS, 'svg', null);
          const cleanRoot = cloneCleanElement(sourceDoc.documentElement, outDoc, false);
          if (!cleanRoot) return reply.postMessage({});
          const vb = cleanRoot.getAttribute('viewBox');
          if (vb) {
            const parts = vb.trim().split(/[\s,]+/).map(Number);
            if (parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0) {
              cleanRoot.setAttribute('width', String(parts[2]));
              cleanRoot.setAttribute('height', String(parts[3]));
            }
          }
          const serialized = new XMLSerializer().serializeToString(cleanRoot);
          if (!verifyCleanSvgXml(serialized)) return reply.postMessage({});
          reply.postMessage({svg: serialized});
        } catch {
          reply.postMessage({});
        } finally {
          document.body.replaceChildren();
        }
      }
    </script><body></body>`;
  // 沙箱没有可指定的来源，只在首次加载时交付端口。图文不通过窗口广播。
  const {port1, port2} = new MessageChannel();
  frame.addEventListener('load', () => frame.contentWindow!.postMessage(script, '*', [port2]), {once: true});
  document.body.append(frame);
  return {frame, port: port1};
}

function renderInFrame(script: string, code: string, theme: ThemeId): Promise<string> {
  const themeVariables = getThemeVariables(theme);
  const config = {
    startOnLoad: false,
    securityLevel: 'strict',
    dompurifyConfig: {
      FORBID_TAGS: [
        'style', 'img', 'image', 'source', 'script', 'iframe', 'object', 'embed',
        'applet', 'frame', 'frameset', 'base', 'meta', 'link', 'form', 'input',
        'button', 'textarea', 'select', 'option', 'audio', 'video', 'track',
        'picture', 'canvas', 'portal', 'template', 'noscript', 'animate',
        'animateMotion', 'animateTransform', 'animateColor', 'set', 'mpath',
        'discard', 'handler', 'listener', 'feImage', 'annotation-xml', 'maction', 'mglyph',
      ],
      FORBID_ATTR: [
        'style', 'src', 'srcset', 'poster', 'background', 'href', 'xlink:href',
        'xml:base', 'action', 'formaction', 'ping', 'srcdoc', 'data', 'target', 'download',
      ],
    },
    suppressErrorRendering: true,
    theme: 'base',
    themeVariables,
    // 时序消息的行内样式已被禁用，测量和导出时都要让公式与文字同行并使用主题色。
    themeCSS: `div > div:has(> .katex) {
      display: flex; align-items: center; justify-content: center; white-space: nowrap;
      padding-bottom: 2px; color: ${themeVariables.textColor};
    }`,
    htmlLabels: true,
    flowchart: { useMaxWidth: true, wrappingWidth: 260, curve: 'basis', padding: 16 },
    sequence: { useMaxWidth: true },
  };
  window.clearTimeout(releaseRenderer);
  const {frame, port} = renderer ??= createRenderer(script);
  return new Promise((resolve, reject) => {
    // 单图加载或排版停滞时，释放队列，让后续图仍可绘制。
    const timeout = window.setTimeout(() => {
      port.close();
      frame.remove();
      renderer = undefined;
      reject(new Error('Mermaid timeout'));
    }, 15000);
    port.onmessage = ({data}) => {
      window.clearTimeout(timeout);
      port.onmessage = null;
      releaseRenderer = window.setTimeout(() => {
        if (renderer?.port !== port) return;
        port.close();
        frame.remove();
        renderer = undefined;
      }, 30_000);
      if (data.stale) reject(new MermaidChunkStaleError());
      else if (typeof data.svg === 'string') resolve(data.svg);
      else reject(new SyntaxError('Mermaid render failed'));
    };
    port.postMessage({config, code});
  });
}

export function renderMermaidSvg(code: string, theme: ThemeId): Promise<string> {
  const trimmed = code.trim();
  const key = diagramKey(trimmed, theme);
  const cached = svgCache.get(key);
  if (cached) return Promise.resolve(cached);

  // A queued render can start after the reader switches languages.
  const imageLabel = t('图片', 'Image');
  const mathError = t('公式有误', 'Invalid formula');
  const task = renderQueue.then(async () => {
    const again = svgCache.get(key);
    if (again) return again;
    const {default: script} = await import('mermaid/dist/mermaid.min.js?raw')
      .catch(() => { throw new MermaidChunkStaleError(); });
    const normalized = renderDiagramMath(sanitizeMermaidCode(trimmed, imageLabel), mathError);
    let svg: string;
    try {
      svg = await renderInFrame(script, normalized, theme);
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
      const repaired = autoQuoteMermaidLabels(normalized);
      if (repaired === normalized) throw err;
      svg = await renderInFrame(script, repaired, theme);
    }

    svgCache.set(key, svg);
    return svg;
  });

  renderQueue = task.then(
    () => undefined,
    () => undefined,
  );
  return task;
}
