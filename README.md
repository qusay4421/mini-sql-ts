# mini-sql-ts

An in-memory SQL query engine written in TypeScript, with no dependencies beyond the dev toolchain. You give it tables of plain objects and a SQL string; it tokenizes, parses, and runs the query through a pull-based operator pipeline.

It is not a database. There is no storage layer, no indexes, no joins. The point is the front half of a query engine: turning text into an executable plan and running it with the right semantics (operator precedence, three-valued NULL logic, grouping rules).

## What it supports

```sql
SELECT [DISTINCT] <expr> [AS alias], ...
FROM <table>
[WHERE <predicate>]
[GROUP BY <expr>, ...]
[ORDER BY <expr> [ASC|DESC], ...]
[LIMIT <n>] [OFFSET <n>]
```

- Expressions: arithmetic (`+ - * / %`), comparisons (`= != < <= > >=`, plus `<>`), boolean `AND`/`OR`/`NOT`, parentheses, column references, and number/string/boolean/NULL literals.
- Aggregates: `COUNT(*)`, `COUNT(col)`, `SUM`, `AVG`, `MIN`, `MAX`, with or without `GROUP BY`.
- String literals use SQL doubled-quote escaping (`'it''s'`).

## Run it

Requires Node 20+ (uses the built-in test runner and `tsx` to run TypeScript directly).

```bash
npm install
npm run demo        # runs src/demo.ts against a sample table
npm test            # runs the test suite
npm run typecheck   # tsc --noEmit, strict mode
```

Use it as a library:

```ts
import { Database } from "./src/engine.js";

const db = new Database();
db.createTable("emp", [
  { name: "Ana", dept: "eng", salary: 120 },
  { name: "Ben", dept: "eng", salary: 95 },
  { name: "Cara", dept: "sales", salary: 80 },
]);

db.query("SELECT dept, AVG(salary) AS avg_pay FROM emp GROUP BY dept ORDER BY avg_pay DESC");
// [ { dept: 'eng', avg_pay: 107.5 }, { dept: 'sales', avg_pay: 80 } ]
```

## How it works

Three stages, each in its own module:

1. **Tokenizer** (`src/tokenizer.ts`) turns the text into tokens. Keywords are matched case-insensitively, two-char operators are tried before one-char ones so `<=` does not lex as `<` then `=`, and strings handle the doubled-quote escape.

2. **Parser** (`src/parser.ts`) is recursive descent for the clause structure, with **precedence climbing** for expressions. One `parseExpr(minPrec)` loop folds in binary operators whose precedence is at least `minPrec`, recursing with `prec + 1` to stay left-associative. That is how `a = 1 OR b = 2 AND c = 3` parses as `OR(a=1, AND(b=2, c=3))` without a separate function per precedence level.

3. **Executor** (`src/executor.ts`) runs a **volcano-model pipeline**: scan, filter, group/aggregate, project, distinct, sort, limit. Each stage consumes the rows of the previous one.

### The interesting part: three-valued logic

SQL's `NULL` means "unknown," not "missing," and that changes how `WHERE` behaves. Any arithmetic or comparison involving NULL produces NULL, and `WHERE` keeps a row only when its predicate is definitely `TRUE` (not `FALSE`, not unknown). So `WHERE manager != 1` drops rows where `manager` is NULL, because `NULL != 1` is unknown rather than true.

The boolean connectives follow Kleene three-valued logic with short-circuiting: `FALSE AND unknown` is `FALSE` (the left side already decides it), but `TRUE AND unknown` is unknown. That logic lives in `src/eval.ts` (`and3`/`or3`/`not3`).

Two other semantics worth calling out:

- Aggregates ignore NULL inputs, which is why `COUNT(*)` and `COUNT(col)` can differ, and why `SUM`/`AVG`/`MIN`/`MAX` over an all-NULL (or empty) set return NULL while `COUNT` returns 0.
- The grouping rule is enforced: a bare column in the SELECT or ORDER BY list must either appear in `GROUP BY` or sit inside an aggregate, so the engine never silently reads a column from an arbitrary row of a group. `ORDER BY` may still reference a SELECT alias or an aggregate that is not itself selected.

## Tests

`npm test` runs three files with the Node test runner:

- `test/parser.test.ts` checks operator precedence and associativity, parentheses, alias derivation, the full clause set, string escaping, and parse errors.
- `test/engine.test.ts` checks projection, filtering, ordering, DISTINCT, every aggregate, empty-set aggregates, the three-valued logic cases, the grouping rule, and runtime errors.
- `test/differential.test.ts` runs 600 randomized queries (seeded for reproducibility) and compares the engine's output against a hand-written JavaScript oracle: 400 `WHERE`/`ORDER BY`/`LIMIT` cases and 200 `GROUP BY` aggregate cases.

## Limitations / next steps

No joins, subqueries, `HAVING`, `IS NULL`, `LIKE`, or DML (`INSERT`/`UPDATE` exist only as the in-memory `Database` API, not as SQL). The natural next steps are a `HAVING` clause (a post-aggregation filter, which the pipeline already has the right shape for), `IS NULL` / `IS NOT NULL` operators, and inner joins via a nested-loop operator.

## License

MIT
