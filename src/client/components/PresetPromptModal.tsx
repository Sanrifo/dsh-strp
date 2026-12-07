import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  INJECTION_POSITION,
  type PresetPromptEntry,
  type PresetPromptUpdatePatch,
  type PromptRole,
} from '../../shared/types.js';

export interface PresetPromptModalProps {
  presetName: string;
  identifier: string;
  entry?: PresetPromptEntry;
  enabled: boolean;
  onSave: (identifier: string, patch: PresetPromptUpdatePatch) => Promise<void>;
  onClose: () => void;
}

interface PromptDraft {
  name: string;
  role: PromptRole;
  content: string;
  enabled: boolean;
  injection_position: number;
  injection_depth: string;
  injection_order: string;
  forbid_overrides: boolean;
}

const MARKER_DESCRIPTIONS: Record<string, string> = {
  worldInfoBefore: '内置动态占位符：在发送时自动插入「角色定义前 (before_char)」激活的世界书条目。',
  worldInfoAfter: '内置动态占位符：在发送时自动插入「角色定义后 (after_char)」激活的世界书条目。',
  personaDescription: '内置动态占位符：在发送时自动插入当前启用的玩家人设 (Persona) 描述。',
  charDescription: '内置动态占位符：在发送时自动插入当前角色卡的 Description 描述内容。',
  charPersonality: '内置动态占位符：在发送时自动插入当前角色卡的 Personality 性格设定。',
  scenario: '内置动态占位符：在发送时自动插入当前角色卡的 Scenario 场景设定。',
  dialogueExamples: '内置动态占位符：在发送时自动插入当前角色卡的对话示例 (mes_example)。',
  chatHistory: '内置动态占位符：在发送时按上下文 Token 预算自动插入当前对话历史消息。',
};

function createDraftFromSaved(saved: {
  name: string;
  role: PromptRole;
  content: string;
  enabled: boolean;
  injection_position: number;
  injection_depth: number;
  injection_order: number;
  forbid_overrides: boolean;
}): PromptDraft {
  return {
    name: saved.name,
    role: saved.role,
    content: saved.content,
    enabled: saved.enabled,
    injection_position: saved.injection_position,
    injection_depth: String(saved.injection_depth),
    injection_order: String(saved.injection_order),
    forbid_overrides: saved.forbid_overrides,
  };
}

