import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { objectSchema } from './schemas.ts';
import type { AddTool, Execution } from '../../shared/types.ts';

/** Office.js helpers shared by the caption tools; arguments arrive as one JSON literal. */
export const captionLibrary = String.raw`async function findAnchor(ctx, doc, text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('anchor_text is required');
  const head = text.length > 255 ? text.slice(0, 255) : text;
  const hits = doc.body.search(head, { matchCase: true });
  hits.load('items');
  await ctx.sync();
  if (hits.items.length !== 1) throw new Error('anchor_text must match exactly once; found ' + hits.items.length + ' matches. Add surrounding words to make it unique.');
  const hit = hits.getFirst();
  const paragraph = hit.paragraphs.getFirst();
  paragraph.load('text');
  await ctx.sync();
  if (text.length > 255 && !paragraph.text.includes(text)) throw new Error('anchor_text must match exactly once; found 0 matches.');
  return { hit, paragraph };
}
function seqPattern(label) { return new RegExp('^\\s*SEQ\\s+' + label + '(\\s|$)', 'i'); }
function newBookmark() { return '_Ref' + String(Math.floor(1e8 + Math.random() * 9e8)); }
async function updateFields(ctx, doc, label) {
  const fields = doc.body.fields;
  fields.load('items/code');
  await ctx.sync();
  const seq = seqPattern(label);
  const touched = fields.items.filter(f => seq.test(f.code) || /^\s*REF\s/i.test(f.code));
  for (const f of touched) if (seq.test(f.code)) f.updateResult();
  await ctx.sync();
  for (const f of touched) if (!seq.test(f.code)) f.updateResult();
  await ctx.sync();
}
async function insertCaption(ctx, doc, a) {
  const { paragraph } = await findAnchor(ctx, doc, a.anchor_text);
  const table = paragraph.parentTableOrNullObject;
  table.load('isNullObject');
  await ctx.sync();
  const before = a.position === 'before';
  let first;
  if (table.isNullObject) first = paragraph.insertParagraph('', before ? 'Before' : 'After');
  else {
    const near = before ? table.getParagraphBeforeOrNullObject() : table.getParagraphAfterOrNullObject();
    near.load('isNullObject');
    await ctx.sync();
    if (near.isNullObject) throw new Error('the table has no paragraph ' + (before ? 'before' : 'after') + ' it; insert an empty paragraph there first');
    first = near.insertParagraph('', before ? 'After' : 'Before');
  }
  let cap = first, pic = null;
  if (a.image) {
    const second = first.insertParagraph('', 'After');
    pic = a.caption_position === 'above' ? second : first;
    cap = a.caption_position === 'above' ? first : second;
  }
  const created = pic ? [pic, cap] : [cap];
  for (const p of created) p.load('isListItem');
  await ctx.sync();
  for (const p of created) if (p.isListItem) p.detachFromList();
  if (a.caption_style) cap.style = a.caption_style; else { cap.styleBuiltIn = Word.Style.caption; cap.alignment = 'Centered'; }
  let image = null;
  if (pic) {
    if (a.image_style) pic.style = a.image_style; else { pic.styleBuiltIn = Word.Style.normal; pic.alignment = 'Centered'; }
    image = pic.insertInlinePictureFromBase64(a.image, 'Start');
    image.altTextDescription = a.caption;
    if (a.width !== undefined || a.height !== undefined) {
      image.lockAspectRatio = !(a.width !== undefined && a.height !== undefined);
      if (a.width !== undefined) image.width = a.width;
      if (a.height !== undefined) image.height = a.height;
    }
  }
  cap.getRange('Content').insertText(a.label + ' ', 'Start');
  const field = cap.getRange('Content').insertField('End', Word.FieldType.seq, a.label + ' \\* ARABIC', true);
  cap.getRange('Content').insertText(a.separator + a.caption, 'End');
  const name = a.bookmark || newBookmark();
  field.result.getRange('Start').expandTo(field.result.getRange('After')).insertBookmark(name);
  await ctx.sync();
  await updateFields(ctx, doc, a.label);
  const marked = doc.getBookmarkRangeOrNullObject(name);
  marked.load('text');
  cap.load('text');
  if (image) image.load('width,height');
  await ctx.sync();
  const out = { bookmark: name, number: marked.text.trim(), caption: cap.text, besideTable: !table.isNullObject };
  if (image) { out.width = image.width; out.height = image.height; }
  return out;
}
async function bookmarkSeq(ctx, doc, label, number) {
  const fields = doc.body.fields;
  fields.load('items/code');
  await ctx.sync();
  const seq = seqPattern(label);
  const candidates = fields.items.filter(f => seq.test(f.code));
  for (const f of candidates) f.result.load('text');
  await ctx.sync();
  const hits = candidates.filter(f => f.result.text.trim() === String(number));
  if (hits.length !== 1) throw new Error('found ' + hits.length + ' SEQ ' + label + ' fields showing ' + number + '; read word_list_captions for the current numbers.');
  const f = hits[0];
  const name = newBookmark();
  f.result.getRange('Start').expandTo(f.result.getRange('After')).insertBookmark(name);
  await ctx.sync();
  return name;
}
async function labelPrefix(ctx, doc, name) {
  const range = doc.getBookmarkRangeOrNullObject(name);
  range.load('isNullObject,text');
  await ctx.sync();
  if (range.isNullObject) throw new Error('bookmark not found: ' + name);
  const fields = range.paragraphs.getFirst().fields;
  fields.load('items/code');
  await ctx.sync();
  const seqs = fields.items.filter(x => /^\s*SEQ\s/i.test(x.code));
  const places = seqs.map(x => x.result.compareLocationWith(range));
  await ctx.sync();
  const seq = seqs.find((x, i) => ['Equal', 'Inside', 'Contains', 'ContainsStart', 'ContainsEnd', 'InsideStart', 'InsideEnd', 'OverlapsAfter', 'OverlapsBefore'].includes(places[i].value));
  if (!seq) return '';
  const label = /^\s*SEQ\s+(\S+)/i.exec(seq.code)[1];
  if (range.text.trim().startsWith(label)) return '';
  const lead = seq.result.paragraphs.getFirst().getRange('Start').expandTo(seq.result.getRange('Start'));
  lead.load('text');
  await ctx.sync();
  return lead.text.replace(/\s/g, '') === label ? lead.text : '';
}
async function insertCrossReference(ctx, doc, a) {
  let name = a.bookmark;
  let created = false;
  if (name) {
    const range = doc.getBookmarkRangeOrNullObject(name);
    range.load('isNullObject');
    await ctx.sync();
    if (range.isNullObject) throw new Error('bookmark not found: ' + name + '. Use word_list_captions to read existing bookmarks, or pass label and number instead.');
  }
  const { hit } = await findAnchor(ctx, doc, a.anchor_text);
  if (!name) { name = await bookmarkSeq(ctx, doc, a.label, a.number); created = true; }
  const prefix = await labelPrefix(ctx, doc, name);
  const where = a.position === 'before' ? 'Before' : a.position === 'replace' ? 'Replace' : 'After';
  const field = prefix
    ? hit.insertText(prefix, where).insertField('After', Word.FieldType.ref, name + ' \\h', true)
    : hit.insertField(where, Word.FieldType.ref, name + ' \\h', true);
  await ctx.sync();
  field.updateResult();
  field.result.load('text');
  await ctx.sync();
  return { bookmark: name, bookmarkCreated: created, text: prefix + field.result.text };
}
async function listCaptions(ctx, doc) {
  const fields = doc.body.fields;
  fields.load('items/code');
  await ctx.sync();
  const out = [];
  for (const f of fields.items) {
    const m = /^\s*SEQ\s+(\S+)/i.exec(f.code);
    if (!m) continue;
    const p = f.result.paragraphs.getFirst();
    p.load('text');
    const marks = f.result.getRange('Whole').getBookmarks(true, false);
    f.result.load('text');
    out.push({ label: m[1], f, p, marks });
  }
  await ctx.sync();
  return out.map(x => ({ label: x.label, number: x.f.result.text, text: x.p.text, bookmarks: x.marks.value }));
}`;

