import { test } from "node:test";
import assert from "node:assert/strict";
import { Database } from "../src/engine.js";

function db(): Database {
  const d = new Database();
  d.createTable("emp", [
    { id: 1, name: "Ana", dept: "eng", salary: 120, manager: null },
    { id: 2, name: "Ben", dept: "eng", salary: 95, manager: 1 },
    { id: 3, name: "Cara", dept: "sales", salary: 80, manager: null },
    { id: 4, name: "Dan", dept: "sales", salary: 82, manager: 3 },
    { id: 5, name: "Eli", dept: "eng", salary: 110, manager: 1 },
  ]);
  return d;
}

test("projection and WHERE", () => {
  const r = db().query("SELECT name FROM emp WHERE dept = 'eng' AND salary > 100");
  assert.deepEqual(r, [{ name: "Ana" }, { name: "Eli" }]);
});

test("computed columns with aliases", () => {
  const r = db().query("SELECT name, salary * 1000 AS pay FROM emp WHERE id = 1");
  assert.deepEqual(r, [{ name: "Ana", pay: 120000 }]);
});

test("ORDER BY multi-key with ASC/DESC and LIMIT/OFFSET", () => {
  const r = db().query(
    "SELECT name, salary FROM emp ORDER BY dept ASC, salary DESC LIMIT 2 OFFSET 1",
  );
  // dept asc -> eng group first (Ana120, Eli110, Ben95); offset 1, limit 2
  assert.deepEqual(r, [
    { name: "Eli", salary: 110 },
    { name: "Ben", salary: 95 },
  ]);
});

test("DISTINCT", () => {
  const r = db().query("SELECT DISTINCT dept FROM emp ORDER BY dept");
  assert.deepEqual(r, [{ dept: "eng" }, { dept: "sales" }]);
});

test("GROUP BY with COUNT/AVG/MIN/MAX/SUM", () => {
  const r = db().query(
    "SELECT dept, COUNT(*) AS n, SUM(salary) AS s, MIN(salary) AS lo, MAX(salary) AS hi FROM emp GROUP BY dept ORDER BY dept",
  );
  assert.deepEqual(r, [
    { dept: "eng", n: 3, s: 325, lo: 95, hi: 120 },
    { dept: "sales", n: 2, s: 162, lo: 80, hi: 82 },
  ]);
});

test("aggregate over whole table, no GROUP BY", () => {
  const r = db().query("SELECT COUNT(*) AS n, AVG(salary) AS a FROM emp");
  assert.equal(r[0].n, 5);
  assert.equal(r[0].a, (120 + 95 + 80 + 82 + 110) / 5);
});

test("aggregate over empty set yields one row", () => {
  const r = db().query("SELECT COUNT(*) AS n, SUM(salary) AS s FROM emp WHERE salary > 9999");
  assert.deepEqual(r, [{ n: 0, s: null }]);
});

test("three-valued logic: NULL comparisons drop the row", () => {
  // manager is NULL for Ana and Cara; `manager != 1` is unknown for them.
  const r = db().query("SELECT name FROM emp WHERE manager != 1 ORDER BY name");
  assert.deepEqual(r, [{ name: "Dan" }]);
});

test("three-valued logic: FALSE AND unknown = FALSE", () => {
  const r = db().query("SELECT name FROM emp WHERE salary > 999 AND manager = 1");
  assert.deepEqual(r, []);
});

test("COUNT(col) ignores NULLs but COUNT(*) does not", () => {
  const r = db().query("SELECT COUNT(*) AS all, COUNT(manager) AS mgr FROM emp");
  assert.deepEqual(r, [{ all: 5, mgr: 3 }]);
});

test("ORDER BY can reference a SELECT aggregate alias", () => {
  const r = db().query(
    "SELECT dept, AVG(salary) AS avg_pay FROM emp GROUP BY dept ORDER BY avg_pay DESC",
  );
  assert.deepEqual(r.map((x) => x.dept), ["eng", "sales"]);
});

test("ORDER BY can reference an aggregate that is not selected", () => {
  const r = db().query("SELECT dept FROM emp GROUP BY dept ORDER BY MAX(salary) ASC");
  assert.deepEqual(r.map((x) => x.dept), ["sales", "eng"]);
});

test("grouping rule rejects bare non-grouped column", () => {
  assert.throws(() => db().query("SELECT name, dept FROM emp GROUP BY dept"), /must appear in GROUP BY/);
});

test("errors: unknown column, unknown table, div by zero, agg in WHERE", () => {
  assert.throws(() => db().query("SELECT nope FROM emp"), /unknown column/);
  assert.throws(() => db().query("SELECT * FROM ghost"), /no such table/);
  assert.throws(() => db().query("SELECT 1 / 0 AS x FROM emp"), /division by zero/);
  assert.throws(() => db().query("SELECT * FROM emp WHERE COUNT(*) > 1"), /not allowed in WHERE/);
});
