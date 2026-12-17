import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import {
  ArrowLeft,
  ChevronRight,
  ClipboardPaste,
  FilePlus2,
  ImagePlus,
  Plus,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { clipboardImage, type useAttachments } from './ComposerImage';
import type { Skill } from '../shared';
import './composer-menu.css';

type Token = { start: number; end: number; query: string };

export function useSkills(
  { id, target, agent }: { id?: string; target: string; agent: string },
  version: number | undefined,
  area: RefObject<HTMLTextAreaElement | null>,
  draft: string,
  setDraft: (s: string) => void,
) {
  const [selected, select] = useState<string[]>([]);
  const [token, setToken] = useState<Token>();
  const [menu, setMenu] = useState<'add' | 'skills'>();
  const [query, search] = useState('');
  const [index, highlight] = useState(0);
  const [list, setList] = useState<Skill[]>();
  const [error, fail] = useState(false);
  const visible = !!token || menu === 'skills';
  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    fail(false);
    setList(undefined);
    void (async () => {
      const result = await fetch('/api/skills', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(id ? { id } : { target, agent }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      });
      if (!result.ok) throw Error();
      const data = await result.json();
      if (!controller.signal.aborted) setList(data);
    })().catch(() => {
      if (!controller.signal.aborted) fail(true);
    });
    return () => controller.abort();
  }, [visible, id, target, agent, version]);

  const term = (token?.query ?? query).trim().toLowerCase();
  const matches =
    list?.filter(
      (s) =>
        !selected.includes(s.name) && (s.name + ' ' + s.description).toLowerCase().includes(term),
    ) ?? [];
  const active = Math.min(index, Math.max(0, matches.length - 1));
  function close() {
    setMenu(undefined);
    setToken(undefined);
    highlight(0);
    search('');
  }
  function change(el: HTMLTextAreaElement) {
    const value = el.value,
      end = el.selectionStart;
    setDraft(value);
    const match = value.slice(0, end).match(/(?:^|\s)(\$[\p{L}\p{N}_.:-]*)$/u);
    setToken(
      match && end === el.selectionEnd
        ? { start: end - match[1].length, end, query: match[1].slice(1) }
        : undefined,
    );
    highlight(0);
  }
  function choose(name: string) {
    select((prev) => (prev.includes(name) ? prev : [...prev, name]));
    if (token) setDraft(draft.slice(0, token.start) + draft.slice(token.end));
    close();
    requestAnimationFrame(() => {
      area.current?.focus({ preventScroll: true });
      if (token) area.current?.setSelectionRange(token.start, token.start);
    });
  }
  function key(e: KeyboardEvent) {
    if (!visible || e.nativeEvent.isComposing) return false;
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      return true;
    }
    if (token && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
      setToken(undefined);
      return false;
    }
    if (!matches.length) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      highlight((active + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length);
      return true;
    }
    if ((e.key === 'Enter' || (token && e.key === 'Tab')) && !e.shiftKey) {
      e.preventDefault();
      choose(matches[active].name);
      return true;
    }
    return false;
  }
  return {
    selected,
    select,
    menu,
    setMenu,
    query,
    search,
    token,
    setToken,
    active,
    highlight,
    list,
    matches,
    error,
    close,
    choose,
    key,
    change,
  };
}
type Picker = ReturnType<typeof useSkills>;
function Results({ picker: p }: { picker: Picker }) {
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    container.current?.children[p.active]?.scrollIntoView({ block: 'nearest' });
  }, [p.active, p.matches.length]);
  return (
    <div ref={container} className="skill-results" role="listbox" aria-label="可用 Skills">
      {!p.matches.length && (
        <p role="status">
          {p.error
            ? '加载失败，请重新打开'
            : !p.list
              ? '正在加载…'
              : !p.list.length
                ? '暂无可用清单，可直接输入 $名称'
                : p.query || p.token?.query
                  ? '没有匹配的 Skill'
                  : '已全部添加'}
        </p>
      )}
      {p.matches.map((s, i) => (
        <button
          key={s.name}
          role="option"
          aria-selected={p.active === i}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => p.choose(s.name)}
        >
          <Sparkles />
          <span>
            <strong>{s.name.slice(1)}</strong>
            <small>{s.description}</small>
          </span>
        </button>
      ))}
    </div>
  );
}

