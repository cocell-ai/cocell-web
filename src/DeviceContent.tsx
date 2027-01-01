import { useEffect, useState } from 'react';
import { manage, names, pool } from './maintenance';

type Catalog = {
  model: string;
  url: string;
  provider?: string;
  revision: string;
  skills: { name: string; digest: string }[];
  servers: { name: string; type: string; portable: boolean; enabled: boolean }[];
};
type Kind = 'skill' | 'mcp';
type Payload = { text?: string; server?: { url?: string; command?: string; args?: string[] } };
const message = (e: unknown) => (e instanceof Error ? e.message : '请求失败');
export function DeviceContent({ device, targets, gemini }: { device: string; targets: string[]; gemini: boolean }) {
  const [agent, set] = useState('codex');
  return (
    <>
      <div className="m-row">
        {(['codex', 'claude', 'gemini'] as const).filter(c => gemini || c !== 'gemini').map((c) => (
          <button key={c} aria-pressed={agent === c} onClick={() => set(c)}>
            {names[c]}
          </button>
        ))}
      </div>
      <Config key={device + agent} device={device} targets={targets} component={agent} />
    </>
  );
}
function Config({ device, targets, component }: { device: string; targets: string[]; component: string }) {
  const gemini = component === 'gemini';
  const [data, set] = useState<Catalog>();
  const [busy, lock] = useState(false);
  const [result, report] = useState('');
  const [kind, pick] = useState<Kind>('skill');
  const [name, select] = useState('');
  const [text, edit] = useState('');
  const [dest, to] = useState<string[]>([]);
  const [differences, compare] = useState<Record<string, Catalog>>({});
  const [revision, bump] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    void manage<Catalog>(device, 'catalog', { component }, abort.signal)
      .then(set)
      .catch((e) => {
        if (!abort.signal.aborted) report(message(e));
      });
    return () => abort.abort();
  }, [revision, device, component]);
  async function run(fn: () => Promise<void>) {
    lock(true);
    report('');
    try {
      await fn();
    } catch (e) {
      report(message(e));
    } finally {
      lock(false);
    }
  }
  function reset(k: Kind, n = '', content = '') {
    pick(k);
    select(n);
    edit(content);
    to([]);
  }
  if (!data) return <small>{result || '读取配置…'}</small>;
  const existing =
    kind === 'skill' ? data.skills.find((x) => x.name === name) : data.servers.find((x) => x.name === name);
  const args = {
    component,
    kind,
    name,
    revision: data.revision,
    expected: data.skills.find((x) => x.name === name)?.digest,
  };
  async function load(n: string) {
    const content = await manage<Payload>(device, 'export', { ...args, name: n });
    reset(kind, n, content.text ?? JSON.stringify(content.server, null, 2));
  }
  async function diff() {
    const rows: Record<string, Catalog> = {};
    await pool(targets, async (id) => {
      try {
        rows[id] = await manage<Catalog>(id, 'catalog', { component });
      } catch {}
    });
    compare(rows);
    if (Object.keys(rows).length < targets.length) report('部分设备读取失败');
  }
  async function copyModel(id: string) {
    const row = differences[id];
    if (!row || !data) return;
    if (
      !confirm(
        '将 ' +
          device +
          ' 的默认模型' +
          (data.url ? '和服务地址 ' + data.url : '') +
          ' 应用到 ' +
          id +
          '？目标设备会继续使用自己的认证信息。',
      )
    )
      return;
    await manage(id, 'settings', {
      component,
      revision: row.revision,
      model: data.model,
      ...(data.url && { url: data.url }),
    });
    await diff();
    report('已更新 ' + id + ' 的配置');
  }
  async function sync() {
    if (!dest.length || !confirm('请确认内容不含凭据。将同步到 ' + dest.join('、') + '，跳过同名配置。'))
      return;
    const content = await manage<Payload>(device, 'export', args);
    if ((content.text ?? JSON.stringify(content.server, null, 2)) !== text)
      throw Error('请先保存并重新读取内容');
    const results: string[] = [];
    await pool(dest, async (id) => {
      try {
        const other = await manage<Catalog>(id, 'catalog', { component });
        if ((kind === 'skill' ? other.skills : other.servers).some((s) => s.name === name))
          throw Error('同名配置已跳过');
        await manage(id, 'import', {
          component,
          kind,
          name,
          revision: other.revision,
          text: content.text,
          server: content.server,
        });
        results.push(id + ' 已同步');
      } catch (e) {
        results.push(id + ' ' + message(e));
      }
    });
    report(results.join('\n'));
  }
  return (
    <fieldset className="config" disabled={busy}>
      <details>
        <summary>{gemini ? '默认模型' : '模型与服务地址'} {data.provider && ' · ' + data.provider}</summary>
        <form
          key={data.revision}
          onSubmit={(e) => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            if (!confirm(gemini ? '保存 Gemini 默认模型到设备？' : '保存到设备的用户配置？切换地址前请核对可信域名，原有认证信息可能随请求发送。'))
              return;
            void run(async () => {
              const url = String(form.get('url') ?? '').trim();
              await manage(device, 'settings', {
                component,
                revision: data.revision,
                model: String(form.get('model')).trim(),
                ...(url !== data.url && { url }),
              });
              report('已备份并保存。新会话或服务重启后生效。');
              bump(revision + 1);
            });
          }}
        >
          <label>
            默认模型
            <input name="model" defaultValue={data.model} placeholder="沿用 Agent 默认值" />
          </label>
          {!gemini && <label>
            服务地址
            <input name="url" type="url" defaultValue={data.url} placeholder="默认地址或环境变量" />
          </label>}
          <small>将重新序列化用户配置，保留本机备份。登录请在设备终端使用原生 CLI，密钥不参与同步。</small>
          <button>保存配置</button>
        </form>
      </details>
      {!!targets.length && (
        <details>
          <summary>设备配置差异与同步</summary>
          <button onClick={() => void run(diff)}>对比其他设备</button>
          {targets.map((id) => {
            const row = differences[id];
            if (!row) return null;
            const skills = data.skills.filter(
              (x) => !row.skills.some((y) => y.name === x.name && y.digest === x.digest),
            );
            const missing = data.servers.filter((x) => !row.servers.some((y) => y.name === x.name));
            return (
              <div className="job-row" key={id}>
                <b>{id}</b>
                <span>{row.model || '默认模型'}</span>
                <small>
                  {row.url || '默认地址'} · {skills.length} 个 Skill 不同 · 缺少 {missing.length} 个 MCP
                </small>
                <button onClick={() => void run(() => copyModel(id))}>{gemini ? '同步模型' : '同步模型与地址'}</button>
              </div>
            );
          })}
        </details>
      )}
      <div className="m-row">
        <button aria-pressed={kind === 'skill'} onClick={() => reset('skill')}>
          Skills · {data.skills.length}
        </button>
        <button aria-pressed={kind === 'mcp'} onClick={() => reset('mcp')}>
          MCP · {data.servers.length}
        </button>
      </div>
      <small>
        {kind === 'skill'
          ? '管理用户目录下的独立 SKILL.md 文件。含脚本或资源的目录不自动同步。'
          : '仅同步不含参数或凭据的基础配置。同步前请核对服务地址和启动命令。'}
      </small>
      <div className="entry-list">
        {(kind === 'skill' ? data.skills : data.servers).map((row) => (
          <div key={row.name} className="m-row">
            <button onClick={() => void run(() => load(row.name))}>{row.name}</button>
            <small>
              {'digest' in row
                ? row.digest
                : row.type + (row.enabled ? '' : ' · 已停用') + (row.portable ? '' : ' · 本机')}
            </small>
            <button
              className="danger"
              onClick={() => {
                if (confirm('从 ' + device + ' 移除 ' + row.name + '？'))
                  void run(async () => {
                    await manage(device, 'delete', {
                      component,
                      kind,
                      name: row.name,
                      revision: data.revision,
                      expected: 'digest' in row ? row.digest : undefined,
                    });
                    reset(kind);
                    bump(revision + 1);
                    report('已移除');
                  });
              }}
            >
              移除
            </button>
          </div>
        ))}
      </div>
      <label>
        名称
        <input
          value={name}
          placeholder={kind === 'skill' ? 'my-skill' : 'my-server'}
          onChange={(e) => {
            select(e.target.value);
            to([]);
          }}
        />
      </label>
      <label>
        {kind === 'skill' ? 'SKILL.md' : 'MCP 配置 JSON'}
        <textarea
          value={text}
          rows={5}
          onChange={(e) => edit(e.target.value)}
          placeholder={kind === 'skill' ? '粘贴已审核的 Skill 内容' : '{"url":"https://example.org/mcp"}'}
        />
      </label>
      <div className="m-row">
        <button
          disabled={!name || !text}
          onClick={() => {
            if (!confirm((existing ? '覆盖' : '安装') + ' ' + name + '？请确认内容来自可信来源。')) return;
            void run(async () => {
              await manage(device, 'import', {
                ...args,
                replace: !!existing,
                ...(kind === 'skill' ? { text } : { server: JSON.parse(text) }),
              });
              bump(revision + 1);
              report('已保存');
            });
          }}
        >
          {existing ? '更新' : '安装'}
        </button>
        <button onClick={() => reset(kind)}>清空</button>
      </div>
      {!!targets.length && existing && text && (
        <>
          <small>同步到其他设备</small>
          <div className="m-row">
            {targets.map((id) => (
              <label key={id}>
                <input
                  type="checkbox"
                  checked={dest.includes(id)}
                  onChange={(e) => to(e.target.checked ? [...dest, id] : dest.filter((x) => x !== id))}
                />
                {id}
              </label>
            ))}
            <button disabled={!dest.length} onClick={() => void run(sync)}>
              同步
            </button>
          </div>
        </>
      )}
      {result && <p role="status">{result}</p>}
    </fieldset>
  );
}
