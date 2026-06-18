import { tokenize, type Token } from "./tokenizer.js";
import {
  AGG_FUNCS,
  type AggFunc,
  type BinaryOp,
  type Expr,
  type OrderKey,
  type SelectItem,
  type SelectStatement,
  type Value,
} from "./ast.js";

export class ParseError extends Error {}

// Binary operator precedence, low binds loosest. Comparisons sit above the
// boolean connectives so `a = 1 AND b = 2` groups the way SQL expects without
// parentheses. All listed operators are left-associative.
const PRECEDENCE: Record<string, number> = {
  OR: 1,
  AND: 2,
  "=": 3, "!=": 3, "<": 3, "<=": 3, ">": 3, ">=": 3,
  "+": 4, "-": 4,
  "*": 5, "/": 5, "%": 5,
};

export function parse(sql: string): SelectStatement {
  return new Parser(tokenize(sql)).parseSelect();
}

class Parser {
  private pos = 0;
  constructor(private readonly tokens: Token[]) {}

  private peek(): Token {
    return this.tokens[this.pos];
  }

  private isKeyword(word: string): boolean {
    const t = this.peek();
    return t.type === "keyword" && t.value === word;
  }

  private eatKeyword(word: string): boolean {
    if (this.isKeyword(word)) {
      this.pos++;
      return true;
    }
    return false;
  }

  private expectKeyword(word: string): void {
    if (!this.eatKeyword(word)) throw this.fail(`expected ${word}`);
  }

  private expectPunct(p: string): void {
    const t = this.peek();
    if (t.type === "punct" && t.value === p) {
      this.pos++;
      return;
    }
    throw this.fail(`expected "${p}"`);
  }

  private fail(msg: string): ParseError {
    const t = this.peek();
    const where = t.type === "eof" ? "end of input" : `"${t.value}" (position ${t.pos})`;
    return new ParseError(`${msg}, found ${where}`);
  }

  parseSelect(): SelectStatement {
    this.expectKeyword("SELECT");
    const distinct = this.eatKeyword("DISTINCT");
    const columns = this.parseSelectList();

    this.expectKeyword("FROM");
    const from = this.parseIdentifier("table name");

    const where = this.eatKeyword("WHERE") ? this.parseExpr(0) : undefined;

    const groupBy: Expr[] = [];
    if (this.eatKeyword("GROUP")) {
      this.expectKeyword("BY");
      do {
        groupBy.push(this.parseExpr(0));
      } while (this.eatPunct(","));
    }

    const orderBy: OrderKey[] = [];
    if (this.eatKeyword("ORDER")) {
      this.expectKeyword("BY");
      do {
        const expr = this.parseExpr(0);
        const desc = this.eatKeyword("DESC");
        if (!desc) this.eatKeyword("ASC");
        orderBy.push({ expr, desc });
      } while (this.eatPunct(","));
    }

    let limit: number | undefined;
    let offset: number | undefined;
    if (this.eatKeyword("LIMIT")) limit = this.parseIntLiteral("LIMIT");
    if (this.eatKeyword("OFFSET")) offset = this.parseIntLiteral("OFFSET");

    if (this.peek().type !== "eof") throw this.fail("unexpected trailing tokens");

    const stmt: SelectStatement = { columns, distinct, from, groupBy, orderBy };
    if (where) stmt.where = where;
    if (limit !== undefined) stmt.limit = limit;
    if (offset !== undefined) stmt.offset = offset;
    return stmt;
  }

  private parseSelectList(): SelectItem[] {
    const items: SelectItem[] = [];
    do {
      if (this.eatStar()) {
        items.push({ expr: { kind: "star" }, alias: "*" });
        continue;
      }
      const expr = this.parseExpr(0);
      let alias: string;
      if (this.eatKeyword("AS")) {
        alias = this.parseIdentifier("alias");
      } else {
        alias = this.deriveAlias(expr);
      }
      items.push({ expr, alias });
    } while (this.eatPunct(","));
    return items;
  }

