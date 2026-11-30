/**
 * Paths and messages come from the repository, which is untrusted, and the output is read by an
 * agent: a file name with a line break must not be able to fake an `ai-guard: passed` line.
 */
export function escapeControl(text: string): string {
  let escaped = '';
  for (const char of text) {
    const code = char.codePointAt(0) as number;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
      escaped += `\\x${code.toString(16).padStart(2, '0')}`;
    } else if (code === 0x2028 || code === 0x2029 || (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069)) {
      // Line and paragraph separators and text-direction controls: they also change what a reader sees.
      escaped += `\\u${code.toString(16).padStart(4, '0')}`;
    } else {
      escaped += char;
    }
  }
  return escaped;
}
