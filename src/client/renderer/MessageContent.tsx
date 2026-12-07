import React, { useEffect, useMemo, useRef, useState } from 'react';
import { resolveTavernApiUrl } from '../api.js';
import { getTavernHelperRuntimeUrl } from '../tavern-helper/runtime-loader.js';
import {
  buildIframeSrcDoc,
  renderSafeMessageHtml,
  segmentMessageForRendering,
} from './message-renderer.js';

export interface MessageContentProps {
  text: string;
  messageId: number;
  scriptsTrusted: boolean;
  streaming?: boolean;
  onRequestTrust?: () => void;
}

function detectHostColorScheme(): 'dark' | 'light' {
  if (typeof window === 'undefined' || typeof document === 'undefined') return 'dark';
  try {
    const scheme = window.getComputedStyle(document.documentElement).colorScheme?.trim().toLowerCase() ?? '';
    if (scheme === 'light') return 'light';
    if (scheme.includes('dark')) return 'dark';
    const rootEl = document.querySelector('.dsh-st-root') ?? document.body;
    const bg = rootEl ? window.getComputedStyle(rootEl).backgroundColor : '';
    const m = bg.match(/rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/);
    if (m) {
      const luminance = 0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3]);
      return luminance > 150 ? 'light' : 'dark';
    }
  } catch {
    // Fall back to dark mode
  }
  return 'dark';
}

const FrontendIframe: React.FC<{ html: string; messageId: number; blockIdx: number }> = ({
  html,
  messageId,
  blockIdx,
}) => {
  const frameId = useMemo(
    () => `th-msg-${messageId}-${blockIdx}-${Math.random().toString(36).slice(2, 7)}`,
    [messageId, blockIdx],
  );
  const [height, setHeight] = useState(44);
  const [runtimeUrl, setRuntimeUrl] = useState<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const colorScheme = useMemo(() => detectHostColorScheme(), []);

  useEffect(() => {
    let alive = true;
    void getTavernHelperRuntimeUrl().then((url) => {
      if (alive) setRuntimeUrl(url);
    });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const onMsg = (evt: MessageEvent) => {
      const data = evt.data as { type?: string; frameId?: string; height?: number } | null;
      if (data?.type === 'dsh-st-iframe-resize' && data.frameId === frameId && typeof data.height === 'number') {
        const next = Math.max(36, Math.min(2400, Math.ceil(data.height)));
        setHeight((prev) => (Math.abs(prev - next) >= 1 ? next : prev));
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [frameId]);

  const srcDoc = useMemo(
    () =>
      buildIframeSrcDoc(
        html,
        frameId,
        messageId,
        runtimeUrl ?? resolveTavernApiUrl('/runtime/th-iframe-runtime.js'),
        colorScheme,
      ),
    [html, frameId, messageId, runtimeUrl, colorScheme],
  );

  if (!runtimeUrl) return null;

  return (
    <div className="dsh-st-iframe-wrap">
      <iframe
        ref={iframeRef}
        title={`TavernHelper UI #${messageId}-${blockIdx}`}
        srcDoc={srcDoc}
        sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups"
        style={{
          width: '100%',
          height: `${height}px`,
          border: 'none',
          background: 'transparent',
          colorScheme,
          display: 'block',
          borderRadius: '8px',
        }}
      />
    </div>
  );
};

export const MessageContent: React.FC<MessageContentProps> = React.memo(
  ({ text, messageId, scriptsTrusted, streaming = false, onRequestTrust }) => {
    const renderedSegments = useMemo(() => {
      return segmentMessageForRendering(text).map((seg) =>
        seg.kind === 'iframe_frontend'
          ? seg
          : {
              kind: 'html_markdown' as const,
              html: renderSafeMessageHtml(seg.text, { scopeClass: 'dsh-st-mes-text' }),
            },
      );
    }, [text]);

    return (
      <div className="dsh-st-mes-text">
        {renderedSegments.map((seg, idx) => {
          if (seg.kind === 'iframe_frontend') {
            if (streaming) {
              return (
                <div key={`iframe-pending-${idx}`} className="dsh-st-trust-gate" style={{ borderStyle: 'solid', opacity: 0.85 }}>
                  <div className="dsh-st-trust-gate-title">✨ 交互前端组件生成中...</div>
                  <div className="dsh-st-trust-gate-desc" style={{ marginBottom: 0 }}>
                    流式输出期间暂缓挂载 iframe 以防闪烁，生成完成后将自动呈现。
                  </div>
                </div>
              );
            }
            if (!scriptsTrusted) {
              return (
                <div key={`untrusted-${idx}`} className="dsh-st-trust-gate">
                  <div className="dsh-st-trust-gate-title">检测到酒馆助手交互前端脚本</div>
                  <div className="dsh-st-trust-gate-desc">
                    当前角色卡或预设尚未授予脚本运行权限。授权后将在隔离 iframe 中渲染交互界面（API 密钥永不下发至前端）。
                  </div>
                  {onRequestTrust && (
                    <button type="button" className="dsh-st-btn dsh-st-btn-primary" onClick={onRequestTrust}>
                      信任并启用脚本
                    </button>
                  )}
                </div>
              );
            }
            return <FrontendIframe key={`iframe-${idx}`} html={seg.html} messageId={messageId} blockIdx={idx} />;
          }

          return (
            <div
              key={`md-${idx}`}
              className="dsh-st-md-block"
              dangerouslySetInnerHTML={{ __html: seg.html }}
            />
          );
        })}
      </div>
    );
  },
);
