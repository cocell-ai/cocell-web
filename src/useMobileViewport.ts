import { useLayoutEffect, useRef } from 'react';
const mobileQuery = '(max-width: 760px), (pointer: coarse)';
// Safari keeps the layout viewport tall when the software keyboard is open.
export function useMobileViewport(ready: boolean) {
  const shell = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const mobile = window.matchMedia(mobileQuery);
    const update = () => {
      const element = shell.current;
      if (!element || viewport.scale !== 1) return;
      if (mobile.matches) {
        element.style.setProperty('--mobile-viewport-height', `${viewport.height}px`);
        element.style.setProperty('--mobile-viewport-top', `${viewport.offsetTop}px`);
      } else {
        element.style.removeProperty('--mobile-viewport-height');
        element.style.removeProperty('--mobile-viewport-top');
      }
      const composerFocused = element.contains(document.activeElement) &&
        !!document.activeElement?.matches('.compose textarea');
      // Ignore the small height changes caused by mobile browser chrome.
      // Keep the layout stable if focus moves to a button before the keyboard closes.
      element.toggleAttribute('data-composer-keyboard',
        mobile.matches && window.innerHeight - viewport.height > 100 &&
        (composerFocused || element.hasAttribute('data-composer-keyboard')));
    };
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    mobile.addEventListener('change', update);
    document.addEventListener('focusin', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
      mobile.removeEventListener('change', update);
      document.removeEventListener('focusin', update);
    };
  }, [ready]);
  return shell;
}
