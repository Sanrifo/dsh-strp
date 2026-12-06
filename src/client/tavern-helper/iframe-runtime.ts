// Bundled into `client/th-iframe-runtime.js` and loaded inside TavernHelper floor & background iframes.
// Pre-injects jQuery ($), lodash (_), YAML, Zod (z), marked, toastr, errorCatched,
// window.TavernHelper, window.SillyTavern, and all top-level TavernHelper helper aliases.

import jQuery from 'jquery';
import * as lodash from 'lodash-es';
import yaml from 'js-yaml';
import { z } from 'zod';
import { marked } from 'marked';

const win = window as unknown as Record<string, unknown>;

// 1. Pre-injected standard libraries expected by CN SillyTavern / TavernHelper / MVU scripts
win.$ = jQuery;
win.jQuery = jQuery;
win._ = lodash;
win.YAML = yaml;
win.z = z;
win.Zod = z;
win.marked = marked;

// 2. Bind TavernHelper bridge from parent DSH RP Workspace
function getParentBridge(): Record<string, unknown> | undefined {
  try {
    return (window.parent as unknown as Record<string, unknown>)?.__DSH_TAVERN_BRIDGE__ as
      | Record<string, unknown>
      | undefined;
  } catch {
    return undefined;
  }
}

const bridge = getParentBridge();
if (bridge) {
  const messageId = typeof win.__TH_MESSAGE_ID__ === 'number' ? win.__TH_MESSAGE_ID__ : undefined;

  const scopedApi: Record<string, unknown> = {
    ...bridge,
    getCurrentMessageId: () =>
      messageId !== undefined
        ? messageId
        : typeof bridge.getLastMessageId === 'function'
          ? (bridge.getLastMessageId as () => number)()
          : -1,
  };

  win.TavernHelper = scopedApi;
  win.SillyTavern = scopedApi.SillyTavern;
  win.toastr = scopedApi.toastr;
  win.tavern_events = scopedApi.tavern_events;
  win.iframe_events = scopedApi.iframe_events;
  win.errorCatched = scopedApi.errorCatched;
  win.triggerSlash = scopedApi.triggerSlash;

  // Expose top-level global function aliases (used directly by scripts like `防奶人` & `悬浮球V2`)
  const globalAliases = [
    'eventOn',
    'eventOnce',
    'eventEmit',
    'eventRemoveListener',
    'eventClearEvent',
    'eventClearAll',
    'getVariables',
    'replaceVariables',
    'insertOrAssignVariables',
    'updateVariablesWith',
    'deleteVariable',
    'getLastMessageId',
    'getCurrentMessageId',
    'getChatMessages',
    'setChatMessages',
    'createChatMessages',
    'deleteChatMessages',
    'getPreset',
    'getPresetNames',
    'getLoadedPresetName',
    'replacePreset',
    'updatePresetWith',
    'getWorldbookNames',
    'getWorldbook',
    'replaceWorldbook',
    'updateWorldbookWith',
    'createWorldbook',
    'deleteWorldbook',
    'getCharWorldbookNames',
    'getChatWorldbookName',
    'getTavernRegexes',
    'replaceTavernRegexes',
    'formatAsTavernRegexedString',
    'substitudeMacros',
    'substituteMacros',
    'injectPrompts',
    'uninjectPrompts',
    'generate',
    'generateRaw',
    'stopGenerationById',
    'triggerSlash',
  ];

  for (const fnName of globalAliases) {
    if (scopedApi[fnName] !== undefined) {
      win[fnName] = scopedApi[fnName];
    }
  }
}

// 3. Auto-resize height observer for floor frontend iframes
// Measures actual rendered body/child bounds (never `documentElement.scrollHeight`,
// which tracks the iframe viewport height and causes infinite growth loops!).
const frameId = typeof win.__TH_FRAME_ID__ === 'string' ? win.__TH_FRAME_ID__ : '';
if (frameId && window.parent && window.parent !== window) {
  let rafPending = false;
  let lastReportedHeight = -1;

  const measureContentHeight = (): number => {
    const body = document.body;
    if (!body) return 0;

    const bodyStyle = window.getComputedStyle(body);
    const bodyMarginTop = parseFloat(bodyStyle.marginTop) || 0;
    const bodyMarginBottom = parseFloat(bodyStyle.marginBottom) || 0;
    const padBottom = parseFloat(bodyStyle.paddingBottom) || 0;
    const bodyRect = body.getBoundingClientRect();
    let measured = bodyRect.height + bodyMarginTop + bodyMarginBottom;

    for (const child of Array.from(body.children)) {
      const el = child as HTMLElement;
      const tag = el.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'LINK' || tag === 'META') continue;
      const cs = window.getComputedStyle(el);
      if (cs.display === 'none' || cs.position === 'fixed') continue;
      const rect = el.getBoundingClientRect();
      if (rect.height <= 0) continue;
      const marginBottom = parseFloat(cs.marginBottom) || 0;
      const bottom = rect.bottom + marginBottom + padBottom + bodyMarginBottom;
      if (bottom > measured) measured = bottom;
    }

    return Math.ceil(measured);
  };

  const reportHeight = () => {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      const height = measureContentHeight();
      if (height > 0 && Math.abs(height - lastReportedHeight) >= 1) {
        lastReportedHeight = height;
        window.parent.postMessage({ type: 'dsh-st-iframe-resize', frameId, height }, '*');
      }
    });
  };

  window.addEventListener('DOMContentLoaded', () => {
    reportHeight();
    setTimeout(reportHeight, 60);
    setTimeout(reportHeight, 240);

    if (typeof ResizeObserver !== 'undefined' && document.body) {
      const ro = new ResizeObserver(reportHeight);
      ro.observe(document.body);
      for (const child of Array.from(document.body.children)) {
        const tag = child.tagName;
        if (tag !== 'SCRIPT' && tag !== 'STYLE' && tag !== 'LINK') {
          ro.observe(child);
        }
      }
    }
    if (typeof MutationObserver !== 'undefined' && document.body) {
      new MutationObserver(reportHeight).observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['class', 'open', 'hidden'],
      });
    }
    if (document.fonts?.ready) {
      void document.fonts.ready.then(reportHeight);
    }
  });
  window.addEventListener('load', reportHeight);
  window.addEventListener('transitionend', reportHeight);
}