export function Suggestions({ picker }: { picker: Picker }) {
  if (!picker.token) return null;
  return (
    <div className="skill-suggestions">
      <Results picker={picker} />
    </div>
  );
}
export function ComposerMenu({
  picker: p,
  attachments: a,
  images,
  files,
  disabled,
}: {
  picker: Picker;
  attachments: ReturnType<typeof useAttachments>;
  images: boolean;
  files: boolean;
  disabled: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const filter = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const panel = dialog.current!;
    if (!p.menu) {
      panel.close();
      return;
    }
    const position = () => {
      const r = trigger.current!.getBoundingClientRect();
      panel.style.setProperty('--anchor-left', r.left + 'px');
      panel.style.setProperty('--anchor-bottom', window.innerHeight - r.top + 7 + 'px');
    };
    position();
    if (!panel.open) panel.showModal();
    if (p.menu === 'skills' && matchMedia('(pointer:fine)').matches) filter.current?.focus();
    window.addEventListener('resize', position);
    return () => window.removeEventListener('resize', position);
  }, [p.menu]);
  const canImage = images && !a.image,
    canFile = files && !a.file;
  function pickFile() {
    p.close();
    dialog.current?.close();
    input.current?.click();
  }
  return (
    <div className="image-menu">
      <input
        hidden
        ref={input}
        type="file"
        accept={canFile ? undefined : 'image/*'}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void a.addFile(f);
          e.target.value = '';
        }}
      />
      <button
        className="icon"
        ref={trigger}
        aria-label="添加附件或 Skill"
        title="添加附件或 Skill"
        disabled={disabled}
        aria-expanded={!!p.menu}
        onClick={() => {
          p.setToken(undefined);
          p.setMenu('add');
        }}
      >
        <Plus />
      </button>
      <dialog
        ref={dialog}
        className="composer-actions"
        aria-label={p.menu === 'skills' ? '选择 Skill' : '添加附件或 Skill'}
        onCancel={p.close}
        onClick={(e) => {
          if (e.target === dialog.current) p.close();
        }}
      >
        {p.menu === 'add' ? (
          <div className="add-list">
            {(canImage || canFile) && (
              <button onClick={pickFile}>
                {canFile ? <FilePlus2 /> : <ImagePlus />}
                {canFile ? (canImage ? '添加图片和文件' : '添加文本文件') : '选择图片'}
              </button>
            )}
            {canImage && (
              <button
                onClick={() => {
                  p.close();
                  void a.add(clipboardImage);
                }}
              >
                <ClipboardPaste />
                从剪贴板粘贴
              </button>
            )}
            <button onClick={() => p.setMenu('skills')}>
              <Sparkles />
              Skills
              <ChevronRight />
            </button>
          </div>
        ) : (
          <div className="skill-panel">
            <div className="line">
              <button
                className="icon"
                aria-label="返回"
                onClick={() => {
                  p.setMenu('add');
                  p.search('');
                  p.highlight(0);
                }}
              >
                <ArrowLeft />
              </button>
              <strong className="grow">Skills</strong>
              <button className="icon" aria-label="关闭" onClick={p.close}>
                <X />
              </button>
            </div>
            <label>
              <Search />
              <input
                ref={filter}
                type="search"
                aria-label="搜索 Skill"
                placeholder="搜索 Skill"
                value={p.query}
                onChange={(e) => {
                  p.search(e.target.value);
                  p.highlight(0);
                }}
                onKeyDown={p.key}
              />
            </label>
            <Results picker={p} />
          </div>
        )}
      </dialog>
    </div>
  );
}
