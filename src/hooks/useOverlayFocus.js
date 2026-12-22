import { useLayoutEffect } from 'react';

// Both overlays stay mounted during their exit animation. Manage focus only for
// the open lifetime, not for individual stories or ordinary component renders.
export default function useOverlayFocus(open, ref, dismiss, fallbackSelector) {
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!open || !dialog) return undefined;
    const opener = document.activeElement === document.body
      ? document.querySelector(fallbackSelector) : document.activeElement;
    const initial = dialog.querySelector('[data-overlay-initial-focus]') || dialog;
    const anotherDialog = target => !dialog.contains(target) && target?.closest?.('[aria-modal="true"]:not([inert])');
    const focusInitial = () => initial.focus({ preventScroll: true });
    let frame;
    const focusWhenVisible = () => {
      if (dialog.contains(document.activeElement) || anotherDialog(document.activeElement)) return;
      focusInitial();
      if (!dialog.contains(document.activeElement)) frame = requestAnimationFrame(focusWhenVisible);
    };
    focusWhenVisible();
    const keepFocus = event => {
      if (!dialog.contains(event.target) && !anotherDialog(event.target)) focusInitial();
    };
    const keyDown = event => {
      if (event.defaultPrevented || event.isComposing || anotherDialog(event.target)) return;
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation(); dismiss(); return;
      }
      if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return;
      const controls = Array.from(dialog.querySelectorAll('button, input, [tabindex]')).filter(node =>
        !node.disabled && node.tabIndex >= 0 && node.getClientRects().length && getComputedStyle(node).visibility === 'visible');
      const current = document.activeElement;
      if (!controls.includes(current) || current === (event.shiftKey ? controls[0] : controls.at(-1))) {
        event.preventDefault();
        ((event.shiftKey ? controls.at(-1) : controls[0]) || dialog).focus({ preventScroll: true });
      }
    };
    document.addEventListener('focusin', keepFocus);
    document.addEventListener('keydown', keyDown);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('focusin', keepFocus);
      document.removeEventListener('keydown', keyDown);
      // Do not steal focus if a replacement dialog or destination already took it.
      if (opener?.isConnected && (dialog.contains(document.activeElement) || document.activeElement === document.body)) {
        opener.focus({ preventScroll: true });
      }
    };
  }, [open, ref, dismiss, fallbackSelector]);
}
