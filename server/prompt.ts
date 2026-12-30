import { imageLimit, imageMimeTypes, imageUrlLimit, type ModelPreferences, type TextAttachment } from '../shared.ts';
import { Problem } from './problem.ts';

export type PromptInput = {
  text: string;
  image?: string;
  images?: string[];
  file?: TextAttachment;
  model?: string;
  preferences?: ModelPreferences;
  configOptions?: { configId: string; value: string }[];
};

export function preparePrompt({ text, image, images, file, model, configOptions, preferences }: PromptInput) {
  if (model !== undefined && (typeof model !== 'string' || !model.length || model.length > 512))
    throw new Problem('无效的模型');
  if (image !== undefined && images !== undefined) throw new Problem('请勿重复提交图片字段');
  const urls = images === undefined ? (image === undefined ? [] : [image]) : images;
  if (!Array.isArray(urls) || urls.length > imageLimit)
    throw new Problem('每条消息最多添加 ' + imageLimit + ' 张图片');
  const parts = urls.map((url) => {
    const header = typeof url === 'string' && url.length <= imageUrlLimit
      ? /^data:(image\/[a-z]+);base64,/.exec(url) : null;
    if (!header || !imageMimeTypes.includes(header[1]))
      throw new Problem('图片格式或大小无效');
    const data = url.slice(header[0].length);
    if (data.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data))
      throw new Problem('图片数据无效');
    return { type: 'image' as const, data, mimeType: header[1] };
  });
  if (typeof text !== 'string' || text.length > 120000 || (!text.trim() && !parts.length && !file))
    throw new Problem('请填写消息');
  return { text: text.trim(), images: parts, file, model, configOptions, preferences };
}

export type FirstPrompt = ReturnType<typeof preparePrompt>;

export function promptParts({ images, file, text }: FirstPrompt) {
  return [
    ...images,
    ...(file ? [{
      type: 'resource' as const,
      resource: {
        uri: 'attachment://local/' + encodeURIComponent(file.name),
        mimeType: 'text/plain',
        text: file.text,
      },
    }] : []),
    ...(text ? [{ type: 'text' as const, text }] : []),
  ];
}
