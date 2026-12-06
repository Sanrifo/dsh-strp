import React, { useEffect, useMemo, useState } from 'react';
import type { TavernHelperScript } from '../../shared/types.js';
import { getTavernHelperRuntimeUrl } from './runtime-loader.js';

export interface ScriptHostProps {
  scripts: Array<{ script: TavernHelperScript; scopeKey: string }>;
}

function buildBackgroundScriptSrcDoc(script: TavernHelperScript, runtimeUrl: string): string {
  const safeContent = script.content.replace(/<\/script>/gi, '<\\/script>');
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8" />
  <script src=${JSON.stringify(runtimeUrl)}></script>
</head>
<body>
  <script>
${safeContent}
  </script>
</body>
</html>`;
}

/**
 * Mounts hidden same-origin background iframes for active + trusted TavernHelper scripts
 * (e.g. TGbreak's `悬浮球V2` & `防奶人`).
 * Automatically cleans up floating DOM elements mounted on document by scripts when unmounting
 * so nothing ever leaks back into DSH's coding views!
 */
export const ScriptHost: React.FC<ScriptHostProps> = ({ scripts }) => {
  const activeScripts = useMemo(
    () => scripts.filter((s) => s.script.enabled && s.script.content.trim().length > 0),
    [scripts],
  );

  // Track & clean up known floating script DOM roots (e.g. `#th-orb-v2`, `#th-orb-v2-style`) on unmount or reload
  useEffect(() => {
    const baselineBodyNodes = new Set(Array.from(document.body.children));
    const baselineHeadNodes = new Set(Array.from(document.head.children));

    return () => {
      // Remove known TGbreak / TavernHelper floating elements and any direct DOM additions from scripts
      document.getElementById('th-orb-v2')?.remove();
      document.getElementById('th-orb-v2-style')?.remove();
      for (const el of Array.from(document.body.children)) {
        if (!baselineBodyNodes.has(el) && (el.id.startsWith('th-') || el.className?.toString().includes('th-'))) {
          el.remove();
        }
      }
      for (const el of Array.from(document.head.children)) {
        if (!baselineHeadNodes.has(el) && el.id.startsWith('th-')) {
          el.remove();
        }
      }
    };
  }, [activeScripts]);

  const [runtimeUrl, setRuntimeUrl] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void getTavernHelperRuntimeUrl().then((url) => {
      if (alive) setRuntimeUrl(url);
    });
    return () => {
      alive = false;
    };
  }, []);

  if (activeScripts.length === 0 || !runtimeUrl) return null;

  return (
    <div style={{ display: 'none' }} aria-hidden="true" data-dsh-st-script-host="true">
      {activeScripts.map(({ script, scopeKey }) => (
        <iframe
          key={`${scopeKey}:${script.id}`}
          title={`TavernHelper Script: ${script.name}`}
          srcDoc={buildBackgroundScriptSrcDoc(script, runtimeUrl)}
          sandbox="allow-scripts allow-same-origin allow-forms allow-modals"
          style={{ display: 'none', width: 0, height: 0, border: 'none' }}
        />
      ))}
    </div>
  );
};
