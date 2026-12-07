// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RightDrawer } from '../src/client/components/RightDrawer.js';
import { createDefaultPreset } from '../src/core/preset/parser.js';
import { createDefaultSettings, DEFAULT_PERSONA } from '../src/host/storage.js';
import type {
  AppSettings,
  PresetContinueSettingsPatch,
  PresetPromptUpdatePatch,
  PresetRecord,
} from '../src/shared/types.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makePresetRecord(): PresetRecord {
  return {
    id: 'preset-test-1',
    name: 'Test Preset',
    preset: createDefaultPreset(),
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function setNativeInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function findButtonByText(container: ParentNode, text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll('button')).find(
    (btn) => btn.textContent?.trim() === text,
  );
}

describe('Preset Prompt Read-Only Viewer & Explicit-Save Editor (jsdom)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  function renderDrawer(
    preset: PresetRecord,
    onUpdatePresetPrompt: (identifier: string, patch: PresetPromptUpdatePatch) => Promise<void>,
    onTogglePresetPrompt = vi.fn(async () => {}),
    onClose = vi.fn(),
    overrides?: {
      settings?: AppSettings;
      onUpdateSettings?: (patch: Partial<AppSettings>) => Promise<void>;
      onUpdatePresetContinue?: (patch: PresetContinueSettingsPatch) => Promise<void>;
    },
  ) {
    return act(async () => {
      root.render(
        React.createElement(RightDrawer, {
          open: true,
          onClose,
          tab: 'preset',
          onTabChange: vi.fn(),
          settings: overrides?.settings ?? createDefaultSettings(),
          activePreset: preset,
          presets: [preset],
          worldbooks: [],
          globalRegex: [],
          personas: [DEFAULT_PERSONA],
          channels: [],
          trust: { trustedCards: {}, trustedPresets: {} },
          onUpdateSettings: overrides?.onUpdateSettings ?? vi.fn(async () => {}),
          onImportPreset: vi.fn(async () => {}),
          onSelectPreset: vi.fn(async () => {}),
          onUpdatePreset: vi.fn(async () => {}),
          onTogglePresetPrompt,
          onUpdatePresetPrompt,
          onUpdatePresetContinue: overrides?.onUpdatePresetContinue ?? vi.fn(async () => {}),
          onDeletePreset: vi.fn(async () => {}),
          onImportWorldbook: vi.fn(async () => {}),
          onUpdateWorldbook: vi.fn(async () => {}),
          onDeleteWorldbook: vi.fn(async () => {}),
          onImportRegex: vi.fn(async () => {}),
          onSaveRegexScope: vi.fn(async () => {}),
          onSavePersonas: vi.fn(async () => {}),
          onSaveChannel: vi.fn(async () => {}),
          onDeleteChannel: vi.fn(async () => {}),
          onTestChannel: vi.fn(async () => {}),
          onToggleTrust: vi.fn(async () => {}),
          onToggleEmbeddedScript: vi.fn(async () => {}),
        }),
      );
    });
  }

  it('opens prompt in read-only view mode first, prevents accidental auto-save, confirms unsaved discard, and saves only on explicit click', async () => {
    let currentPreset = makePresetRecord();
    const onSave = vi.fn(async (identifier: string, patch: PresetPromptUpdatePatch) => {
      const next = structuredClone(currentPreset);
      const target = next.preset.prompts.find((p) => p.identifier === identifier);
      if (target) {
        if (patch.name !== undefined) target.name = patch.name;
        if (patch.role !== undefined) target.role = patch.role;
        if (patch.content !== undefined) target.content = patch.content;
        if (patch.enabled !== undefined) target.enabled = patch.enabled;
        if (patch.injection_position !== undefined) target.injection_position = patch.injection_position;
        if (patch.injection_depth !== undefined) target.injection_depth = patch.injection_depth;
        if (patch.injection_order !== undefined) target.injection_order = patch.injection_order;
        if (patch.forbid_overrides !== undefined) target.forbid_overrides = patch.forbid_overrides;
      }
      currentPreset = next;
    });

    await renderDrawer(currentPreset, onSave);

    // Verify ST DOM contract is still preserved on `#completion_prompt_manager_list`
    const mainLi = container.querySelector('#completion_prompt_manager_list li[data-pm-identifier="main"]');
    expect(mainLi).not.toBeNull();
    expect(mainLi?.querySelector('[data-pm-name="Main Prompt"]')).not.toBeNull();
    expect(mainLi?.querySelector('.prompt-manager-toggle-action')).not.toBeNull();

    // 1. Click "查看" -> opens modal strictly in read-only view mode (no textarea!)
    const viewBtn = findButtonByText(mainLi!, '查看');
    expect(viewBtn).toBeDefined();
    await act(async () => {
      viewBtn!.click();
    });

    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('只读查看');
    expect(dialog?.querySelector('textarea')).toBeNull();
    expect(dialog?.querySelector('[data-testid="prompt-content-viewer"]')?.textContent).toContain(
      "Write {{char}}'s next reply",
    );

    // 2. Click "编辑内容" -> enters edit mode with Save button initially disabled
    const editBtn = findButtonByText(dialog!, '编辑内容');
    expect(editBtn).toBeDefined();
    await act(async () => {
      editBtn!.click();
    });

    const textarea = dialog!.querySelector('textarea#dsh-st-prompt-content') as HTMLTextAreaElement | null;
    expect(textarea).not.toBeNull();
    const saveBtnInitial = findButtonByText(dialog!, '保存修改');
    expect(saveBtnInitial?.disabled).toBe(true);

    // 3. Edit content & blur -> must NOT auto-save
    await act(async () => {
      setNativeInputValue(textarea!, 'Edited draft text not yet saved');
      textarea!.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
    });
    expect(onSave).not.toHaveBeenCalled();
    expect(findButtonByText(dialog!, '保存修改')?.disabled).toBe(false);

    // 4. Click "取消编辑" while dirty -> shows inline discard confirmation, does NOT save
    await act(async () => {
      findButtonByText(dialog!, '取消编辑')!.click();
    });
    expect(onSave).not.toHaveBeenCalled();
    expect(dialog!.querySelector('[role="alert"]')?.textContent).toContain('未保存的修改');

    // Confirm discard -> returns to read-only view mode with original content intact
    await act(async () => {
      findButtonByText(dialog!, '放弃修改')!.click();
    });
    expect(onSave).not.toHaveBeenCalled();
    expect(dialog!.querySelector('textarea')).toBeNull();
    expect(dialog!.querySelector('[data-testid="prompt-content-viewer"]')?.textContent).toContain(
      "Write {{char}}'s next reply",
    );

    // 5. Enter edit mode again, modify content, and explicitly click "保存修改"
    await act(async () => {
      findButtonByText(dialog!, '编辑内容')!.click();
    });
    const editor2 = dialog!.querySelector('textarea#dsh-st-prompt-content') as HTMLTextAreaElement;
    await act(async () => {
      setNativeInputValue(editor2, 'Explicitly saved prompt content');
    });
    await act(async () => {
      findButtonByText(dialog!, '保存修改')!.click();
    });

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith(
      'main',
      expect.objectContaining({
        content: 'Explicitly saved prompt content',
      }),
    );

    // Re-render with updated preset prop and verify modal returned to read-only view mode showing saved content
    await renderDrawer(currentPreset, onSave);
    const updatedDialog = container.querySelector('[role="dialog"]');
    expect(updatedDialog?.querySelector('textarea')).toBeNull();
    expect(updatedDialog?.querySelector('[data-testid="prompt-content-viewer"]')?.textContent).toBe(
      'Explicitly saved prompt content',
    );
  });

  it('displays built-in marker prompts as read-only without edit button and does not close drawer on modal Escape', async () => {
    const preset = makePresetRecord();
    const onSave = vi.fn(async () => {});
    const onCloseDrawer = vi.fn();

    await renderDrawer(preset, onSave, vi.fn(async () => {}), onCloseDrawer);

    const markerLi = container.querySelector(
      '#completion_prompt_manager_list li[data-pm-identifier="chatHistory"]',
    );
    expect(markerLi).not.toBeNull();

    await act(async () => {
      findButtonByText(markerLi!, '查看')!.click();
    });

    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.textContent).toContain('动态占位符条目（只读）');
    expect(findButtonByText(dialog!, '编辑内容')).toBeUndefined();

    // Pressing Escape closes the modal only, NOT the underlying RightDrawer
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(onCloseDrawer).not.toHaveBeenCalled();
  });

  it('supports read-only continue prompt viewing, built-in & custom quick prompt templates, and explicit save', async () => {
    let currentPreset = makePresetRecord();
    let currentSettings = createDefaultSettings();

    const onUpdatePresetContinue = vi.fn(async (patch: PresetContinueSettingsPatch) => {
      const next = structuredClone(currentPreset);
      if (patch.continue_nudge_prompt !== undefined) {
        next.preset.continue_nudge_prompt = patch.continue_nudge_prompt;
      }
      if (patch.continue_prefill !== undefined) {
        next.preset.continue_prefill = patch.continue_prefill;
      }
      currentPreset = next;
    });

    const onUpdateSettings = vi.fn(async (patch: Partial<AppSettings>) => {
      currentSettings = { ...currentSettings, ...patch };
    });

    const rerender = () =>
      renderDrawer(currentPreset, vi.fn(async () => {}), vi.fn(async () => {}), vi.fn(), {
        settings: currentSettings,
        onUpdateSettings,
        onUpdatePresetContinue,
      });

    await rerender();

    // 1. Click "查看 / 编辑" in Continue settings card -> opens in read-only View Mode
    const openBtn = findButtonByText(container, '查看 / 编辑');
    expect(openBtn).toBeDefined();
    await act(async () => {
      openBtn!.click();
    });

    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.textContent).toContain('只读查看');
    expect(dialog!.querySelector('textarea')).toBeNull();
    expect(dialog!.querySelector('[data-testid="continue-prompt-viewer"]')?.textContent).toContain(
      'Continue your last message',
    );

    // 2. Click "编辑设置" -> enters Edit Mode with built-in quick prompt templates
    await act(async () => {
      findButtonByText(dialog!, '编辑设置')!.click();
    });
    const promptTextarea = dialog!.querySelector(
      'textarea#dsh-st-continue-prompt',
    ) as HTMLTextAreaElement | null;
    expect(promptTextarea).not.toBeNull();
    expect(findButtonByText(dialog!, '保存修改')?.disabled).toBe(true);

    // 3. Click built-in "小说视角推进（代演 {{user}}）" -> fills draft ONLY, does NOT auto-save!
    const novelQuickBtn = findButtonByText(dialog!, '小说视角推进（代演 {{user}}）');
    expect(novelQuickBtn).toBeDefined();
    await act(async () => {
      novelQuickBtn!.click();
    });
    expect(promptTextarea!.value).toContain('小说叙事视角');
    expect(promptTextarea!.value).toContain('{{user}}');
    expect(onUpdatePresetContinue).not.toHaveBeenCalled();
    expect(findButtonByText(dialog!, '保存修改')?.disabled).toBe(false);

    // 4. Create a custom quick template -> persists to settings, then click to fill draft
    await act(async () => {
      findButtonByText(dialog!, '+ 新增模板')!.click();
    });
    const labelInput = dialog!.querySelector('input#dsh-st-quick-label') as HTMLInputElement;
    const contentInput = dialog!.querySelector('textarea#dsh-st-quick-content') as HTMLTextAreaElement;
    await act(async () => {
      setNativeInputValue(labelInput, '武侠旁白推进');
      setNativeInputValue(contentInput, '[以武侠小说全知视角推进剧情，可代演{{user}}台词。]');
    });
    await act(async () => {
      findButtonByText(dialog!, '保存模板')!.click();
    });
    expect(onUpdateSettings).toHaveBeenCalledTimes(1);
    expect(currentSettings.continueQuickPrompts?.some((q) => q.label === '武侠旁白推进')).toBe(true);
    // Saving a quick template MUST NOT auto-save the preset itself
    expect(onUpdatePresetContinue).not.toHaveBeenCalled();

    await rerender();
    const customQuickBtn = findButtonByText(container.querySelector('[role="dialog"]')!, '武侠旁白推进');
    expect(customQuickBtn).toBeDefined();
    await act(async () => {
      customQuickBtn!.click();
    });
    const activeEditor = container.querySelector('textarea#dsh-st-continue-prompt') as HTMLTextAreaElement;
    expect(activeEditor.value).toBe('[以武侠小说全知视角推进剧情，可代演{{user}}台词。]');
    expect(onUpdatePresetContinue).not.toHaveBeenCalled();

    // 5. Explicitly click "保存修改" -> persists to preset and exits back to read-only view mode
    await act(async () => {
      findButtonByText(container.querySelector('[role="dialog"]')!, '保存修改')!.click();
    });
    expect(onUpdatePresetContinue).toHaveBeenCalledTimes(1);
    expect(onUpdatePresetContinue).toHaveBeenCalledWith({
      continue_nudge_prompt: '[以武侠小说全知视角推进剧情，可代演{{user}}台词。]',
      continue_prefill: false,
    });

    await rerender();
    const afterSaveDialog = container.querySelector('[role="dialog"]')!;
    expect(afterSaveDialog.querySelector('textarea')).toBeNull();
    expect(afterSaveDialog.querySelector('[data-testid="continue-prompt-viewer"]')?.textContent).toBe(
      '[以武侠小说全知视角推进剧情，可代演{{user}}台词。]',
    );
  });
});
