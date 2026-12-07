import React, { useEffect, useRef, useState } from 'react';
import {
  createDefaultContinueQuickPrompts,
  EXTENSION_PROMPT_TYPE,
  INJECTION_POSITION,
  PERSONA_POSITION,
  type AppSettings,
  type CharacterRecord,
  type LlmChannelProfile,
  type LlmChannelPublicDTO,
  type LlmProtocol,
  type PersonaRecord,
  type PostProcessingMode,
  type PresetContinueSettingsPatch,
  type PresetPromptUpdatePatch,
  type PresetRecord,
  type RegexScriptData,
  type TavernHelperScript,
  type TrustState,
  type WorldInfoBook,
} from '../../shared/types.js';
import { extractTavernHelperFromExtension } from '../../core/card/parser.js';
import {
  getPresetRegexScripts,
  getPresetTavernHelper,
  resolveActivePromptOrder,
} from '../../core/preset/parser.js';
import { normalizeRegexScript } from '../../core/regex/engine.js';
import { tavernApi } from '../api.js';
import {
  ContinueSettingsModal,
  FALLBACK_CONTINUE_NUDGE_PROMPT,
} from './ContinueSettingsModal.js';
import { ImeInput, ImeTextarea } from './ImeFields.js';
import { PresetPromptModal } from './PresetPromptModal.js';

export type DrawerTab = 'preset' | 'worldbook' | 'regex' | 'channels' | 'persona';

export interface RightDrawerProps {
  open: boolean;
  onClose: () => void;
  tab: DrawerTab;
  onTabChange: (tab: DrawerTab) => void;
  settings: AppSettings;
  activeCard?: CharacterRecord;
  activePreset?: PresetRecord;
  presets: PresetRecord[];
  worldbooks: WorldInfoBook[];
  globalRegex: RegexScriptData[];
  personas: PersonaRecord[];
  channels: LlmChannelPublicDTO[];
  trust: TrustState;
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  onImportPreset: (file: File) => Promise<void>;
  onSelectPreset: (id: string) => Promise<void>;
  onUpdatePreset: (rec: PresetRecord) => Promise<void>;
  onTogglePresetPrompt: (identifier: string, enabled?: boolean) => Promise<void>;
  onUpdatePresetPrompt: (identifier: string, patch: PresetPromptUpdatePatch) => Promise<void>;
  onUpdatePresetContinue: (patch: PresetContinueSettingsPatch) => Promise<void>;
  onDeletePreset: (id: string) => Promise<void>;
  onImportWorldbook: (file: File) => Promise<void>;
  onUpdateWorldbook: (book: WorldInfoBook) => Promise<void>;
  onDeleteWorldbook: (id: string) => Promise<void>;
  onImportRegex: (file: File) => Promise<void>;
  onSaveRegexScope: (scope: 'global' | 'preset' | 'card', scripts: RegexScriptData[]) => Promise<void>;
  onSavePersonas: (personas: PersonaRecord[]) => Promise<void>;
  onSaveChannel: (profile: Partial<LlmChannelProfile>) => Promise<void>;
  onDeleteChannel: (id: string) => Promise<void>;
  onTestChannel: (channelId: string, model: string) => Promise<void>;
  onToggleTrust: (kind: 'card' | 'preset', id: string, name: string, trusted: boolean) => Promise<void>;
  onToggleEmbeddedScript: (scope: 'preset' | 'card', scriptId: string) => Promise<void>;
}

