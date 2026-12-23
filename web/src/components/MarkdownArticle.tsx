import { t, useLanguage } from '../lib/language';
import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown, { type ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { BookMarked, Check, Copy } from 'lucide-react';
import {
  buildQuoteGroups,
  createRemarkStudyPlugin,
  footerCitationGroups,
  sanitizeStreamingMarkdown,
  splitMarkdownIntoBlocks,
  type QuoteMatchGroup,
} from '../lib/remark-study';
import { getCachedHighlight, highlightCodeToHtml } from '../lib/shiki';
import { codeFence, containerPrefix, type CodeFence } from '../lib/markdown-math';
import { mathOptions } from '../lib/cardMath';
import type { AnchorQuote, KnowledgeNode, NodeCitation } from '../types';
import { LessonChecks } from './AnswerChecks';
import { CitationPill } from './CitationPill';
import { LessonPlot } from './LessonPlot';
import { MermaidCard, QuizCard, RevealCard, type QuizPersistenceContext } from './StudyBlocks';

interface MarkdownArticleProps {
  markdown: string;
  childNodes: KnowledgeNode[];
  citations?: NodeCitation[];
  quizContext?: QuizPersistenceContext;
  isStreaming?: boolean;
  flashQuote?: string;
  onTermClick: (anchor: AnchorQuote, rect: DOMRect) => void;
  onHighlightClick: (nodes: KnowledgeNode[], rect: DOMRect) => void;
  onTextSelect: (anchor: AnchorQuote, rect: DOMRect) => void;
  onCitationClick?: (citation: NodeCitation) => void;
}

const CodeBlock = memo(function CodeBlock({
  language,
  codeText,
  deferHighlight,
}: {
  language: string;
  codeText: string;
  deferHighlight?: boolean;
}) {
  useLanguage();
  const [copied, setCopied] = useState(false);
  const [highlightedHtml, setHighlightedHtml] = useState<string | null>(() =>
    deferHighlight ? null : getCachedHighlight(codeText, language),
  );

  useEffect(() => {
    if (deferHighlight) {
      setHighlightedHtml(null);
      return;
    }
    const cached = getCachedHighlight(codeText, language);
    if (cached !== null) {
      setHighlightedHtml(cached);
      return;
    }
    let cancelled = false;
    void highlightCodeToHtml(codeText, language).then((html) => {
      if (!cancelled) setHighlightedHtml(html);
    });
    return () => {
      cancelled = true;
    };
  }, [codeText, language, deferHighlight]);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(codeText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard errors
    }
  }

  const plainLines = useMemo(() => codeText.split('\n'), [codeText]);
  const isPlainTextBlock = !language || /^(text|txt|plain|plaintext|ascii)$/.test(language);

  return (
    <div className={`code-block${isPlainTextBlock ? ' code-block--plain-text' : ''}`}>
      <div className="code-block__floating">
        {language && <span className="code-block__lang">{language}</span>}
        <button type="button" className="code-block__copy" onClick={() => void handleCopy()}>
          {copied ? <Check size={12} /> : <Copy size={12} />}
          <span>{copied ? t('已复制', 'Copied') : t('复制', 'Copy')}</span>
        </button>
      </div>
      {highlightedHtml ? (
        <div className="code-block__shiki" dangerouslySetInnerHTML={{ __html: highlightedHtml }} />
      ) : (
        <pre className="code-block__plain">
          <code>
            {plainLines.map((line, i) => (
              <React.Fragment key={i}>
                <span className="line">{line || ' '}</span>
                {i < plainLines.length - 1 ? '\n' : null}
              </React.Fragment>
            ))}
          </code>
        </pre>
      )}
    </div>
  );
});

function collectPlainText(children: React.ReactNode): string {
  if (typeof children === 'string') return children;
  if (typeof children === 'number') return String(children);
  if (Array.isArray(children)) return children.map(collectPlainText).join('');
  if (React.isValidElement<{ children?: React.ReactNode }>(children)) {
    return collectPlainText(children.props.children);
  }
  return '';
}

