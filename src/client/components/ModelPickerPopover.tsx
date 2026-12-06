import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { LlmChannelPublicDTO, PresetRecord } from '../../shared/types.js';

export interface ModelPickerPopoverProps {
  channels: LlmChannelPublicDTO[];
  activeChannelId?: string;
  activeModel?: string;
  activePreset?: PresetRecord;
  onSelectModel: (channelId: string, modelId: string) => Promise<void>;
  onChangeReasoning?: (showThoughts: boolean, effort: string) => Promise<void>;
  onManageChannels: () => void;
}

const EFFORT_OPTIONS: Array<{ key: string; label: string; showThoughts: boolean }> = [
  { key: 'auto', label: 'Auto', showThoughts: true },
  { key: 'off', label: 'Off', showThoughts: false },
  { key: 'low', label: 'Low', showThoughts: true },
  { key: 'high', label: 'High', showThoughts: true },
  { key: 'max', label: 'Max', showThoughts: true },
];

export const ModelPickerPopover: React.FC<ModelPickerPopoverProps> = ({
  channels,
  activeChannelId,
  activeModel,
  activePreset,
  onSelectModel,
  onChangeReasoning,
  onManageChannels,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const wrapRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onKey);
    window.setTimeout(() => searchRef.current?.focus(), 20);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const activeChannel = useMemo(
    () => channels.find((c) => c.id === activeChannelId) ?? channels[0],
    [channels, activeChannelId],
  );

  const activeModelObj = useMemo(() => {
    if (!activeChannel) return undefined;
    return activeChannel.models.find((m) => m.id === activeModel) ?? activeChannel.models[0];
  }, [activeChannel, activeModel]);

  const displayModelName = activeModelObj?.name || activeModel || activeChannel?.name || '选择 RP 模型';

  const currentEffort =
    activePreset?.preset.show_thoughts === false
      ? 'off'
      : (activePreset?.preset.reasoning_effort || 'auto').toLowerCase();

  const effortLabel = EFFORT_OPTIONS.find((e) => e.key === currentEffort)?.label ?? 'Auto';

  const filteredChannels = useMemo(() => {
    const q = query.trim().toLowerCase();
    return channels
      .map((ch) => {
        const models = ch.models.length > 0 ? ch.models : ch.defaultModel ? [{ id: ch.defaultModel, name: ch.defaultModel }] : [];
        if (!q) return { channel: ch, models };
        const chanMatch = ch.name.toLowerCase().includes(q);
        const matchedModels = chanMatch
          ? models
          : models.filter(
              (m) => m.id.toLowerCase().includes(q) || (m.name ?? '').toLowerCase().includes(q),
            );
        return { channel: ch, models: matchedModels };
      })
      .filter((group) => group.models.length > 0);
  }, [channels, query]);

  return (
    <div ref={wrapRef} className="dsh-st-model-picker">
      <button
        type="button"
        className={`dsh-st-model-trigger ${open ? 'open' : ''}`}
        onClick={() => setOpen((v) => !v)}
        title="切换 RP 独立模型渠道（不影响 DSH 编程会话）"
      >
        <span className="dsh-st-model-name">{displayModelName}</span>
        <span className="dsh-st-model-effort">{effortLabel}</span>
        <span className="dsh-st-model-caret">{open ? '▴' : '▾'}</span>
      </button>

      {open && (
        <div className="dsh-st-model-popover" role="menu">
          <div className="dsh-st-model-search-wrap">
            <input
              ref={searchRef}
              className="dsh-st-model-search"
              placeholder="搜索模型或渠道..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>

          <div className="dsh-st-model-list">
            {filteredChannels.length === 0 && (
              <div className="dsh-st-model-empty">无匹配模型，可前往下方新增独立 API 渠道</div>
            )}

            {filteredChannels.map(({ channel, models }) => (
              <div key={channel.id} className="dsh-st-model-group">
                <div className="dsh-st-model-group-head">
                  <span>{channel.name}</span>
                  <div className="dsh-st-topbar-group">
                    <span className={`dsh-st-badge ${channel.source !== 'custom' ? 'accent' : ''}`}>
                      {channel.source === 'custom' ? '独立' : 'DSH'}
                    </span>
                    <span
                      className={`dsh-st-dot ${channel.hasCredential ? 'ok' : 'warn'}`}
                      title={channel.hasCredential ? '已配置凭据' : '未检测到凭据'}
                    />
                  </div>
                </div>

                {models.map((m) => {
                  const selected = channel.id === activeChannelId && m.id === activeModel;
                  return (
                    <button
                      key={`${channel.id}::${m.id}`}
                      type="button"
                      className={`dsh-st-model-item ${selected ? 'selected' : ''}`}
                      onClick={() => {
                        void onSelectModel(channel.id, m.id);
                        setOpen(false);
                      }}
                    >
                      <span className="dsh-st-model-item-label">{m.name || m.id}</span>
                      {selected && <span className="dsh-st-model-check">✓</span>}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>

          {onChangeReasoning && activePreset && (
            <div className="dsh-st-model-effort-bar">
              <span style={{ fontSize: 11.5, color: 'var(--st-muted)' }}>思考强度</span>
              <div className="dsh-st-effort-pills">
                {EFFORT_OPTIONS.map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    className={`dsh-st-effort-pill ${currentEffort === opt.key ? 'active' : ''}`}
                    onClick={() => void onChangeReasoning(opt.showThoughts, opt.key)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="dsh-st-model-footer">
            <button
              type="button"
              className="dsh-st-model-manage-btn"
              onClick={() => {
                setOpen(false);
                onManageChannels();
              }}
            >
              <span>管理 / 新增独立 API 渠道</span>
              <span>›</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
