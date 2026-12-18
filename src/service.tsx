import { useState } from 'react';
import { ExternalLink, Globe } from 'lucide-react';
import { localService } from '../shared';
import { api } from './api';

function recentPorts(target: string): string[] {
  try {
    return (localStorage.getItem('ports/' + target) || '')
      .split(',')
      .filter((p) => /^\d{1,5}$/.test(p) && parseService(p));
  } catch {
    return [];
  }
}

function parseService(input: string) {
  const value = input.trim();
  if (!value || /[\s\\]/.test(value)) return;
  const address = /^\d+(?:[/?#]|$)/.test(value) ? 'localhost:' + value : value;
  const url = localService(/^(?:http:)?\/\//i.test(address) ? address : 'http://' + address);
  if (!url || url.pathname.startsWith('//') || ['40000', '44772'].includes(url.port)) return;
  return url;
}

// A fresh, host-bound ticket is submitted only on an explicit user gesture.
export async function openService(target: string, url: URL) {
  const tab = window.open('about:blank', '_blank');
  if (tab) {
    tab.opener = null;
    tab.document.title = '沙箱服务预览';
    tab.document.body.textContent = '正在连接沙箱服务…';
  }
  try {
    const port = url.port || '80';
    const grant = await api<{ action: string; ticket: string }>(
      'service',
      { target, port: Number(port) },
      AbortSignal.timeout(12000),
    );
    try {
      // Never persist paths, query strings, or credentials from a shared link.
      localStorage.setItem(
        'ports/' + target,
        [port, ...recentPorts(target).filter((p) => p !== port)].slice(0, 5).join(','),
      );
    } catch {
      /* Storage may be disabled. */
    }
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

export function Service({ target }: { target: string }) {
  const [input, setInput] = useState('');
  const url = parseService(input);
  const recent = recentPorts(target);
  return (
    <div className="service-form">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (url) void openService(target, url);
        }}
      >
        <label htmlFor="address">端口或本地 HTTP 地址</label>
        <div className="line">
          <input
            id="address"
            type="text"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            placeholder="5173 或 localhost:5173/app"
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
          <button className="primary" disabled={!url}>
            打开 <ExternalLink />
          </button>
        </div>
        <p aria-live="polite">
          {input && !url
            ? '请输入可用的端口，或 localhost、127.0.0.1、*.local 的 HTTP 地址。'
            : '在独立页面打开当前沙箱的服务，保留路径、参数和页内位置。'}
        </p>
      </form>
      {recent.length > 0 && (
        <>
          <h3>最近使用</h3>
          {recent.map((port) => (
            <button
              className="file-row"
              key={port}
              onClick={() => void openService(target, parseService(port)!)}
            >
              <Globe />
              <span>localhost:{port}</span>
              <ExternalLink />
            </button>
          ))}
        </>
      )}
      <h3>常用端口</h3>
      <div className="line ports">
        {['3000', '5173', '8000', '8080'].map((port) => (
          <button key={port} onClick={() => void openService(target, parseService(port)!)}>
            {port}
          </button>
        ))}
      </div>
    </div>
  );
}
