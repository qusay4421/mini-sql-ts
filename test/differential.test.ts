import { test } from "node:test";
import assert from "node:assert/strict";
import { Database, type Row } from "../src/engine.js";

// Deterministic PRNG so a failure is reproducible from the seed.
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Mirrors executor.compare: numbers numeric, NULLs sort last under ascending.
function cmp(a: any, b: any): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a < b ? -1 : a > b ? 1 : 0;
}

test("differential: WHERE / ORDER BY / LIMIT vs JS oracle (400 cases)", () => {
  const rnd = mulberry32(12345);
  const pick = <T>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];

  for (let iter = 0; iter < 400; iter++) {
    const n = 1 + Math.floor(rnd() * 30);
    const rows: Row[] = [];
    for (let i = 0; i < n; i++) {
      rows.push({
        id: i,
        a: Math.floor(rnd() * 10),
        b: Math.floor(rnd() * 10),
      });
    }
    const d = new Database();
    d.createTable("t", rows);

    const op = pick(["<", "<=", ">", ">=", "=", "!="]);
    const k = Math.floor(rnd() * 10);
    const connector = pick(["AND", "OR"]);
    const op2 = pick(["<", ">", "="]);
    const k2 = Math.floor(rnd() * 10);
    const limit = 1 + Math.floor(rnd() * n);

    const sql =
      `SELECT id, a, b FROM t WHERE a ${op} ${k} ${connector} b ${op2} ${k2} ` +
      `ORDER BY a ASC, b DESC, id ASC LIMIT ${limit}`;

    const cmpOp = (x: number, o: string, y: number) =>
      o === "<" ? x < y : o === "<=" ? x <= y : o === ">" ? x > y :
      o === ">=" ? x >= y : o === "=" ? x === y : x !== y;

    const expected = rows
      .filter((r) => {
        const l = cmpOp(r.a as number, op, k);
        const rr = cmpOp(r.b as number, op2, k2);
        return connector === "AND" ? l && rr : l || rr;
      })
      .sort((x, y) => cmp(x.a, y.a) || -cmp(x.b, y.b) || cmp(x.id, y.id))
      .slice(0, limit)
      .map((r) => ({ id: r.id, a: r.a, b: r.b }));

    assert.deepEqual(d.query(sql), expected, `seed-derived case ${iter}: ${sql}`);
  }
});

test("differential: GROUP BY aggregates vs JS oracle (200 cases)", () => {
  const rnd = mulberry32(999);

  for (let iter = 0; iter < 200; iter++) {
    const n = 1 + Math.floor(rnd() * 40);
    const rows: Row[] = [];
    for (let i = 0; i < n; i++) {
      rows.push({
        g: Math.floor(rnd() * 4),
        v: Math.floor(rnd() * 100),
      });
    }
    const d = new Database();
    d.createTable("t", rows);

    const got = d.query(
      "SELECT g, COUNT(*) AS n, SUM(v) AS s, MIN(v) AS lo, MAX(v) AS hi FROM t GROUP BY g ORDER BY g",
    );

    const byGroup = new Map<number, number[]>();
    for (const r of rows) {
      const arr = byGroup.get(r.g as number) ?? [];
      arr.push(r.v as number);
      byGroup.set(r.g as number, arr);
    }
    const expected = [...byGroup.keys()]
      .sort((x, y) => x - y)
      .map((g) => {
        const vs = byGroup.get(g)!;
        return {
          g,
          n: vs.length,
          s: vs.reduce((a, b) => a + b, 0),
          lo: Math.min(...vs),
          hi: Math.max(...vs),
        };
      });

    assert.deepEqual(got, expected, `group case ${iter}`);
  }
});
