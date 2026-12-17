import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { TextAttachment } from '../shared';
import { picture } from './controls';

function pastedImages(data: DataTransfer) {
  const images = Array.from(data.files).filter((f) => f.type.startsWith('image/'));
  if (images.length) return images;
  return Array.from(data.items)
    .filter((i) => i.type.startsWith('image/'))
    .map((i) => i.getAsFile())
    .filter((f): f is File => !!f);
}

export async function clipboardImage() {
  if (!navigator.clipboard?.read)
    throw Error('浏览器不支持读取剪贴板，请在输入框内直接粘贴或选择图片');
  const items = await navigator.clipboard.read();
  const images = items.filter((item) => item.types.some((t) => t.startsWith('image/')));
  if (!images.length) throw Error('剪贴板里没有图片');
  if (images.length > 1) throw Error('每条消息只能添加一张图片');
  const type = images[0].types.find((t) => t.startsWith('image/'))!;
  return images[0].getType(type);
}

export function useAttachments(
  enabled: boolean,
  files: boolean,
  drawer: boolean,
  sending: boolean,
) {
  const [file, setFile] = useState<TextAttachment>();
  const [image, setImage] = useState('');
  const [reading, setReading] = useState(false);
  const [notice, warn] = useState('');
  const area = useRef<HTMLTextAreaElement>(null);
  const pending = useRef(false);

  function clear() {
    setImage('');
    warn('');
  }
  function removeFile() {
    setFile(undefined);
    warn('');
  }
  async function addFile(input: File) {
    if (input.type.startsWith('image/')) return add(async () => input);
    if (pending.current || sending) return;
    if (!files) return warn('当前对话不支持文本附件');
    if (file) return warn('请先移除已有文件');
    if (!input.size || input.size > 128 * 1024) return warn('请选择 128 KB 以内的非空文本文件');
    pending.current = true;
    setReading(true);
    warn('');
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await input.arrayBuffer());
      if (!text.length || text.includes('\0')) throw Error();
      setFile({ name: input.name, text });
    } catch {
      warn('仅支持 UTF-8 文本文件，如代码、Markdown、CSV');
    } finally {
      pending.current = false;
      setReading(false);
    }
  }
  function drop(e: React.DragEvent) {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    if (e.dataTransfer.files.length !== 1) return warn('请每次拖入一个文件');
    void addFile(e.dataTransfer.files[0]);
  }
  async function add(source: () => Promise<Blob>) {
    if (pending.current || sending) return;
    if (!enabled) return warn('当前对话暂时无法添加图片');
    if (image) return warn('每条消息只能添加一张图片，请先移除已有图片');
    pending.current = true;
    setReading(true);
    warn('');
    try {
      const file = await source();
      setImage(await picture(file));
      if (matchMedia('(pointer:fine)').matches && document.activeElement === document.body)
        area.current?.focus({ preventScroll: true });
    } catch (e) {
      warn(
        e instanceof DOMException
          ? e.name === 'NotAllowedError'
            ? '无法读取剪贴板，请在输入框内直接粘贴'
            : '无法读取图片，请换一张重试'
          : (e as Error).message,
      );
    } finally {
      pending.current = false;
      setReading(false);
    }
  }
  useEffect(() => {
    function paste(e: ClipboardEvent) {
      if (
        drawer ||
        e.defaultPrevented ||
        !e.clipboardData ||
        document.querySelector('dialog[open]')
      )
        return;
      if (
        e.target instanceof Element &&
        e.target !== area.current &&
        e.target.closest('input,textarea,[contenteditable],.question')
      )
        return;
      const files = pastedImages(e.clipboardData);
      if (!files.length) return;
      e.preventDefault();
      if (files.length > 1) return warn('每条消息只能添加一张图片');
      void add(async () => files[0]);
    }
    document.addEventListener('paste', paste);
    return () => document.removeEventListener('paste', paste);
  }, [drawer, enabled, sending, image]);
  return { image, file, reading, notice, area, clear, removeFile, add, addFile, drop };
}

export function ImageDraft({
  image,
  clear,
  sending,
}: {
  image: string;
  clear: () => void;
  sending: boolean;
}) {
  const viewer = useRef<HTMLDialogElement>(null);
  return (
    <div className="image-draft">
      <button aria-label="预览图片" onClick={() => viewer.current?.showModal()}>
        <img src={image} alt="待发送图片" />
      </button>
      <button
        className="icon remove-image"
        aria-label="移除图片"
        disabled={sending}
        onClick={clear}
      >
        <X />
      </button>
      <dialog ref={viewer} aria-label="图片预览" onClick={() => viewer.current?.close()}>
        <img src={image} alt="图片预览" />
        <button className="icon" aria-label="关闭预览">
          <X />
        </button>
      </dialog>
    </div>
  );
}