  // Pratt-style precedence climbing: parse a prefix operand, then keep folding
  // in binary operators whose precedence is at least `minPrec`.
  private parseExpr(minPrec: number): Expr {
    let left = this.parseUnary();
    for (;;) {
      const op = this.peekBinaryOp();
      if (op === null) break;
      const prec = PRECEDENCE[op];
      if (prec < minPrec) break;
      this.pos++;
      // Left-associative, so the right side must bind tighter than this level.
      const right = this.parseExpr(prec + 1);
      left = { kind: "binary", op, left, right };
    }
    return left;
  }

  private parseUnary(): Expr {
    if (this.eatKeyword("NOT")) {
      return { kind: "unary", op: "NOT", operand: this.parseUnary() };
    }
    const t = this.peek();
    if (t.type === "operator" && t.value === "-") {
      this.pos++;
      return { kind: "unary", op: "-", operand: this.parseUnary() };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): Expr {
    const t = this.peek();

    if (t.type === "punct" && t.value === "(") {
      this.pos++;
      const e = this.parseExpr(0);
      this.expectPunct(")");
      return e;
    }

    if (t.type === "number") {
      this.pos++;
      return { kind: "literal", value: Number(t.value) };
    }

    if (t.type === "string") {
      this.pos++;
      return { kind: "literal", value: t.value };
    }

    if (t.type === "keyword" && (t.value === "TRUE" || t.value === "FALSE")) {
      this.pos++;
      return { kind: "literal", value: t.value === "TRUE" };
    }

    if (t.type === "keyword" && t.value === "NULL") {
      this.pos++;
      return { kind: "literal", value: null as Value };
    }

    if (t.type === "identifier") {
      // An identifier followed by "(" is a function call; otherwise a column.
      const nameUpper = t.value.toUpperCase();
      if (AGG_FUNCS.has(nameUpper) && this.tokens[this.pos + 1]?.value === "(") {
        return this.parseAggregate(nameUpper as AggFunc);
      }
      this.pos++;
      return { kind: "column", name: t.value };
    }

    throw this.fail("expected an expression");
  }

  private parseAggregate(func: AggFunc): Expr {
    this.pos++; // function name
    this.expectPunct("(");
    if (this.eatStar()) {
      this.expectPunct(")");
      // COUNT(*) is the only aggregate that takes a star argument.
      if (func !== "COUNT") throw this.fail(`${func}(*) is not allowed`);
      return { kind: "aggregate", func, arg: { kind: "star" } };
    }
    const arg = this.parseExpr(0);
    this.expectPunct(")");
    return { kind: "aggregate", func, arg };
  }

  private peekBinaryOp(): BinaryOp | null {
    const t = this.peek();
    if (t.type === "operator" && t.value in PRECEDENCE) return t.value as BinaryOp;
    if (t.type === "keyword" && (t.value === "AND" || t.value === "OR")) return t.value;
    return null;
  }

  private parseIdentifier(what: string): string {
    const t = this.peek();
    if (t.type !== "identifier") throw this.fail(`expected ${what}`);
    this.pos++;
    return t.value;
  }

  private parseIntLiteral(what: string): number {
    const t = this.peek();
    if (t.type !== "number" || !Number.isInteger(Number(t.value))) {
      throw this.fail(`expected an integer after ${what}`);
    }
    this.pos++;
    return Number(t.value);
  }

  private deriveAlias(expr: Expr): string {
    if (expr.kind === "column") return expr.name;
    if (expr.kind === "aggregate") {
      const inner = expr.arg.kind === "star" ? "*" : this.deriveAlias(expr.arg as Expr);
      return `${expr.func.toLowerCase()}(${inner})`;
    }
    return "?column?";
  }

  private eatPunct(p: string): boolean {
    const t = this.peek();
    if (t.type === "punct" && t.value === p) {
      this.pos++;
      return true;
    }
    return false;
  }

  private eatStar(): boolean {
    const t = this.peek();
    if (t.type === "operator" && t.value === "*") {
      this.pos++;
      return true;
    }
    return false;
  }
}