export const RightDrawer: React.FC<RightDrawerProps> = (props) => {
  const {
    open,
    onClose,
    tab,
    onTabChange,
    settings,
    activeCard,
    activePreset,
    presets,
    worldbooks,
    globalRegex,
    personas,
    channels,
    trust,
  } = props;

  const presetFileRef = useRef<HTMLInputElement>(null);
  const wbFileRef = useRef<HTMLInputElement>(null);
  const regexFileRef = useRef<HTMLInputElement>(null);
  const thScriptFileRef = useRef<HTMLInputElement>(null);

  const [regexScope, setRegexScope] = useState<'preset' | 'global' | 'card'>('preset');
  const [selectedWbId, setSelectedWbId] = useState<string>('');
  const [promptFilter, setPromptFilter] = useState('');
  const [pinned, setPinned] = useState(false);
  const [inspectedPromptId, setInspectedPromptId] = useState<string | null>(null);
  const [continueModalOpen, setContinueModalOpen] = useState(false);

  // Custom channel draft state
  const [showNewChannel, setShowNewChannel] = useState(false);
  const [chanDraft, setChanDraft] = useState<{
    id?: string;
    name: string;
    protocol: LlmProtocol;
    baseURL: string;
    apiKey: string;
    apiKeyEnv: string;
    modelsCsv: string;
  }>({
    name: '',
    protocol: 'openai-completions',
    baseURL: 'https://api.openai.com/v1',
    apiKey: '',
    apiKeyEnv: '',
    modelsCsv: 'deepseek-chat, gpt-4o',
  });

  // Reset inspected prompt / continue modals when switching active preset
  useEffect(() => {
    setInspectedPromptId(null);
    setContinueModalOpen(false);
  }, [activePreset?.id]);

  // Close floating slide-over drawer with Escape key when unpinned (skip while any modal is open)
  useEffect(() => {
    if (!open || pinned || inspectedPromptId !== null || continueModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, pinned, inspectedPromptId, continueModalOpen, onClose]);

  const activeOrder = activePreset ? resolveActivePromptOrder(activePreset.preset) : [];
  const promptMap = new Map((activePreset?.preset.prompts ?? []).map((p) => [p.identifier, p]));
  const presetRegex = activePreset ? getPresetRegexScripts(activePreset.preset) : [];
  const cardRegex = Array.isArray(activeCard?.card.data.extensions?.regex_scripts)
    ? activeCard!.card.data.extensions.regex_scripts.map((r, i) => normalizeRegexScript(r, `card-rx-${i}`))
    : [];

  const activeRegexList =
    regexScope === 'preset' ? presetRegex : regexScope === 'card' ? cardRegex : globalRegex;

  const inspectedWb =
    worldbooks.find((w) => w.id === selectedWbId) ??
    worldbooks.find((w) => w.id === activeCard?.linkedWorldbookId) ??
    worldbooks[0];

  const activePersona = personas.find((p) => p.id === settings.activePersonaId) ?? personas[0];
  const presetThScripts = activePreset ? getPresetTavernHelper(activePreset.preset)?.scripts ?? [] : [];
  const cardThScripts = activeCard
    ? extractTavernHelperFromExtension(activeCard.card.data.extensions?.tavern_helper)?.scripts ?? []
    : [];

  const cloneDshChannel = (ch: LlmChannelPublicDTO) => {
    setChanDraft({
      name: `${ch.name} (自定义副本)`,
      protocol: ch.protocol === 'dsh-native' ? 'openai-completions' : ch.protocol,
      baseURL: ch.baseURL ?? 'https://api.deepseek.com/v1',
      apiKey: '',
      apiKeyEnv: ch.apiKeyEnv ?? '',
      modelsCsv: ch.models.map((m) => m.id).join(', '),
    });
    setShowNewChannel(true);
  };

  const handleSaveChannelDraft = async () => {
    const models = chanDraft.modelsCsv
      .split(/[,\n]/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((id) => ({ id, name: id }));
    await props.onSaveChannel({
      id: chanDraft.id,
      name: chanDraft.name.trim() || '自定义 API 渠道',
      protocol: chanDraft.protocol,
      baseURL: chanDraft.baseURL.trim(),
      apiKey: chanDraft.apiKey.trim() || undefined,
      apiKeyEnv: chanDraft.apiKeyEnv.trim() || undefined,
      models,
      defaultModel: models[0]?.id,
    });
    setShowNewChannel(false);
  };

  const handleImportGlobalScript = async (file: File) => {
    const rawText = await file.text();
    const added: TavernHelperScript[] = [];
    if (file.name.toLowerCase().endsWith('.json')) {
      try {
        const parsed = JSON.parse(rawText) as unknown;
        const extractList = (obj: unknown): Array<Record<string, unknown>> => {
          if (Array.isArray(obj)) {
            return obj.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
          }
          if (obj && typeof obj === 'object') {
            const rec = obj as Record<string, unknown>;
            if (Array.isArray(rec.scripts)) return extractList(rec.scripts);
            return [rec];
          }
          return [];
        };
        for (const item of extractList(parsed)) {
          if (typeof item.content !== 'string') continue;
          added.push({
            type: 'script',
            id:
              typeof item.id === 'string' && item.id
                ? item.id
                : `th-global-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            name:
              typeof item.name === 'string' && item.name
                ? item.name
                : file.name.replace(/\.json$/i, ''),
            enabled: item.enabled !== false,
            content: item.content,
            info: typeof item.info === 'string' ? item.info : undefined,
          });
        }
      } catch {
        // treat as plain JS script
      }
    }
    if (added.length === 0) {
      added.push({
        type: 'script',
        id: `th-global-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: file.name.replace(/\.(js|mjs|json)$/i, ''),
        enabled: true,
        content: rawText,
      });
    }
    const next = [...(settings.globalScripts ?? []), ...added];
    await props.onUpdateSettings({ globalScripts: next });
  };

  const asideRendered = !pinned || open;
  const presetListInDrawer = asideRendered && tab === 'preset';

  return (
    <>
      {/* Always-mounted SillyTavern DOM contract mirror for preset regex scripts (`防奶人`) */}
      <div style={{ display: 'none' }} aria-hidden="true" id="saved_preset_scripts">
        {presetRegex.map((r) => (
          <div key={r.id} className="regex_script_name">
            {r.scriptName}
          </div>
        ))}
      </div>

      {/* When `#completion_prompt_manager_list` is not rendered inside the drawer, keep a hidden mirror for `悬浮球V2` */}
      {!presetListInDrawer && activePreset && (
        <ul id="completion_prompt_manager_list" style={{ display: 'none' }} aria-hidden="true">
          {activeOrder.map((o) => {
            const pr = promptMap.get(o.identifier);
            const label = pr?.name ?? o.identifier;
            return (
              <li
                key={o.identifier}
                data-pm-identifier={o.identifier}
                className={o.enabled ? '' : 'completion_prompt_manager_prompt_disabled'}
              >
                <span data-pm-name={label}>{label}</span>
                <button
                  type="button"
                  className="prompt-manager-toggle-action"
                  onClick={() => void props.onTogglePresetPrompt(o.identifier)}
                />
              </li>
            );
          })}
        </ul>
      )}

      {!pinned && (
        <div
          className={`dsh-st-right-backdrop ${open ? 'open' : ''}`}
          onClick={onClose}
          aria-hidden="true"
        />
      )}

      {asideRendered && (
        <aside className={`dsh-st-right ${open ? 'open' : ''} ${pinned && open ? 'pinned' : ''}`}>
          <div className="dsh-st-tabs">
            {(
              [
                ['preset', '预设'],
                ['worldbook', '世界书'],
                ['regex', '正则'],
                ['channels', 'API渠道'],
                ['persona', '人设/脚本'],
              ] as Array<[DrawerTab, string]>
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                className={`dsh-st-tab ${tab === k ? 'active' : ''}`}
                onClick={() => onTabChange(k)}
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              className={`dsh-st-drawer-pin ${pinned ? 'active' : ''}`}
              title={pinned ? '取消固定（切换为弹入浮层，不挤压聊天区）' : '固定为右侧分栏'}
              aria-label={pinned ? '取消固定' : '固定为右侧分栏'}
              onClick={() => setPinned((p) => !p)}
            >
              📌
            </button>
            <button
              type="button"
              className="dsh-st-drawer-close"
              title="关闭右侧边栏 (Esc)"
              aria-label="关闭右侧边栏"
              onClick={onClose}
            >
              ✕
            </button>
          </div>

          <div className="dsh-st-panel">
            {/* ==================== TAB: PRESET ==================== */}
            {tab === 'preset' && (
              <>
                <div className="dsh-st-row">
                  <select
                    className="dsh-st-select"
                    style={{ flex: 1 }}
                    value={activePreset?.id ?? ''}
                    onChange={(e) => void props.onSelectPreset(e.target.value)}
                  >
                    {presets.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="dsh-st-btn dsh-st-btn-primary"
                    onClick={() => presetFileRef.current?.click()}
                  >
                    导入预设
                  </button>
                  <input
                    ref={presetFileRef}
                    type="file"
                    accept=".json"
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void props.onImportPreset(f);
                      e.target.value = '';
                    }}
                  />
                </div>

                {activePreset && (
                  <>
                    <div className="dsh-st-list-card">
                      <div className="dsh-st-row">
                        <strong>采样与后处理参数</strong>
                        <div className="dsh-st-topbar-group">
                          <a
                            className="dsh-st-btn dsh-st-btn-xs"
                            href={tavernApi.exportPresetUrl(activePreset.id)}
                            download
                          >
                            导出
                          </a>
                          {presets.length > 1 && (
                            <button
                              type="button"
                              className="dsh-st-btn dsh-st-btn-xs dsh-st-btn-danger"
                              onClick={() => void props.onDeletePreset(activePreset.id)}
                            >
                              删除
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="dsh-st-grid-2">
                        <div className="dsh-st-field">
                          <label>Temperature ({activePreset.preset.temperature ?? 1})</label>
                          <ImeInput
                            key={`temp-${activePreset.id}`}
                            className="dsh-st-input"
                            type="number"
                            step="0.05"
                            value={String(activePreset.preset.temperature ?? 1)}
                            onCommit={(val) => {
                              const n = Number(val);
                              if (!Number.isNaN(n)) {
                                void props.onUpdatePreset({
                                  ...activePreset,
                                  preset: { ...activePreset.preset, temperature: n },
                                });
                              }
                            }}
                          />
                        </div>
                        <div className="dsh-st-field">
                          <label>Top P ({activePreset.preset.top_p ?? 1})</label>
                          <ImeInput
                            key={`topp-${activePreset.id}`}
                            className="dsh-st-input"
                            type="number"
                            step="0.02"
                            value={String(activePreset.preset.top_p ?? 1)}
                            onCommit={(val) => {
                              const n = Number(val);
                              if (!Number.isNaN(n)) {
                                void props.onUpdatePreset({
                                  ...activePreset,
                                  preset: { ...activePreset.preset, top_p: n },
                                });
                              }
                            }}
                          />
                        </div>
                        <div className="dsh-st-field">
                          <label>Max Context</label>
                          <ImeInput
                            key={`maxctx-${activePreset.id}`}
                            className="dsh-st-input"
                            type="number"
                            value={String(activePreset.preset.openai_max_context ?? 65536)}
                            onCommit={(val) => {
                              const n = Number(val);
                              if (!Number.isNaN(n) && n > 0) {
                                void props.onUpdatePreset({
                                  ...activePreset,
                                  preset: { ...activePreset.preset, openai_max_context: n },
                                });
                              }
                            }}
                          />
                        </div>
                        <div className="dsh-st-field">
                          <label>Max Tokens</label>
                          <ImeInput
                            key={`maxtok-${activePreset.id}`}
                            className="dsh-st-input"
                            type="number"
                            value={String(activePreset.preset.openai_max_tokens ?? 4096)}
                            onCommit={(val) => {
                              const n = Number(val);
                              if (!Number.isNaN(n) && n > 0) {
                                void props.onUpdatePreset({
                                  ...activePreset,
                                  preset: { ...activePreset.preset, openai_max_tokens: n },
                                });
                              }
                            }}
                          />
                        </div>
                      </div>

                      <div className="dsh-st-field">
                        <label>Prompt 后处理策略</label>
                        <select
                          className="dsh-st-select"
                          value={settings.postProcessingOverride ?? 'preset'}
                          onChange={(e) =>
                            void props.onUpdateSettings({
                              postProcessingOverride: e.target.value as PostProcessingMode | 'preset',
                            })
                          }
                        >
                          <option value="preset">跟随预设默认</option>
                          <option value="">不处理 (Raw)</option>
                          <option value="merge">Merge (合并连续同角色)</option>
                          <option value="semi">Semi (合并 + 中途system转user)</option>
                          <option value="strict">Strict (严格交替 + 首条user)</option>
                          <option value="claude">Claude 模式</option>
                          <option value="single">Single User</option>
                        </select>
                      </div>

                      <div className="dsh-st-row">
                        <label style={{ fontSize: 12, display: 'flex', gap: 6, alignItems: 'center' }}>
                          <input
                            type="checkbox"
                            checked={Boolean(activePreset.preset.squash_system_messages)}
                            onChange={(e) =>
                              void props.onUpdatePreset({
                                ...activePreset,
                                preset: { ...activePreset.preset, squash_system_messages: e.target.checked },
                              })
                            }
                          />
                          合并连续 System
                        </label>
                        <label style={{ fontSize: 12, display: 'flex', gap: 6, alignItems: 'center' }}>
                          <input
                            type="checkbox"
                            checked={activePreset.preset.show_thoughts !== false}
                            onChange={(e) =>
                              void props.onUpdatePreset({
                                ...activePreset,
                                preset: { ...activePreset.preset, show_thoughts: e.target.checked },
                              })
                            }
                          />
                          开启思考链
                        </label>
                      </div>
                    </div>

                    <div className="dsh-st-list-card">
                      <div className="dsh-st-row">
                        <div className="dsh-st-topbar-group" style={{ gap: 6 }}>
                          <strong>续写设置</strong>
                          <span
                            className={`dsh-st-badge ${activePreset.preset.continue_prefill ? 'warn' : 'ok'}`}
                          >
                            {activePreset.preset.continue_prefill ? '预填模式' : '提示词模式'}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="dsh-st-btn dsh-st-btn-xs"
                          onClick={() => setContinueModalOpen(true)}
                        >
                          查看 / 编辑
                        </button>
                      </div>
                      <div
                        className="dsh-st-continue-preview"
                        title={
                          activePreset.preset.continue_prefill
                            ? '当前启用了 Assistant 预填模式（续写时不使用提示词）'
                            : activePreset.preset.continue_nudge_prompt || FALLBACK_CONTINUE_NUDGE_PROMPT
                        }
                      >
                        {activePreset.preset.continue_prefill
                          ? '当前为 Assistant 预填模式（续写时将把上一楼作为预填）。'
                          : activePreset.preset.continue_nudge_prompt?.trim() ||
                            `默认：${FALLBACK_CONTINUE_NUDGE_PROMPT}`}
                      </div>
                    </div>

                    <div className="dsh-st-row">
                      <strong>
                        提示词列表 ({activeOrder.filter((o) => o.enabled).length}/{activeOrder.length})
                      </strong>
                      <input
                        className="dsh-st-input"
                        placeholder="筛选条目..."
                        style={{ width: 140 }}
                        value={promptFilter}
                        onChange={(e) => setPromptFilter(e.target.value)}
                      />
                    </div>

                    <ul id="completion_prompt_manager_list">
                      {activeOrder.map((o) => {
                        const pr = promptMap.get(o.identifier);
                        const label = pr?.name ?? o.identifier;
                        const hiddenByFilter =
                          promptFilter.trim() &&
                          !label.toLowerCase().includes(promptFilter.trim().toLowerCase());
                        const isAbs = pr?.injection_position === INJECTION_POSITION.ABSOLUTE;
                        return (
                          <li
                            key={o.identifier}
                            data-pm-identifier={o.identifier}
                            className={o.enabled ? '' : 'completion_prompt_manager_prompt_disabled'}
                            style={hiddenByFilter ? { display: 'none' } : undefined}
                          >
                            <span
                              data-pm-name={label}
                              className="dsh-st-pm-name"
                              title={`${label}（点击查看内容）`}
                              onClick={() => setInspectedPromptId(o.identifier)}
                            >
                              {pr?.marker ? '📌 ' : ''}
                              {label}
                            </span>
                            {isAbs && (
                              <span
                                className="dsh-st-badge accent"
                                title={`对话内深度注入 @D${pr?.injection_depth ?? 4}`}
                              >
                                @D{pr?.injection_depth ?? 4}
                              </span>
                            )}
                            <span className="dsh-st-badge">{pr?.role ?? 'system'}</span>
                            <button
                              type="button"
                              className="dsh-st-btn dsh-st-btn-xs"
                              title={pr?.marker ? '查看占位符说明' : '查看或编辑提示词内容'}
                              onClick={() => setInspectedPromptId(o.identifier)}
                            >
                              查看
                            </button>
                            <button
                              type="button"
                              className={`dsh-st-btn dsh-st-btn-xs prompt-manager-toggle-action ${o.enabled ? 'dsh-st-state-on' : 'dsh-st-state-off'}`}
                              onClick={() => void props.onTogglePresetPrompt(o.identifier)}
                            >
                              {o.enabled ? '已启用' : '已禁用'}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </>
                )}
              </>
            )}

            {/* ==================== TAB: WORLDBOOK ==================== */}
            {tab === 'worldbook' && (
              <>
                <div className="dsh-st-row">
                  <select
                    className="dsh-st-select"
                    style={{ flex: 1 }}
                    value={inspectedWb?.id ?? ''}
                    onChange={(e) => setSelectedWbId(e.target.value)}
                  >
                    {worldbooks.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name} ({Object.keys(w.entries).length})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="dsh-st-btn dsh-st-btn-primary"
                    onClick={() => wbFileRef.current?.click()}
                  >
                    导入世界书
                  </button>
                  <input
                    ref={wbFileRef}
                    type="file"
                    accept=".json"
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void props.onImportWorldbook(f);
                      e.target.value = '';
                    }}
                  />
                </div>

                {inspectedWb && (
                  <>
                    <div className="dsh-st-list-card">
                      <div className="dsh-st-row">
                        <label style={{ fontSize: 12, display: 'flex', gap: 6, alignItems: 'center' }}>
                          <input
                            type="checkbox"
                            checked={(settings.worldInfo.globalBookIds ?? []).includes(inspectedWb.id)}
                            onChange={(e) => {
                              const set = new Set(settings.worldInfo.globalBookIds ?? []);
                              if (e.target.checked) set.add(inspectedWb.id);
                              else set.delete(inspectedWb.id);
                              void props.onUpdateSettings({
                                worldInfo: { ...settings.worldInfo, globalBookIds: [...set] },
                              });
                            }}
                          />
                          设为全局激活世界书
                        </label>
                        <div className="dsh-st-topbar-group">
                          <a
                            className="dsh-st-btn dsh-st-btn-xs"
                            href={tavernApi.exportWorldbookUrl(inspectedWb.id)}
                            download
                          >
                            导出
                          </a>
                          <button
                            type="button"
                            className="dsh-st-btn dsh-st-btn-xs dsh-st-btn-danger"
                            onClick={() => void props.onDeleteWorldbook(inspectedWb.id)}
                          >
                            删除
                          </button>
                        </div>
                      </div>
                      <div className="dsh-st-grid-2">
                        <div className="dsh-st-field">
                          <label>扫描深度 (scan_depth)</label>
                          <ImeInput
                            className="dsh-st-input"
                            type="number"
                            value={String(settings.worldInfo.depth)}
                            onCommit={(val) => {
                              const n = Number(val);
                              if (!Number.isNaN(n)) {
                                void props.onUpdateSettings({
                                  worldInfo: { ...settings.worldInfo, depth: n },
                                });
                              }
                            }}
                          />
                        </div>
                        <div className="dsh-st-field">
                          <label>预算占比 (%)</label>
                          <ImeInput
                            className="dsh-st-input"
                            type="number"
                            value={String(settings.worldInfo.budgetPercent)}
                            onCommit={(val) => {
                              const n = Number(val);
                              if (!Number.isNaN(n)) {
                                void props.onUpdateSettings({
                                  worldInfo: { ...settings.worldInfo, budgetPercent: n },
                                });
                              }
                            }}
                          />
                        </div>
                      </div>
                    </div>

                    {Object.values(inspectedWb.entries)
                      .sort((a, b) => (a.displayIndex ?? a.uid) - (b.displayIndex ?? b.uid))
                      .map((entry) => (
                        <div
                          key={entry.uid}
                          className={`dsh-st-list-card ${entry.disable ? 'dsh-st-card-disabled' : 'dsh-st-card-enabled'}`}
                        >
                          <div className="dsh-st-row">
                            <strong style={{ fontSize: 12.5 }}>
                              {entry.constant ? '🔵 ' : '🟢 '}
                              {entry.comment || `Entry #${entry.uid}`}
                            </strong>
                            <button
                              type="button"
                              className={`dsh-st-btn dsh-st-btn-xs ${entry.disable ? 'dsh-st-state-off' : 'dsh-st-state-on'}`}
                              onClick={() => {
                                const next = structuredClone(inspectedWb);
                                next.entries[String(entry.uid)].disable = !entry.disable;
                                void props.onUpdateWorldbook(next);
                              }}
                            >
                              {entry.disable ? '已禁用' : '已启用'}
                            </button>
                          </div>
                          <div className="dsh-st-topbar-group">
                            <span className="dsh-st-badge">pos={entry.position}</span>
                            {entry.position === 4 && (
                              <span className="dsh-st-badge accent">
                                @D{entry.depth} role={entry.role}
                              </span>
                            )}
                            <span className="dsh-st-badge">order={entry.order}</span>
                            {entry.cooldown ? <span className="dsh-st-badge">CD={entry.cooldown}</span> : null}
                            {entry.sticky ? <span className="dsh-st-badge">Sticky={entry.sticky}</span> : null}
                          </div>
                          {entry.key.length > 0 && (
                            <div style={{ fontSize: 11.5, color: 'var(--st-muted)' }}>
                              关键词：{entry.key.join(', ')}
                            </div>
                          )}
                          <div style={{ fontSize: 11.5, color: 'var(--st-muted)' }}>
                            {entry.content.slice(0, 110)}
                            {entry.content.length > 110 ? '...' : ''}
                          </div>
                        </div>
                      ))}
                  </>
                )}
              </>
            )}

            {/* ==================== TAB: REGEX ==================== */}
            {tab === 'regex' && (
              <>
                <div className="dsh-st-row">
                  <select
                    className="dsh-st-select"
                    style={{ flex: 1 }}
                    value={regexScope}
                    onChange={(e) => setRegexScope(e.target.value as 'preset' | 'global' | 'card')}
                  >
                    <option value="preset">预设内嵌正则 ({presetRegex.length})</option>
                    <option value="global">全局正则 ({globalRegex.length})</option>
                    <option value="card">角色局部正则 ({cardRegex.length})</option>
                  </select>
                  <button
                    type="button"
                    className="dsh-st-btn dsh-st-btn-primary"
                    onClick={() => regexFileRef.current?.click()}
                  >
                    导入全局正则
                  </button>
                  <input
                    ref={regexFileRef}
                    type="file"
                    accept=".json"
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void props.onImportRegex(f);
                      e.target.value = '';
                    }}
                  />
                </div>

                {activeRegexList.length === 0 && (
                  <div style={{ color: 'var(--st-muted)', fontSize: 12.5 }}>该作用域下暂无正则脚本。</div>
                )}

                {activeRegexList.map((r, idx) => (
                  <div
                    key={r.id || idx}
                    className={`dsh-st-list-card ${r.disabled ? 'dsh-st-card-disabled' : 'dsh-st-card-enabled'}`}
                  >
                    <div className="dsh-st-row">
                      <strong style={{ fontSize: 12.5 }}>{r.scriptName}</strong>
                      <button
                        type="button"
                        className={`dsh-st-btn dsh-st-btn-xs ${r.disabled ? 'dsh-st-state-off' : 'dsh-st-state-on'}`}
                        onClick={() => {
                          const enabling = r.disabled;
                          const targetPattern = r.findRegex.trim();
                          const next = activeRegexList.map((x, i) => {
                            if (i === idx) return { ...x, disabled: !x.disabled };
                            // When enabling a display-only (`markdownOnly`) style regex, auto-disable
                            // conflicting already-enabled display-only siblings with the exact same `findRegex`
                            // so switching between optional theme styles works in a single click.
                            if (
                              enabling &&
                              r.markdownOnly &&
                              !r.promptOnly &&
                              x.markdownOnly &&
                              !x.promptOnly &&
                              !x.disabled &&
                              targetPattern &&
                              x.findRegex.trim() === targetPattern
                            ) {
                              return { ...x, disabled: true };
                            }
                            return x;
                          });
                          void props.onSaveRegexScope(regexScope, next);
                        }}
                      >
                        {r.disabled ? '已禁用' : '已启用'}
                      </button>
                    </div>
                    <div className="dsh-st-topbar-group">
                      {r.markdownOnly && <span className="dsh-st-badge accent">仅显示</span>}
                      {r.promptOnly && <span className="dsh-st-badge ok">仅发包</span>}
                      {!r.markdownOnly && !r.promptOnly && <span className="dsh-st-badge">改写原文</span>}
                      {(r.minDepth !== null || r.maxDepth !== null) && (
                        <span className="dsh-st-badge">
                          depth {r.minDepth ?? 0}..{r.maxDepth ?? '∞'}
                        </span>
                      )}
                    </div>
                    <div
                      style={{
                        fontSize: 11,
                        color: 'var(--st-muted)',
                        fontFamily: 'monospace',
                        wordBreak: 'break-all',
                      }}
                    >
                      {r.findRegex.slice(0, 100)}
                    </div>
                  </div>
                ))}
              </>
            )}

            {/* ==================== TAB: CHANNELS ==================== */}
            {tab === 'channels' && (
              <>
                <div className="dsh-st-row">
                  <strong>模型渠道 ({channels.length})</strong>
                  <button
                    type="button"
                    className="dsh-st-btn dsh-st-btn-primary"
                    onClick={() => {
                      setChanDraft({
                        name: '',
                        protocol: 'openai-completions',
                        baseURL: 'https://api.openai.com/v1',
                        apiKey: '',
                        apiKeyEnv: '',
                        modelsCsv: '',
                      });
                      setShowNewChannel(!showNewChannel);
                    }}
                  >
                    + 新建独立 API
                  </button>
                </div>

                {showNewChannel && (
                  <div className="dsh-st-list-card">
                    <div className="dsh-st-field">
                      <label>渠道名称</label>
                      <input
                        className="dsh-st-input"
                        value={chanDraft.name}
                        onChange={(e) => setChanDraft({ ...chanDraft, name: e.target.value })}
                        placeholder="如 OpenRouter / 中转站"
                      />
                    </div>
                    <div className="dsh-st-field">
                      <label>协议</label>
                      <select
                        className="dsh-st-select"
                        value={chanDraft.protocol}
                        onChange={(e) => setChanDraft({ ...chanDraft, protocol: e.target.value as LlmProtocol })}
                      >
                        <option value="openai-completions">OpenAI Chat Completions (兼容 DeepSeek/中转)</option>
                        <option value="anthropic-messages">Anthropic Messages (Claude)</option>
                        <option value="gemini">Google Gemini</option>
                      </select>
                    </div>
                    <div className="dsh-st-field">
                      <label>Base URL</label>
                      <input
                        className="dsh-st-input"
                        value={chanDraft.baseURL}
                        onChange={(e) => setChanDraft({ ...chanDraft, baseURL: e.target.value })}
                      />
                    </div>
                    <div className="dsh-st-field">
                      <label>API Key（仅存本机 Host，永不下发浏览器）</label>
                      <input
                        className="dsh-st-input"
                        type="password"
                        value={chanDraft.apiKey}
                        onChange={(e) => setChanDraft({ ...chanDraft, apiKey: e.target.value })}
                        placeholder="留空则尝试使用下方 DSH 环境变量名"
                      />
                    </div>
                    <div className="dsh-st-field">
                      <label>可选：复用 DSH 凭据引用名（如 SILICONFLOW_API_KEY）</label>
                      <input
                        className="dsh-st-input"
                        value={chanDraft.apiKeyEnv}
                        onChange={(e) => setChanDraft({ ...chanDraft, apiKeyEnv: e.target.value })}
                      />
                    </div>
                    <div className="dsh-st-field">
                      <label>模型列表（逗号分隔）</label>
                      <input
                        className="dsh-st-input"
                        value={chanDraft.modelsCsv}
                        onChange={(e) => setChanDraft({ ...chanDraft, modelsCsv: e.target.value })}
                        placeholder="deepseek-chat, claude-3-7-sonnet"
                      />
                    </div>
                    <div className="dsh-st-row">
                      <button type="button" className="dsh-st-btn" onClick={() => setShowNewChannel(false)}>
                        取消
                      </button>
                      <button
                        type="button"
                        className="dsh-st-btn dsh-st-btn-primary"
                        onClick={() => void handleSaveChannelDraft()}
                      >
                        保存渠道
                      </button>
                    </div>
                  </div>
                )}

                {channels.map((ch) => {
                  const isActive = settings.activeChannelId === ch.id;
                  const activeModelForCh =
                    isActive && settings.activeModel
                      ? settings.activeModel
                      : ch.defaultModel ?? ch.models[0]?.id ?? '';
                  return (
                    <div
                      key={ch.id}
                      className={`dsh-st-list-card ${isActive ? 'dsh-st-card-enabled' : ''}`}
                      style={isActive ? { borderColor: 'var(--st-accent)' } : undefined}
                    >
                      <div className="dsh-st-row">
                        <strong>{ch.name}</strong>
                        <div className="dsh-st-topbar-group">
                          <span className={`dsh-st-badge ${ch.source !== 'custom' ? 'accent' : ''}`}>
                            {ch.source === 'custom' ? '独立渠道' : 'DSH 继承'}
                          </span>
                          <span className={`dsh-st-badge ${ch.hasCredential ? 'ok' : ''}`}>
                            {ch.hasCredential ? '已配凭据' : '无凭据'}
                          </span>
                        </div>
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--st-muted)' }}>
                        协议：{ch.protocol} {ch.baseURL ? `· ${ch.baseURL}` : ''}
                      </div>
                      <div className="dsh-st-row">
                        <button
                          type="button"
                          className={`dsh-st-btn dsh-st-btn-xs ${isActive ? 'dsh-st-state-on' : ''}`}
                          onClick={() =>
                            void props.onUpdateSettings({
                              activeChannelId: ch.id,
                              activeModel: activeModelForCh,
                            })
                          }
                        >
                          {isActive ? '当前使用中' : '选用此渠道'}
                        </button>
                        <div className="dsh-st-topbar-group">
                          <button
                            type="button"
                            className="dsh-st-btn dsh-st-btn-xs"
                            onClick={() => cloneDshChannel(ch)}
                          >
                            克隆定制
                          </button>
                          <button
                            type="button"
                            className="dsh-st-btn dsh-st-btn-xs"
                            onClick={() => void props.onTestChannel(ch.id, activeModelForCh)}
                          >
                            测速
                          </button>
                          {ch.source === 'custom' && (
                            <button
                              type="button"
                              className="dsh-st-btn dsh-st-btn-xs dsh-st-btn-danger"
                              onClick={() => void props.onDeleteChannel(ch.id)}
                            >
                              删
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </>
            )}

            {/* ==================== TAB: PERSONA / AN / SCRIPTS ==================== */}
            {tab === 'persona' && (
              <>
                {activePersona && (
                  <div className="dsh-st-list-card">
                    <strong>玩家人设 (Persona)</strong>
                    <div className="dsh-st-field">
                      <label>{'玩家名 ({{user}})'}</label>
                      <ImeInput
                        key={`persona-name-${activePersona.id}`}
                        className="dsh-st-input"
                        value={activePersona.name}
                        onCommit={(val) => {
                          const next = personas.map((p) =>
                            p.id === activePersona.id ? { ...p, name: val } : p,
                          );
                          void props.onSavePersonas(next);
                        }}
                      />
                    </div>
                    <div className="dsh-st-field">
                      <label>人设描述</label>
                      <ImeTextarea
                        key={`persona-desc-${activePersona.id}`}
                        className="dsh-st-textarea"
                        style={{ minHeight: 60 }}
                        value={activePersona.description}
                        onCommit={(val) => {
                          const next = personas.map((p) =>
                            p.id === activePersona.id ? { ...p, description: val } : p,
                          );
                          void props.onSavePersonas(next);
                        }}
                      />
                    </div>
                    <div className="dsh-st-field">
                      <label>注入位置</label>
                      <select
                        className="dsh-st-select"
                        value={activePersona.position}
                        onChange={(e) => {
                          const next = personas.map((p) =>
                            p.id === activePersona.id ? { ...p, position: Number(e.target.value) } : p,
                          );
                          void props.onSavePersonas(next);
                        }}
                      >
                        <option value={PERSONA_POSITION.IN_PROMPT}>Preset Marker (personaDescription)</option>
                        <option value={PERSONA_POSITION.TOP_AN}>Author&apos;s Note 顶部</option>
                        <option value={PERSONA_POSITION.BOTTOM_AN}>Author&apos;s Note 底部</option>
                        <option value={PERSONA_POSITION.AT_DEPTH}>In-Chat 深度注入</option>
                        <option value={PERSONA_POSITION.NONE}>禁用</option>
                      </select>
                    </div>
                  </div>
                )}

                <div className="dsh-st-list-card">
                  <strong>作者注释 (Author&apos;s Note)</strong>
                  <ImeTextarea
                    className="dsh-st-textarea"
                    style={{ minHeight: 60 }}
                    placeholder="填写作者注释，按深度注入对话..."
                    value={settings.authorsNote.prompt}
                    onCommit={(val) =>
                      void props.onUpdateSettings({
                        authorsNote: { ...settings.authorsNote, prompt: val },
                      })
                    }
                  />
                  <div className="dsh-st-grid-2">
                    <div className="dsh-st-field">
                      <label>深度 (Depth)</label>
                      <ImeInput
                        className="dsh-st-input"
                        type="number"
                        value={String(settings.authorsNote.depth)}
                        onCommit={(val) => {
                          const n = Number(val);
                          if (!Number.isNaN(n)) {
                            void props.onUpdateSettings({
                              authorsNote: { ...settings.authorsNote, depth: n },
                            });
                          }
                        }}
                      />
                    </div>
                    <div className="dsh-st-field">
                      <label>位置</label>
                      <select
                        className="dsh-st-select"
                        value={settings.authorsNote.position}
                        onChange={(e) =>
                          void props.onUpdateSettings({
                            authorsNote: { ...settings.authorsNote, position: Number(e.target.value) },
                          })
                        }
                      >
                        <option value={EXTENSION_PROMPT_TYPE.IN_CHAT}>In-Chat @ Depth</option>
                        <option value={EXTENSION_PROMPT_TYPE.IN_PROMPT}>Main Prompt 尾部</option>
                        <option value={EXTENSION_PROMPT_TYPE.BEFORE_PROMPT}>Main Prompt 顶部</option>
                      </select>
                    </div>
                  </div>
                  <label style={{ fontSize: 12, display: 'flex', gap: 6, alignItems: 'center' }}>
                    <input
                      type="checkbox"
                      checked={settings.enableEjs}
                      onChange={(e) => void props.onUpdateSettings({ enableEjs: e.target.checked })}
                    />
                    启用 EJS 模板预处理 (&lt;% ... %&gt;)
                  </label>
                </div>

                <div className="dsh-st-list-card">
                  <div className="dsh-st-row">
                    <strong>酒馆助手 (TavernHelper)</strong>
                    <span className="dsh-st-badge ok">运行时已内置</span>
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--st-muted)' }}>
                    本插件已原生内置酒馆助手兼容引擎，无需另装原版扩展。预设/角色卡自带脚本点击信任即可生效，也支持下方导入独立全局脚本（.json / .js）。
                  </div>

                  {activePreset && (
                    <div className="dsh-st-row" style={{ marginTop: 4 }}>
                      <span style={{ fontSize: 12 }}>当前预设脚本：{presetThScripts.length} 条</span>
                      <button
                        type="button"
                        className={`dsh-st-btn dsh-st-btn-xs ${trust.trustedPresets[activePreset.id] ? 'dsh-st-state-on' : 'dsh-st-state-off'}`}
                        onClick={() =>
                          void props.onToggleTrust(
                            'preset',
                            activePreset.id,
                            activePreset.name,
                            !trust.trustedPresets[activePreset.id],
                          )
                        }
                      >
                        {trust.trustedPresets[activePreset.id] ? '已信任预设脚本' : '未信任（点击授权）'}
                      </button>
                    </div>
                  )}
                  {presetThScripts.map((s) => (
                    <div key={s.id} className="dsh-st-row" style={{ fontSize: 12 }}>
                      <span style={{ color: s.enabled ? 'var(--st-text)' : 'var(--st-muted)' }}>
                        [预设] {s.name}
                      </span>
                      <button
                        type="button"
                        className={`dsh-st-btn dsh-st-btn-xs ${s.enabled ? 'dsh-st-state-on' : 'dsh-st-state-off'}`}
                        onClick={() => void props.onToggleEmbeddedScript('preset', s.id)}
                      >
                        {s.enabled ? '已启用' : '已禁用'}
                      </button>
                    </div>
                  ))}

                  {activeCard && (
                    <div className="dsh-st-row" style={{ marginTop: 6 }}>
                      <span style={{ fontSize: 12 }}>当前角色卡脚本：{cardThScripts.length} 条</span>
                      <button
                        type="button"
                        className={`dsh-st-btn dsh-st-btn-xs ${trust.trustedCards[activeCard.id] ? 'dsh-st-state-on' : 'dsh-st-state-off'}`}
                        onClick={() =>
                          void props.onToggleTrust(
                            'card',
                            activeCard.id,
                            activeCard.name,
                            !trust.trustedCards[activeCard.id],
                          )
                        }
                      >
                        {trust.trustedCards[activeCard.id] ? '已信任角色脚本' : '未信任（点击授权）'}
                      </button>
                    </div>
                  )}
                  {cardThScripts.map((s) => (
                    <div key={s.id} className="dsh-st-row" style={{ fontSize: 12 }}>
                      <span style={{ color: s.enabled ? 'var(--st-text)' : 'var(--st-muted)' }}>
                        [角色] {s.name}
                      </span>
                      <button
                        type="button"
                        className={`dsh-st-btn dsh-st-btn-xs ${s.enabled ? 'dsh-st-state-on' : 'dsh-st-state-off'}`}
                        onClick={() => void props.onToggleEmbeddedScript('card', s.id)}
                      >
                        {s.enabled ? '已启用' : '已禁用'}
                      </button>
                    </div>
                  ))}

                  <div
                    className="dsh-st-row"
                    style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid var(--st-border)' }}
                  >
                    <strong style={{ fontSize: 12 }}>全局脚本 ({(settings.globalScripts ?? []).length})</strong>
                    <button
                      type="button"
                      className="dsh-st-btn dsh-st-btn-primary dsh-st-btn-xs"
                      onClick={() => thScriptFileRef.current?.click()}
                    >
                      + 导入脚本 (.json/.js)
                    </button>
                    <input
                      ref={thScriptFileRef}
                      type="file"
                      accept=".json,.js,.mjs"
                      style={{ display: 'none' }}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void handleImportGlobalScript(f);
                        e.target.value = '';
                      }}
                    />
                  </div>
                  {(settings.globalScripts ?? []).map((s) => (
                    <div key={s.id} className="dsh-st-row" style={{ fontSize: 12 }}>
                      <span
                        style={{
                          flex: 1,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        [全局] {s.name}
                      </span>
                      <div className="dsh-st-topbar-group">
                        <button
                          type="button"
                          className={`dsh-st-btn dsh-st-btn-xs ${s.enabled ? 'dsh-st-state-on' : 'dsh-st-state-off'}`}
                          onClick={() => {
                            const next = (settings.globalScripts ?? []).map((x) =>
                              x.id === s.id ? { ...x, enabled: !x.enabled } : x,
                            );
                            void props.onUpdateSettings({ globalScripts: next });
                          }}
                        >
                          {s.enabled ? '已启用' : '已禁用'}
                        </button>
                        <button
                          type="button"
                          className="dsh-st-btn dsh-st-btn-xs dsh-st-btn-danger"
                          onClick={() => {
                            const next = (settings.globalScripts ?? []).filter((x) => x.id !== s.id);
                            void props.onUpdateSettings({ globalScripts: next });
                          }}
                        >
                          删
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </aside>
      )}

      {activePreset && inspectedPromptId !== null && (
        <PresetPromptModal
          presetName={activePreset.name}
          identifier={inspectedPromptId}
          entry={promptMap.get(inspectedPromptId)}
          enabled={
            activeOrder.find((o) => o.identifier === inspectedPromptId)?.enabled ??
            promptMap.get(inspectedPromptId)?.enabled !== false
          }
          onSave={props.onUpdatePresetPrompt}
          onClose={() => setInspectedPromptId(null)}
        />
      )}

      {activePreset && continueModalOpen && (
        <ContinueSettingsModal
          presetId={activePreset.id}
          presetName={activePreset.name}
          continueNudgePrompt={activePreset.preset.continue_nudge_prompt ?? ''}
          continuePrefill={Boolean(activePreset.preset.continue_prefill)}
          quickPrompts={
            Array.isArray(settings.continueQuickPrompts)
              ? settings.continueQuickPrompts
              : createDefaultContinueQuickPrompts()
          }
          onSaveContinue={props.onUpdatePresetContinue}
          onSaveQuickPrompts={async (next) => {
            await props.onUpdateSettings({ continueQuickPrompts: next });
          }}
          onClose={() => setContinueModalOpen(false)}
        />
      )}
    </>
  );
};