interface MarkdownChunkProps {
  content: string;
  deferCodeHighlight?: boolean;
  deferQuiz?: boolean;
  quoteGroups: QuoteMatchGroup[];
  citationByTag: Map<string, NodeCitation>;
  quizContext?: QuizPersistenceContext;
  nodeById: Map<string, KnowledgeNode>;
  onTermClick: (anchor: AnchorQuote, rect: DOMRect) => void;
  onHighlightClick: (nodes: KnowledgeNode[], rect: DOMRect) => void;
  onCitationClick?: (citation: NodeCitation) => void;
}

const REHYPE_PLUGINS: [typeof rehypeKatex, typeof mathOptions][] = [[rehypeKatex, mathOptions]];

function ExternalImage({ url, alt }: { url: URL; alt: string }) {
  const [state, setState] = useState<'idle' | 'allowed' | 'failed'>('idle');
  if (state === 'allowed') {
    return <img className="prose-image" referrerPolicy="no-referrer" src={url.href} alt={alt}
      onError={() => setState('failed')} />;
  }
  return (
    <span className="prose-image-prompt">
      {alt && <span>{alt}</span>}
      <button type="button" onClick={event => {
        // 带链接的图片也只加载这一张，避免同时打开外层链接。
        event.preventDefault();
        event.stopPropagation();
        setState('allowed');
      }}>
        {state === 'failed' ? t('加载失败，重试', 'Image failed to load · Retry') : t('加载图片', 'Load image')} · <bdi>{url.origin}</bdi>
      </button>
    </span>
  );
}

