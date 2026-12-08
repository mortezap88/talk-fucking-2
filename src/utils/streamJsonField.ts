/**
 * Incremental JSON string-field delta extractor for streaming structured Gemini JSON responses
 * (e.g. `{"sourceType":"book_page","markdown":"# ..."}` or `{"markdown":"..."}`).
 * Emits decoded UTF-8 text of the target field live as chunks arrive, cleanly handling arbitrary
 * chunk splits inside JSON escapes (`\n`, `\"`, `\uXXXX`, UTF-16 surrogate pairs) and other keys.
 */
export class JsonStringFieldStreamer {
  private readonly targetKey: string;
  private state: 'outside' | 'in_string' | 'seek_colon' | 'seek_value_quote' | 'in_target_value' | 'done' =
    'outside';
  private braceDepth = 0;
  private currentKeyBuf = '';
  private stringEscaped = false;
  private stringUnicodeBuf: string | null = null;
  private stringIsKeyCandidate = false;
  private pendingHighSurrogate: number | null = null;
  private targetUnicodeBuf: string | null = null;
  private targetEscaped = false;

  constructor(targetKey = 'markdown') {
    this.targetKey = targetKey;
  }

  private flushPendingSurrogate(out: string[]): void {
    if (this.pendingHighSurrogate !== null) {
      out.push(String.fromCharCode(this.pendingHighSurrogate));
      this.pendingHighSurrogate = null;
    }
  }

  private pushCodeUnitToValue(codeUnit: number, out: string[]): void {
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      this.flushPendingSurrogate(out);
      this.pendingHighSurrogate = codeUnit;
      return;
    }
    if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      if (this.pendingHighSurrogate !== null) {
        out.push(String.fromCharCode(this.pendingHighSurrogate, codeUnit));
        this.pendingHighSurrogate = null;
        return;
      }
    }
    this.flushPendingSurrogate(out);
    out.push(String.fromCharCode(codeUnit));
  }

  push(chunk: string): string {
    if (!chunk || this.state === 'done') return '';
    const out: string[] = [];

    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i];

      if (this.state === 'outside') {
        if (ch === '{') {
          this.braceDepth++;
        } else if (ch === '}') {
          this.braceDepth = Math.max(0, this.braceDepth - 1);
        } else if (ch === '"') {
          this.state = 'in_string';
          this.stringEscaped = false;
          this.stringUnicodeBuf = null;
          this.stringIsKeyCandidate = this.braceDepth === 1;
          this.currentKeyBuf = '';
        }
        continue;
      }

      if (this.state === 'in_string') {
        if (this.stringUnicodeBuf !== null) {
          this.stringUnicodeBuf += ch;
          if (this.stringUnicodeBuf.length === 4) {
            if (this.stringIsKeyCandidate && this.currentKeyBuf.length <= this.targetKey.length + 8) {
              const code = Number.parseInt(this.stringUnicodeBuf, 16);
              if (!Number.isNaN(code)) {
                this.currentKeyBuf += String.fromCharCode(code);
              }
            }
            this.stringUnicodeBuf = null;
          }
          continue;
        }
        if (this.stringEscaped) {
          this.stringEscaped = false;
          if (ch === 'u') {
            this.stringUnicodeBuf = '';
          } else if (this.stringIsKeyCandidate && this.currentKeyBuf.length <= this.targetKey.length + 8) {
            this.currentKeyBuf += ch;
          }
          continue;
        }
        if (ch === '\\') {
          this.stringEscaped = true;
          continue;
        }
        if (ch === '"') {
          if (this.stringIsKeyCandidate && this.currentKeyBuf === this.targetKey) {
            this.state = 'seek_colon';
          } else {
            this.state = 'outside';
          }
          continue;
        }
        if (this.stringIsKeyCandidate && this.currentKeyBuf.length <= this.targetKey.length + 8) {
          this.currentKeyBuf += ch;
        }
        continue;
      }

      if (this.state === 'seek_colon') {
        if (ch === ':') {
          this.state = 'seek_value_quote';
        } else if (!/\s/.test(ch)) {
          // Not a key:value pair (for instance a string inside an array); keep scanning.
          if (ch === '}') this.braceDepth = Math.max(0, this.braceDepth - 1);
          this.state = 'outside';
        }
        continue;
      }

      if (this.state === 'seek_value_quote') {
        if (ch === '"') {
          this.state = 'in_target_value';
          this.targetEscaped = false;
          this.targetUnicodeBuf = null;
        } else if (!/\s/.test(ch)) {
          this.state = 'outside';
        }
        continue;
      }

      // this.state === 'in_target_value'
      if (this.targetUnicodeBuf !== null) {
        if (/[0-9a-fA-F]/.test(ch)) {
          this.targetUnicodeBuf += ch;
          if (this.targetUnicodeBuf.length === 4) {
            const code = Number.parseInt(this.targetUnicodeBuf, 16);
            this.targetUnicodeBuf = null;
            this.pushCodeUnitToValue(code, out);
          }
          continue;
        }
        // Invalid hex escape fallback
        this.flushPendingSurrogate(out);
        out.push('\\u', this.targetUnicodeBuf, ch);
        this.targetUnicodeBuf = null;
        continue;
      }

      if (this.targetEscaped) {
        this.targetEscaped = false;
        switch (ch) {
          case '"':
          case '\\':
          case '/':
            this.flushPendingSurrogate(out);
            out.push(ch);
            break;
          case 'b':
            this.flushPendingSurrogate(out);
            out.push('\b');
            break;
          case 'f':
            this.flushPendingSurrogate(out);
            out.push('\f');
            break;
          case 'n':
            this.flushPendingSurrogate(out);
            out.push('\n');
            break;
          case 'r':
            this.flushPendingSurrogate(out);
            out.push('\r');
            break;
          case 't':
            this.flushPendingSurrogate(out);
            out.push('\t');
            break;
          case 'u':
            this.targetUnicodeBuf = '';
            break;
          default:
            this.flushPendingSurrogate(out);
            out.push(ch);
            break;
        }
        continue;
      }

      if (ch === '\\') {
        this.targetEscaped = true;
        continue;
      }

      if (ch === '"') {
        this.flushPendingSurrogate(out);
        this.state = 'done';
        break;
      }

      this.flushPendingSurrogate(out);
      out.push(ch);
    }

    return out.join('');
  }

  flush(): string {
    const out: string[] = [];
    this.flushPendingSurrogate(out);
    return out.join('');
  }
}