export const PresetPromptModal: React.FC<PresetPromptModalProps> = ({
  presetName,
  identifier,
  entry,
  enabled,
  onSave,
  onClose,
}) => {
  const isMarker = Boolean(entry?.marker);

  const savedSnapshot = useMemo(
    () => ({
      name: entry?.name ?? identifier,
      role: (entry?.role === 'user' || entry?.role === 'assistant' || entry?.role === 'system'
        ? entry.role
        : 'system') as PromptRole,
      content: entry?.content ?? '',
      enabled,
      injection_position:
        entry?.injection_position === INJECTION_POSITION.ABSOLUTE
          ? INJECTION_POSITION.ABSOLUTE
          : INJECTION_POSITION.RELATIVE,
      injection_depth: entry?.injection_depth ?? 4,
      injection_order: entry?.injection_order ?? 100,
      forbid_overrides: Boolean(entry?.forbid_overrides),
    }),
    [entry, identifier, enabled],
  );

  // Always start in read-only view mode to avoid accidental edits when merely inspecting.
  const [mode, setMode] = useState<'view' | 'edit'>('view');
  const [draft, setDraft] = useState<PromptDraft>(() => createDraftFromSaved(savedSnapshot));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState<'cancel-edit' | 'close-modal' | null>(null);
  const [copied, setCopied] = useState(false);

  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setMode('view');
    setDraft(createDraftFromSaved(savedSnapshot));
    setSaving(false);
    setSaveError(null);
    setConfirmDiscard(null);
    setCopied(false);
  }, [identifier]);

  useEffect(() => {
    if (mode === 'view') {
      setDraft(createDraftFromSaved(savedSnapshot));
    }
  }, [mode, savedSnapshot]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const parsedDepth = useMemo(() => {
    const raw = draft.injection_depth.trim();
    if (!raw) return null;
    const n = Number(raw);
    return Number.isInteger(n) && n >= 0 ? n : null;
  }, [draft.injection_depth]);

  const parsedOrder = useMemo(() => {
    const raw = draft.injection_order.trim();
    if (!raw) return null;
    const n = Number(raw);
    return Number.isInteger(n) ? n : null;
  }, [draft.injection_order]);

  const validationError = useMemo(() => {
    if (mode !== 'edit') return null;
    if (!draft.name.trim()) return '条目名称不能为空';
    if (draft.injection_position === INJECTION_POSITION.ABSOLUTE) {
      if (parsedDepth === null) return '注入深度必须为大于等于 0 的整数';
      if (parsedOrder === null) return '注入顺序必须为整数';
    }
    return null;
  }, [mode, draft.name, draft.injection_position, parsedDepth, parsedOrder]);

  const isDirty = useMemo(() => {
    if (mode !== 'edit') return false;
    if (draft.name.trim() !== savedSnapshot.name.trim()) return true;
    if (draft.role !== savedSnapshot.role) return true;
    if (draft.content !== savedSnapshot.content) return true;
    if (draft.enabled !== savedSnapshot.enabled) return true;
    if (draft.injection_position !== savedSnapshot.injection_position) return true;
    if (draft.forbid_overrides !== savedSnapshot.forbid_overrides) return true;
    if (draft.injection_position === INJECTION_POSITION.ABSOLUTE) {
      if (parsedDepth !== savedSnapshot.injection_depth) return true;
      if (parsedOrder !== savedSnapshot.injection_order) return true;
    }
    return false;
  }, [mode, draft, savedSnapshot, parsedDepth, parsedOrder]);

  const enterEditMode = () => {
    if (isMarker) return;
    setDraft(createDraftFromSaved(savedSnapshot));
    setSaveError(null);
    setConfirmDiscard(null);
    setMode('edit');
  };

  const handleSave = useCallback(async () => {
    if (mode !== 'edit' || isMarker || !isDirty || validationError || saving) return;
    setSaving(true);
    setSaveError(null);
    setConfirmDiscard(null);

    const patch: PresetPromptUpdatePatch = {
      name: draft.name.trim(),
      role: draft.role,
      content: draft.content,
      enabled: draft.enabled,
      injection_position: draft.injection_position,
      forbid_overrides: draft.forbid_overrides,
      ...(draft.injection_position === INJECTION_POSITION.ABSOLUTE
        ? {
            injection_depth: parsedDepth ?? savedSnapshot.injection_depth,
            injection_order: parsedOrder ?? savedSnapshot.injection_order,
          }
        : {}),
    };

    try {
      await onSave(identifier, patch);
      setMode('view');
    } catch (err) {
      setSaveError((err as Error).message || '保存失败，请重试');
    } finally {
      setSaving(false);
    }
  }, [
    mode,
    isMarker,
    isDirty,
    validationError,
    saving,
    draft,
    parsedDepth,
    parsedOrder,
    savedSnapshot.injection_depth,
    savedSnapshot.injection_order,
    onSave,
    identifier,
  ]);

  const requestCancelEdit = useCallback(() => {
    if (saving) return;
    if (isDirty) {
      setConfirmDiscard('cancel-edit');
      return;
    }
    setDraft(createDraftFromSaved(savedSnapshot));
    setSaveError(null);
    setConfirmDiscard(null);
    setMode('view');
  }, [saving, isDirty, savedSnapshot]);

  const requestCloseModal = useCallback(() => {
    if (saving) return;
    if (mode === 'edit' && isDirty) {
      setConfirmDiscard('close-modal');
      return;
    }
    onClose();
  }, [saving, mode, isDirty, onClose]);

  const handleConfirmDiscard = () => {
    const action = confirmDiscard;
    setConfirmDiscard(null);
    setSaveError(null);
    setDraft(createDraftFromSaved(savedSnapshot));
    if (action === 'close-modal') {
      onClose();
    } else {
      setMode('view');
    }
  };

  const handleCopyContent = async () => {
    if (!savedSnapshot.content) return;
    try {
      await navigator.clipboard?.writeText(savedSnapshot.content);
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1800);
    } catch {
      // Clipboard API may be unavailable in restricted contexts
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (confirmDiscard) {
          setConfirmDiscard(null);
          return;
        }
        requestCloseModal();
        return;
      }
      if (mode === 'edit' && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [mode, confirmDiscard, requestCloseModal, handleSave]);

  const positionSummary =
    savedSnapshot.injection_position === INJECTION_POSITION.ABSOLUTE
      ? `对话内 @D${savedSnapshot.injection_depth} · order=${savedSnapshot.injection_order}`
      : '相对位置（跟随列表顺序）';

  return (
    <div
      className="dsh-st-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`预设提示词：${savedSnapshot.name}`}
      onClick={requestCloseModal}
    >
      <div
        className="dsh-st-modal dsh-st-prompt-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="dsh-st-modal-header">
          <div className="dsh-st-topbar-group" style={{ minWidth: 0 }}>
            <span
              style={{
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={savedSnapshot.name}
            >
              {isMarker ? '📌 ' : ''}
              {savedSnapshot.name}
            </span>
            {mode === 'view' ? (
              <span className="dsh-st-badge accent">只读查看</span>
            ) : isDirty ? (
              <span className="dsh-st-badge warn">编辑中 · 未保存</span>
            ) : (
              <span className="dsh-st-badge warn">编辑模式</span>
            )}
          </div>
          <div className="dsh-st-topbar-group">
            <span className="dsh-st-badge" title={`所属预设：${presetName}`}>
              {presetName}
            </span>
            <button
              type="button"
              className="dsh-st-btn dsh-st-btn-xs"
              disabled={saving}
              onClick={requestCloseModal}
            >
              关闭
            </button>
          </div>
        </div>

        <div className="dsh-st-modal-body">
          {/* Metadata Summary (View Mode) */}
          {mode === 'view' && (
            <div className="dsh-st-topbar-group">
              <span className={`dsh-st-badge ${savedSnapshot.enabled ? 'ok' : ''}`}>
                {savedSnapshot.enabled ? '已启用' : '已禁用'}
              </span>
              <span className="dsh-st-badge">role: {savedSnapshot.role}</span>
              <span className="dsh-st-badge">{positionSummary}</span>
              <span className="dsh-st-badge" title="Identifier">
                id: {identifier}
              </span>
              {savedSnapshot.forbid_overrides && (
                <span className="dsh-st-badge accent">禁止角色卡覆盖</span>
              )}
              {!isMarker && (
                <span className="dsh-st-badge">{savedSnapshot.content.length} 字符</span>
              )}
            </div>
          )}

          {/* Marker Read-Only Info */}
          {isMarker ? (
            <div className="dsh-st-list-card">
              <strong style={{ fontSize: 13 }}>动态占位符条目（只读）</strong>
              <div style={{ fontSize: 12.5, color: 'var(--st-muted)' }}>
                {MARKER_DESCRIPTIONS[identifier] ??
                  '内置动态占位符：在组装 Prompt 时由引擎动态填充对应上下文，无静态正文可编辑。'}
              </div>
            </div>
          ) : mode === 'view' ? (
            /* Read-Only Content Viewer */
            <div className="dsh-st-field" style={{ flex: 1, minHeight: 0 }}>
              <label>提示词内容（只读）</label>
              <pre className="dsh-st-prompt-viewer" data-testid="prompt-content-viewer">
                {savedSnapshot.content ? (
                  savedSnapshot.content
                ) : (
                  <span style={{ color: 'var(--st-muted)' }}>（当前条目内容为空）</span>
                )}
              </pre>
            </div>
          ) : (
            /* Explicit Edit Mode Form */
            <>
              <div className="dsh-st-grid-2">
                <div className="dsh-st-field">
                  <label htmlFor="dsh-st-prompt-name">条目名称</label>
                  <input
                    id="dsh-st-prompt-name"
                    className="dsh-st-input"
                    value={draft.name}
                    disabled={saving}
                    onChange={(e) => {
                      setDraft((prev) => ({ ...prev, name: e.target.value }));
                      setConfirmDiscard(null);
                    }}
                  />
                </div>
                <div className="dsh-st-field">
                  <label htmlFor="dsh-st-prompt-role">角色 (Role)</label>
                  <select
                    id="dsh-st-prompt-role"
                    className="dsh-st-select"
                    value={draft.role}
                    disabled={saving}
                    onChange={(e) => {
                      setDraft((prev) => ({ ...prev, role: e.target.value as PromptRole }));
                      setConfirmDiscard(null);
                    }}
                  >
                    <option value="system">system</option>
                    <option value="user">user</option>
                    <option value="assistant">assistant</option>
                  </select>
                </div>
              </div>

              <div className="dsh-st-grid-2">
                <div className="dsh-st-field">
                  <label htmlFor="dsh-st-prompt-pos">注入位置</label>
                  <select
                    id="dsh-st-prompt-pos"
                    className="dsh-st-select"
                    value={draft.injection_position}
                    disabled={saving}
                    onChange={(e) => {
                      setDraft((prev) => ({
                        ...prev,
                        injection_position: Number(e.target.value),
                      }));
                      setConfirmDiscard(null);
                    }}
                  >
                    <option value={INJECTION_POSITION.RELATIVE}>相对位置（跟随列表顺序）</option>
                    <option value={INJECTION_POSITION.ABSOLUTE}>对话内指定深度 (@Depth)</option>
                  </select>
                </div>

                {draft.injection_position === INJECTION_POSITION.ABSOLUTE ? (
                  <div className="dsh-st-grid-2">
                    <div className="dsh-st-field">
                      <label htmlFor="dsh-st-prompt-depth">深度 (Depth)</label>
                      <input
                        id="dsh-st-prompt-depth"
                        className="dsh-st-input"
                        type="number"
                        min={0}
                        step={1}
                        value={draft.injection_depth}
                        disabled={saving}
                        onChange={(e) => {
                          setDraft((prev) => ({ ...prev, injection_depth: e.target.value }));
                          setConfirmDiscard(null);
                        }}
                      />
                    </div>
                    <div className="dsh-st-field">
                      <label htmlFor="dsh-st-prompt-order">顺序 (Order)</label>
                      <input
                        id="dsh-st-prompt-order"
                        className="dsh-st-input"
                        type="number"
                        step={1}
                        value={draft.injection_order}
                        disabled={saving}
                        onChange={(e) => {
                          setDraft((prev) => ({ ...prev, injection_order: e.target.value }));
                          setConfirmDiscard(null);
                        }}
                      />
                    </div>
                  </div>
                ) : (
                  <div className="dsh-st-field">
                    <label>条目标识 (Identifier)</label>
                    <input className="dsh-st-input" value={identifier} disabled readOnly />
                  </div>
                )}
              </div>

              <div className="dsh-st-topbar-group" style={{ gap: 16 }}>
                <label style={{ fontSize: 12.5, display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input
                    type="checkbox"
                    checked={draft.enabled}
                    disabled={saving}
                    onChange={(e) => {
                      setDraft((prev) => ({ ...prev, enabled: e.target.checked }));
                      setConfirmDiscard(null);
                    }}
                  />
                  启用该条目
                </label>
                <label
                  style={{ fontSize: 12.5, display: 'flex', gap: 6, alignItems: 'center' }}
                  title="开启后，角色卡自带的 system_prompt / post_history_instructions 不会覆盖该条目"
                >
                  <input
                    type="checkbox"
                    checked={draft.forbid_overrides}
                    disabled={saving}
                    onChange={(e) => {
                      setDraft((prev) => ({ ...prev, forbid_overrides: e.target.checked }));
                      setConfirmDiscard(null);
                    }}
                  />
                  禁止角色卡覆盖 (forbid_overrides)
                </label>
              </div>

              <div className="dsh-st-field" style={{ flex: 1, minHeight: 0 }}>
                <div className="dsh-st-row">
                  <label htmlFor="dsh-st-prompt-content">提示词内容（支持 SillyTavern 宏语法）</label>
                  <span style={{ fontSize: 11.5, color: 'var(--st-muted)' }}>
                    {draft.content.length} 字符
                  </span>
                </div>
                <textarea
                  id="dsh-st-prompt-content"
                  className="dsh-st-textarea dsh-st-prompt-editor"
                  value={draft.content}
                  disabled={saving}
                  placeholder="在此输入或修改该预设条目的提示词内容..."
                  onChange={(e) => {
                    setDraft((prev) => ({ ...prev, content: e.target.value }));
                    setConfirmDiscard(null);
                  }}
                />
              </div>
            </>
          )}

          {validationError && (
            <div className="dsh-st-discard-banner error">{validationError}</div>
          )}

          {saveError && (
            <div className="dsh-st-discard-banner error">保存失败：{saveError}</div>
          )}

          {confirmDiscard && (
            <div className="dsh-st-discard-banner" role="alert">
              <span>
                {confirmDiscard === 'close-modal'
                  ? '当前有未保存的修改，直接关闭将丢失本次编辑内容。'
                  : '当前有未保存的修改，放弃后将恢复为上次保存的内容。'}
              </span>
              <div className="dsh-st-topbar-group">
                <button
                  type="button"
                  className="dsh-st-btn dsh-st-btn-xs"
                  onClick={() => setConfirmDiscard(null)}
                >
                  继续编辑
                </button>
                <button
                  type="button"
                  className="dsh-st-btn dsh-st-btn-xs dsh-st-btn-danger"
                  onClick={handleConfirmDiscard}
                >
                  {confirmDiscard === 'close-modal' ? '放弃并关闭' : '放弃修改'}
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="dsh-st-modal-footer">
          {mode === 'view' ? (
            <>
              <span style={{ fontSize: 12, color: 'var(--st-muted)' }}>
                {isMarker
                  ? '该条目为动态占位符，可在列表中控制启用/禁用。'
                  : '只读模式防误改；点击「编辑内容」修改后，需点击「保存修改」才会生效。'}
              </span>
              <div className="dsh-st-topbar-group">
                {!isMarker && savedSnapshot.content && (
                  <button
                    type="button"
                    className="dsh-st-btn dsh-st-btn-xs"
                    onClick={() => void handleCopyContent()}
                  >
                    {copied ? '已复制' : '复制内容'}
                  </button>
                )}
                {!isMarker && (
                  <button
                    type="button"
                    className="dsh-st-btn dsh-st-btn-primary dsh-st-btn-xs"
                    onClick={enterEditMode}
                  >
                    编辑内容
                  </button>
                )}
                <button type="button" className="dsh-st-btn dsh-st-btn-xs" onClick={requestCloseModal}>
                  关闭
                </button>
              </div>
            </>
          ) : (
            <>
              <span style={{ fontSize: 12, color: isDirty ? '#fbbf24' : 'var(--st-muted)' }}>
                {saving
                  ? '正在保存...'
                  : isDirty
                    ? '有未保存的修改，点击「保存修改」后生效（Ctrl/Cmd+S）'
                    : '尚未修改内容'}
              </span>
              <div className="dsh-st-topbar-group">
                {isDirty && (
                  <button
                    type="button"
                    className="dsh-st-btn dsh-st-btn-xs"
                    disabled={saving}
                    onClick={() => {
                      setDraft(createDraftFromSaved(savedSnapshot));
                      setSaveError(null);
                      setConfirmDiscard(null);
                    }}
                  >
                    还原
                  </button>
                )}
                <button
                  type="button"
                  className="dsh-st-btn dsh-st-btn-xs"
                  disabled={saving}
                  onClick={requestCancelEdit}
                >
                  取消编辑
                </button>
                <button
                  type="button"
                  className="dsh-st-btn dsh-st-btn-primary dsh-st-btn-xs"
                  disabled={!isDirty || Boolean(validationError) || saving}
                  onClick={() => void handleSave()}
                >
                  {saving ? '保存中...' : '保存修改'}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
