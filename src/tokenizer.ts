export type TokenType =
  | "keyword"
  | "identifier"
  | "number"
  | "string"
  | "operator"
  | "punct"
  | "eof";

export interface Token {
  type: TokenType;
  // For numbers/strings this is the raw lexeme; literal values are parsed later.
  value: string;
  pos: number;
}

// Reserved words are matched case-insensitively but stored upper-cased so the
// parser never has to worry about how the user wrote them.
const KEYWORDS = new Set([
  "SELECT", "FROM", "WHERE", "GROUP", "BY", "ORDER", "LIMIT", "OFFSET",
  "AS", "AND", "OR", "NOT", "ASC", "DESC", "TRUE", "FALSE", "NULL", "DISTINCT",
]);

// Two-char operators must be tried before one-char ones, otherwise "<=" lexes
// as "<" then "=".
const TWO_CHAR_OPS = new Set(["<=", ">=", "!=", "<>"]);
const ONE_CHAR_OPS = new Set(["=", "<", ">", "+", "-", "*", "/", "%"]);

export class LexError extends Error {}

export function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  const peek = (o = 0) => input[i + o];

  while (i < input.length) {
    const c = input[i];

    if (c === " " || c === "\t" || c === "\n" || c === "\r") {
      i++;
      continue;
    }

    if (c === "'" || c === '"') {
      const [tok, next] = readString(input, i, c);
      tokens.push(tok);
      i = next;
      continue;
    }

    if (isDigit(c) || (c === "." && isDigit(peek(1)))) {
      const start = i;
      while (i < input.length && (isDigit(input[i]) || input[i] === ".")) i++;
      // An exponent (1e9, 2.5E-3) is part of the same numeric literal.
      if (input[i] === "e" || input[i] === "E") {
        i++;
        if (input[i] === "+" || input[i] === "-") i++;
        while (i < input.length && isDigit(input[i])) i++;
      }
      const value = input.slice(start, i);
      if (!Number.isFinite(Number(value))) throw new LexError(`bad number "${value}"`);
      tokens.push({ type: "number", value, pos: start });
      continue;
    }

    if (isIdentStart(c)) {
      const start = i;
      while (i < input.length && isIdentPart(input[i])) i++;
      const word = input.slice(start, i);
      const upper = word.toUpperCase();
      tokens.push({
        type: KEYWORDS.has(upper) ? "keyword" : "identifier",
        value: KEYWORDS.has(upper) ? upper : word,
        pos: start,
      });
      continue;
    }

    const two = input.slice(i, i + 2);
    if (TWO_CHAR_OPS.has(two)) {
      // Normalise the SQL "<>" spelling to "!=" so the parser has one form.
      tokens.push({ type: "operator", value: two === "<>" ? "!=" : two, pos: i });
      i += 2;
      continue;
    }

    if (ONE_CHAR_OPS.has(c)) {
      tokens.push({ type: "operator", value: c, pos: i });
      i++;
      continue;
    }

    if (c === "(" || c === ")" || c === "," || c === ".") {
      tokens.push({ type: "punct", value: c, pos: i });
      i++;
      continue;
    }

    throw new LexError(`unexpected character "${c}" at position ${i}`);
  }

  tokens.push({ type: "eof", value: "", pos: input.length });
  return tokens;
}

// Returns the token plus the index just past the closing quote, since the
// decoded value length no longer matches the source span once escapes appear.
function readString(input: string, start: number, quote: string): [Token, number] {
  let i = start + 1;
  let out = "";
  while (i < input.length) {
    const c = input[i];
    // SQL escapes a quote by doubling it ('it''s'); a backslash is literal.
    if (c === quote) {
      if (input[i + 1] === quote) {
        out += quote;
        i += 2;
        continue;
      }
      return [{ type: "string", value: out, pos: start }, i + 1];
    }
    out += c;
    i++;
  }
  throw new LexError(`unterminated string starting at position ${start}`);
}

const isDigit = (c: string | undefined) => c !== undefined && c >= "0" && c <= "9";
const isIdentStart = (c: string) => /[A-Za-z_]/.test(c);
const isIdentPart = (c: string) => /[A-Za-z0-9_]/.test(c);
