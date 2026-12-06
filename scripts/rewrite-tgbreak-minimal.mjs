#!/usr/bin/env node
/**
 * Rewrites the flashy display regexes in TGbreakV2.1.6 into a clean,
 * minimalist, DSH-native text UI while preserving all prompt logic,
 * functional regexes (`TG-别关V2.1.6` etc.), and TavernHelper scripts.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DSH_MINIMAL_COT_FIND = '/(?:[\\s\\S]*?<draft_notes>\\s*)?([\\s\\S]*?)\\s*<\\/draft_notes>/g';

export const DSH_MINIMAL_COT_REPLACE = `<details class="tg-cot-box"><summary class="tg-cot-summary"><span class="tg-cot-arrow">▸</span><span class="tg-cot-title">剧情推演</span><span class="tg-cot-tag">TGD</span></summary><div class="tg-cot-body">$1</div></details>
<style>
.tg-cot-box {
  margin: 0 0 10px;
  padding: 0;
  border: 1px solid rgba(255, 255, 255, 0.09);
  border-radius: 8px;
  background: rgba(0, 0, 0, 0.18);
  overflow: hidden;
}
.tg-cot-summary {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  font-size: 12.5px;
  font-weight: 500;
  color: #9aa2b1;
  cursor: pointer;
  list-style: none;
  user-select: none;
  transition: color 0.15s ease, background 0.15s ease;
}
.tg-cot-summary::-webkit-details-marker { display: none; }
.tg-cot-summary::marker { display: none; content: ""; }
.tg-cot-summary:hover {
  color: #d7dbe4;
  background: rgba(255, 255, 255, 0.025);
}
.tg-cot-arrow {
  display: inline-block;
  font-size: 11px;
  opacity: 0.8;
  transition: transform 0.15s ease;
}
.tg-cot-box[open] .tg-cot-arrow {
  transform: rotate(90deg);
}
.tg-cot-title { flex: 1; }
.tg-cot-tag {
  font-size: 10.5px;
  font-weight: 500;
  letter-spacing: 0.4px;
  color: #7c8596;
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.07);
}
.tg-cot-body {
  padding: 8px 12px 10px;
  border-top: 1px solid rgba(255, 255, 255, 0.07);
  max-height: 300px;
  overflow-y: auto;
  font-size: 12.5px;
  line-height: 1.65;
  color: #9fa7b7;
  white-space: pre-wrap;
  word-break: break-word;
}
.tg-cot-body p { margin: 0 0 6px; }
.tg-cot-body p:last-child { margin-bottom: 0; }
.tg-cot-body ul, .tg-cot-body ol { margin: 4px 0; padding-left: 18px; }
</style>`;

export const DSH_MINIMAL_STREAMING_COT_REPLACE = `<div class="tg-cot-streaming"><span class="tg-cot-pulse"></span><span class="tg-cot-status-init">剧情推演中...</span><span class="tg-cot-status-late">推演耗时较长或已截断，可检查输出</span></div>
<style>
.tg-cot-streaming {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 10px;
  padding: 6px 10px;
  border: 1px solid rgba(255, 255, 255, 0.09);
  border-radius: 8px;
  background: rgba(0, 0, 0, 0.18);
  font-size: 12.5px;
  color: #9aa2b1;
}
.tg-cot-pulse {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #5b8cff;
  flex-shrink: 0;
  animation: tgPulse 1.6s ease-in-out infinite;
}
@keyframes tgPulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.3; }
}
.tg-cot-status-init {
  animation: tgFadeOut 0.25s linear 20s forwards;
}
.tg-cot-status-late {
  position: absolute;
  left: 24px;
  opacity: 0;
  pointer-events: none;
  animation: tgFadeIn 0.25s linear 20s forwards;
}
@keyframes tgFadeOut { to { opacity: 0; visibility: hidden; } }
@keyframes tgFadeIn { to { opacity: 1; visibility: visible; } }
</style>`;

export const DSH_MINIMAL_OPTIONS_REPLACE = `\`\`\`html
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="color-scheme" content="dark">
<style>
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: transparent;
  color: #d7dbe4;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  font-size: 13.5px;
  line-height: 1.55;
  -webkit-font-smoothing: antialiased;
}
.tg-opt-card {
  width: 100%;
  background: rgba(255, 255, 255, 0.025);
  border: 1px solid rgba(255, 255, 255, 0.09);
  border-radius: 8px;
  padding: 8px 10px;
}
.tg-opt-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  user-select: none;
}
.tg-opt-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: none;
  background: transparent;
  padding: 2px 4px;
  margin: 0;
  color: #9aa2b1;
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  border-radius: 4px;
  transition: color 0.15s ease;
}
.tg-opt-toggle:hover { color: #e2e6ef; }
.tg-opt-chevron {
  display: inline-block;
  font-size: 11px;
  opacity: 0.8;
  transition: transform 0.15s ease;
}
.tg-opt-card.collapsed .tg-opt-chevron {
  transform: rotate(-90deg);
}
.tg-opt-count {
  font-size: 11px;
  color: #6e7787;
  font-weight: 400;
}
.tg-opt-modes {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 6px;
  background: rgba(0, 0, 0, 0.24);
  border: 1px solid rgba(255, 255, 255, 0.08);
}
.tg-mode-btn {
  border: 1px solid transparent;
  background: transparent;
  color: #7d8697;
  font: inherit;
  font-size: 11px;
  line-height: 1.3;
  padding: 2px 8px;
  border-radius: 4px;
  cursor: pointer;
  transition: color 0.14s ease, background 0.14s ease, border-color 0.14s ease;
}
.tg-mode-btn:hover { color: #c4cbd8; }
.tg-mode-btn.active {
  background: rgba(91, 140, 255, 0.18);
  border-color: rgba(91, 140, 255, 0.34);
  color: #93b5ff;
}
.tg-opt-list {
  list-style: none;
  margin: 7px 0 0;
  padding: 6px 0 0;
  border-top: 1px solid rgba(255, 255, 255, 0.06);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.tg-opt-card.collapsed .tg-opt-list {
  display: none;
}
.tg-opt-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  width: 100%;
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: #c8cedb;
  font: inherit;
  font-size: 13.5px;
  line-height: 1.55;
  text-align: left;
  cursor: pointer;
  transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}
.tg-opt-row:hover {
  background: rgba(91, 140, 255, 0.09);
  border-color: rgba(91, 140, 255, 0.24);
  color: #eef1f7;
}
.tg-opt-row:focus-visible {
  outline: none;
  border-color: rgba(91, 140, 255, 0.55);
  background: rgba(91, 140, 255, 0.1);
}
.tg-opt-row.picked {
  background: rgba(76, 175, 80, 0.1);
  border-color: rgba(76, 175, 80, 0.3);
}
.tg-opt-key {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  font-weight: 600;
  color: #7ea3ff;
  min-width: 18px;
  flex-shrink: 0;
}
.tg-opt-text {
  flex: 1;
  min-width: 0;
  word-break: break-word;
  overflow-wrap: anywhere;
}
.tg-opt-title {
  color: #e9ecf2;
  font-weight: 500;
}
.tg-opt-sep {
  color: #7c8596;
}
.tg-opt-desc {
  color: #b7bfce;
}
.tg-opt-row:hover .tg-opt-desc {
  color: #d8dde8;
}
.tg-opt-hint {
  font-size: 11px;
  color: #7ea3ff;
  opacity: 0;
  flex-shrink: 0;
  white-space: nowrap;
  transition: opacity 0.14s ease;
}
.tg-opt-row:hover .tg-opt-hint {
  opacity: 0.85;
}
.tg-opt-row.picked .tg-opt-hint {
  opacity: 1;
  color: #6bd089;
}
</style>
</head>
<body>
<div class="tg-opt-card" id="choiceCard">
  <div class="tg-opt-head">
    <button type="button" class="tg-opt-toggle" id="cardToggle" aria-expanded="true">
      <span class="tg-opt-chevron">▾</span>
      <span>行动选项</span>
      <span class="tg-opt-count" id="optCount"></span>
    </button>
    <div class="tg-opt-modes" role="group" aria-label="点击行为">
      <button type="button" class="tg-mode-btn" id="btnAppend">追加</button>
      <button type="button" class="tg-mode-btn" id="btnSend">直发</button>
    </div>
  </div>
  <div class="tg-opt-list" id="optionsList"></div>
</div>
<div id="rawData" style="display:none;">$1</div>
<script>
document.addEventListener('DOMContentLoaded', function() {
  var rawData = document.getElementById('rawData');
  var card = document.getElementById('choiceCard');
  var cardToggle = document.getElementById('cardToggle');
  var optCount = document.getElementById('optCount');
  var optionsList = document.getElementById('optionsList');
  var btnSend = document.getElementById('btnSend');
  var btnAppend = document.getElementById('btnAppend');
  var STORAGE_KEY = 'st_choice_card_mode';
  var currentMode = 'append';
  try {
    currentMode = localStorage.getItem(STORAGE_KEY) || 'append';
  } catch (e) {}

  function hintLabel() {
    return currentMode === 'send' ? '发送 ↵' : '填入 ＋';
  }

  function updateModeUI() {
    btnSend.className = currentMode === 'send' ? 'tg-mode-btn active' : 'tg-mode-btn';
    btnAppend.className = currentMode === 'send' ? 'tg-mode-btn' : 'tg-mode-btn active';
    var hints = optionsList.querySelectorAll('.tg-opt-hint');
    for (var i = 0; i < hints.length; i++) {
      if (!hints[i].parentElement.classList.contains('picked')) {
        hints[i].textContent = hintLabel();
      }
    }
  }

  btnSend.addEventListener('click', function(e) {
    e.stopPropagation();
    currentMode = 'send';
    try { localStorage.setItem(STORAGE_KEY, currentMode); } catch (err) {}
    updateModeUI();
  });

  btnAppend.addEventListener('click', function(e) {
    e.stopPropagation();
    currentMode = 'append';
    try { localStorage.setItem(STORAGE_KEY, currentMode); } catch (err) {}
    updateModeUI();
  });

  cardToggle.addEventListener('click', function() {
    var collapsed = card.classList.toggle('collapsed');
    cardToggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
  });

  function parseLine(trimmed) {
    var mTitle = trimmed.match(/^([A-Za-z]|\\d+)\\s*[.。、：:）\\)]\\s*([^：:\\n]{1,28})[：:]\\s*(.+)$/);
    if (mTitle) {
      return {
        label: mTitle[1].toUpperCase(),
        title: mTitle[2].trim(),
        content: mTitle[3].trim(),
        sendText: mTitle[3].trim(),
      };
    }
    var mSimple = trimmed.match(/^([A-Za-z]|\\d+)\\s*[.。、：:）\\)]\\s*(.+)$/);
    if (mSimple) {
      return {
        label: mSimple[1].toUpperCase(),
        title: '',
        content: mSimple[2].trim(),
        sendText: mSimple[2].trim(),
      };
    }
    return { label: '', title: '', content: trimmed, sendText: trimmed };
  }

  function dispatchAction(textToSend) {
    var input = window.parent.document.querySelector('#send_textarea');
    var trigger = window.parent.triggerSlash;
    if (currentMode === 'send') {
      if (trigger) {
        trigger('/setinput ' + textToSend);
      } else if (input) {
        input.value = textToSend;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      setTimeout(function() {
        try {
          var sendBtn = window.parent.document.querySelector('#send_but');
          if (sendBtn) sendBtn.click();
        } catch (err) {}
      }, 80);
    } else if (input) {
      var existing = input.value || '';
      var sep = existing.trim() === '' ? '' : (existing.endsWith('\\n') || existing.endsWith(' ') ? '' : ' ');
      input.value = existing + sep + textToSend;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
    } else if (trigger) {
      trigger('/setinput ' + textToSend);
    }
  }

  var rawText = (rawData && rawData.textContent ? rawData.textContent : '').trim();
  var lines = rawText.split(/\\r?\\n/).map(function(l) { return l.trim(); }).filter(Boolean);
  if (optCount && lines.length > 0) {
    optCount.textContent = '(' + lines.length + ')';
  }

  lines.forEach(function(line) {
    var parsed = parseLine(line);
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tg-opt-row';

    if (parsed.label) {
      var keyEl = document.createElement('span');
      keyEl.className = 'tg-opt-key';
      keyEl.textContent = parsed.label + '.';
      btn.appendChild(keyEl);
    }

    var textEl = document.createElement('span');
    textEl.className = 'tg-opt-text';
    if (parsed.title) {
      var titleEl = document.createElement('span');
      titleEl.className = 'tg-opt-title';
      titleEl.textContent = parsed.title;
      var sepEl = document.createElement('span');
      sepEl.className = 'tg-opt-sep';
      sepEl.textContent = '：';
      var descEl = document.createElement('span');
      descEl.className = 'tg-opt-desc';
      descEl.textContent = parsed.content;
      textEl.appendChild(titleEl);
      textEl.appendChild(sepEl);
      textEl.appendChild(descEl);
    } else {
      textEl.textContent = parsed.content;
    }
    btn.appendChild(textEl);

    var hintEl = document.createElement('span');
    hintEl.className = 'tg-opt-hint';
    hintEl.textContent = hintLabel();
    btn.appendChild(hintEl);

    btn.addEventListener('click', function(e) {
      e.stopPropagation();
      try {
        dispatchAction(parsed.sendText);
        btn.classList.add('picked');
        hintEl.textContent = currentMode === 'send' ? '已发送' : '已填入';
        setTimeout(function() {
          btn.classList.remove('picked');
          hintEl.textContent = hintLabel();
        }, 1200);
      } catch (err) {
        console.error('TG option action error:', err);
      }
    });

    optionsList.appendChild(btn);
  });

  updateModeUI();
});
</script>
</body>
</html>
\`\`\``;

export const DSH_MINIMAL_SCENE_REPLACE = `\`\`\`html
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="color-scheme" content="dark">
<style>
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: transparent;
  color: #d7dbe4;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  font-size: 13.5px;
  line-height: 1.6;
}
.tg-scene-box {
  width: 100%;
  border: 1px solid rgba(255, 255, 255, 0.09);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.025);
  overflow: hidden;
}
.tg-scene-summary {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 10px;
  font-size: 12px;
  font-weight: 500;
  color: #9aa2b1;
  cursor: pointer;
  list-style: none;
  user-select: none;
}
.tg-scene-summary::-webkit-details-marker { display: none; }
.tg-scene-summary::marker { display: none; content: ""; }
.tg-scene-summary:hover { color: #e2e6ef; }
.tg-scene-arrow {
  display: inline-block;
  font-size: 11px;
  opacity: 0.8;
  transition: transform 0.15s ease;
}
.tg-scene-box[open] .tg-scene-arrow { transform: rotate(90deg); }
.tg-scene-body {
  padding: 8px 10px;
  border-top: 1px solid rgba(255, 255, 255, 0.06);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.tg-scene-row {
  padding: 6px 8px;
  border-radius: 6px;
  background: rgba(0, 0, 0, 0.16);
  border: 1px solid rgba(255, 255, 255, 0.05);
}
.tg-scene-label {
  display: block;
  font-size: 11.5px;
  font-weight: 600;
  color: #8b95a7;
  margin-bottom: 2px;
}
.tg-scene-text {
  display: block;
  font-size: 13.5px;
  color: #d7dbe4;
  word-break: break-word;
}
.tg-scene-text.thought {
  font-style: italic;
  color: #9aa2b1;
}
</style>
</head>
<body>
<div id="rawData" style="display:none;">$1</div>
<details class="tg-scene-box" open>
  <summary class="tg-scene-summary"><span class="tg-scene-arrow">▸</span><span>场景特写</span></summary>
  <div class="tg-scene-body" id="sscBody"></div>
</details>
<script>
document.addEventListener('DOMContentLoaded', function() {
  var rawEl = document.getElementById('rawData');
  var body = document.getElementById('sscBody');
  if (!rawEl || !body) return;
  var raw = (rawEl.textContent || '').trim();
  var lines = raw.split(/\\r?\\n/);
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    if (!line) continue;
    var row = document.createElement('div');
    row.className = 'tg-scene-row';
    var idx = line.search(/[：:]/);
    var contentText = line;
    if (idx > 0) {
      var labelEl = document.createElement('span');
      labelEl.className = 'tg-scene-label';
      labelEl.textContent = line.slice(0, idx).trim();
      row.appendChild(labelEl);
      contentText = line.slice(idx + 1).trim();
    }
    var textEl = document.createElement('span');
    textEl.className = contentText.indexOf('*') !== -1 ? 'tg-scene-text thought' : 'tg-scene-text';
    textEl.textContent = contentText;
    row.appendChild(textEl);
    body.appendChild(row);
  }
});
</script>
</body>
</html>
\`\`\``;

export function applyDshMinimalPresetTheme(presetJson) {
  const cloned = JSON.parse(JSON.stringify(presetJson));
  const scripts = cloned?.extensions?.regex_scripts;
  if (!Array.isArray(scripts)) return cloned;

  for (const script of scripts) {
    if (script.scriptName === 'TG-思维链美化') {
      script.findRegex = DSH_MINIMAL_COT_FIND;
      script.trimStrings = [];
      script.replaceString = DSH_MINIMAL_COT_REPLACE;
    } else if (script.scriptName === 'TG-一拳超人') {
      script.replaceString = DSH_MINIMAL_STREAMING_COT_REPLACE;
    } else if (script.scriptName === 'TG-行动选项美化') {
      script.replaceString = DSH_MINIMAL_OPTIONS_REPLACE;
    } else if (script.scriptName === 'TG-特写') {
      script.replaceString = DSH_MINIMAL_SCENE_REPLACE;
    }
  }
  return cloned;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const args = process.argv.slice(2);
  const applyActive = args.includes('--apply-active');
  const positional = args.filter((a) => !a.startsWith('--'));
  const srcPath = positional[0];
  const outPath =
    positional[1] ||
    (srcPath
      ? path.join(path.dirname(srcPath), `${path.basename(srcPath, path.extname(srcPath))}-DSH-Minimal.json`)
      : '');

  if (!srcPath && !applyActive) {
    console.log(
      [
        'Usage:',
        '  node scripts/rewrite-tgbreak-minimal.mjs <preset.json> [output.json] [--apply-active]',
        '  node scripts/rewrite-tgbreak-minimal.mjs --apply-active',
        '',
        'Options:',
        '  --apply-active  Also apply the minimalist display regexes to the currently active preset',
        '                  in $DSH_HOME/sillytavern (default: ~/.dsh/sillytavern).',
      ].join('\n'),
    );
    process.exit(0);
  }

  if (srcPath) {
    if (!fs.existsSync(srcPath)) {
      console.error(`Preset file not found: ${srcPath}`);
      process.exit(1);
    }
    const raw = JSON.parse(fs.readFileSync(srcPath, 'utf8'));
    const rewritten = applyDshMinimalPresetTheme(raw);
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(rewritten, null, 2), 'utf8');
    console.log('Wrote minimalist preset:', outPath);
  }

  if (applyActive) {
    const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
    const stDir = path.join(dshHome, 'sillytavern');
    const settingsPath = path.join(stDir, 'state', 'settings.json');
    if (!fs.existsSync(settingsPath)) {
      console.error(`Active settings not found: ${settingsPath}`);
      process.exit(1);
    }
    const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    const activeId = settings?.activePresetId;
    const recordPath = activeId ? path.join(stDir, 'presets', `${activeId}.json`) : '';
    if (!recordPath || !fs.existsSync(recordPath)) {
      console.error(`Active preset record not found: ${recordPath}`);
      process.exit(1);
    }
    const record = JSON.parse(fs.readFileSync(recordPath, 'utf8'));
    record.preset = applyDshMinimalPresetTheme(record.preset);
    record.updatedAt = new Date().toISOString();
    fs.writeFileSync(recordPath, JSON.stringify(record, null, 2), 'utf8');
    console.log('Updated active imported preset:', record.name, `(${activeId})`);
  }
}
