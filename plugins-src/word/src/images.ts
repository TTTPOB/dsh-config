import { assertPng, readImageBase64 } from '../../shared/office-images.ts';
import { imageExpression } from './files.ts';
import { imageSchema, objectSchema } from './schemas.ts';
import { requestHelper } from './transport.ts';

import type { AddTool, Context, Execution } from '../../shared/types.ts';
import type { Config } from './config.ts';

export function registerImageTools(
  add: AddTool,
  ctx: Context,
  config: Config,
  hideOnce: (exec: Execution) => Promise<void>,
  targetBody: (exec: Execution) => { target?: string },
  evaluateNow: (code: string, exec: Execution) => Promise<unknown>,
) {
  const renderedPage = {
    type: 'object',
    properties: { page: { type: 'integer' }, image: imageSchema },
    required: ['page', 'image'],
    additionalProperties: false,
  } as const;
  type Helper = { page: number; base64: string; mimeType: string };
  const save = async (item: Helper) => {
    const data = Buffer.from(item.base64, 'base64');
    assertPng(data, 'dsh-word helper did not return a PNG');
    const image = await ctx.attachments.saveImage({
      data,
      mediaType: item.mimeType,
      name: 'word-page-' + item.page + '.png',
    });
    return { page: item.page, image: { ...image, attachmentId: String(image.attachmentId) } };
  };
  add(
    'word_render_page',
    'Render pages of the current Word document and return PNGs directly for visual inspection. Pass page for one page, or pages (up to 8, one-based) to see several: the document is exported once per call, so batching nearby pages is much faster than separate calls. Use word_find_page to learn which page holds a heading, caption or passage. The Windows helper exports and rasterizes the selected document; no PDF renderer is needed on the DSH machine. Returns pageCount with the images; does not call a reviewer model.',
    {
      page: { type: 'integer', description: 'One-based page number; use pages instead for several.' },
      pages: { type: 'array', items: { type: 'integer' }, description: 'One-based page numbers, 1 to 8 distinct values, returned in this order.' },
    },
    [],
    {
      type: 'object',
      properties: { pageCount: { type: 'integer' }, pages: { type: 'array', items: renderedPage } },
      required: ['pageCount', 'pages'],
      additionalProperties: false,
    },
    async (args, exec) => {
      if ((args.page === undefined) === (args.pages === undefined)) throw new Error('pass either page or pages');
      const pages = args.pages ?? [args.page as number];
      if (!Array.isArray(pages) || pages.length < 1 || pages.length > 8 || new Set(pages).size !== pages.length
        || pages.some(page => !Number.isSafeInteger(page) || page < 1))
        throw new Error('pages must hold 1 to 8 distinct positive one-based integers');
      await hideOnce(exec);
      const rendered = await requestHelper<{ pageCount: number; pages: Helper[] }>(
        config,
        '/word/render',
        { pages, longEdge: config.renderLongEdge, ...targetBody(exec) },
        exec.signal,
      );
      const saved = [];
      for (const item of rendered.pages) saved.push(await save(item));
      return { pageCount: rendered.pageCount, pages: saved };
    },
    (_args, value) => [
      {
        type: 'text',
        text: JSON.stringify({
          pageCount: value.pageCount,
          pages: value.pages.map(item => ({ page: item.page, width: item.image.width, height: item.image.height })),
        }),
      },
      ...value.pages.map(item => ({ type: 'image' as const, attachment: item.image })),
    ],
  );
  add(
    'word_find_page',
    'Find which pages contain a literal phrase in the document body, using Word\'s current pagination. Use it before word_render_page to look at a specific heading, caption (e.g. "Figure 3", or caption text from word_list_captions) or passage instead of guessing page numbers. Returns pageCount and, per match, its pages and the matched paragraph text (first 120 characters).',
    {
      query: { type: 'string', description: 'Literal phrase (single paragraph, up to 255 characters).' },
      match_case: { type: 'boolean', description: 'Defaults to true.' },
      max_results: { type: 'integer', description: 'Matches to report, 1 to 50; defaults to 10. total always counts every match.' },
    },
    ['query'],
    objectSchema,
    async (args, exec) => {
      if (typeof args.query !== 'string' || !args.query || args.query.length > 255 || args.query.includes('\n'))
        throw new Error('query must be a single-paragraph phrase of 1 to 255 characters');
      const limit = args.max_results ?? 10;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw new Error('max_results must be 1 to 50');
      return evaluateNow(
        '(async()=>{return await Word.run(async ctx=>{' +
          'const hits=ctx.document.body.search(' + JSON.stringify(args.query) + ',{matchCase:' + (args.match_case ?? true) + '});' +
          'hits.load("items");const all=ctx.document.activeWindow.activePane.pages;all.load("items");await ctx.sync();' +
          'const shown=hits.items.slice(0,' + limit + ').map(h=>{const p=h.pages;p.load("items/index");const para=h.paragraphs.getFirst();para.load("text");return {p,para};});' +
          'await ctx.sync();' +
          'return {pageCount:all.items.length,total:hits.items.length,matches:shown.map(x=>({pages:x.p.items.map(i=>i.index),paragraph:x.para.text.slice(0,120)}))};' +
          '});})()',
        exec,
      );
    },
  );
  add(
    'word_insert_image',
    'Insert an inline image into Word from required filePath on the DSH machine; no Windows path is required. where defaults to documentEnd; selection replaces the selected range. Sizes are points.',
    {
      filePath: { type: 'string' },
      where: { type: 'string', enum: ['documentStart', 'documentEnd', 'selection'] },
      width: { type: 'number' },
      height: { type: 'number' },
    },
    ['filePath'],
    objectSchema,
    async (args, exec) => {
      const base64 = await readImageBase64(args, exec.signal);
      return evaluateNow(
        imageExpression(base64, args.where ?? 'documentEnd', { width: args.width, height: args.height }),
        exec,
      );
    },
  );
}
