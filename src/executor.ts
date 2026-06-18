import type { Expr, SelectStatement, Value } from "./ast.js";
import { compare, evaluate, EvalError, isTruthy, type Row } from "./eval.js";

export class QueryError extends Error {}

export interface Table {
  rows: Row[];
}

type Resolver = (e: Expr) => Value;

// Pairs the projected output row with a context row used only for ORDER BY
// evaluation (base columns plus output aliases overlaid). The resolver, when
// present, supplies aggregate values for ORDER BY keys that aren't projected.
interface Eval {
  out: Row;
  ctx: Row;
  resolver: Resolver | undefined;
}

// Canonical string for an expression, used both to dedupe aggregate
// computations and to check whether a SELECT column is covered by GROUP BY.
function exprKey(e: Expr): string {
  switch (e.kind) {
    case "literal": return `lit:${typeof e.value}:${String(e.value)}`;
    case "column": return `col:${e.name}`;
    case "star": return "star";
    case "unary": return `u:${e.op}(${exprKey(e.operand)})`;
    case "binary": return `b:${e.op}(${exprKey(e.left)},${exprKey(e.right)})`;
    case "aggregate":
      return `agg:${e.func}(${e.arg.kind === "star" ? "star" : exprKey(e.arg)})`;
  }
}

function collectAggregates(e: Expr, out: Map<string, Expr>): void {
  if (e.kind === "aggregate") {
    out.set(exprKey(e), e);
    return; // nested aggregates are not allowed, so stop descending
  }
  if (e.kind === "unary") collectAggregates(e.operand, out);
  if (e.kind === "binary") {
    collectAggregates(e.left, out);
    collectAggregates(e.right, out);
  }
}

function hasAggregate(e: Expr): boolean {
  const m = new Map<string, Expr>();
  collectAggregates(e, m);
  return m.size > 0;
}

// Verifies that every bare column in projection/ordering is either inside an
// aggregate or matches a GROUP BY expression. Mirrors SQL's grouping rule so we
// never silently read a column from an arbitrary row of the group.
function checkGroupingValid(e: Expr, groupKeys: Set<string>): void {
  if (groupKeys.has(exprKey(e))) return;
  switch (e.kind) {
    case "aggregate":
    case "literal":
    case "star":
      return;
    case "column":
      throw new QueryError(
        `column "${e.name}" must appear in GROUP BY or inside an aggregate`,
      );
    case "unary":
      checkGroupingValid(e.operand, groupKeys);
      return;
    case "binary":
      checkGroupingValid(e.left, groupKeys);
      checkGroupingValid(e.right, groupKeys);
      return;
  }
}

