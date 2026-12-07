import React from 'react';
import { TavernWorkspace } from './components/TavernWorkspace.js';
import stylesText from './styles.css';

export const name = 'dsh-sillytavern';
export const inject = ['slots'];

const PANEL_ID = 'dsh-sillytavern';
const STYLE_EL_ID = 'dsh-sillytavern-styles';

function ensureStylesMounted(): () => void {
  if (typeof document === 'undefined') return () => {};
  let el = document.getElementById(STYLE_EL_ID) as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement('style');
    el.id = STYLE_EL_ID;
    el.textContent = stylesText;
    document.head.appendChild(el);
  }
  return () => {
    document.getElementById(STYLE_EL_ID)?.remove();
  };
}

const TavernIcon: React.FC<{ size?: number }> = ({ size = 16 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.9"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M17 11h1a3 3 0 0 1 0 6h-1" />
    <path d="M9 12v6" />
    <path d="M13 12v6" />
    <path d="M14 7.5c-1 0-1.44.5-3 .5s-2-.5-3-.5-1.72.5-2.5.5a2.5 2.5 0 0 1 0-5c.78 0 1.57.5 2.5.5S9.44 3 11 3s2 .5 3 .5 1.72-.5 2.5-.5a2.5 2.5 0 0 1 0 5c-.78 0-1.5-.5-2.5-.5Z" />
    <path d="M5 8v12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V8" />
  </svg>
);

interface DshClientSlotsLike {
  register: (
    meta: Record<string, unknown>,
    component: (ownerProps?: Record<string, unknown>) => React.ReactElement | null,
  ) => () => void;
  inject?: (slotName: string, callback: () => (() => void) | void) => void;
}

interface DshClientCtxLike {
  slots: DshClientSlotsLike;
  effect?: (fn: () => (() => void) | void, label?: string) => void;
  inject?: (deps: string[], fn: (scoped: Record<string, unknown>) => void) => void;
}

/**
 * DSH Client Plugin Entrypoint:
 * Mounts a first-class top-level panel (`sidebar.panellist` + `main`) identically to `dshmarket`,
 * keeping the RP workbench completely isolated from DSH's coding sessions.
 */
export function apply(ctx: DshClientCtxLike): void {
  let layout: { panelInfo?: { getSnapshot: () => { activePanelId?: string | null } }; selectPanel?: (id: string | null) => void } | undefined;

  ctx.inject?.(['layout'], (scoped) => {
    layout = scoped.layout as typeof layout;
  });

  const mount = () => {
    const offStyle = ensureStylesMounted();
    const offMain = ctx.slots.register(
      {
        name: 'main',
        key: PANEL_ID,
      },
      () => React.createElement(TavernWorkspace, { hostMode: 'dsh' }),
    );
    const offSidebar = ctx.slots.register(
      {
        name: 'sidebar.panellist',
        id: PANEL_ID,
        order: 2,
        label: () => 'STRP',
      },
      (owner = {}) =>
        React.createElement(TavernIcon, {
          size: typeof owner.size === 'number' ? owner.size : 16,
        }),
    );

    return () => {
      if (layout?.panelInfo?.getSnapshot().activePanelId === PANEL_ID) {
        layout.selectPanel?.(null);
      }
      if (typeof offSidebar === 'function') offSidebar();
      if (typeof offMain === 'function') offMain();
      offStyle();
    };
  };

  if (typeof ctx.effect === 'function') {
    ctx.effect(mount, 'dsh-sillytavern: client slots');
  } else {
    mount();
  }
}