/**
 * Strips an accidental outer ```markdown ... ``` fence wrapper returned by a model
 * without touching internal ```diagram or ```code fences.
 */
export function stripOuterMarkdownFence(raw: string): string {
  const normalized = (raw || '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return '';
  const openMatch = normalized.match(/^```(?:markdown|md|txt|text)?[ \t]*\n([\s\S]*)$/i);
  if (!openMatch) return normalized;
  let inner = openMatch[1];
  const closeMatch = inner.match(/^([\s\S]*?)\n```[ \t]*$/);
  if (closeMatch) {
    inner = closeMatch[1];
  }
  return inner.trim();
}

/**
 * Streaming filter for direct raw-Markdown output: passes tokens immediately
 * unless the model wraps the very first line in ```markdown, in which case
 * both the opening fence line and the final closing ``` fence are stripped cleanly.
 */
export class MarkdownStreamFenceFilter {
  private phase: 'leading' | 'streaming' = 'leading';
  private leadBuf = '';
  private strippedOpening = false;
  private tailGuard = '';

  push(chunk: string): string {
    if (!chunk) return '';
    const text = chunk.replace(/\r\n/g, '\n');

    if (this.phase === 'leading') {
      this.leadBuf += text;
      const nlIdx = this.leadBuf.indexOf('\n');
      if (nlIdx !== -1) {
        const firstLine = this.leadBuf.slice(0, nlIdx);
        if (/^\s*```(?:markdown|md|txt|text)?[ \t]*$/i.test(firstLine)) {
          this.strippedOpening = true;
          this.phase = 'streaming';
          const rest = this.leadBuf.slice(nlIdx + 1);
          this.leadBuf = '';
          return this.emitThroughTailGuard(rest);
        }
        this.phase = 'streaming';
        const all = this.leadBuf;
        this.leadBuf = '';
        return all;
      }

      // If no newline yet, check whether the prefix can still become an opening fence line
      const trimmedStart = this.leadBuf.trimStart();
      if (trimmedStart.length > 0 && !trimmedStart.startsWith('`') && !'`'.startsWith(trimmedStart)) {
        this.phase = 'streaming';
        const all = this.leadBuf;
        this.leadBuf = '';
        return all;
      }
      if (trimmedStart.length >= 24) {
        this.phase = 'streaming';
        const all = this.leadBuf;
        this.leadBuf = '';
        return all;
      }
      return '';
    }

    return this.strippedOpening ? this.emitThroughTailGuard(text) : text;
  }

  private emitThroughTailGuard(text: string): string {
    if (!this.strippedOpening) return text;
    const combined = this.tailGuard + text;
    if (combined.length <= 10) {
      this.tailGuard = combined;
      return '';
    }
    const splitAt = combined.length - 10;
    this.tailGuard = combined.slice(splitAt);
    return combined.slice(0, splitAt);
  }

  flush(): string {
    if (this.phase === 'leading') {
      const cleaned = stripOuterMarkdownFence(this.leadBuf);
      this.leadBuf = '';
      this.phase = 'streaming';
      return cleaned;
    }
    if (!this.tailGuard) return '';
    let tail = this.tailGuard;
    this.tailGuard = '';
    if (this.strippedOpening) {
      tail = tail.replace(/\n```[ \t]*$/, '');
    }
    return tail;
  }
}

/**
 * Parses an analyzed textbook page JSON response and, if the final closing `"}`
 * was clipped mid-stream causing JSON.parse to throw SyntaxError, recovers the
 * streamed `markdown` and `sourceType` fields cleanly rather than crashing.
 */
export function recoverAnalyzedPageJson(
  rawText: string,
  fallbackDecodedMarkdown = ''
): Record<string, unknown> {
  const trimmedRaw = (rawText || '{}').trim();
  const fenced = trimmedRaw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const jsonCandidate = fenced?.[1] ? fenced[1].trim() : trimmedRaw;

  try {
    return JSON.parse(jsonCandidate) as Record<string, unknown>;
  } catch (err) {
    if (!(err instanceof SyntaxError)) {
      throw err;
    }
    let recoveredMarkdown = fallbackDecodedMarkdown;
    if (!recoveredMarkdown.trim()) {
      const streamer = new JsonStringFieldStreamer('markdown');
      recoveredMarkdown = streamer.push(trimmedRaw) + streamer.flush();
    }
    if (recoveredMarkdown.trim().length < 8) {
      throw err;
    }
    const srcMatch = trimmedRaw.match(/"sourceType"\s*:\s*"(webpage|book_page)"/i);
    return {
      sourceType: srcMatch?.[1]?.toLowerCase() === 'webpage' ? 'webpage' : 'book_page',
      markdown: recoveredMarkdown.trim(),
    };
  }
}

