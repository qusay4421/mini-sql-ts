import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser.js";
import { ParseError } from "../src/parser.js";

test("precedence: AND binds tighter than OR", () => {
  const s = parse("SELECT * FROM t WHERE a = 1 OR b = 2 AND c = 3");
  // Expect OR(a=1, AND(b=2, c=3))
  assert.equal(s.where?.kind, "binary");
  assert.equal((s.where as any).op, "OR");
  assert.equal((s.where as any).right.op, "AND");
});

test("precedence: comparison binds tighter than AND", () => {
  const s = parse("SELECT * FROM t WHERE a + 1 = 2 AND b = 3");
  assert.equal((s.where as any).op, "AND");
  assert.equal((s.where as any).left.op, "=");
  assert.equal((s.where as any).left.left.op, "+");
});

test("arithmetic precedence: * over +, left-associative -", () => {
  const s = parse("SELECT a + b * c FROM t");
  const e = s.columns[0].expr as any;
  assert.equal(e.op, "+");
  assert.equal(e.right.op, "*");

  const s2 = parse("SELECT a - b - c FROM t");
  const e2 = s2.columns[0].expr as any;
  // (a - b) - c, not a - (b - c)
  assert.equal(e2.op, "-");
  assert.equal(e2.left.op, "-");
});

test("parentheses override precedence", () => {
  const s = parse("SELECT (a + b) * c FROM t");
  const e = s.columns[0].expr as any;
  assert.equal(e.op, "*");
  assert.equal(e.left.op, "+");
});

test("aliases: explicit AS and derived", () => {
  const s = parse("SELECT name AS who, salary, COUNT(*) FROM t");
  assert.equal(s.columns[0].alias, "who");
  assert.equal(s.columns[1].alias, "salary");
  assert.equal(s.columns[2].alias, "count(*)");
});

test("full clause set parses", () => {
  const s = parse(
    "SELECT dept, AVG(salary) AS p FROM emp WHERE salary > 1 GROUP BY dept ORDER BY p DESC, dept ASC LIMIT 5 OFFSET 2",
  );
  assert.equal(s.from, "emp");
  assert.equal(s.groupBy.length, 1);
  assert.equal(s.orderBy.length, 2);
  assert.equal(s.orderBy[0].desc, true);
  assert.equal(s.orderBy[1].desc, false);
  assert.equal(s.limit, 5);
  assert.equal(s.offset, 2);
});

test("string literal with doubled-quote escape", () => {
  const s = parse("SELECT * FROM t WHERE name = 'it''s'");
  assert.equal((s.where as any).right.value, "it's");
});

test("errors: missing FROM, trailing tokens, bad aggregate", () => {
  assert.throws(() => parse("SELECT *"), ParseError);
  assert.throws(() => parse("SELECT * FROM t t"), ParseError);
  assert.throws(() => parse("SELECT SUM(*) FROM t"), ParseError);
});