const call = (fn: string, args: unknown) =>
  '(async()=>{return await Word.run(async ctx=>{const doc=ctx.document;' + captionLibrary +
  '\nreturn await ' + fn + '(ctx,doc,' + JSON.stringify(args) + ');});})()';

const fieldIdentifier = /^[\p{L}][\p{L}\p{N}_]*$/u;
const bookmarkName = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;
const labelRule = 'label must be one word of letters, digits or underscore, starting with a letter';
const anchor = {
  type: 'string',
  description: 'Text that occurs exactly once in the document body (searched case-sensitively; first 255 characters used for search).',
} as const;
const seqNote =
  ' A caption is a paragraph holding "<label> <SEQ field>"; the SEQ field is Word\'s per-label counter and may also appear outside captions, e.g. equation numbers or numbered statements.';

export function registerCaptionTools(add: AddTool, evaluateNow: (code: string, exec: Execution) => Promise<unknown>) {
  add(
    'word_insert_caption',
    'Insert a numbered caption, like Word\'s Insert Caption, next to the paragraph containing anchor_text; with filePath, also insert the image it captions. When anchor_text lies inside a table, the caption goes before or after the whole table. The caption reads "<label> <SEQ field><separator><caption>"; the number is bookmarked for word_insert_cross_reference, which adds the label in front, and SEQ fields of this label plus all REF fields are refreshed so later numbers and references stay in order. Returns bookmark, number and the caption text read back. Pass the document\'s own caption and image style names when it has them (see word_verify_doc); otherwise built-in Caption and Normal, centered, are used.' + seqNote,
    {
      anchor_text: anchor,
      caption: { type: 'string', description: 'Caption text after the number, without the label or number.' },
      label: { type: 'string', description: 'Caption label and SEQ identifier, one word such as Figure, Table, Equation, 图 or 表. Defaults to Figure.' },
      position: { type: 'string', enum: ['after', 'before'], description: 'Relative to the anchor paragraph, or its table; defaults to after. Tables are usually captioned before.' },
      separator: { type: 'string', description: 'Text between the number and caption; defaults to a single space.' },
      bookmark: { type: 'string', description: 'Bookmark name for cross-references (letters, digits, underscore; max 40). Defaults to a generated hidden _Ref name.' },
      caption_style: { type: 'string', description: 'Paragraph style name for the caption paragraph.' },
      filePath: { type: 'string', description: 'Optional absolute image path on the DSH machine; inserts an image paragraph together with the caption.' },
      caption_position: { type: 'string', enum: ['below', 'above'], description: 'With filePath: caption below (default) or above the image.' },
      image_style: { type: 'string', description: 'With filePath: paragraph style name for the image paragraph.' },
      width: { type: 'number', description: 'With filePath: image width in points; height follows the aspect ratio unless also given.' },
      height: { type: 'number', description: 'With filePath: image height in points.' },
    },
    ['anchor_text', 'caption'],
    objectSchema,
    async (args, exec) => {
      const label = args.label ?? 'Figure';
      if (!fieldIdentifier.test(label)) throw new Error(labelRule);
      if (args.bookmark !== undefined && !bookmarkName.test(args.bookmark))
        throw new Error('bookmark must start with a letter or underscore and use at most 40 letters, digits or underscores');
      const { filePath, ...rest } = args;
      if (filePath === undefined) {
        for (const key of ['caption_position', 'image_style', 'width', 'height'] as const)
          if (args[key] !== undefined) throw new Error(key + ' requires filePath');
        return evaluateNow(call('insertCaption', { ...rest, label, separator: args.separator ?? ' ' }), exec);
      }
      if (typeof filePath !== 'string' || !isAbsolute(filePath))
        throw new Error('filePath must be an absolute path on the DSH machine');
      for (const key of ['width', 'height'] as const)
        if (args[key] !== undefined && (!Number.isFinite(args[key]) || args[key] <= 0)) throw new Error(key + ' must be positive');
      const image = (await readFile(filePath, { signal: exec.signal })).toString('base64');
      return evaluateNow(call('insertCaption', { ...rest, label, separator: args.separator ?? ' ', image }), exec);
    },
  );
  add(
    'word_insert_cross_reference',
    'Insert a REF field at anchor_text that displays a caption\'s label and number (for example "Figure 2") and follows renumbering. Identify the target by bookmark, or by label and number as shown in word_list_captions; the latter creates a hidden bookmark on the target number and works even for captions made by Word\'s own Insert Caption that were never cross-referenced. Use position replace with a unique placeholder such as [[fig-overview]] to drop references into prose. Returns the bookmark used and the displayed text.' + seqNote,
    {
      anchor_text: anchor,
      position: { type: 'string', enum: ['after', 'before', 'replace'], description: 'Relative to the matched text; defaults to after.' },
      bookmark: { type: 'string', description: 'Bookmark returned by word_insert_caption or listed by word_list_captions.' },
      label: { type: 'string', description: 'With number, instead of bookmark: the SEQ label of the target, e.g. Table.' },
      number: { type: 'integer', description: 'With label: the number the target currently displays.' },
    },
    ['anchor_text'],
    objectSchema,
    async (args, exec) => {
      const byNumber = args.label !== undefined || args.number !== undefined;
      if ((args.bookmark === undefined) === !byNumber || (byNumber && (args.label === undefined || args.number === undefined)))
        throw new Error('pass either bookmark, or label and number');
      if (args.bookmark !== undefined && !bookmarkName.test(args.bookmark)) throw new Error('bookmark is not a valid Word bookmark name');
      if (args.label !== undefined && !fieldIdentifier.test(args.label)) throw new Error(labelRule);
      if (args.number !== undefined && (!Number.isSafeInteger(args.number) || args.number < 0)) throw new Error('number must be a non-negative integer');
      return evaluateNow(call('insertCrossReference', args), exec);
    },
  );
  add(
    'word_list_captions',
    'List every SEQ field in document order with its label, displayed number, the text of its paragraph and the bookmarks on the number. Covers figure, table and equation captions and any other SEQ numbering; use it to find what exists before inserting or cross-referencing.' + seqNote,
    {},
    [],
    objectSchema,
    async (_args, exec) => ({ captions: await evaluateNow(call('listCaptions', {}), exec) }),
  );
}
