import { useRef, useState } from 'react';

export function ChatImage({
  url,
  alt,
  width,
  height,
}: {
  url: string;
  alt: string;
  width?: number;
  height?: number;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, show] = useState(false);
  const [error, fail] = useState(false);
  const [retry, attempt] = useState(0);
  const [largeError, largeFail] = useState(false);
  const source = (size: string) => url + '&size=' + size + (retry ? '&retry=' + retry : '');
  return (
    <>
      {error ? (
        <span>
          <button
            onClick={() => {
              fail(false);
              attempt((n) => n + 1);
            }}
          >
            重试图片
          </button>{' '}
          ·{' '}
          <a href={url} target="_blank" rel="noreferrer">
            查看原图
          </a>
        </span>
      ) : (
        <button
          className="acp-thumb"
          type="button"
          onClick={() => {
            largeFail(false);
            show(true);
            dialog.current?.showModal();
          }}
        >
          <img
            className="acp-image"
            src={source('thumb')}
            width={width}
            height={height}
            alt={alt}
            loading="lazy"
            decoding="async"
            onError={() => fail(true)}
          />
        </button>
      )}
      <dialog
        className="acp-zoom"
        ref={dialog}
        onClose={() => show(false)}
        onClick={(e) => {
          if (e.target === dialog.current) dialog.current?.close();
        }}
      >
        {open && (
          <>
            <div>
              <a href={url} target="_blank" rel="noreferrer">
                查看原图
              </a>
              <button type="button" onClick={() => dialog.current?.close()}>
                关闭
              </button>
            </div>
            {largeError ? (
              <button
                onClick={() => {
                  attempt((n) => n + 1);
                  largeFail(false);
                }}
              >
                重试预览
              </button>
            ) : (
              <img src={source('large')} alt={alt} onError={() => largeFail(true)} />
            )}
          </>
        )}
      </dialog>
    </>
  );
}
