import { createPortal } from 'react-dom';
import { localService } from '../shared';
import { Code } from './controls';
import { useEffect, useRef, useState, useImperativeHandle, type Ref } from 'react';
import {
  ChevronRight,
  ArrowLeft,
  Download,
  ExternalLink,
  FileText,
  Folder,
  Globe,
  RefreshCw,
  X,
} from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import './preview.css';

type Entry = { name: string; directory: boolean; size: number };
type View = { path: string; file: boolean };
type Result = { entries?: Entry[]; text?: string; media?: string; type?: string; error?: string };
const types = new Map(
  Object.entries({
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    avif: 'image/avif',
    pdf: 'application/pdf',
    mp4: 'video/mp4',
    webm: 'video/webm',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
  }),
);
// A fresh, host-bound ticket is submitted only on an explicit user gesture.
export async function openService(target: string, url: URL) {
  const tab = window.open('about:blank', '_blank');
  if (tab) {
    tab.opener = null;
    tab.document.title = '沙箱服务预览';
    tab.document.body.textContent = '正在连接沙箱服务…';
  }
  try {
    const r = await fetch('/api/service', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target, port: Number(url.port || 80) }),
      signal: AbortSignal.timeout(12000),
    });
    const grant = await r.json();
    if (!r.ok) throw Error(grant.error || '连接失败，请重试');
    if (tab?.closed) return;
    const doc = tab?.document ?? document;
    const form = doc.createElement('form');
    form.method = 'post';
    form.action = grant.action;
    for (const [name, value] of [
      ['ticket', grant.ticket],
      ['path', url.pathname + url.search + url.hash],
    ]) {
      const input = doc.createElement('input');
      input.type = 'hidden';
      input.name = name;
      input.value = value;
      form.append(input);
    }
    doc.body.append(form);
    form.submit();
    form.remove();
  } catch (e) {
    const message = (e as Error).message;
    if (tab && !tab.closed) tab.document.body.textContent = message;
    else if (!tab) window.alert(message);
  }
}
function Service({ target }: { target: string }) {
  const [port, setPort] = useState('3000');
  const valid =
    /^\d+$/.test(port) &&
    Number(port) > 0 &&
    Number(port) <= 65535 &&
    ![40000, 44772].includes(Number(port));
  function launch(value: string) {
    setPort(value);
    void openService(target, new URL('http://localhost:' + value));
  }
  return (
    <div className="service-form">
      <Globe />
      <h2>预览 Web 服务</h2>
      <p>输入沙箱中正在运行的 HTTP 服务端口，或直接点击对话里的本地链接。</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) launch(port);
        }}
      >
        <label htmlFor="port">服务端口</label>
        <input
          id="port"
          inputMode="numeric"
          value={port}
          onChange={(e) => setPort(e.target.value.replace(/\D/g, '').slice(0, 5))}
        />
        <div className="line">
          {['3000', '5173', '8000', '8080'].map((p) => (
            <button key={p} type="button" onClick={() => launch(p)}>
              {p}
            </button>
          ))}
        </div>
        <button className="primary" disabled={!valid}>
          打开预览 <ExternalLink />
        </button>
      </form>
    </div>
  );
}
export function Browser({
  target,
  initial,
  standalone,
}: {
  target: string;
  initial?: string;
  standalone?: boolean;
}) {
  const [view, go] = useState<View>({ path: initial || '', file: !!initial });
  const [result, show] = useState<Result>({});
  const [raw, toggle] = useState(false);
  const [query, search] = useState('');
  const { path, file } = view;
  const ext = path.split('.').at(-1)?.toLowerCase() || '';
  const url = '/api/' + (file ? 'file' : 'files') + '?' + new URLSearchParams({ target, path });
  useEffect(() => {
    const controller = new AbortController();
    let blob = '';
    search('');
    toggle(false);
    show({});
    async function load() {
      const r = await fetch(url, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
      });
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
      const data = await r.blob();
      if (controller.signal.aborted) return;
      const type = types.get(ext);
      if (type) {
        blob = URL.createObjectURL(data.slice(0, data.size, type));
        show({ media: blob, type });
        return;
      }
      if (data.size > 512 * 1024) throw Error('文本超过 512 KB，请下载查看');
      const text = await data.text();
      if (text.includes('\0')) throw Error('二进制文件，请下载查看');
      if (!controller.signal.aborted) show({ text });
    }
    load().catch((e) => {
      if (!controller.signal.aborted) show({ error: e.message });
    });
    return () => {
      controller.abort();
      if (blob) URL.revokeObjectURL(blob);
    };
  }, [view, url, ext, file]);
  const { entries, error, media, type, text } = result;
  const md = ['md', 'mdx', 'markdown'].includes(ext);
  const html = ['html', 'htm'].includes(ext);
  const filtered = entries?.filter((x) => x.name.toLowerCase().includes(query.toLowerCase()));
  return (
    <>
      <div className="filebar line">
        {path && (
          <button
            className="icon"
            aria-label="上级目录"
            onClick={() =>
              go({
                path: path.startsWith('/') ? '' : path.split('/').slice(0, -1).join('/'),
                file: false,
              })
            }
          >
            <ArrowLeft />
          </button>
        )}
        <button className="trail" onClick={() => go({ path: '', file: false })} title="回到根目录">
          <strong>{path.split('/').at(-1) || '项目根目录'}</strong>
          {path && <small title={path}>{path}</small>}
        </button>
        {file && !standalone && (
          <a
            className="icon"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="独立打开"
            title="独立打开"
            href={'/?' + new URLSearchParams({ target, file: path })}
          >
            <ExternalLink />
          </a>
        )}
        {file && (md || html) && (
          <button onClick={() => toggle(!raw)}>{raw ? '阅读' : '源码'}</button>
        )}
        {file && (
          <a className="icon" href={url + '&download=1'} download aria-label="下载">
            <Download />
          </a>
        )}
        <button className="icon" aria-label="刷新文件" onClick={() => go({ ...view })}>
          <RefreshCw />
        </button>
      </div>
      <div className="file-content" key={path}>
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
                  go({ path: path ? path + '/' + e.name : e.name, file: !e.directory })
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
            <video controls src={media} />
          ) : (
            <audio controls src={media} />
          )
        ) : text !== undefined ? (
          md && !raw ? (
            <div className="markdown">
              <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                components={{
                  img: ({ alt }) => <i>{alt}</i>,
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
                            const base = new URL(
                              '/' + path.split('/').map(encodeURIComponent).join('/'),
                              location.origin,
                            );
                            const next = new URL(href, base);
                            if (next.origin === location.origin) {
                              const absolute = href.startsWith('/') || path.startsWith('/');
                              go({
                                path: decodeURIComponent(next.pathname.slice(absolute ? 0 : 1)),
                                file: true,
                              });
                            }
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
              </ReactMarkdown>
            </div>
          ) : html && !raw ? (
            <iframe
              title="静态 HTML 预览"
              sandbox=""
              srcDoc={
                '<meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; style-src &apos;unsafe-inline&apos;; img-src data:">' +
                text
              }
            />
          ) : (
            <Code source={text} language={ext} />
          )
        ) : (
          <div className="empty">读取中…</div>
        )}
      </div>
    </>
  );
}
export type PreviewLocation = { file?: string };
export function Preview({
  target,
  ref: control,
}: {
  target: string;
  ref?: Ref<(location: PreviewLocation) => void>;
}) {
  const [initial, select] = useState<PreviewLocation>({});
  const ref = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState<'files' | 'web'>();
  function open(location: PreviewLocation) {
    select(location);
    setTab('files');
    if (!ref.current?.open) {
      if (matchMedia('(max-width: 800px)').matches) ref.current?.showModal();
      else ref.current?.show();
    }
  }
  useImperativeHandle(control, () => open, []);
  return (
    <>
      <button
        className="icon"
        aria-label="文件与服务预览"
        title="文件与服务预览"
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
            <strong>{target}</strong>
            <button className="icon" aria-label="关闭预览" onClick={() => ref.current?.close()}>
              <X />
            </button>
          </div>
          <div className="line preview-tabs">
            {(['files', 'web'] as const).map((k) => (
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
          </div>
          {tab === 'files' ? (
            <Browser key={initial.file} target={target} initial={initial.file} />
          ) : tab === 'web' ? (
            <Service target={target} />
          ) : null}
        </dialog>,
        document.body,
      )}
    </>
  );
}
