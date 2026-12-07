import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createDefaultContinueQuickPrompts,
  DEFAULT_CONTINUE_QUICK_PROMPTS,
  type ContinueQuickPrompt,
  type PresetContinueSettingsPatch,
} from '../../shared/types.js';

export const FALLBACK_CONTINUE_NUDGE_PROMPT =
  '[Continue your last message without repeating its original content.]';

export interface ContinueSettingsModalProps {
  presetId: string;
  presetName: string;
  continueNudgePrompt: string;
  continuePrefill: boolean;
  quickPrompts: ContinueQuickPrompt[];
  onSaveContinue: (patch: PresetContinueSettingsPatch) => Promise<void>;
  onSaveQuickPrompts: (next: ContinueQuickPrompt[]) => Promise<void>;
  onClose: () => void;
}

interface ContinueDraft {
  continue_nudge_prompt: string;
  continue_prefill: boolean;
}

interface QuickPromptFormState {
  id: string | null; // null = creating new
  label: string;
  content: string;
}

export const ContinueSettingsModal: React.FC<ContinueSettingsModalProps> = ({
  presetId,
  presetName,
  continueNudgePrompt,
  continuePrefill,
  quickPrompts,
  onSaveContinue,
  onSaveQuickPrompts,
  onClose,
}) => {
  const savedSnapshot = useMemo<ContinueDraft>(
    () => ({
      continue_nudge_prompt: continueNudgePrompt,
      continue_prefill: continuePrefill,
    }),
    [continueNudgePrompt, continuePrefill],
  );

  // Always start in read-only view mode to prevent accidental edits while merely inspecting.
  const [mode, setMode] = useState<'view' | 'edit'>('view');
  const [draft, setDraft] = useState<ContinueDraft>(() => ({ ...savedSnapshot }));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState<'cancel-edit' | 'close-modal' | null>(null);
  const [copied, setCopied] = useState(false);

  // Quick prompt library editor state
  const [quickForm, setQuickForm] = useState<QuickPromptFormState | null>(null);
  const [quickSaving, setQuickSaving] = useState(false);
  const [quickError, setQuickError] = useState<string | null>(null);

  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setMode('view');
    setDraft({ ...savedSnapshot });
    setSaving(false);
    setSaveError(null);
    setConfirmDiscard(null);
    setCopied(false);
    setQuickForm(null);
    setQuickError(null);
  }, [presetId]);

  useEffect(() => {
    if (mode === 'view') {
      setDraft({ ...savedSnapshot });
    }
  }, [mode, savedSnapshot]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const isDirty = useMemo(() => {
    if (mode !== 'edit') return false;
    return (
      draft.continue_nudge_prompt !== savedSnapshot.continue_nudge_prompt ||
      draft.continue_prefill !== savedSnapshot.continue_prefill
    );
  }, [mode, draft, savedSnapshot]);

  const enterEditMode = () => {
    setDraft({ ...savedSnapshot });
    setSaveError(null);
    setConfirmDiscard(null);
    setQuickForm(null);
    setQuickError(null);
    setMode('edit');
  };

  const handleSaveContinue = useCallback(async () => {
    if (mode !== 'edit' || !isDirty || saving) return;
    setSaving(true);
    setSaveError(null);
    setConfirmDiscard(null);

    try {
      await onSaveContinue({
        continue_nudge_prompt: draft.continue_nudge_prompt,
        continue_prefill: draft.continue_prefill,
      });
      setQuickForm(null);
      setQuickError(null);
      setMode('view');
    } catch (err) {
      setSaveError((err as Error).message || '保存失败，请重试');
    } finally {
      setSaving(false);
    }
  }, [mode, isDirty, saving, draft, onSaveContinue]);

  const requestCancelEdit = useCallback(() => {
    if (saving) return;
    if (isDirty) {
      setConfirmDiscard('cancel-edit');
      return;
    }
    setDraft({ ...savedSnapshot });
    setSaveError(null);
    setConfirmDiscard(null);
    setQuickForm(null);
    setQuickError(null);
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
    setQuickForm(null);
    setQuickError(null);
    setDraft({ ...savedSnapshot });
    if (action === 'close-modal') {
      onClose();
    } else {
      setMode('view');
    }
  };

  const handleCopyPrompt = async () => {
    const effective = savedSnapshot.continue_nudge_prompt || FALLBACK_CONTINUE_NUDGE_PROMPT;
    try {
      await navigator.clipboard?.writeText(effective);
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

  const handleApplyQuickPrompt = (tpl: ContinueQuickPrompt) => {
    if (mode !== 'edit' || saving) return;
    setDraft({
      continue_nudge_prompt: tpl.content,
      continue_prefill: false,
    });
    setConfirmDiscard(null);
  };

  const handleSaveQuickForm = async () => {
    if (!quickForm || quickSaving) return;
    const label = quickForm.label.trim();
    const content = quickForm.content.trim();
    if (!label) {
      setQuickError('请输入快捷模板名称');
      return;
    }
    if (!content) {
      setQuickError('请输入快捷模板提示词内容');
      return;
    }

    setQuickSaving(true);
    setQuickError(null);
    try {
      const next = quickForm.id
        ? quickPrompts.map((item) =>
            item.id === quickForm.id ? { ...item, label, content } : item,
          )
        : [
            ...quickPrompts,
            {
              id: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              label,
              content,
            },
          ];
      await onSaveQuickPrompts(next);
      setQuickForm(null);
    } catch (err) {
      setQuickError((err as Error).message || '保存快捷模板失败');
    } finally {
      setQuickSaving(false);
    }
  };

  const handleDeleteQuickPrompt = async (id: string) => {
    if (quickSaving) return;
    setQuickSaving(true);
    setQuickError(null);
    try {
      const next = quickPrompts.filter((item) => item.id !== id);
      await onSaveQuickPrompts(next);
      if (quickForm?.id === id) setQuickForm(null);
    } catch (err) {
      setQuickError((err as Error).message || '删除快捷模板失败');
    } finally {
      setQuickSaving(false);
    }
  };

  const handleRestoreDefaultQuickPrompts = async () => {
    if (quickSaving) return;
    setQuickSaving(true);
    setQuickError(null);
    try {
      const defaultIds = new Set(DEFAULT_CONTINUE_QUICK_PROMPTS.map((d) => d.id));
      const userCustom = quickPrompts.filter((item) => !defaultIds.has(item.id));
      const restored = [...createDefaultContinueQuickPrompts(), ...userCustom];
      await onSaveQuickPrompts(restored);
      if (quickForm?.id && defaultIds.has(quickForm.id)) {
        setQuickForm(null);
      }
    } catch (err) {
      setQuickError((err as Error).message || '恢复默认模板失败');
    } finally {
      setQuickSaving(false);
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
        if (quickForm) {
          setQuickForm(null);
          setQuickError(null);
          return;
        }
        requestCloseModal();
        return;
      }
      if (mode === 'edit' && !quickForm && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSaveContinue();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [mode, confirmDiscard, quickForm, requestCloseModal, handleSaveContinue]);

  const effectiveViewPrompt = savedSnapshot.continue_nudge_prompt.trim()
    ? savedSnapshot.continue_nudge_prompt
    : '';

  return (
    <div
      className="dsh-st-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`续写设置：${presetName}`}
      onClick={requestCloseModal}
    >
      <div
        className="dsh-st-modal dsh-st-prompt-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="dsh-st-modal-header">
          <div className="dsh-st-topbar-group" style={{ minWidth: 0 }}>
            <span>续写设置 (Continue)</span>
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
          {mode === 'view' ? (
            <>
              <div className="dsh-st-topbar-group">
                <span className={`dsh-st-badge ${savedSnapshot.continue_prefill ? 'warn' : 'ok'}`}>
                  {savedSnapshot.continue_prefill
                    ? 'Assistant 预填模式 (continue_prefill)'
                    : '提示词模式（推荐）'}
                </span>
                <span className="dsh-st-badge">快捷模板：{quickPrompts.length} 个</span>
              </div>

              {savedSnapshot.continue_prefill && (
                <div className="dsh-st-discard-banner">
                  <span>
                    当前处于 Assistant 预填模式：续写时将把上一楼作为预填续接，不使用下方提示词。部分思考模型及中转接口可能不支持该模式。
                  </span>
                </div>
              )}

              <div className="dsh-st-field">
                <label>当前生效的续写提示词（只读）</label>
                <pre
                  className="dsh-st-prompt-viewer"
                  style={{ minHeight: 140 }}
                  data-testid="continue-prompt-viewer"
                >
                  {effectiveViewPrompt ? (
                    effectiveViewPrompt
                  ) : (
                    <span style={{ color: 'var(--st-muted)' }}>
                      （当前未单独设置，运行时将使用内置默认兜底提示：{FALLBACK_CONTINUE_NUDGE_PROMPT}）
                    </span>
                  )}
                </pre>
              </div>

              <div className="dsh-st-list-card">
                <div className="dsh-st-row">
                  <strong style={{ fontSize: 12.5 }}>
                    可用快捷提示词模板 ({quickPrompts.length})
                  </strong>
                  <span style={{ fontSize: 11.5, color: 'var(--st-muted)' }}>
                    进入编辑模式后可一键填入或自定义增删改
                  </span>
                </div>
                <div className="dsh-st-quick-list">
                  {quickPrompts.map((tpl) => (
                    <span
                      key={tpl.id}
                      className={`dsh-st-badge ${effectiveViewPrompt === tpl.content ? 'accent' : ''}`}
                      title={tpl.content}
                    >
                      {tpl.label}
                    </span>
                  ))}
                  {quickPrompts.length === 0 && (
                    <span style={{ fontSize: 12, color: 'var(--st-muted)' }}>
                      暂无快捷模板，可在编辑模式中新增或恢复默认模板。
                    </span>
                  )}
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="dsh-st-field">
                <label htmlFor="dsh-st-continue-mode">续写模式</label>
                <select
                  id="dsh-st-continue-mode"
                  className="dsh-st-select"
                  value={draft.continue_prefill ? 'prefill' : 'nudge'}
                  disabled={saving}
                  onChange={(e) => {
                    setDraft((prev) => ({
                      ...prev,
                      continue_prefill: e.target.value === 'prefill',
                    }));
                    setConfirmDiscard(null);
                  }}
                >
                  <option value="nudge">提示词模式（推荐：末尾追加续写提示词，兼容思考模型与所有协议）</option>
                  <option value="prefill">Assistant 预填模式（将上一楼作为预填，部分思考模型不支持）</option>
                </select>
              </div>

              {draft.continue_prefill && (
                <div className="dsh-st-discard-banner">
                  <span>
                    已选择 Assistant 预填模式：续写时将忽略下方提示词。如模型报错或思考链失效，请切回「提示词模式」。
                  </span>
                </div>
              )}

              {/* Quick Prompt Templates Manager */}
              <div className="dsh-st-list-card">
                <div className="dsh-st-row" style={{ flexWrap: 'wrap' }}>
                  <strong style={{ fontSize: 12.5 }}>
                    快捷提示词模板（点击填入下方编辑框）
                  </strong>
                  <div className="dsh-st-topbar-group">
                    {draft.continue_nudge_prompt.trim() && (
                      <button
                        type="button"
                        className="dsh-st-btn dsh-st-btn-xs"
                        disabled={quickSaving}
                        onClick={() => {
                          setQuickError(null);
                          setQuickForm({
                            id: null,
                            label: '',
                            content: draft.continue_nudge_prompt,
                          });
                        }}
                      >
                        存当前内容为模板
                      </button>
                    )}
                    <button
                      type="button"
                      className="dsh-st-btn dsh-st-btn-xs"
                      disabled={quickSaving}
                      onClick={() => {
                        setQuickError(null);
                        setQuickForm({ id: null, label: '', content: '' });
                      }}
                    >
                      + 新增模板
                    </button>
                    <button
                      type="button"
                      className="dsh-st-btn dsh-st-btn-xs"
                      disabled={quickSaving}
                      title="恢复内置 4 个默认快捷模板（保留你自己新增的模板）"
                      onClick={() => void handleRestoreDefaultQuickPrompts()}
                    >
                      恢复默认
                    </button>
                  </div>
                </div>

                {quickPrompts.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--st-muted)' }}>
                    暂无快捷模板，可点击「+ 新增模板」创建或点击「恢复默认」还原内置模板。
                  </div>
                ) : (
                  <div className="dsh-st-quick-list" data-testid="continue-quick-list">
                    {quickPrompts.map((tpl) => {
                      const isActive =
                        !draft.continue_prefill && draft.continue_nudge_prompt === tpl.content;
                      return (
                        <div
                          key={tpl.id}
                          className={`dsh-st-quick-item ${isActive ? 'active' : ''}`}
                        >
                          <button
                            type="button"
                            className="dsh-st-quick-apply"
                            title={`点击填入：${tpl.content}`}
                            disabled={saving}
                            onClick={() => handleApplyQuickPrompt(tpl)}
                          >
                            {tpl.label}
                          </button>
                          <button
                            type="button"
                            className="dsh-st-quick-action"
                            title="编辑该快捷模板"
                            aria-label={`编辑模板 ${tpl.label}`}
                            disabled={quickSaving}
                            onClick={() => {
                              setQuickError(null);
                              setQuickForm({
                                id: tpl.id,
                                label: tpl.label,
                                content: tpl.content,
                              });
                            }}
                          >
                            改
                          </button>
                          <button
                            type="button"
                            className="dsh-st-quick-action danger"
                            title="删除该快捷模板"
                            aria-label={`删除模板 ${tpl.label}`}
                            disabled={quickSaving}
                            onClick={() => void handleDeleteQuickPrompt(tpl.id)}
                          >
                            ×
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}

                {quickForm && (
                  <div className="dsh-st-quick-form" data-testid="quick-prompt-form">
                    <div className="dsh-st-row">
                      <strong style={{ fontSize: 12 }}>
                        {quickForm.id ? '编辑快捷模板' : '新增快捷模板'}
                      </strong>
                    </div>
                    <div className="dsh-st-field">
                      <label htmlFor="dsh-st-quick-label">模板名称</label>
                      <input
                        id="dsh-st-quick-label"
                        className="dsh-st-input"
                        placeholder="如：小说视角推进 / 群像互动 / 侧重心理描写"
                        value={quickForm.label}
                        disabled={quickSaving}
                        onChange={(e) =>
                          setQuickForm((prev) => (prev ? { ...prev, label: e.target.value } : prev))
                        }
                      />
                    </div>
                    <div className="dsh-st-field">
                      <label htmlFor="dsh-st-quick-content">模板内容</label>
                      <textarea
                        id="dsh-st-quick-content"
                        className="dsh-st-textarea"
                        style={{ minHeight: 82 }}
                        placeholder="支持 {{user}} / {{char}} 等宏语法..."
                        value={quickForm.content}
                        disabled={quickSaving}
                        onChange={(e) =>
                          setQuickForm((prev) =>
                            prev ? { ...prev, content: e.target.value } : prev,
                          )
                        }
                      />
                    </div>
                    {quickError && (
                      <div className="dsh-st-discard-banner error">{quickError}</div>
                    )}
                    <div className="dsh-st-topbar-group" style={{ justifyContent: 'flex-end' }}>
                      <button
                        type="button"
                        className="dsh-st-btn dsh-st-btn-xs"
                        disabled={quickSaving}
                        onClick={() => {
                          setQuickForm(null);
                          setQuickError(null);
                        }}
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        className="dsh-st-btn dsh-st-btn-primary dsh-st-btn-xs"
                        disabled={quickSaving}
                        onClick={() => void handleSaveQuickForm()}
                      >
                        {quickSaving ? '保存中...' : '保存模板'}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Continue Nudge Prompt Editor */}
              <div className="dsh-st-field">
                <div className="dsh-st-row">
                  <label htmlFor="dsh-st-continue-prompt">
                    续写提示词 (continue_nudge_prompt，支持 {'{{user}}'} / {'{{char}}'} 宏)
                  </label>
                  <span style={{ fontSize: 11.5, color: 'var(--st-muted)' }}>
                    {draft.continue_nudge_prompt.length} 字符
                  </span>
                </div>
                <textarea
                  id="dsh-st-continue-prompt"
                  className="dsh-st-textarea dsh-st-prompt-editor"
                  style={{ minHeight: 160 }}
                  value={draft.continue_nudge_prompt}
                  disabled={saving}
                  placeholder={`留空时将使用默认兜底提示：${FALLBACK_CONTINUE_NUDGE_PROMPT}`}
                  onChange={(e) => {
                    setDraft((prev) => ({
                      ...prev,
                      continue_nudge_prompt: e.target.value,
                    }));
                    setConfirmDiscard(null);
                  }}
                />
              </div>
            </>
          )}

          {saveError && (
            <div className="dsh-st-discard-banner error">保存失败：{saveError}</div>
          )}

          {confirmDiscard && (
            <div className="dsh-st-discard-banner" role="alert">
              <span>
                {confirmDiscard === 'close-modal'
                  ? '当前有未保存的续写设置修改，直接关闭将丢失本次编辑内容。'
                  : '当前有未保存的续写设置修改，放弃后将恢复为上次保存的配置。'}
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
                只读模式防误改；点击「编辑设置」修改或填入快捷模板后，需显式保存才会生效。
              </span>
              <div className="dsh-st-topbar-group">
                <button
                  type="button"
                  className="dsh-st-btn dsh-st-btn-xs"
                  onClick={() => void handleCopyPrompt()}
                >
                  {copied ? '已复制' : '复制提示词'}
                </button>
                <button
                  type="button"
                  className="dsh-st-btn dsh-st-btn-primary dsh-st-btn-xs"
                  onClick={enterEditMode}
                >
                  编辑设置
                </button>
                <button
                  type="button"
                  className="dsh-st-btn dsh-st-btn-xs"
                  onClick={requestCloseModal}
                >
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
                    : '尚未修改预设续写设置'}
              </span>
              <div className="dsh-st-topbar-group">
                {isDirty && (
                  <button
                    type="button"
                    className="dsh-st-btn dsh-st-btn-xs"
                    disabled={saving}
                    onClick={() => {
                      setDraft({ ...savedSnapshot });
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
                  disabled={!isDirty || saving}
                  onClick={() => void handleSaveContinue()}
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
