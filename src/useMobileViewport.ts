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
    let keyboardOpen = false;
    const update = () => {
      const element = shell.current;
      if (!element) return;
      const height = viewport?.height ?? window.innerHeight;
      const unzoomed = !viewport || viewport.scale === 1;
      if (mobile.matches && viewport && unzoomed) {
        element.style.setProperty('--mobile-viewport-height', `${Math.round(viewport.height)}px`);
        element.style.setProperty('--mobile-viewport-top', `${Math.round(viewport.offsetTop)}px`);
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
      const travel = Math.round(Math.max(fullHeight, window.innerHeight) - height) - 100;
      const reduced = unzoomed && travel > 0;
      // Focus alone can mean a hardware keyboard, or a tap before the keyboard animates.
      // Keep the original baseline through the intermediate resize events of that animation.
      keyboardOpen = mobile.matches && reduced && (focused || keyboardOpen);
      if (unzoomed && !focused && !keyboardOpen) fullHeight = height;
      element.toggleAttribute('data-composer-keyboard', keyboardOpen);
      // Consume the navigation bar's space gradually as the keyboard slides into view.
      if (keyboardOpen) element.style.setProperty('--keyboard-travel', travel + 'px');
      else element.style.removeProperty('--keyboard-travel');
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
