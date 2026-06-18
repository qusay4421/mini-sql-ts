import type { Expr, Value } from "./ast.js";

export type Row = Record<string, Value>;

export class EvalError extends Error {}

// Aggregates are resolved before projection runs, so an aggregate expression
// node is keyed to its already-computed value via this map.
export type AggResolver = (expr: Expr) => Value;

export function evaluate(expr: Expr, row: Row, aggs?: AggResolver): Value {
  switch (expr.kind) {
    case "literal":
      return expr.value;

    case "column": {
      if (!(expr.name in row)) throw new EvalError(`unknown column "${expr.name}"`);
      return row[expr.name];
    }

    case "aggregate": {
      if (!aggs) throw new EvalError("aggregate used outside of an aggregated query");
      return aggs(expr);
    }

    case "unary": {
      const v = evaluate(expr.operand, row, aggs);
      if (expr.op === "-") return v === null ? null : -toNumber(v);
      return not3(toBool3(v)); // NOT
    }

    case "binary":
      return evalBinary(expr.op, expr.left, expr.right, row, aggs);

    case "star":
      throw new EvalError("'*' cannot be evaluated as a value");
  }
}

function evalBinary(
  op: string,
  leftExpr: Expr,
  rightExpr: Expr,
  row: Row,
  aggs?: AggResolver,
): Value {
  // Short-circuit boolean connectives, including the three-valued cases where
  // one operand fixes the result even when the other is NULL/unknown.
  if (op === "AND" || op === "OR") {
    const l = toBool3(evaluate(leftExpr, row, aggs));
    if (op === "AND" && l === false) return false;
    if (op === "OR" && l === true) return true;
    const r = toBool3(evaluate(rightExpr, row, aggs));
    return op === "AND" ? and3(l, r) : or3(l, r);
  }

  const l = evaluate(leftExpr, row, aggs);
  const r = evaluate(rightExpr, row, aggs);

  // Any arithmetic or comparison touching NULL yields NULL (unknown).
  if (l === null || r === null) return null;

  switch (op) {
    case "+": return toNumber(l) + toNumber(r);
    case "-": return toNumber(l) - toNumber(r);
    case "*": return toNumber(l) * toNumber(r);
    case "/": {
      const d = toNumber(r);
      if (d === 0) throw new EvalError("division by zero");
      return toNumber(l) / d;
    }
    case "%": {
      const d = toNumber(r);
      if (d === 0) throw new EvalError("modulo by zero");
      return toNumber(l) % d;
    }
    case "=": return compare(l, r) === 0;
    case "!=": return compare(l, r) !== 0;
    case "<": return compare(l, r) < 0;
    case "<=": return compare(l, r) <= 0;
    case ">": return compare(l, r) > 0;
    case ">=": return compare(l, r) >= 0;
    default:
      throw new EvalError(`unsupported operator "${op}"`);
  }
}

// Total order over non-null values. Same-typed values compare naturally;
// different types fall back to a fixed type ranking so sorting stays stable.
const TYPE_RANK: Record<string, number> = { boolean: 0, number: 1, string: 2 };

export function compare(a: Value, b: Value): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1; // NULLs sort last under ascending order
  if (b === null) return -1;
  if (typeof a !== typeof b) return TYPE_RANK[typeof a] - TYPE_RANK[typeof b];
  if (typeof a === "number") return (a as number) - (b as number);
  if (typeof a === "boolean") return Number(a) - Number(b as boolean);
  return a < b ? -1 : a > b ? 1 : 0;
}

function toNumber(v: Value): number {
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new EvalError(`cannot use "${v}" as a number`);
  return n;
}

// Three-valued logic: `null` here means SQL "unknown".
type Bool3 = boolean | null;

function toBool3(v: Value): Bool3 {
  if (v === null) return null;
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  throw new EvalError(`cannot use "${v}" as a boolean`);
}

const and3 = (a: Bool3, b: Bool3): Bool3 =>
  a === false || b === false ? false : a === null || b === null ? null : true;

const or3 = (a: Bool3, b: Bool3): Bool3 =>
  a === true || b === true ? true : a === null || b === null ? null : false;

const not3 = (a: Bool3): Bool3 => (a === null ? null : !a);

// WHERE / HAVING keep a row only when the predicate is definitely TRUE.
export function isTruthy(v: Value): boolean {
  return toBool3(v) === true;
}
