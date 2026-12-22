import { randomUUID } from "node:crypto";
import { stripTypeScriptTypes } from "node:module";

export const name = "ptc-raw-text-reminder";
export const inject = ["tools", "ptcRuntime"];

// Vendored js-tokens 9.0.1: https://registry.npmjs.org/js-tokens/-/js-tokens-9.0.1.tgz
// Local extension: emit raw literals as single string-like tokens in JS expression modes.
/*
The MIT License (MIT)

Copyright (c) 2014, 2015, 2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024 Simon Lydell

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
*/
const jsTokens = (() => {
const module = { exports: {} };
// Copyright 2014, 2015, 2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023 Simon Lydell
// License: MIT.
var HashbangComment, Identifier, JSXIdentifier, JSXPunctuator, JSXString, JSXText, KeywordsWithExpressionAfter, KeywordsWithNoLineTerminatorAfter, LineTerminatorSequence, MultiLineComment, Newline, NumericLiteral, Punctuator, RegularExpressionLiteral, SingleLineComment, StringLiteral, Template, TokensNotPrecedingObjectLiteral, TokensPrecedingExpression, WhiteSpace, jsTokens;
RegularExpressionLiteral = /\/(?![*\/])(?:\[(?:[^\]\\\n\r\u2028\u2029]+|\\.)*\]?|[^\/[\\\n\r\u2028\u2029]+|\\.)*(\/[$_\u200C\u200D\p{ID_Continue}]*|\\)?/yu;
Punctuator = /--|\+\+|=>|\.{3}|\??\.(?!\d)|(?:&&|\|\||\?\?|[+\-%&|^]|\*{1,2}|<{1,2}|>{1,3}|!=?|={1,2}|\/(?![\/*]))=?|[?~,:;[\](){}]/y;
Identifier = /(\x23?)(?=[$_\p{ID_Start}\\])(?:[$_\u200C\u200D\p{ID_Continue}]+|\\u[\da-fA-F]{4}|\\u\{[\da-fA-F]+\})+/yu;
StringLiteral = /(['"])(?:[^'"\\\n\r]+|(?!\1)['"]|\\(?:\r\n|[^]))*(\1)?/y;
NumericLiteral = /(?:0[xX][\da-fA-F](?:_?[\da-fA-F])*|0[oO][0-7](?:_?[0-7])*|0[bB][01](?:_?[01])*)n?|0n|[1-9](?:_?\d)*n|(?:(?:0(?!\d)|0\d*[89]\d*|[1-9](?:_?\d)*)(?:\.(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:[eE][+-]?\d(?:_?\d)*)?|0[0-7]+/y;
Template = /[`}](?:[^`\\$]+|\\[^]|\$(?!\{))*(`|\$\{)?/y;
WhiteSpace = /[\t\v\f\ufeff\p{Zs}]+/yu;
LineTerminatorSequence = /\r?\n|[\r\u2028\u2029]/y;
MultiLineComment = /\/\*(?:[^*]+|\*(?!\/))*(\*\/)?/y;
SingleLineComment = /\/\/.*/y;
HashbangComment = /^#!.*/;
JSXPunctuator = /[<>.:={}]|\/(?![\/*])/y;
JSXIdentifier = /[$_\p{ID_Start}][$_\u200C\u200D\p{ID_Continue}-]*/yu;
JSXString = /(['"])(?:[^'"]+|(?!\1)['"])*(\1)?/y;
JSXText = /[^<>{}]+/y;
TokensPrecedingExpression = /^(?:[\/+-]|\.{3}|\?(?:InterpolationIn(?:JSX|Template)|NoLineTerminatorHere|NonExpressionParenEnd|UnaryIncDec))?$|[{}([,;<>=*%&|^!~?:]$/;
TokensNotPrecedingObjectLiteral = /^(?:=>|[;\]){}]|else|\?(?:NoLineTerminatorHere|NonExpressionParenEnd))?$/;
KeywordsWithExpressionAfter = /^(?:await|case|default|delete|do|else|instanceof|new|return|throw|typeof|void|yield)$/;
KeywordsWithNoLineTerminatorAfter = /^(?:return|throw|yield)$/;
Newline = RegExp(LineTerminatorSequence.source);
module.exports = jsTokens = function*(input, {jsx = false} = {}) {
	var braces, firstCodePoint, isExpression, lastIndex, lastSignificantToken, length, match, mode, nextLastIndex, nextLastSignificantToken, parenNesting, postfixIncDec, punctuator, stack;
	({length} = input);
	lastIndex = 0;
	lastSignificantToken = "";
	stack = [
		{tag: "JS"}
	];
	braces = [];
	parenNesting = 0;
	postfixIncDec = false;
	if (match = HashbangComment.exec(input)) {
		yield ({
			type: "HashbangComment",
			value: match[0]
		});
		lastIndex = match[0].length;
	}
	while (lastIndex < length) {
		mode = stack[stack.length - 1];
		switch (mode.tag) {
			case "JS":
			case "JSNonExpressionParen":
			case "InterpolationInTemplate":
			case "InterpolationInJSX":
				if (input[lastIndex] === "/" && (TokensPrecedingExpression.test(lastSignificantToken) || KeywordsWithExpressionAfter.test(lastSignificantToken))) {
					RegularExpressionLiteral.lastIndex = lastIndex;
					if (match = RegularExpressionLiteral.exec(input)) {
						lastIndex = RegularExpressionLiteral.lastIndex;
						lastSignificantToken = match[0];
						postfixIncDec = true;
						yield ({
							type: "RegularExpressionLiteral",
							value: match[0],
							closed: match[1] !== void 0 && match[1] !== "\\"
						});
						continue;
					}
				}
				Punctuator.lastIndex = lastIndex;
				if (match = Punctuator.exec(input)) {
					punctuator = match[0];
					nextLastIndex = Punctuator.lastIndex;
					nextLastSignificantToken = punctuator;
					switch (punctuator) {
						case "(":
							if (lastSignificantToken === "?NonExpressionParenKeyword") {
								stack.push({
									tag: "JSNonExpressionParen",
									nesting: parenNesting
								});
							}
							parenNesting++;
							postfixIncDec = false;
							break;
						case ")":
							parenNesting--;
							postfixIncDec = true;
							if (mode.tag === "JSNonExpressionParen" && parenNesting === mode.nesting) {
								stack.pop();
								nextLastSignificantToken = "?NonExpressionParenEnd";
								postfixIncDec = false;
							}
							break;
						case "{":
							Punctuator.lastIndex = 0;
							isExpression = !TokensNotPrecedingObjectLiteral.test(lastSignificantToken) && (TokensPrecedingExpression.test(lastSignificantToken) || KeywordsWithExpressionAfter.test(lastSignificantToken));
							braces.push(isExpression);
							postfixIncDec = false;
							break;
						case "}":
							switch (mode.tag) {
								case "InterpolationInTemplate":
									if (braces.length === mode.nesting) {
										Template.lastIndex = lastIndex;
										match = Template.exec(input);
										lastIndex = Template.lastIndex;
										lastSignificantToken = match[0];
										if (match[1] === "${") {
											lastSignificantToken = "?InterpolationInTemplate";
											postfixIncDec = false;
											yield ({
												type: "TemplateMiddle",
												value: match[0]
											});
										} else {
											stack.pop();
											postfixIncDec = true;
											yield ({
												type: "TemplateTail",
												value: match[0],
												closed: match[1] === "`"
											});
										}
										continue;
									}
									break;
								case "InterpolationInJSX":
									if (braces.length === mode.nesting) {
										stack.pop();
										lastIndex += 1;
										lastSignificantToken = "}";
										yield ({
											type: "JSXPunctuator",
											value: "}"
										});
										continue;
									}
							}
							postfixIncDec = braces.pop();
							nextLastSignificantToken = postfixIncDec ? "?ExpressionBraceEnd" : "}";
							break;
						case "]":
							postfixIncDec = true;
							break;
						case "++":
						case "--":
							nextLastSignificantToken = postfixIncDec ? "?PostfixIncDec" : "?UnaryIncDec";
							break;
						case "<":
							if (jsx && (TokensPrecedingExpression.test(lastSignificantToken) || KeywordsWithExpressionAfter.test(lastSignificantToken))) {
								stack.push({tag: "JSXTag"});
								lastIndex += 1;
								lastSignificantToken = "<";
								yield ({
									type: "JSXPunctuator",
									value: punctuator
								});
								continue;
							}
							postfixIncDec = false;
							break;
						default:
							postfixIncDec = false;
					}
					lastIndex = nextLastIndex;
					lastSignificantToken = nextLastSignificantToken;
					yield ({
						type: "Punctuator",
						value: punctuator
					});
					continue;
				}
				Identifier.lastIndex = lastIndex;
				if (match = Identifier.exec(input)) {
					lastIndex = Identifier.lastIndex;
					nextLastSignificantToken = match[0];
					switch (match[0]) {
						case "for":
						case "if":
						case "while":
						case "with":
							if (lastSignificantToken !== "." && lastSignificantToken !== "?.") {
								nextLastSignificantToken = "?NonExpressionParenKeyword";
							}
					}
					lastSignificantToken = nextLastSignificantToken;
					postfixIncDec = !KeywordsWithExpressionAfter.test(match[0]);
					yield ({
						type: match[1] === "#" ? "PrivateIdentifier" : "IdentifierName",
						value: match[0]
					});
					continue;
				}
				if (input[lastIndex] === "@" && (match = rawToken(input, lastIndex))) {
					lastIndex = match.end;
					lastSignificantToken = '""';
					postfixIncDec = true;
					yield match;
					continue;
				}
				StringLiteral.lastIndex = lastIndex;
				if (match = StringLiteral.exec(input)) {
					lastIndex = StringLiteral.lastIndex;
					lastSignificantToken = match[0];
					postfixIncDec = true;
					yield ({
						type: "StringLiteral",
						value: match[0],
						closed: match[2] !== void 0
					});
					continue;
				}
				NumericLiteral.lastIndex = lastIndex;
				if (match = NumericLiteral.exec(input)) {
					lastIndex = NumericLiteral.lastIndex;
					lastSignificantToken = match[0];
					postfixIncDec = true;
					yield ({
						type: "NumericLiteral",
						value: match[0]
					});
					continue;
				}
				Template.lastIndex = lastIndex;
				if (match = Template.exec(input)) {
					lastIndex = Template.lastIndex;
					lastSignificantToken = match[0];
					if (match[1] === "${") {
						lastSignificantToken = "?InterpolationInTemplate";
						stack.push({
							tag: "InterpolationInTemplate",
							nesting: braces.length
						});
						postfixIncDec = false;
						yield ({
							type: "TemplateHead",
							value: match[0]
						});
					} else {
						postfixIncDec = true;
						yield ({
							type: "NoSubstitutionTemplate",
							value: match[0],
							closed: match[1] === "`"
						});
					}
					continue;
				}
				break;
			case "JSXTag":
			case "JSXTagEnd":
				JSXPunctuator.lastIndex = lastIndex;
				if (match = JSXPunctuator.exec(input)) {
					lastIndex = JSXPunctuator.lastIndex;
					nextLastSignificantToken = match[0];
					switch (match[0]) {
						case "<":
							stack.push({tag: "JSXTag"});
							break;
						case ">":
							stack.pop();
							if (lastSignificantToken === "/" || mode.tag === "JSXTagEnd") {
								nextLastSignificantToken = "?JSX";
								postfixIncDec = true;
							} else {
								stack.push({tag: "JSXChildren"});
							}
							break;
						case "{":
							stack.push({
								tag: "InterpolationInJSX",
								nesting: braces.length
							});
							nextLastSignificantToken = "?InterpolationInJSX";
							postfixIncDec = false;
							break;
						case "/":
							if (lastSignificantToken === "<") {
								stack.pop();
								if (stack[stack.length - 1].tag === "JSXChildren") {
									stack.pop();
								}
								stack.push({tag: "JSXTagEnd"});
							}
					}
					lastSignificantToken = nextLastSignificantToken;
					yield ({
						type: "JSXPunctuator",
						value: match[0]
					});
					continue;
				}
				JSXIdentifier.lastIndex = lastIndex;
				if (match = JSXIdentifier.exec(input)) {
					lastIndex = JSXIdentifier.lastIndex;
					lastSignificantToken = match[0];
					yield ({
						type: "JSXIdentifier",
						value: match[0]
					});
					continue;
				}
				JSXString.lastIndex = lastIndex;
				if (match = JSXString.exec(input)) {
					lastIndex = JSXString.lastIndex;
					lastSignificantToken = match[0];
					yield ({
						type: "JSXString",
						value: match[0],
						closed: match[2] !== void 0
					});
					continue;
				}
				break;
			case "JSXChildren":
				JSXText.lastIndex = lastIndex;
				if (match = JSXText.exec(input)) {
					lastIndex = JSXText.lastIndex;
					lastSignificantToken = match[0];
					yield ({
						type: "JSXText",
						value: match[0]
					});
					continue;
				}
				switch (input[lastIndex]) {
					case "<":
						stack.push({tag: "JSXTag"});
						lastIndex++;
						lastSignificantToken = "<";
						yield ({
							type: "JSXPunctuator",
							value: "<"
						});
						continue;
					case "{":
						stack.push({
							tag: "InterpolationInJSX",
							nesting: braces.length
						});
						lastIndex++;
						lastSignificantToken = "?InterpolationInJSX";
						postfixIncDec = false;
						yield ({
							type: "JSXPunctuator",
							value: "{"
						});
						continue;
				}
		}
		WhiteSpace.lastIndex = lastIndex;
		if (match = WhiteSpace.exec(input)) {
			lastIndex = WhiteSpace.lastIndex;
			yield ({
				type: "WhiteSpace",
				value: match[0]
			});
			continue;
		}
		LineTerminatorSequence.lastIndex = lastIndex;
		if (match = LineTerminatorSequence.exec(input)) {
			lastIndex = LineTerminatorSequence.lastIndex;
			postfixIncDec = false;
			if (KeywordsWithNoLineTerminatorAfter.test(lastSignificantToken)) {
				lastSignificantToken = "?NoLineTerminatorHere";
			}
			yield ({
				type: "LineTerminatorSequence",
				value: match[0]
			});
			continue;
		}
		MultiLineComment.lastIndex = lastIndex;
		if (match = MultiLineComment.exec(input)) {
			lastIndex = MultiLineComment.lastIndex;
			if (Newline.test(match[0])) {
				postfixIncDec = false;
				if (KeywordsWithNoLineTerminatorAfter.test(lastSignificantToken)) {
					lastSignificantToken = "?NoLineTerminatorHere";
				}
			}
			yield ({
				type: "MultiLineComment",
				value: match[0],
				closed: match[1] !== void 0
			});
			continue;
		}
		SingleLineComment.lastIndex = lastIndex;
		if (match = SingleLineComment.exec(input)) {
			lastIndex = SingleLineComment.lastIndex;
			postfixIncDec = false;
			yield ({
				type: "SingleLineComment",
				value: match[0]
			});
			continue;
		}
		firstCodePoint = String.fromCodePoint(input.codePointAt(lastIndex));
		lastIndex += firstCodePoint.length;
		lastSignificantToken = firstCodePoint;
		postfixIncDec = false;
		yield ({
			type: mode.tag.startsWith("JSX") ? "JSXInvalid" : "Invalid",
			value: firstCodePoint
		});
	}
	return void 0;
};
return module.exports;
})();

export const DEFAULTS = {
  enabled: true,
  newlineEscapeThreshold: 2,
  minNewlineTextLength: 24,
  escapedQuoteLengthThreshold: 80,
  successText: "This run_code call succeeded; do not rerun it.",
  suggestionText: "builds text with escapes. Next time write it as a raw text literal:",
  failureText: "For quotes or newlines, use @<<END followed by a newline, the verbatim text, then END at the start of a line. Indentation and trailing code like END; are allowed.",
  rawFailureText: "Use @<<END immediately followed by LF or CRLF. The first line starting with the word END after optional spaces or tabs closes the text. Code may follow immediately, as in `END);`. Choose another tag matching [A-Za-z_][A-Za-z0-9_]* if needed.",
  moreText: "additional hits.",
};

export const Config = {
  "~standard": {
    version: 1, vendor: name,
    validate(input) {
      if (!input || typeof input !== "object" || Array.isArray(input)
        || Object.keys(input).some(key => !Object.hasOwn(DEFAULTS, key))) {
        return { issues: [{ message: "Expected reminder configuration keys" }] };
      }
      const value = { ...DEFAULTS, ...input };
      if (typeof value.enabled !== "boolean"
        || ["newlineEscapeThreshold", "minNewlineTextLength", "escapedQuoteLengthThreshold"].some(key => !Number.isSafeInteger(value[key]) || value[key] < 1)
        || ["successText", "suggestionText", "failureText", "rawFailureText", "moreText"].some(key => typeof value[key] !== "string" || !value[key].trim())) {
        return { issues: [{ message: "Expected boolean enabled, positive integer thresholds and nonempty texts" }] };
      }
      return { value };
    },
  },
};

function tokensWithOffsets(code) {
  let offset = 0;
  return [...jsTokens(code)].map(token => {
    const item = { ...token, start: offset };
    offset += token.value.length;
    return item;
  });
}

/** Include incomplete attempts, but not markers in comments, regexes or strings. */
export function hasRawLiteralAttempt(code) {
  for (const token of jsTokens(code)) if (token.type === "RawLiteral") return true;
  return false;
}

function rawToken(code, start) {
  if (!code.startsWith("@<<", start)) return;
  const opener = /@<<([A-Za-z_]\w*)\r?\n/y;
  opener.lastIndex = start;
  const tag = opener.exec(code)?.[1];
  const token = { type: "RawLiteral", start, end: start + 3, value: "@<<" };
  if (!tag) return { ...token, error: "Expected @<<NAME followed immediately by LF or CRLF; NAME must match [A-Za-z_][A-Za-z0-9_]*." };
  const bodyStart = opener.lastIndex;
  const closing = new RegExp("\\n[ \\t]*" + tag + "\\b", "g");
  closing.lastIndex = bodyStart - 1;
  const match = closing.exec(code);
  if (!match) return {
    ...token, end: code.length, value: code.slice(start),
    error: `Unterminated raw string literal; start a line with ${tag} (indentation and trailing code are allowed).`,
  };
  const end = closing.lastIndex;
  const bodyEnd = Math.max(bodyStart, match.index - Number(code[match.index - 1] === "\r"));
  return { ...token, end, value: code.slice(start, end), bodyStart, bodyEnd, closingStart: match.index + 1 };
}

const newline = /\r\n|[\n\r\u2028\u2029]/;

function diagnostic(text, line, column, message) {
  return `SyntaxError at ${line}:${column + 1}: ${message}\n  ${line} | ${text}\n  ${" ".repeat(String(line).length)} | ${" ".repeat(column)}^`;
}

// Continue the quoted string across physical lines. The closing quote and
// padding occupy exactly the columns of the indented closing tag.
function quoted(source, { bodyStart, bodyEnd, closingStart, end }) {
  const body = source.slice(bodyStart, bodyEnd);
  const escaped = body.split(/(\r\n|[\n\r\u2028\u2029])/).map((part, index) => {
    const text = JSON.stringify(part).slice(1, -1).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
    return index % 2 ? text + "\\\n" : text;
  }).join("");
  const closing = closingStart === bodyStart ? "" : "\\\n";
  return '"\\\n' + escaped + closing + '"' + " ".repeat(end - closingStart - 1);
}

function transform(source) {
  if (!source.includes("@<<")) return { program: source };
  let program = "", copied = 0;
  for (const token of jsTokens(source)) {
    if (token.type !== "RawLiteral") continue;
    if (token.error) {
      const lines = source.slice(0, token.start).split(newline);
      const column = lines.at(-1).length;
      const text = source.slice(token.start - column).split(newline, 1)[0];
      return { error: diagnostic(text, lines.length, column, token.error) };
    }
    program += source.slice(copied, token.start) + quoted(source, token);
    copied = token.end;
  }
  return { program: program + source.slice(copied) };
}

/** Decode literals without evaluating model code; unknown escapes omit the preview. */
export function decodeLiteral(literal) {
  const quote = literal[0];
  if (!["'", '"', "`"].includes(quote) || literal.at(-1) !== quote) return undefined;
  const body = literal.slice(1, -1);
  let value = "";
  const simple = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", "\\": "\\", '"': '"', "'": "'", "`": "`", "$": "$" };
  for (let i = 0; i < body.length; i++) {
    const char = body[i];
    if (quote === "`" && char === "$" && body[i + 1] === "{") return undefined;
    if (char !== "\\") { value += char; continue; }
    const next = body[++i];
    if (Object.hasOwn(simple, next)) { value += simple[next]; continue; }
    if (next === "\n") continue;
    if (next === "\r") { if (body[i + 1] === "\n") i++; continue; }
    const rest = body.slice(i);
    const hex = /^(?:x([\da-fA-F]{2})|u([\da-fA-F]{4})|u\{([\da-fA-F]+)\})/.exec(rest);
    if (!hex) return undefined;
    const point = parseInt(hex[1] ?? hex[2] ?? hex[3], 16);
    if (point > 0x10ffff) return undefined;
    value += String.fromCodePoint(point);
    i += hex[0].length - 1;
  }
  return value;
}

function nonNewlineLength(value) {
  return value.replace(/[\n\r\u2028\u2029]/g, "").length;
}

export function detectComplexText(code, config = DEFAULTS) {
  const tokens = tokensWithOffsets(code).filter(token => !/^(?:WhiteSpace|LineTerminatorSequence|.*Comment)$/.test(token.type));
  const hits = new Map();
  function add(token, value = decodeLiteral(token.value), end = token.start + token.value.length) {
    hits.set(token.start, { line: code.slice(0, token.start).split(/\r\n|[\n\r\u2028\u2029]/).length, snippet: code.slice(token.start, end), value, start: token.start });
  }
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i], text = token.value;
    if (token.type === "StringLiteral") {
      const escapes = text.match(/\\(?:\r\n|[\s\S])/g) ?? [];
      if (text.length > config.escapedQuoteLengthThreshold && escapes.some(part => part === '\\"' || part === "\\'")) add(token);
      else if (escapes.filter(part => part === "\\n").length >= config.newlineEscapeThreshold) {
        const value = decodeLiteral(text);
        if ((value === undefined ? text.length : nonNewlineLength(value)) >= config.minNewlineTextLength) add(token, value);
      }
    }
    if (token.type.includes("Template") && /\\(?:`|\$\{)/.test(text)) add(token);
    if (text === "String" && tokens[i + 1]?.value === "." && tokens[i + 2]?.value === "raw") {
      const literal = tokens[i + 3];
      // String.raw preserves escapes, unlike ordinary templates.
      const value = literal?.type === "NoSubstitutionTemplate" && literal.closed ? literal.value.slice(1, -1) : undefined;
      add(token, value, literal ? literal.start + literal.value.length : tokens[i + 2].start + 3);
    }
    if (text !== "[") continue;
    let j = i + 1;
    const values = [];
    while (tokens[j]?.type === "StringLiteral") {
      values.push(decodeLiteral(tokens[j].value)); j++;
      if (tokens[j]?.value !== ",") break;
      j++;
    }
    if (!values.length || tokens[j]?.value !== "]") continue;
    if (tokens[j + 1]?.value === "." && tokens[j + 2]?.value === "join" && tokens[j + 3]?.value === "("
      && tokens[j + 4]?.type === "StringLiteral" && decodeLiteral(tokens[j + 4].value) === "\n" && tokens[j + 5]?.value === ")") {
      const value = values.every(value => value !== undefined) ? values.join("\n") : undefined;
      const end = tokens[j + 5].start + 1;
      if ((value === undefined ? end - token.start : nonNewlineLength(value)) >= config.minNewlineTextLength) add(token, value, end);
    }
  }
  return [...hits.values()].sort((a, b) => a.start - b.start);
}

export function renderRawLiteral(value) {
  const breaks = [...value.matchAll(/\r\n|[\n\r\u2028\u2029]/g)];
  const shown = value.slice(0, Math.min(breaks[2]?.index ?? value.length, 300));
  // Keep the truncation marker outside the literal so it cannot read as content.
  const marker = shown.length < value.length ? "\n(truncated)" : "";
  const leadingWords = shown.split(/\r?\n/).map(line => /^[ \t]*(\w+)/.exec(line)?.[1]);
  let tag = "END";
  while (leadingWords.includes(tag)) tag += "_";
  const separator = shown.endsWith("\r") ? "\r\n" : "\n";
  return "@<<" + tag + "\n" + shown + separator + tag + marker;
}

function errorText(result) {
  return [typeof result.error === "string" ? result.error : result.error?.message,
    ...(result.content ?? []).filter(part => part.type === "text").map(part => part.text)].filter(Boolean).join("\n");
}

// Stock Node returns only the strip error message. Recover its source frame on
// failure, never re-running the program or altering a tool/runtime exception.
function stripDiagnostic(source, { program }, format, message) {
  const wrapped = format === "function-body";
  try {
    stripTypeScriptTypes(wrapped ? `async function __dsh_program__() {\n${program}\n}` : program);
  } catch (error) {
    if (error.code !== "ERR_INVALID_TYPESCRIPT_SYNTAX" || !message.includes(error.message)) return;
    const frame = error.stack?.match(/^:(\d+)\n(?:.*\n)*?([ \t]*)\^+/);
    if (!frame) return;
    const line = Number(frame[1]) - Number(wrapped);
    const text = source.split(newline)[line - 1];
    if (text === undefined) return;
    return diagnostic(text, line, frame[2].length, message);
  }
}

const rawGuidance = "For verbatim text, write @<<END followed by a newline, the text, then END at the start of a line. Spaces or tabs may precede END and code may follow it, as in `END;` or `END);`. The opening and closing line breaks are omitted; add a blank line before END for a trailing newline. Quotes, backslashes and ${...} stay literal. If a body line starts with the word END after indentation, choose another identifier for both markers.";

function installRuntime(runtime) {
  const run = runtime.run;
  const originalRun = Object.getOwnPropertyDescriptor(runtime, "run");
  const originalInstructions = Object.getOwnPropertyDescriptor(runtime, "executionInstructions");
  const instructions = runtime.executionInstructions;
  const stock = /Use the raw form of a template literal only for short text .*?never as one template literal\./;
  const guidance = stock.test(instructions)
    ? instructions.replace(stock, rawGuidance) : `${instructions} ${rawGuidance}`.trim();
  async function runRaw(spec) {
    const source = spec.program;
    const converted = transform(source);
    if (converted.error) return { output: [], error: { kind: "exception", message: converted.error } };
    const result = await run.call(this, converted.program === source ? spec : { ...spec, program: converted.program });
    if (result.error?.kind !== "exception") return result;
    const message = stripDiagnostic(source, converted, this.programFormat, result.error.message);
    return message ? { ...result, error: { ...result.error, message } } : result;
  }
  const getInstructions = () => guidance;
  Object.defineProperties(runtime, {
    run: { configurable: true, writable: true, value: runRaw },
    executionInstructions: { configurable: true, get: getInstructions },
  });
  return () => {
    if (Object.getOwnPropertyDescriptor(runtime, "run")?.value === runRaw) {
      if (originalRun) Object.defineProperty(runtime, "run", originalRun);
      else delete runtime.run;
    }
    if (Object.getOwnPropertyDescriptor(runtime, "executionInstructions")?.get === getInstructions) {
      if (originalInstructions) Object.defineProperty(runtime, "executionInstructions", originalInstructions);
      else delete runtime.executionInstructions;
    }
  };
}

export function apply(ctx, config) {
  if (config.enabled && ctx.ptcRuntime.language === "typescript") ctx.effect(() => installRuntime(ctx.ptcRuntime));
  ctx.on("tools/post-execute", async (exec, result, next) => {
    const downstream = await next();
    if (!config.enabled || exec.name !== "run_code" || exec.parent !== undefined || typeof exec.arguments?.code !== "string") return downstream;
    const hits = detectComplexText(exec.arguments.code, config);
    let text;
    if (result.isError) {
      const error = errorText(result);
      const isUnterminatedRaw = error.includes("Unterminated raw string literal");
      const isSyntaxError = /(?:^SyntaxError\b|SyntaxError at \d+:\d+:)/m.test(error) || error.includes("Location (JavaScript parse");
      if (!hits.length && !isSyntaxError && !isUnterminatedRaw) return downstream;
      const rawFailure = isUnterminatedRaw || (isSyntaxError && hasRawLiteralAttempt(exec.arguments.code));
      text = rawFailure ? config.rawFailureText : config.failureText;
      if (!rawFailure && hits.length) text += " Line " + hits[0].line + ": " + hits[0].snippet.replace(/\s+/g, " ").slice(0, 80);
    } else {
      if (!hits.length) return downstream;
      text = config.successText + " Line " + hits[0].line + " " + config.suggestionText;
      if (hits[0].value !== undefined) text += "\n" + renderRawLiteral(hits[0].value);
      if (hits.length > 1) text += "\n" + (hits.length - 1) + " " + config.moreText;
    }
    const message = { id: randomUUID(), role: "user", content: [{ type: "text", text }], source: { kind: name } };
    return { ...downstream, additionalContexts: [...(downstream.additionalContexts ?? []), message] };
  });
}
