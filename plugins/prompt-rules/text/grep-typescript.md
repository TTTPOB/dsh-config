In run_code, use raw text literals for grep patterns with backslashes and for strings passed to new RegExp. JavaScript quoted strings can drop the backslash or turn \b into a backspace before the regex engine sees it.

Wrong: await tools.grep({ pattern: 'openSource\(' })
Right: await tools.grep({ pattern: @<<REGEX
openSource\(
REGEX
})
Right: await tools.grep({ pattern: @<<REGEX
\bclass\s+\w+
REGEX
})
