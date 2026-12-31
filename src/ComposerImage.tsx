import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { imageLimit, type TextAttachment } from '../shared';
import { picture } from './controls';

async function mobilePicture(input: File) {
  if (input.size < 100 * 1024 || !/^image\/(jpeg|png|webp)$/.test(input.type)) return picture(input);
  let bitmap: ImageBitmap | undefined;
  let blob: Blob | null = null;
  try {
    bitmap = await createImageBitmap(input);
    const ratio = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
    canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/webp', 0.83));
    if (blob && blob.size > 600000)
      blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/webp', 0.65));
    canvas.width = canvas.height = 1;
  } catch {
    /* Keep unsupported formats untouched. */
  } finally {
    bitmap?.close();
  }
  return picture(blob && blob.size < input.size ? blob : input);
}

function pastedImages(data: DataTransfer) {
  const files = Array.from(data.files).filter((f) => f.type.startsWith('image/'));
  if (files.length) return files;
  return Array.from(data.items)
    .filter((i) => i.type.startsWith('image/'))
    .map((i) => i.getAsFile())
    .filter((f): f is File => !!f);
}

export function useAttachments(enabled: boolean, files: boolean, drawer: boolean, sending: boolean) {
  const [file, setFile] = useState<TextAttachment>();
  const [images, setImages] = useState<string[]>([]);
  const [reading, setReading] = useState(false);
  const [notice, warn] = useState('');
  const area = useRef<HTMLTextAreaElement>(null);
  const pending = useRef(false);
  const originals = useRef<File[]>([]);
  const [original, setOriginal] = useState(false);
  const canChoose = matchMedia('(max-width:760px), (pointer:coarse)').matches;
  async function choose(full: boolean) {
    if (pending.current || sending) return;
    pending.current = true;
    const previous = original;
    setOriginal(full);
    setReading(true);
    warn('');
    try {
      const next: string[] = [];
      for (const file of originals.current) next.push(await (full ? picture(file) : mobilePicture(file)));
      apply(next);
    } catch (e) {
      setOriginal(previous);
      warn((e as Error).message);
    } finally {
      pending.current = false;
      setReading(false);
    }
  }
  const imagesRef = useRef<string[]>([]);
  function apply(next: string[]) {
    imagesRef.current = next;
    setImages(next);
  }

  function clear() {
    originals.current = [];
    setOriginal(false);
    apply([]);
    warn('');
  }
  function removeAt(index: number) {
    if (pending.current) return;
    originals.current.splice(index, 1);
    if (!originals.current.length) setOriginal(false);
    apply(imagesRef.current.filter((_, i) => i !== index));
  }
  function removeFile() {
    setFile(undefined);
    warn('');
  }
  async function addTextFile(input: File) {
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
  async function addImages(inputs: File[]) {
    if (!inputs.length) return;
    if (pending.current || sending) return;
    if (!enabled) return warn('当前对话暂时无法添加图片');
    const room = imageLimit - imagesRef.current.length;
    if (inputs.length > room) return warn('每条消息最多添加 ' + imageLimit + ' 张图片');
    pending.current = true;
    setReading(true);
    warn('');
    try {
      for (const input of inputs) {
        const url = await (canChoose && !original ? mobilePicture(input) : picture(input));
        originals.current.push(input);
        apply([...imagesRef.current, url]);
      }
      if (matchMedia('(pointer:fine)').matches && document.activeElement === document.body)
        area.current?.focus({ preventScroll: true });
      return true;
    } catch (e) {
      warn(e instanceof DOMException ? '无法读取图片，请换一张重试' : (e as Error).message);
    } finally {
      pending.current = false;
      setReading(false);
    }
  }
  function drop(e: React.DragEvent) {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    void addFiles(Array.from(e.dataTransfer.files));
  }
  async function addFiles(dropped: File[]) {
    const images = dropped.filter((f) => f.type.startsWith('image/'));
    const texts = dropped.filter((f) => !f.type.startsWith('image/'));
    if (texts.length > 1) return warn('每次只能添加一个文本文件');
    if (images.length && !(await addImages(images))) return;
    if (texts.length === 1) await addTextFile(texts[0]);
  }
  useEffect(() => {
    function paste(e: ClipboardEvent) {
      if (drawer || e.defaultPrevented || !e.clipboardData || document.querySelector('dialog[open]')) return;
      if (
        e.target instanceof Element &&
        e.target !== area.current &&
        e.target.closest('input,textarea,[contenteditable],.question')
      )
        return;
      const files = pastedImages(e.clipboardData);
      if (!files.length) return;
      e.preventDefault();
      void addImages(files);
    }
    document.addEventListener('paste', paste);
    return () => document.removeEventListener('paste', paste);
  }, [drawer, enabled, sending]);
  return {
    images,
    file,
    reading,
    notice,
    canChoose,
    original,
    choose,
    area,
    clear,
    removeAt,
    removeFile,
    addFiles,
    drop,
  };
}

export function ImageDrafts({
  images,
  removeAt,
  sending,
}: {
  images: string[];
  removeAt: (index: number) => void;
  sending: boolean;
}) {
  const viewer = useRef<HTMLDialogElement>(null);
  const [preview, setPreview] = useState('');
  return (
    <div className="image-draft">
      {images.map((image, i) => (
        <span key={image.slice(-32) + i} className="image-thumb">
          <button
            aria-label={'预览图片 ' + (i + 1)}
            onClick={() => {
              setPreview(image);
              viewer.current?.showModal();
            }}
          >
            <img src={image} alt="待发送图片" />
          </button>
          <button
            className="icon remove-image"
            aria-label={'移除图片 ' + (i + 1)}
            disabled={sending}
            onClick={() => removeAt(i)}
          >
            <X />
          </button>
        </span>
      ))}
      <dialog ref={viewer} aria-label="图片预览" onClick={() => viewer.current?.close()}>
        {preview && <img src={preview} alt="图片预览" />}
        <button className="icon" aria-label="关闭预览">
          <X />
        </button>
      </dialog>
    </div>
  );
}
