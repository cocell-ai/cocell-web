import { useLayoutEffect, useRef } from 'react';
const mobileQuery = '(max-width: 760px), (pointer: coarse)';
// Safari keeps the layout viewport tall when the software keyboard is open.
export function useMobileViewport(ready: boolean) {
  const shell = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const mobile = window.matchMedia(mobileQuery);
    let width = window.innerWidth;
    let fullHeight = viewport?.height ?? window.innerHeight;
    let wasFocused = false;
    let keyboardOpen = false;
    let typing = false;
    const update = () => {
      const element = shell.current;
      if (!element) return;
      const height = viewport?.height ?? window.innerHeight;
      const unzoomed = !viewport || viewport.scale === 1;
      if (mobile.matches && viewport && unzoomed) {
        element.style.setProperty('--mobile-viewport-height', `${viewport.height}px`);
        element.style.setProperty('--mobile-viewport-top', `${viewport.offsetTop}px`);
      } else if (!mobile.matches) {
        element.style.removeProperty('--mobile-viewport-height');
        element.style.removeProperty('--mobile-viewport-top');
      }
      const focused = mobile.matches && element.contains(document.activeElement) &&
        !!document.activeElement?.matches('.compose textarea');
      if (width !== window.innerWidth) {
        width = window.innerWidth;
        fullHeight = height;
        keyboardOpen = false;
      }
      // Some mobile browsers shrink both viewports, so also compare against the height before typing.
      const reduced = unzoomed && Math.max(fullHeight, window.innerHeight) - height > 100;
      const open = mobile.matches && reduced && (focused || typing);
      // Hide the toolbar on focus and restore it when the keyboard closes, even if focus stays put.
      typing = open || (focused && (!wasFocused || (typing && !keyboardOpen)));
      keyboardOpen = open;
      wasFocused = focused;
      if (!typing && unzoomed) fullHeight = height;
      element.toggleAttribute('data-composer-keyboard', typing);
    };
    const onBlur = () => queueMicrotask(update);
    update();
    viewport?.addEventListener('resize', update);
    viewport?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    mobile.addEventListener('change', update);
    document.addEventListener('focusin', update);
    document.addEventListener('focusout', onBlur);
    return () => {
      viewport?.removeEventListener('resize', update);
      viewport?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      mobile.removeEventListener('change', update);
      document.removeEventListener('focusin', update);
      document.removeEventListener('focusout', onBlur);
    };
  }, [ready]);
  return shell;
}
