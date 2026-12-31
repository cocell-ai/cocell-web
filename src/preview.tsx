import { Service, openService } from './service';
import { createPortal } from 'react-dom';
import { filePreviewType, localService, type Project } from '../shared';
import { Code } from './controls';
import { useEffect, useRef, useState, useImperativeHandle, type Ref } from 'react';
import {
  ChevronRight,
  ArrowLeft,
  Bookmark,
  FileText,
  Folder,
  Globe,
  RefreshCw,
  X,
} from 'lucide-react';
import {lazy, Suspense} from 'react';
const ReactMarkdown=lazy(()=>import('./FileMarkdown'));
import './preview.css';

type Entry = { name: string; directory: boolean; size: number };
type View = { path: string; file: boolean; line?: number };
type Result = {
  size?: number;
  truncated?: boolean;
  entries?: Entry[];
  text?: string;
  media?: string;
  type?: string;
  error?: string;
};
const textLimit = 1 << 20;

async function readTextPrefix(response: Response) {
  const reader = response.body?.getReader();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  const total = response.headers.get('content-range')?.split('/')[1] ?? response.headers.get('content-length');
  const size = total && /^\d+$/.test(total) ? Number(total) : undefined;
  let read = 0;
  let hasMore = false;
  try {
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const bytes = value.subarray(0, textLimit - read);
        chunks.push(decoder.decode(bytes, { stream: true }));
        read += bytes.length;
        if (value.length > bytes.length || (read === textLimit && size !== undefined)) {
          hasMore = value.length > bytes.length || (size ?? 0) > read;
          break;
        }
      }
    }
    chunks.push(decoder.decode());
    return { text: chunks.join(''), size, truncated: hasMore || (size ?? 0) > read };
  } finally {
    await reader?.cancel();
  }
}
export function fileLocation(href: string, base = '') {
  const [path, fragment] = href.split('#');
  const name = path.split('?')[0];
  const suffix = /:(\d+)(?::\d+)?$/.exec(name);
  const anchor = /^L(\d+)(?:C\d+|-L?\d+)?$/i.exec(fragment);
  const line = Number(anchor?.[1] ?? suffix?.[1]) || undefined;
  const parent = '/' + base.replace(/^\//, '').split('/').map(encodeURIComponent).join('/');
  const url = new URL(name.slice(0, suffix?.index), new URL(parent, location.origin));
  if (url.origin !== location.origin) throw Error('无效的文件路径');
  const absolute = name.startsWith('/') || base.startsWith('/');
  return { file: decodeURIComponent(url.pathname.slice(absolute ? 0 : 1)), line };
}

function favorites(target: string): string[] {
  try {
    const paths = JSON.parse(localStorage.getItem('favorites/' + target) || '[]');
    if (Array.isArray(paths)) return paths.filter((p) => typeof p === 'string');
  } catch {
    /* Private browsing may disable storage. */
  }
  return [];
}

export function Browser({
  target,
  initial,
  line,
  exitHref,
}: {
  target: string;
  initial?: string;
  line?: number;
  exitHref?: string;
}) {
  const [view, go] = useState<View>({ path: initial || '', file: !!initial, line });
  const [saved, setSaved] = useState(() => favorites(target));
  const [saveError, setSaveError] = useState(false);
  const history = useRef<View[]>([]);
  function follow(next: View) {
    history.current.push(view);
    go(next);
  }
  const [result, show] = useState<Result>({});
  const [raw, toggle] = useState(false);
  const [query, search] = useState('');
  const { path, file } = view;
  const ext = path.split('.').at(-1)?.toLowerCase() || '';
  const url = '/api/' + (file ? 'file' : 'files') + '?' + new URLSearchParams({ target, path });
  useEffect(() => {
    const controller = new AbortController();
    search('');
    toggle(!!view.line);
    setSaveError(false);
    show({});
    async function load() {
      const type = file && filePreviewType(path);
      if (type) {
        show({ media: url + '&inline=1', type });
        return;
      }
      const r = await fetch(url, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
        headers: file ? { Range: `bytes=0-${textLimit - 1}` } : undefined,
      });
      if (r.status === 416 && r.headers.get('content-range') === 'bytes */0') {
        show({ text: '', size: 0 });
        return;
      }
      if (!r.ok) throw Error((await r.json()).error);
      if (!file) {
        const entries: Entry[] = await r.json();
        if (!controller.signal.aborted)
          show({
            entries: entries.sort(
              (a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name),
            ),
          });
        return;
      }
      const preview = await readTextPrefix(r);
      if (preview.text.includes('\0')) throw Error('二进制文件，请下载查看');
      if (!controller.signal.aborted) show(preview);
    }
    load().catch((e) => {
      if (!controller.signal.aborted) show({ error: e.message });
    });
    return () => controller.abort();
  }, [view, url, path, file]);
  const { entries, error, media, type, text } = result;
  const md = ['md', 'mdx', 'markdown'].includes(ext);
  const html = ['html', 'htm'].includes(ext);
  const filtered = entries?.filter((x) => x.name.toLowerCase().includes(query.toLowerCase()));
  const favorite = saved.includes(path);
  function bookmark() {
    const next = favorite ? saved.filter((p) => p !== path) : [path, ...saved];
    try {
      localStorage.setItem('favorites/' + target, JSON.stringify(next));
      setSaved(next);
      setSaveError(false);
    } catch {
      setSaveError(true);
    }
  }
  const params = new URLSearchParams({ target, file: path });
  if (view.line) params.set('line', String(view.line));
  return (
    <>
      <div className="filebar line">
        {path && (
          <button
            className="icon"
            aria-label={history.current.length ? '返回上一页' : '上级目录'}
            onClick={() =>
              go(
                history.current.pop() ?? {
                  path: path.startsWith('/') ? '' : path.split('/').slice(0, -1).join('/'),
                  file: false,
                },
              )
            }
          >
            <ArrowLeft />
          </button>
        )}
        <button
          className="trail"
          onClick={() => {
            history.current = [];
            go({ path: '', file: false });
          }}
          title="回到根目录"
        >
          <strong>{path.split('/').at(-1) || '项目根目录'}</strong>
          {path && (
            <small title={path}>
              {path}
              {view.line ? '#L' + view.line : ''}
            </small>
          )}
        </button>
        {!file && (
          <button className="icon" aria-label="刷新文件" onClick={() => go({ ...view })}>
            <RefreshCw />
          </button>
        )}
        {exitHref && (
          <a className="preview-dismiss" href={exitHref}>
            <X aria-hidden="true" />
            退出预览
          </a>
        )}
      </div>
      {file && (
        <div className="file-actions">
          <button aria-pressed={favorite} title="收藏到当前浏览器" onClick={bookmark}>
            <Bookmark />
            {favorite ? '已收藏' : '收藏'}
          </button>
          {text !== undefined && (md || html) && !result.truncated && (
            <button onClick={() => toggle(!raw)}>{raw ? '阅读模式' : '查看源码'}</button>
          )}
          <button onClick={() => go({ ...view })}>刷新</button>
          <a href={url + '&download=1'} download>
            下载
          </a>
          {!exitHref && (
            <a target="_blank" rel="noopener noreferrer" href={'/?' + params + window.location.hash}>
              独立打开 ↗
            </a>
          )}
          {result.size !== undefined && <span>{result.size.toLocaleString()} 字节</span>}
        </div>
      )}
      {saveError && <div role="alert">浏览器无法保存收藏</div>}
      <div className="file-content" key={path}>
        {result.truncated && <p role="status">仅显示前 1 MiB 源码，可下载查看完整文件。</p>}
        {!path && !query && saved.length > 0 && (
          <div className="favorites">
            <h3>本机收藏</h3>
            {saved.map((p) => (
              <button className="file-row" key={p} onClick={() => follow({ path: p, file: true })}>
                <Bookmark />
                <span title={p}>{p}</span>
                <ChevronRight />
              </button>
            ))}
          </div>
        )}
        {error ? (
          <div role="alert">
            {error}
            <button onClick={() => go({ ...view })}>重新加载</button>
          </div>
        ) : entries ? (
          <>
            <input
              className="file-search"
              placeholder="筛选当前目录"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
            {!filtered?.length && <div className="empty">{query ? '未找到文件' : '空目录'}</div>}
            {filtered?.map((e) => (
              <button
                className="file-row"
                key={e.name}
                onClick={() =>
                  follow({ path: path ? path + '/' + e.name : e.name, file: !e.directory })
                }
              >
                {e.directory ? <Folder /> : <FileText />}
                <span>{e.name}</span>
                {e.directory ? (
                  <ChevronRight />
                ) : (
                  <small>{e.size < 1024 ? e.size + ' B' : Math.ceil(e.size / 1024) + ' KB'}</small>
                )}
              </button>
            ))}
          </>
        ) : media ? (
          type?.startsWith('image/') ? (
            <img src={media} alt={path} />
          ) : type === 'application/pdf' ? (
            <iframe src={media} title="PDF 预览" />
          ) : type?.startsWith('video/') ? (
            <video playsInline controls src={media} />
          ) : (
            <audio controls src={media} />
          )
        ) : text !== undefined ? (
          md && !raw && !result.truncated ? (
            <div className="markdown">
              <Suspense fallback={<pre>{text}</pre>}><ReactMarkdown
                components={{
                  img: ({ alt, src }) => {
                    if (
                      typeof src !== 'string' ||
                      !src ||
                      /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(src)
                    )
                      return <i>{alt}</i>;
                    try {
                      const { file } = fileLocation(src, path);
                      if (
                        filePreviewType(file)?.startsWith('image/')
                      )
                        return (
                          <img
                            loading="lazy"
                            alt={alt || file}
                            src={'/api/file?' + new URLSearchParams({ target, path: file, inline: '1' })}
                          />
                        );
                    } catch {
                      /* An invalid inline image should not hide the document. */
                    }
                    return <i>{alt}</i>;
                  },
                  pre: Code,
                  a: ({ children, href }) => {
                    if (!href) return <span>{children}</span>;
                    const service = localService(href);
                    if (service)
                      return (
                        <a
                          href={href}
                          onClick={(e) => {
                            e.preventDefault();
                            void openService(target, service);
                          }}
                        >
                          {children}
                        </a>
                      );
                    if (/^https?:/i.test(href))
                      return (
                        <a target="_blank" rel="noreferrer" href={href}>
                          {children}
                        </a>
                      );
                    if (/^(?:#|[a-z][a-z0-9+.-]*:|\/\/)/i.test(href))
                      return <span>{children}</span>;
                    return (
                      <a
                        href={href}
                        onClick={(e) => {
                          e.preventDefault();
                          try {
                            const next = fileLocation(href, path);
                            follow({ path: next.file, file: true, line: next.line });
                          } catch {
                            show({ error: '无效的文件路径' });
                          }
                        }}
                      >
                        {children}
                      </a>
                    );
                  },
                }}
              >
                {text}
              </ReactMarkdown></Suspense>
            </div>
          ) : html && !raw && !result.truncated ? (
            <iframe
              title="静态 HTML 预览"
              sandbox=""
              srcDoc={
                '<meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; style-src &apos;unsafe-inline&apos;; img-src data:">' +
                text
              }
            />
          ) : (
            <Code source={text} language={ext} numbered line={view.line} />
          )
        ) : (
          <div className="empty">读取中…</div>
        )}
      </div>
    </>
  );
}
export type PreviewLocation = { file?: string; line?: number };
export function Preview({
  target,
  capabilities,
  ref: control,
}: {
  target: string;
  capabilities?: Project['capabilities'];
  ref?: Ref<(location: PreviewLocation) => void>;
}) {
  const [initial, select] = useState<PreviewLocation>({});
  const ref = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState<'files' | 'web'>();
  function open(location: PreviewLocation) {
    select(location);
    setTab(capabilities?.files ? 'files' : 'web');
    if (!ref.current?.open) {
      if (matchMedia('(max-width: 800px)').matches) ref.current?.showModal();
      else ref.current?.show();
    }
  }
  useImperativeHandle(control, () => open, [capabilities?.files]);
  if (!capabilities?.files && !capabilities?.ports) return null;
  const label = capabilities.files
    ? capabilities.ports ? '文件与服务预览' : '文件预览'
    : '服务预览';
  return (
    <>
      <button
        className="icon"
        aria-label={label}
        title={label}
        onClick={() => open({})}
      >
        <Folder />
      </button>
      {createPortal(
        <dialog
          className="preview"
          aria-label="项目预览"
          ref={ref}
          onKeyDown={(e) => {
            if (e.key === 'Escape') e.currentTarget.close();
          }}
          onClose={(e) => {
            if (!e.currentTarget.open) setTab(undefined);
          }}
        >
          <div className="line preview-head">
            {(['files', 'web'] as const)
              .filter((k) => k === 'files' ? capabilities.files : capabilities.ports)
              .map((k) => (
                <button aria-pressed={tab === k} key={k} onClick={() => setTab(k)}>
                  {k === 'files' ? (
                    <>
                      <Folder />
                      文件
                    </>
                  ) : (
                    <>
                      <Globe />
                      Web 服务
                    </>
                  )}
                </button>
              ))}
            <strong title={target}>{target}</strong>
            <button className="preview-dismiss" aria-label="关闭预览" onClick={() => ref.current?.close()}>
              <X aria-hidden="true" />
              关闭
            </button>
          </div>
          {tab && capabilities.files && (
            <div className="preview-files" hidden={tab !== 'files'}>
              <Browser
                key={JSON.stringify(initial)}
                target={target}
                initial={initial.file}
                line={initial.line}
              />
            </div>
          )}
          {tab === 'web' && capabilities.ports && <Service target={target} />}
        </dialog>,
        document.body,
      )}
    </>
  );
}