export function execute(stmt: SelectStatement, table: Table): Row[] {
  // --- Scan ---
  let rows: Row[] = table.rows;

  // --- Filter (WHERE) ---
  if (stmt.where) {
    if (hasAggregate(stmt.where)) {
      throw new QueryError("aggregates are not allowed in WHERE");
    }
    const pred = stmt.where;
    rows = rows.filter((r) => safe(() => isTruthy(evaluate(pred, r))));
  }

  const projectExprs = stmt.columns;
  const orderExprs = stmt.orderBy.map((o) => o.expr);
  const aggregated =
    stmt.groupBy.length > 0 ||
    projectExprs.some((c) => hasAggregate(c.expr)) ||
    orderExprs.some(hasAggregate);

  let evals: Eval[];

  if (aggregated) {
    evals = runAggregated(stmt, rows);
  } else {
    evals = rows.map((r) => projectRow(stmt, r, undefined, r));
  }

  // --- DISTINCT (on the projected output) ---
  if (stmt.distinct) {
    const seen = new Set<string>();
    evals = evals.filter((e) => {
      const k = rowKey(stmt.columns.map((c) => e.out[c.alias]));
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }

  // --- ORDER BY ---
  if (stmt.orderBy.length > 0) {
    const keys = stmt.orderBy;
    // Stable multi-key sort; decorate each row with its evaluated sort values
    // once so the comparator stays O(keys) per comparison.
    const decorated = evals.map((e) => ({
      e,
      vals: keys.map((k) => safe(() => evaluate(k.expr, e.ctx, e.resolver))),
    }));
    decorated.sort((a, b) => {
      for (let i = 0; i < keys.length; i++) {
        const c = compare(a.vals[i], b.vals[i]);
        if (c !== 0) return keys[i].desc ? -c : c;
      }
      return 0;
    });
    evals = decorated.map((d) => d.e);
  }

  // --- OFFSET / LIMIT ---
  const start = stmt.offset ?? 0;
  const end = stmt.limit === undefined ? undefined : start + stmt.limit;
  const sliced = evals.slice(start, end);

  return sliced.map((e) => e.out);
}

function runAggregated(stmt: SelectStatement, rows: Row[]): Eval[] {
  const groupKeys = new Set(stmt.groupBy.map(exprKey));
  for (const c of stmt.columns) {
    if (c.expr.kind !== "star") checkGroupingValid(c.expr, groupKeys);
  }
  // ORDER BY may also reference SELECT output aliases, which are valid even
  // though they aren't GROUP BY expressions, so accept those names too.
  const orderable = new Set(groupKeys);
  for (const c of stmt.columns) orderable.add(`col:${c.alias}`);
  for (const o of stmt.orderBy) checkGroupingValid(o.expr, orderable);

  // Gather every distinct aggregate referenced anywhere in the query.
  const aggExprs = new Map<string, Expr>();
  for (const c of stmt.columns) collectAggregates(c.expr, aggExprs);
  for (const o of stmt.orderBy) collectAggregates(o.expr, aggExprs);

  // Bucket rows by their GROUP BY values, preserving first-seen group order.
  const groups = new Map<string, { rep: Row; members: Row[] }>();
  for (const r of rows) {
    const k = rowKey(stmt.groupBy.map((g) => safe(() => evaluate(g, r))));
    let g = groups.get(k);
    if (!g) {
      g = { rep: r, members: [] };
      groups.set(k, g);
    }
    g.members.push(r);
  }

  // An aggregate with no GROUP BY over zero rows still yields one row
  // (COUNT(*) = 0, others NULL), matching SQL semantics.
  if (groups.size === 0 && stmt.groupBy.length === 0) {
    groups.set("", { rep: {}, members: [] });
  }

  const out: Eval[] = [];
  for (const g of groups.values()) {
    const aggValues = new Map<string, Value>();
    for (const [key, expr] of aggExprs) {
      aggValues.set(key, computeAggregate(expr, g.members));
    }
    const resolver = (e: Expr): Value => {
      const v = aggValues.get(exprKey(e));
      if (v === undefined) throw new EvalError("unresolved aggregate");
      return v;
    };
    out.push(projectRow(stmt, g.rep, resolver, g.rep));
  }
  return out;
}

function projectRow(
  stmt: SelectStatement,
  row: Row,
  resolver: Resolver | undefined,
  baseForCtx: Row,
): Eval {
  const outRow: Row = {};
  for (const item of stmt.columns) {
    if (item.expr.kind === "star") {
      for (const [k, v] of Object.entries(row)) outRow[k] = v;
      continue;
    }
    outRow[item.alias] = safe(() => evaluate(item.expr, row, resolver));
  }
  // ORDER BY may reference either base columns or output aliases.
  const ctx: Row = { ...baseForCtx, ...outRow };
  return { out: outRow, ctx, resolver };
}

function computeAggregate(expr: Expr, members: Row[]): Value {
  if (expr.kind !== "aggregate") throw new QueryError("expected aggregate");

  if (expr.func === "COUNT" && expr.arg.kind === "star") {
    return members.length;
  }

  const arg = expr.arg as Expr;
  // Aggregates ignore NULL inputs, so collect only the defined argument values.
  const vals: Value[] = [];
  for (const r of members) {
    const v = safe(() => evaluate(arg, r));
    if (v !== null) vals.push(v);
  }

  switch (expr.func) {
    case "COUNT":
      return vals.length;
    case "SUM":
      return vals.length === 0 ? null : vals.reduce<number>((a, b) => a + asNum(b), 0);
    case "AVG":
      return vals.length === 0 ? null : vals.reduce<number>((a, b) => a + asNum(b), 0) / vals.length;
    case "MIN":
      return vals.length === 0 ? null : vals.reduce((a, b) => (compare(b, a) < 0 ? b : a));
    case "MAX":
      return vals.length === 0 ? null : vals.reduce((a, b) => (compare(b, a) > 0 ? b : a));
    default:
      throw new QueryError(`unknown aggregate "${expr.func}"`);
  }
}

function asNum(v: Value): number {
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  throw new QueryError(`SUM/AVG require numeric values, got "${v}"`);
}

// Type-tagged join so 1 and "1" (or true and 1) never collide as one key.
function rowKey(values: Value[]): string {
  return values.map((v) => `${typeof v}${String(v)}`).join(" ");
}

function safe<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof EvalError) throw new QueryError(err.message);
    throw err;
  }
}
