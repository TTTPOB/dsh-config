In run_code, use raw text literals for grep patterns with backslashes and for strings passed to new RegExp. JavaScript quoted strings can drop the backslash or turn \b into a backspace before the regex engine sees it.

Regex example: await tools.grep({ pattern: @<<REGEX
\bclass\s+\w+
REGEX
})
