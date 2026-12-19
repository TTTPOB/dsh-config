import assert from 'node:assert/strict';
import test from 'node:test';
import { apply } from '../plugins/exa-web.mjs';

// Mount the plugin against fake web and credential services; `respond` answers each Exa request.
// `key: null` stands for an unconfigured credential.
function mount(t, { key = 'test-key', respond }) {
  const search = new Map(), fetchers = new Map(), requests = [];
  const credentials = {
    describe: async () => ({ configured: key !== null, writable: true }),
    resolve: async ref => (key === null ? undefined : { value: `${ref}:${key}`, source: 'file' }),
  };
  const web = {
    registerSearchProvider: provider => search.set(provider.id, provider),
    registerFetchProvider: provider => fetchers.set(provider.id, provider),
  };
  apply({ inject: (deps, callback) => { assert.deepEqual(deps, ['web', 'credentials']); callback({ web, credentials }); } });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const request = { url, headers: init.headers, body: JSON.parse(init.body) };
    requests.push(request);
    const { status = 200, body } = respond(request);
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  });
  return { search: search.get('exa'), fetcher: fetchers.get('exa'), requests };
}

test('search sends the stored key and query, and maps Exa results to sources', async t => {
  // Exa returns highlights and text only when the request asks for them.
  const { search, requests } = mount(t, { respond: ({ body: { contents = {} } }) => ({ body: { results: [
    { url: 'https://a.example/1', title: 'A', publishedDate: '2026-01-02T00:00:00.000Z', author: 'x',
      ...contents.highlights ? { highlights: [' first ', '', 'second'] } : {}, ...contents.text ? { text: ' body text ' } : {} },
    { url: 'https://b.example/2', title: '', ...contents.highlights ? { highlights: [] } : {} },
  ] } }) });
  const result = await search.search({ query: 'cordis plugins', maxResults: 3 });
  assert.equal(requests.length, 1);
  assert.match(requests[0].url, /\/search$/);
  assert.equal(requests[0].headers['x-api-key'], 'EXA_API_KEY:test-key');
  assert.equal(requests[0].body.query, 'cordis plugins');
  assert.equal(requests[0].body.numResults, 3);
  assert.deepEqual(result, { truncated: false, sources: [
    { url: 'https://a.example/1', title: 'A', snippet: 'first … second', summary: 'body text', publishedAt: '2026-01-02T00:00:00.000Z' },
    { url: 'https://b.example/2' },
  ] });
});

test('search without maxResults leaves the result count to Exa', async t => {
  const { search, requests } = mount(t, { respond: () => ({ body: { results: [] } }) });
  await search.search({ query: 'q' });
  assert.equal('numResults' in requests[0].body, false);
});

test('a missing key makes both providers not ready and fails before any request', async t => {
  const { search, fetcher, requests } = mount(t, { key: null, respond: () => assert.fail('no request expected') });
  assert.equal(await search.ready(), false);
  assert.equal(await fetcher.ready(), false);
  await assert.rejects(search.search({ query: 'q' }), /EXA_API_KEY/);
  await assert.rejects(fetcher.fetch({ url: 'https://a.example' }), /EXA_API_KEY/);
  assert.equal(requests.length, 0);
});

test('an HTTP error from Exa rejects with its status and body', async t => {
  const { search } = mount(t, { respond: () => ({ status: 402, body: '{"error":"Insufficient credits"}' }) });
  await assert.rejects(search.search({ query: 'q' }), /HTTP 402.*Insufficient credits/);
});

test('fetch returns extracted text with 200 and reports truncation at the requested cap', async t => {
  let text = 'page body';
  const { fetcher, requests } = mount(t, { respond: () => ({ body: {
    results: [{ url: 'https://a.example/final', text }], statuses: [{ id: 'https://a.example', status: 'success' }],
  } }) });
  const short = await fetcher.fetch({ url: 'https://a.example' });
  assert.match(requests[0].url, /\/contents$/);
  assert.deepEqual(requests[0].body.urls, ['https://a.example']);
  assert.deepEqual(short, { url: 'https://a.example/final', statusCode: 200, body: { kind: 'text', content: 'page body' }, truncated: false });

  text = 'x'.repeat(requests[0].body.text.maxCharacters);
  assert.equal((await fetcher.fetch({ url: 'https://a.example' })).truncated, true);
});

test('fetch maps a page HTTP error to a result and other crawl errors to a rejection', async t => {
  let error = { tag: 'CRAWL_NOT_FOUND', httpStatusCode: 404 };
  const { fetcher } = mount(t, { respond: () => ({ body: { results: [], statuses: [{ id: 'https://a.example', status: 'error', error }] } }) });
  assert.deepEqual(await fetcher.fetch({ url: 'https://a.example' }),
    { url: 'https://a.example', statusCode: 404, body: { kind: 'text', content: '' }, truncated: false });
  error = { tag: 'CRAWL_TIMEOUT', httpStatusCode: null };
  await assert.rejects(fetcher.fetch({ url: 'https://a.example' }), /CRAWL_TIMEOUT/);
});
