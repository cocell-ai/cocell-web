export type Attachment = { type: 'image'; mimeType: string; data: string };

export function readImage(file: File): Promise<Attachment> {
  if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type) || file.size > 10 * 1024 * 1024)
    throw Error('请选择 10 MB 以内的 PNG、JPEG、WebP 或 GIF 图片');
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(Error('无法读取图片'));
    reader.onload = () =>
      resolve({ type: 'image', mimeType: file.type, data: String(reader.result).split(',')[1] });
    reader.readAsDataURL(file);
  });
}
