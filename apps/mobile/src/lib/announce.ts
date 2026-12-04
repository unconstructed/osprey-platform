import { AccessibilityInfo, Platform } from 'react-native';

// Says something to a screen reader once: for an outcome that replaces what was on
// screen (a live region inserted with its content is often never read). Phones ask
// VoiceOver or TalkBack directly. The web has no such call, so it writes into one
// hidden live region that stays on the page.

let region: HTMLElement | null = null;

function webRegion(): HTMLElement | null {
  if (region || typeof document === 'undefined' || !document.body) return region;
  const el = document.createElement('div');
  el.setAttribute('role', 'status');
  el.setAttribute('aria-live', 'polite');
  // Visually hidden, still read.
  el.style.cssText = 'position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0;padding:0';
  document.body.appendChild(el);
  region = el;
  return el;
}

// Made at start-up where possible, so the region is already there when the first message comes.
if (Platform.OS === 'web') webRegion();

export function announce(message: string) {
  if (Platform.OS !== 'web') {
    AccessibilityInfo.announceForAccessibility(message);
    return;
  }
  const el = webRegion();
  if (!el) return;
  // Cleared first, then set a moment later, so the same words said twice are read twice.
  el.textContent = '';
  setTimeout(() => {
    el.textContent = message;
  }, 100);
}
