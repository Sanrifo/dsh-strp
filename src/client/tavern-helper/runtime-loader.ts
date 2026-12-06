import { resolveTavernApiUrl } from '../api.js';

let cachedBlobUrlPromise: Promise<string> | null = null;

/**
 * Fetches `th-iframe-runtime.js` once via `fetch` (which works reliably under DSH NEXT's
 * `dsh-app://app/` custom protocol) and exposes it as a same-origin `blob:` URL for all
 * `srcDoc` iframes. Falls back to the direct API URL if Blob creation is unavailable.
 */
export function getTavernHelperRuntimeUrl(): Promise<string> {
  if (cachedBlobUrlPromise) return cachedBlobUrlPromise;
  const directUrl = resolveTavernApiUrl('/runtime/th-iframe-runtime.js');

  if (typeof window === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return Promise.resolve(directUrl);
  }

  cachedBlobUrlPromise = fetch(directUrl, { cache: 'no-cache' })
    .then(async (res) => {
      if (!res.ok) return directUrl;
      const code = await res.text();
      return URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
    })
    .catch(() => directUrl);

  return cachedBlobUrlPromise;
}
