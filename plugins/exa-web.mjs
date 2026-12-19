/**
 * Exa search and fetch providers for the DSH web seam (`ctx.web`). The API key is read
 * through `ctx.credentials` on every request: a key stored in `$DSH_HOME/.credentials.yaml`
 * takes effect without a restart, while a launch-environment key is fixed when the Host starts.
 */
export const name = 'exa-web';

const PROVIDER_ID = 'exa';
const BASE_URL = 'https://api.exa.ai';
const API_KEY_REF = 'EXA_API_KEY';
// dsh-tool-web shows at most 800 summary characters per source by default.
const SEARCH_TEXT_CHARS = 1000;
const SEARCH_HIGHLIGHT_CHARS = 400;
// Same body cap as the shared Firecrawl fetch defaults.
const FETCH_TEXT_CHARS = 180000;

export function apply(ctx) {
  // Register only while both services exist, so a machine that disables Web still activates this row.
  ctx.inject(['web', 'credentials'], scope => {
    const exa = client(scope.credentials);
    scope.web.registerSearchProvider({
      id: PROVIDER_ID,
      title: 'Exa',
      description: {
        en: 'Exa search API: highlights and page text per result, billed per request by Exa.',
        zh: 'Exa 搜索 API：每条结果附摘录与正文片段，按请求由 Exa 计费。',
      },
      available: () => true,
      ready: exa.ready,
      search: (request, signal) => search(exa, request, signal),
    });
    scope.web.registerFetchProvider({
      id: PROVIDER_ID,
      title: 'Exa',
      description: {
        en: 'Exa contents API: page text from the Exa index or a live crawl, billed per page by Exa.',
        zh: 'Exa contents API：从 Exa 索引或实时抓取取页面正文，按页由 Exa 计费。',
      },
      available: () => true,
      ready: exa.ready,
      fetch: (request, signal) => fetchPage(exa, request, signal),
    });
  });
}

function client(credentials) {
  return {
    ready: async () => (await credentials.describe(API_KEY_REF)).configured,
    async post(path, body, signal) {
      const key = (await credentials.resolve(API_KEY_REF))?.value;
      if (!key) throw new Error(`Exa API key is not configured; store it under the credential reference ${API_KEY_REF}`);
      const response = await fetch(BASE_URL + path, {
        method: 'POST',
        redirect: 'error',
        headers: { 'x-api-key': key, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
        signal,
      });
      if (!response.ok) {
        const detail = (await response.text()).trim().slice(0, 500);
        throw new Error(`Exa ${path} failed with HTTP ${response.status}${detail ? `: ${detail}` : ''}`);
      }
      return response.json();
    },
  };
}

async function search(exa, request, signal) {
  const payload = await exa.post('/search', {
    query: request.query,
    type: 'auto',
    ...request.maxResults === undefined ? {} : { numResults: request.maxResults },
    contents: {
      highlights: { maxCharacters: SEARCH_HIGHLIGHT_CHARS },
      text: { maxCharacters: SEARCH_TEXT_CHARS },
    },
  }, signal);
  // The web seam truncates to maxResults itself.
  return { sources: payload.results.map(toSource), truncated: false };
}

function toSource(result) {
  const snippet = (result.highlights ?? []).map(text => text.trim()).filter(Boolean).join(' … ');
  const summary = result.text?.trim();
  return {
    url: result.url,
    ...result.title ? { title: result.title } : {},
    ...snippet ? { snippet } : {},
    ...summary ? { summary } : {},
    ...result.publishedDate ? { publishedAt: result.publishedDate } : {},
  };
}

async function fetchPage(exa, request, signal) {
  const payload = await exa.post('/contents', { urls: [request.url], text: { maxCharacters: FETCH_TEXT_CHARS } }, signal);
  // One URL per request, so the first status and result belong to it.
  const status = payload.statuses?.[0];
  if (status?.status === 'error') {
    const statusCode = status.error?.httpStatusCode;
    // A page that answered with an HTTP error is a fetch result, not a provider failure.
    if (statusCode == null) throw new Error(`Exa could not fetch ${request.url}: ${status.error?.tag ?? 'unknown error'}`);
    return { url: request.url, statusCode, body: { kind: 'text', content: '' }, truncated: false };
  }
  const result = payload.results[0];
  const content = result.text ?? '';
  // Exa reports no real status for a successful extraction.
  return { url: result.url, statusCode: 200, body: { kind: 'text', content }, truncated: content.length >= FETCH_TEXT_CHARS };
}
