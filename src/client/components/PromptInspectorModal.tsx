import React, { useState } from 'react';
import type { DryRunResult } from '../../shared/types.js';

export interface PromptInspectorModalProps {
  result: DryRunResult;
  onClose: () => void;
}

export const PromptInspectorModal: React.FC<PromptInspectorModalProps> = ({ result, onClose }) => {
  const [tab, setTab] = useState<'messages' | 'worldinfo' | 'vars'>('messages');

  return (
    <div className="dsh-st-modal-backdrop" onClick={onClose}>
      <div className="dsh-st-modal" onClick={(e) => e.stopPropagation()}>
        <div className="dsh-st-modal-header">
          <span>Prompt Inspector (Dry-Run 诊断)</span>
          <div className="dsh-st-topbar-group">
            <span className="dsh-st-badge accent">
              ~{result.estimatedTokens} / {result.maxContext} tokens
            </span>
            <span className="dsh-st-badge">消息数: {result.messages.length}</span>
            <span className="dsh-st-badge">命中世界书: {result.activatedWorldInfo.length}</span>
            <span className="dsh-st-badge">正则生效: {result.appliedRegexCount}</span>
            <button type="button" className="dsh-st-btn dsh-st-btn-xs" onClick={onClose}>
              关闭
            </button>
          </div>
        </div>

        <div className="dsh-st-tabs">
          <button
            type="button"
            className={`dsh-st-tab ${tab === 'messages' ? 'active' : ''}`}
            onClick={() => setTab('messages')}
          >
            最终消息流 ({result.messages.length})
          </button>
          <button
            type="button"
            className={`dsh-st-tab ${tab === 'worldinfo' ? 'active' : ''}`}
            onClick={() => setTab('worldinfo')}
          >
            世界书命中 ({result.activatedWorldInfo.length})
          </button>
          <button
            type="button"
            className={`dsh-st-tab ${tab === 'vars' ? 'active' : ''}`}
            onClick={() => setTab('vars')}
          >
            采样与变量快照
          </button>
        </div>

        <div className="dsh-st-modal-body">
          {result.warnings.length > 0 && (
            <div className="dsh-st-trust-gate">
              <div className="dsh-st-trust-gate-title">诊断提示</div>
              {result.warnings.map((w, i) => (
                <div key={i} className="dsh-st-trust-gate-desc" style={{ marginBottom: 2 }}>
                  • {w}
                </div>
              ))}
            </div>
          )}

          {tab === 'messages' &&
            result.messages.map((m, idx) => (
              <div key={idx} className="dsh-st-list-card">
                <div className="dsh-st-row">
                  <span className="dsh-st-badge accent">
                    #{idx + 1} · {m.role}
                    {m.name ? ` (${m.name})` : ''}
                  </span>
                  {m.identifier && <span className="dsh-st-badge">{m.identifier}</span>}
                  <span className="dsh-st-badge">{m.content.length} chars</span>
                </div>
                <pre
                  style={{
                    margin: 0,
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                    fontSize: '12px',
                    maxHeight: '240px',
                    overflowY: 'auto',
                  }}
                >
                  {m.content}
                </pre>
              </div>
            ))}

          {tab === 'worldinfo' && (
            <>
              {result.activatedWorldInfo.length === 0 && (
                <div style={{ color: 'var(--st-muted)' }}>本轮未命中任何世界书条目。</div>
              )}
              {result.activatedWorldInfo.map((w, idx) => (
                <div key={idx} className="dsh-st-list-card">
                  <div className="dsh-st-row">
                    <strong>{w.comment || `Entry #${w.uid}`}</strong>
                    <div className="dsh-st-topbar-group">
                      <span className="dsh-st-badge accent">{w.reason}</span>
                      <span className="dsh-st-badge">pos={w.position}</span>
                      {w.position === 4 && (
                        <span className="dsh-st-badge">
                          @D{w.depth} role={w.role}
                        </span>
                      )}
                      <span className="dsh-st-badge">order={w.order}</span>
                      <span className="dsh-st-badge">~{w.tokens}t</span>
                    </div>
                  </div>
                  <div style={{ fontSize: '11.5px', color: 'var(--st-muted)' }}>所属世界书：{w.world}</div>
                </div>
              ))}
            </>
          )}

          {tab === 'vars' && (
            <>
              <div className="dsh-st-list-card">
                <strong>采样参数</strong>
                <pre style={{ margin: 0, fontSize: '12px', whiteSpace: 'pre-wrap' }}>
                  {JSON.stringify(result.sampling, null, 2)}
                </pre>
              </div>
              <div className="dsh-st-list-card">
                <strong>变量快照（Global / Chat / Latest Message）</strong>
                <pre style={{ margin: 0, fontSize: '12px', whiteSpace: 'pre-wrap' }}>
                  {JSON.stringify(result.variablesSnapshot, null, 2)}
                </pre>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