const MarkdownChunk = memo(function MarkdownChunk({
  content,
  deferCodeHighlight = false,
  deferQuiz = false,
  quoteGroups,
  citationByTag,
  quizContext,
  nodeById,
  onTermClick,
  onHighlightClick,
  onCitationClick,
}: MarkdownChunkProps) {
  const language = useLanguage();
  const latestRef = useRef({
    deferCodeHighlight, deferQuiz, contentLength: content.length,
    quoteGroups,
    citationByTag,
    quizContext,
    nodeById,
    onTermClick,
    onHighlightClick,
    onCitationClick,
  });
  latestRef.current = {
    deferCodeHighlight, deferQuiz, contentLength: content.length,
    quoteGroups,
    citationByTag,
    quizContext,
    nodeById,
    onTermClick,
    onHighlightClick,
    onCitationClick,
  };

  const remarkPlugins = useMemo(
    () => [remarkGfm, remarkMath, createRemarkStudyPlugin(quoteGroups, citationByTag)],
    [quoteGroups, citationByTag, language],
  );

  // Keep component function identities permanently stable across renders so React
  // reconciles DOM nodes in place instead of unmounting/remounting paragraphs & Shiki CodeBlocks.
  const components = useMemo(
    () => ({
      img: ({ src, alt = '' }: React.ImgHTMLAttributes<HTMLImageElement>) => {
        const address = typeof src === 'string' && src.startsWith('//') ? 'https:' + src : src;
        if (typeof address !== 'string' || !/^https?:\/\//i.test(address) || !URL.canParse(address)) return alt || t('图片', 'Image');
        const url = new URL(address);
        if (url.username || url.password) return alt || t('图片', 'Image');
        // 同一段落可被流式更新或切换到另一版回答，授权只属于当前图片实例。
        const ctx = latestRef.current.quizContext;
        const key = JSON.stringify([ctx?.bookId, ctx?.chapterId, ctx?.nodeId, ctx?.turnId, ctx?.version, url.href, alt]);
        return <ExternalImage key={key} url={url} alt={alt} />;
      },

      button: ({ node: _node, children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { node?: unknown }) => {
        const tags = (props as Record<string, unknown>)['data-citation-tags'];
        if (typeof tags === 'string' && tags) {
          const { citationByTag, onCitationClick } = latestRef.current;
          return (
            <CitationPill key={tags} citations={tags.split(' ').map(tag => citationByTag.get(tag)!)} onSelect={onCitationClick}>
              {children}
            </CitationPill>
          );
        }
        return <button {...props}>{children}</button>;
      },

      span: ({ node: _node, children, ...props }: React.HTMLAttributes<HTMLSpanElement> & { node?: unknown }) => {
        const term = (props as Record<string, unknown>)['data-study-term'];
        if (typeof term === 'string' && term) {
          const triggerTerm = (el: HTMLElement) => {
            const blockText = el.closest('p, li, blockquote, td')?.textContent ?? '';
            const pos = blockText.indexOf(term);
            const prefix = pos >= 0 ? blockText.slice(Math.max(0, pos - 40), pos) : '';
            const suffix = pos >= 0 ? blockText.slice(pos + term.length, pos + term.length + 40) : '';
            latestRef.current.onTermClick({ quote: term, prefix, suffix, termClick: true }, el.getBoundingClientRect());
          };
          return (
            <span
              {...props}
              onClick={(e) => {
                e.stopPropagation();
                triggerTerm(e.currentTarget);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  e.stopPropagation();
                  triggerTerm(e.currentTarget);
                }
              }}
            >
              {children}
            </span>
          );
        }
        return <span {...props}>{children}</span>;
      },

      mark: ({ node: _node, children, ...props }: React.HTMLAttributes<HTMLElement> & { node?: unknown }) => {
        const rawIds = (props as Record<string, unknown>)['data-highlight-ids'];
        if (typeof rawIds === 'string' && rawIds) {
          const matchedNodes = rawIds
            .split(',')
            .map((id) => latestRef.current.nodeById.get(id))
            .filter((n): n is KnowledgeNode => Boolean(n));
          if (matchedNodes.length > 0) {
            return (
              <mark
                {...props}
                title={t(`查看由此展开的 ${matchedNodes.length} 片概念叶`, `View ${matchedNodes.length === 1 ? '1 side question' : `${matchedNodes.length} side questions`} from this passage`)}
                onClick={(e) => {
                  e.stopPropagation();
                  latestRef.current.onHighlightClick(matchedNodes, e.currentTarget.getBoundingClientRect());
                }}
              >
                {children}
              </mark>
            );
          }
        }
        return <mark {...props}>{children}</mark>;
      },

      p: ({ node: _node, children, ...props }: React.HTMLAttributes<HTMLParagraphElement> & { node?: unknown }) => {
        const plain = collectPlainText(children);
        const { quoteGroups: curGroups, nodeById: curNodeById } = latestRef.current;
        const paraBranches: KnowledgeNode[] = [];
        const seen = new Set<string>();
        if (plain && curGroups.length > 0) {
          for (const g of curGroups) {
            if (plain.includes(g.quote)) {
              for (const id of g.nodeIds) {
                if (!seen.has(id)) {
                  const found = curNodeById.get(id);
                  if (found) {
                    seen.add(id);
                    paraBranches.push(found);
                  }
                }
              }
            }
          }
        }
        return (
          <p {...props}>
            {children}
            {paraBranches.length > 0 && (
              <button
                type="button"
                className="margin-note-btn"
                title={t(`本段关联 ${paraBranches.length} 片概念叶`, `${paraBranches.length === 1 ? '1 side question' : `${paraBranches.length} side questions`} linked to this paragraph`)}
                onClick={(e) => {
                  e.stopPropagation();
                  latestRef.current.onHighlightClick(paraBranches, e.currentTarget.getBoundingClientRect());
                }}
              >
                {paraBranches.length}
              </button>
            )}
          </p>
        );
      },

      li: ({ node: _node, children, ...props }: React.LiHTMLAttributes<HTMLLIElement> & { node?: unknown }) => (
        <li {...props}>{children}</li>
      ),

      a: ({ node: _node, href, children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { node?: unknown }) => (
        <a href={href} target="_blank" rel="noopener noreferrer" {...props}>
          {children}
        </a>
      ),

      pre: ({ node, children }: React.HTMLAttributes<HTMLPreElement> & ExtraProps) => {
        const child = React.Children.only(children);
        if (React.isValidElement<{ className?: string; children?: React.ReactNode }>(child)) {
          const className = child.props.className ?? '';
          const match = className.match(/language-([\w+-]+)/);
          const lang = (match?.[1] ?? '').toLowerCase();
          const rawCode = collectPlainText(child.props.children).replace(/\n$/, '');
          // 同一段内可以有多块代码，只有末尾补上的围栏仍在生成。
          const defer = latestRef.current.deferCodeHighlight && node?.position?.end.offset === latestRef.current.contentLength;
          if (/(?:^|\s)language-plot(?:\s|$)/i.test(className)) {
            return <LessonPlot raw={rawCode} deferRender={defer} />;
          }
          if (lang === 'mermaid' || lang === 'mmd') {
            return <MermaidCard codeText={rawCode} deferRender={defer} />;
          }
          if (lang === 'quiz') {
            return <QuizCard rawJson={rawCode} deferRender={defer || latestRef.current.deferQuiz} quizContext={latestRef.current.quizContext} />;
          }
          if (lang === 'reveal' || lang === 'think') {
            return <RevealCard rawText={rawCode} deferRender={defer} />;
          }
          return <CodeBlock language={lang} codeText={rawCode} deferHighlight={defer} />;
        }
        return <pre>{children}</pre>;
      },

      table: ({ node: _node, children, ...props }: React.TableHTMLAttributes<HTMLTableElement> & { node?: unknown }) => (
        <div className="table-scroll">
          <table {...props}>{children}</table>
        </div>
      ),
    }),
    [],
  );

  return (
    <ReactMarkdown
      remarkPlugins={remarkPlugins}
      rehypePlugins={REHYPE_PLUGINS}
      components={components}
    >
      {content}
    </ReactMarkdown>
  );
});

export const MarkdownArticle = memo(
  function MarkdownArticle({
    markdown,
    childNodes,
    citations,
    quizContext,
    isStreaming = false,
    flashQuote,
    onTermClick,
    onHighlightClick,
    onTextSelect,
    onCitationClick,
  }: MarkdownArticleProps) {
    const language = useLanguage();
    const containerRef = useRef<HTMLDivElement>(null);
    const callbacksRef = useRef({ onTermClick, onHighlightClick, onTextSelect, onCitationClick });
    callbacksRef.current = { onTermClick, onHighlightClick, onTextSelect, onCitationClick };

    const stableTermClick = useMemo(
      () => (anchor: AnchorQuote, rect: DOMRect) => callbacksRef.current.onTermClick(anchor, rect),
      [],
    );
    const stableHighlightClick = useMemo(
      () => (nodes: KnowledgeNode[], rect: DOMRect) => callbacksRef.current.onHighlightClick(nodes, rect),
      [],
    );
    const stableCitationClick = useMemo(
      () => (citation: NodeCitation) => callbacksRef.current.onCitationClick?.(citation),
      [],
    );

    const citationByTag = useMemo(() => new Map(citations?.map(c => [c.tag, c])), [citations]);
    const footerGroups = useMemo(
      () => isStreaming || !citationByTag.size ? [] : footerCitationGroups(markdown, citationByTag),
      [isStreaming, markdown, citationByTag, language],
    );

    const prevQuoteGroupsRef = useRef<QuoteMatchGroup[]>([]);
    const quoteGroups = useMemo(() => {
      const next = buildQuoteGroups(childNodes);
      const prev = prevQuoteGroupsRef.current;
      if (
        prev.length === next.length &&
        prev.every(
          (g, i) =>
            g.quote === next[i]!.quote &&
            g.nodeIds.length === next[i]!.nodeIds.length &&
            g.nodeIds.every((id, j) => id === next[i]!.nodeIds[j]),
        )
      ) {
        return prev;
      }
      prevQuoteGroupsRef.current = next;
      return next;
    }, [childNodes]);

    const nodeById = useMemo(() => new Map(childNodes.map((n) => [n.id, n])), [childNodes]);

    const { blocks, tailHasOpenFence } = useMemo(() => {
      let fence: CodeFence | undefined;
      if (isStreaming) {
        for (const line of markdown.split('\n')) fence = codeFence(line, containerPrefix(line), fence);
      }
      const cleaned = sanitizeStreamingMarkdown(markdown, isStreaming);
      return { blocks: splitMarkdownIntoBlocks(cleaned), tailHasOpenFence: Boolean(fence) };
    }, [markdown, isStreaming]);

    useEffect(() => {
      if (!flashQuote || !containerRef.current) return;
      const blocks = containerRef.current.querySelectorAll('p, li, td, blockquote');
      for (const el of blocks) {
        if (el.textContent?.includes(flashQuote)) {
          el.scrollIntoView({ behavior: 'instant', block: 'center' });
          el.classList.add('is-flashing');
          const timer = window.setTimeout(() => el.classList.remove('is-flashing'), 900);
          return () => {
            window.clearTimeout(timer);
            el.classList.remove('is-flashing');
          };
        }
      }
    }, [flashQuote, markdown]);

    function askSelection() {
      const sel = window.getSelection();
      const body = containerRef.current;
      if (!body || !sel?.rangeCount || sel.isCollapsed || !body.contains(sel.anchorNode)) return;
      const range = sel.getRangeAt(0).cloneRange();
      if (!body.contains(range.startContainer)) range.setStart(body, 0);
      if (!body.contains(range.endContainer)) range.setEnd(body, body.childNodes.length);
      const text = range.toString().trim();
      if (!text || text.length > 800) return;
      const ancestorEl =
        range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
          ? (range.commonAncestorContainer as Element)
          : range.commonAncestorContainer.parentElement;
      if (ancestorEl?.closest('button, input, textarea, .study-card--diagram, .lesson-plot')) return;

      const blockEl = ancestorEl?.closest('p, li, blockquote, td') ?? body;
      const blockText = blockEl.textContent ?? '';
      const pos = blockText.indexOf(text);
      const prefix = pos >= 0 ? blockText.slice(Math.max(0, pos - 48), pos) : '';
      const suffix = pos >= 0 ? blockText.slice(pos + text.length, pos + text.length + 48) : '';

      callbacksRef.current.onTextSelect({ quote: text, prefix, suffix }, range.getBoundingClientRect());
    }

    return (
      <div className="prose" ref={containerRef}
        onMouseDownCapture={event => {
          if (event.button !== 0) return;
          const body = event.currentTarget;
          window.addEventListener('mouseup', up => {
            if (body === containerRef.current && !body.contains(up.target as Node)) askSelection();
          }, { once:true, capture:true });
        }}
        onMouseUpCapture={event => { if (event.button === 0) askSelection(); }}
        onKeyUp={event => { if (event.key === 'Shift') askSelection(); }}
      >
        {blocks.map((block, idx) => {
          const isLast = idx === blocks.length - 1;
          return (
            <MarkdownChunk
              key={idx}
              content={block}
              deferCodeHighlight={isLast && tailHasOpenFence}
              deferQuiz={isStreaming}
              quoteGroups={quoteGroups}
              citationByTag={citationByTag}
              quizContext={quizContext}
              nodeById={nodeById}
              onTermClick={stableTermClick}
              onHighlightClick={stableHighlightClick}
              onCitationClick={stableCitationClick}
            />
          );
        })}

        {quizContext && <LessonChecks key={JSON.stringify([quizContext.chapterId, quizContext.nodeId, quizContext.turnId, quizContext.version, isStreaming])}
          context={quizContext} streaming={isStreaming} />}
        {footerGroups.length > 0 && onCitationClick && (
          <div className="citation-footer" aria-label={t('本节参考溯源', 'Sources for this section')}>
            <span className="citation-footer__label">
              <BookMarked size={12} /> {t('溯源依据', 'Sources')}
            </span>
            <div className="citation-footer__list">
              {footerGroups.map(group => (
                <CitationPill key={group.citations.map(c => c.tag).join(' ')}
                  citations={group.citations} footer onSelect={onCitationClick}>
                  {group.label}
                </CitationPill>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  },
  (prev, next) =>
    prev.markdown === next.markdown &&
    prev.isStreaming === next.isStreaming &&
    prev.flashQuote === next.flashQuote &&
    prev.childNodes === next.childNodes &&
    prev.citations === next.citations &&
    prev.quizContext?.bookId === next.quizContext?.bookId &&
    prev.quizContext?.nodeId === next.quizContext?.nodeId &&
    prev.quizContext?.chapterId === next.quizContext?.chapterId &&
    prev.quizContext?.quality === next.quizContext?.quality &&
    prev.quizContext?.turnId === next.quizContext?.turnId &&
    prev.quizContext?.version === next.quizContext?.version &&
    prev.quizContext?.allowCheck === next.quizContext?.allowCheck &&
    prev.quizContext?.busy === next.quizContext?.busy &&
    prev.quizContext?.checking === next.quizContext?.checking &&
    prev.quizContext?.ready === next.quizContext?.ready &&
    prev.quizContext?.reviewPaused === next.quizContext?.reviewPaused &&
    prev.quizContext?.savedAnswers === next.quizContext?.savedAnswers,
);
