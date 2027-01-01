import { memo, useState, useEffect, isValidElement, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { ChatImage } from './ChatImage';
import { Copy } from 'lucide-react';
type LinkHandler = (href: string) => void;

function Diagram({ text }: { text: string }) {
  const [result, set] = useState<{ source: string; url?: string }>();
  useEffect(() => {
    let disposed = false;
    const timer = setTimeout(async () => {
      try {
        if (text.length > 50000) throw Error();
        const { renderDiagram } = await import('./diagram');
        if (disposed) return;
        const url = await renderDiagram(text);
        if (!disposed) set({ source: text, url });
      } catch {
        if (!disposed) set({ source: text });
      }
    }, 220);
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [text]);
  if (result?.source !== text) return <div className="acp-diagram">正在绘制图表…</div>;
  if (!result.url)
    return (
      <>
        <div className="acp-diagram">无法绘制图表，已显示源码</div>
        <pre>{text}</pre>
      </>
    );
  return (
    <div className="acp-diagram">
      <img alt="Mermaid 图表" src={result.url} />
    </div>
  );
}

type MarkdownNode = {
  type: string;
  value?: string;
  url?: string;
  children?: MarkdownNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
  data?: { hName?: string; hChildren?: unknown[]; hProperties?: Record<string, unknown> };
};
// Read the source before Markdown escapes consume \[ and \], or emphasis splits TeX subscripts.
// Only standalone bracketed paragraphs containing TeX commands are treated as formulas.
function remarkBracketMath() {
  return (tree: MarkdownNode, file: { toString(): string }) => {
    const source = file.toString();
    const protectedContent = (node: MarkdownNode): boolean =>
      ['inlineCode', 'link', 'linkReference', 'image', 'imageReference', 'html'].includes(
        node.type,
      ) || Boolean(node.children?.some(protectedContent));
    const walk = (node: MarkdownNode) => {
      if (node.type === 'paragraph' && node.position && !protectedContent(node)) {
        const raw = source.slice(node.position.start.offset, node.position.end.offset).trim();
        const match = raw.match(/^\\\[([\s\S]*?)\\\]$/) ?? raw.match(/^\[([\s\S]*?)\]$/);
        const value = match?.[1].trim();
        if (value && /\\[a-zA-Z]+/.test(value)) {
          node.type = 'math';
          node.value = value;
          delete node.children;
          node.data = {
            hName: 'div',
            hChildren: [
              {
                type: 'element',
                tagName: 'code',
                properties: { className: ['language-math', 'math-display'] },
                children: [{ type: 'text', value }],
              },
            ],
          };
          return;
        }
      }
      node.children?.forEach(walk);
    };
    walk(tree);
  };
}
function CodeBlock({ children }: { children?: ReactNode }) {
  const [copied, setCopied] = useState(false);

  const code = isValidElement<{ children?: ReactNode; className?: string }>(children)
    ? children.props
    : null;
  const text = String(code?.children ?? children ?? '');
  const language = code?.className?.match(/language-([\w+-]+)/)?.[1];
  const diagram = language?.toLowerCase() === 'mermaid';
  const [showSource, toggle] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text.replace(/\n$/, ''));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }
  return (
    <div className="acp-code">
      <div className="acp-code-bar">
        <span>{language || '代码'}</span>
        {diagram && (
          <button type="button" aria-pressed={showSource} onClick={() => toggle(!showSource)}>
            {showSource ? '查看图表' : '查看源码'}
          </button>
        )}
        <button type="button" onClick={copy} aria-label="复制代码">
          <Copy /> {copied ? '已复制' : '复制'}
        </button>
      </div>
      {diagram && !showSource ? <Diagram text={text} /> : <pre>{children}</pre>}
    </div>
  );
}

export const Markdown = memo(function Markdown({
  text,
  onOpenLink,
  resolveImage,
}: {
  text: string;
  onOpenLink?: LinkHandler;
  resolveImage?: (src: string) => string | undefined;
}) {
  const math = /[$]|\\[([\]]|\\[a-z]+\{/.test(text);
  const [katex,setKatex]=useState<typeof import('rehype-katex').default>();
  useEffect(()=>{
    if(math && !katex) void import('rehype-katex').then(m=>setKatex(()=>m.default)).catch(()=>{});
  },[math,katex]);
  return (
    <div className="acp-message">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath, remarkBracketMath]}
        rehypePlugins={katex ? [
          [katex, { trust: false, output: 'mathml', maxSize: 20, maxExpand: 500 }],
        ] : []}
        components={{
          img: ({ alt, src }) => {
            const url = typeof src === 'string' && resolveImage?.(src);
            if(url && url.startsWith('/api/file?')) return <ChatImage url={url} alt={alt || '对话图片'}/>;
            return url ? (
              <a href={url} target="_blank" rel="noopener noreferrer">
                <img className="acp-image" src={url} alt={alt || '对话图片'} loading="lazy" />
              </a>
            ) : <span>[图片{alt ? ' · ' + alt : ''}]</span>;
          },
          pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
          a: ({ href, children, node: _node, ...props }) => (
            <a
              {...props}
              href={(href && resolveImage?.(href)) || href}
              data-source-href={href}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => {
                if (href && onOpenLink) {
                  e.preventDefault();
                  onOpenLink(href);
                }
              }}
            >
              {children}
            </a>
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});
