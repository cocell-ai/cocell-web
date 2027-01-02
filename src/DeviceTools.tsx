import { useState, useEffect, useRef } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { Folder, File, ChevronLeft } from 'lucide-react';
import { manage, type Overview } from './maintenance';

function Shell({ device }: { device: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [message, show] = useState('正在连接终端…');
  useEffect(() => {
    const element = ref.current!;
    const term = new Terminal({
      fontSize: 13,
      cursorBlink: true,
      scrollback: 1500,
      theme: { background: '#20231e' },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(element);
    const socket = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/api/terminal/' + encodeURIComponent(device));
    socket.binaryType = 'arraybuffer';
    function send(data: object) {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(data));
    }
    term.onData((data) => send({ data }));
    term.onResize(({ cols, rows }) => send({ cols, rows }));
    socket.onopen = () => {
      fit.fit();
      send({ cols: term.cols, rows: term.rows });
      show('');
      term.focus();
    };
    socket.onmessage = (e) => term.write(new Uint8Array(e.data));
    socket.onclose = () => show('终端已关闭。可重新打开连接。');
    const observer = new ResizeObserver(() => {
      if (element.offsetWidth) fit.fit();
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      socket.close();
      term.dispose();
    };
  }, [device]);
  return (
    <>
      {message && <small>{message}</small>}
      <div ref={ref} className="device-shell" />
    </>
  );
}
type Directory = { total: number; entries: { name: string; dir: boolean }[] };
const encode = (data: Uint8Array) => btoa(Array.from(data, (x) => String.fromCharCode(x)).join(''));
function Files({ device }: { device: string }) {
  const [path, cd] = useState('');
  const [list, set] = useState<Directory>();
  const [page, go] = useState(0);
  const [error, warn] = useState('');
  const [version, bump] = useState(0);
  const [busy, lock] = useState(false);
  const [file, select] = useState<{ path: string; revision: string; text: string; original: string }>();
  const full = (name: string) => (path ? path + '/' + name : name);
  useEffect(() => {
    const c = new AbortController();
    set(undefined);
    warn('');
    void manage<Directory>(device, 'files', { path, offset: page * 200 }, c.signal)
      .then(set)
      .catch((e) => {
        if (!c.signal.aborted) warn(e.message);
      });
    return () => c.abort();
  }, [device, path, page, version]);
  async function run(work: () => Promise<void>) {
    lock(true);
    warn('');
    try {
      await work();
    } catch (e) {
      warn(e instanceof Error ? e.message : '操作失败');
    } finally {
      lock(false);
    }
  }
  function dir(p: string) {
    cd(p);
    go(0);
  }
  async function open(name: string, download = false) {
    const result = await manage<{ data: string; revision: string }>(device, 'read', { path: full(name) });
    const bytes = Uint8Array.from(atob(result.data), (v) => v.charCodeAt(0));
    if (download) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } else {
      let text = '';
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        throw Error('此文件无法作为 UTF-8 文本编辑');
      }
      if (text.includes('\0')) throw Error('请直接下载二进制文件');
      select({ path: full(name), text, original: text, revision: result.revision });
    }
  }
  return (
    <fieldset className="config" disabled={busy}>
      <small>仅用户目录，单文件不超过 1 MB。软链接和部分凭据路径不可访问。</small>
      {file ? (
        <>
          <strong>~/{file.path}</strong>
          <textarea rows={13} value={file.text} onChange={(e) => select({ ...file, text: e.target.value })} />
          <div className="m-row">
            <button
              onClick={() => {
                if (file.text === file.original || confirm('放弃未保存的修改？')) select(undefined);
              }}
            >
              返回
            </button>
            <button
              disabled={file.original === file.text}
              onClick={() =>
                void run(async () => {
                  if (!confirm('覆盖 ' + file.path + '？')) return;
                  await manage(device, 'write', {
                    path: file.path,
                    revision: file.revision,
                    data: encode(new TextEncoder().encode(file.text)),
                  });
                  select(undefined);
                  bump(version + 1);
                })
              }
            >
              保存
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="m-row">
            <button disabled={!path} onClick={() => dir(path.split('/').slice(0, -1).join('/'))}>
              <ChevronLeft />
              上级
            </button>
            <strong>~/{path}</strong>
            <label className="upload">
              上传
              <input
                type="file"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (f)
                    void run(async () => {
                      if (f.size > 1024 * 1024) throw Error('文件不能超过 1 MB');
                      await manage(device, 'write', {
                        path: full(f.name),
                        revision: null,
                        data: encode(new Uint8Array(await f.arrayBuffer())),
                      });
                      bump(version + 1);
                    });
                }}
              />
            </label>
          </div>
          <div className="entry-list">
            {list?.entries.map((e) => (
              <div className="m-row" key={e.name}>
                <button onClick={() => (e.dir ? dir(full(e.name)) : void run(() => open(e.name)))}>
                  {e.dir ? <Folder /> : <File />}
                  {e.name}
                </button>
                {!e.dir && <button onClick={() => void run(() => open(e.name, true))}>下载</button>}
              </div>
            ))}
          </div>
          {list && list.total > 200 && (
            <div className="m-row">
              <button disabled={!page} onClick={() => go(page - 1)}>
                上一页
              </button>
              <button disabled={(page + 1) * 200 >= list.total} onClick={() => go(page + 1)}>
                下一页
              </button>
            </div>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}
export default function Tools({ device, access }: { device: string; access: Overview['access'] }) {
  const [shell, set] = useState(false);
  return (
    <>
      {access.terminal && <button onClick={() => set(!shell)}>{shell ? '关闭终端' : '打开终端'}</button>}
      {shell && <Shell device={device} />}
      {access.files && <Files device={device} />}
      {(!access.terminal || !access.files) && (
        <p>
          在设备上执行 <code>cocell manager enable --terminal --files</code>，再运行 <code>cocell restart</code>。仅保留需要的参数，每次执行都会重设这两项授权。
        </p>
      )}
    </>
  );
}
