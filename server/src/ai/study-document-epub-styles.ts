import type { DefaultTreeAdapterTypes as Html } from 'parse5';

export function attr(node: Html.Element, name: string) {
  return node.attrs.find(a => a.name === name)?.value;
}

function declarations(body: string) {
  const result = [];
  for (const part of body.toLowerCase().split(';')) {
    const match = /^\s*(display|visibility)\s*:\s*([\w-]+)\s*(!\s*important)?\s*$/.exec(part);
    if (!match) continue;
    const display = match[1] === 'display';
    result.push({ display, hidden: display ? match[2] === 'none' : match[2] === 'hidden' || match[2] === 'collapse',
      important: Boolean(match[3]) });
  }
  return result;
}

type Rule = {
  selector: string[][];
  specificity: number;
  order: number;
  properties: ReturnType<typeof declarations>;
};
export type StyleSheet = Map<string, Rule[]>;

function uncomment(css: string) {
  return css.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '');
}

// Match complete selectors only. Treating an unsupported selector's last
// class as a standalone rule could discard unrelated parts of the book.
export function parseStyles(css: string): StyleSheet {
  const rules: StyleSheet = new Map();
  let order = 0;
  for (const block of uncomment(css).replace(/^\s*(?:<!\[CDATA\[|<!--)/, '').split('}')) {
    const open = block.lastIndexOf('{');
    if (open < 0) continue;
    const properties = declarations(block.slice(open + 1));
    if (!properties.length) continue;
    const prefix = block.slice(0, open);
    for (const raw of prefix.slice(prefix.lastIndexOf(';') + 1).split(',')) {
      const parts = raw.trim().replaceAll('>', ' > ').split(/\s+/);
      if (!parts.every(p => p === '>' || /^(?:\*|[\w\p{L}-]+)?(?:[.#][\w\p{L}-]+)*$/u.test(p)) ||
          parts[0] === '>' || parts.at(-1) === '>' || !parts[0]) continue;
      let specificity = 0;
      const selector = parts.reverse().map(p => p.split(/(?=[.#])/).map(token => {
        if (token === '>' || token === '*') return token;
        specificity += token.startsWith('#') ? 1_000_000 : token.startsWith('.') ? 1_000 : 1;
        return /^[.#]/.test(token) ? token : token.toLowerCase();
      }));
      const key = selector[0]!.at(-1)!;
      if (!rules.has(key)) rules.set(key, []);
      rules.get(key)!.push({ selector, specificity, properties, order: order++ });
    }
  }
  return rules;
}

function keys(node: Html.Element) {
  const tokens = new Set(['*', node.tagName]);
  for (const a of node.attrs) {
    if (a.name === 'id') tokens.add('#' + a.value);
    if (a.name === 'class') for (const name of a.value.split(/\s+/)) tokens.add('.' + name);
  }
  return tokens;
}

function matches(node: Html.Element, tokens: Set<string>, selector: string[][]) {
  if (!selector[0]!.every(t => tokens.has(t))) return false;
  let parent = node.parentNode;
  for (let i = 1; i < selector.length; i++) {
    const direct = selector[i]![0] === '>';
    if (direct) i++;
    while (true) {
      if (!parent || !('tagName' in parent)) return false;
      const ancestor = keys(parent);
      parent = parent.parentNode;
      if (selector[i]!.every(t => ancestor.has(t))) break;
      if (direct) return false;
    }
  }
  return true;
}

export function chapterStyles(document: Html.Document, load: (href: string) => StyleSheet | undefined) {
  const sheets = new Set<StyleSheet>();
  function collect(node: Html.Element | Html.Document) {
    for (const part of node.childNodes) {
      if (!('tagName' in part)) continue;
      let sheet: StyleSheet | undefined;
      if (part.tagName === 'style') {
        sheet = parseStyles(part.childNodes.map(c => 'value' in c ? c.value : '').join(''));
      } else if (part.tagName === 'link' && attr(part, 'rel')?.toLowerCase().split(/\s+/).includes('stylesheet')) {
        sheet = load(attr(part, 'href') ?? '');
      } else {
        collect(part);
        continue;
      }
      if (sheet?.size) {
        // A repeated reference only matters at its last position in the cascade.
        sheets.delete(sheet);
        sheets.add(sheet);
      }
    }
  }
  collect(document);

  return (node: Html.Element) => {
    if (attr(node, 'hidden') !== undefined) return 'none';
    const ariaHidden = attr(node, 'aria-hidden')?.toLowerCase() === 'true';
    const inline = attr(node, 'style');
    if (!sheets.size && !inline) return ariaHidden ? 'hidden' : 'visible';
    const display = { priority: -1, order: -1, hidden: false };
    const visibility = { ...display };
    function apply(properties: Rule['properties'], specificity: number, position: number) {
      for (const property of properties) {
        const target = property.display ? display : visibility;
        const priority = specificity + (property.important ? 1e12 : 0);
        if (priority < target.priority || (priority === target.priority && position < target.order)) continue;
        target.priority = priority;
        target.order = position;
        target.hidden = property.hidden;
      }
    }
    const tokens = keys(node);
    for (const sheet of sheets) {
      display.order = visibility.order = -1;
      for (const key of tokens) {
        for (const rule of sheet.get(key) ?? []) {
          if (matches(node, tokens, rule.selector)) apply(rule.properties, rule.specificity, rule.order);
        }
      }
    }
    if (inline) apply(declarations(uncomment(inline)), 1e10, 0);
    return display.hidden ? 'none' : ariaHidden || visibility.hidden ? 'hidden' : 'visible';
  };
}
