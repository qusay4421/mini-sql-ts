import { parse } from "./parser.js";
import { execute, QueryError, type Table } from "./executor.js";
import type { Row } from "./eval.js";

export { ParseError } from "./parser.js";
export { QueryError } from "./executor.js";
export { LexError } from "./tokenizer.js";
export type { Row } from "./eval.js";

// A tiny in-memory database: named tables of plain row objects, queried with a
// SQL subset (SELECT / WHERE / GROUP BY / aggregates / ORDER BY / LIMIT).
export class Database {
  private readonly tables = new Map<string, Table>();

  createTable(name: string, rows: Row[] = []): void {
    this.tables.set(name, { rows: rows.map((r) => ({ ...r })) });
  }

  insert(name: string, ...rows: Row[]): void {
    const t = this.tables.get(name);
    if (!t) throw new QueryError(`no such table "${name}"`);
    for (const r of rows) t.rows.push({ ...r });
  }

  query(sql: string): Row[] {
    const stmt = parse(sql);
    const table = this.tables.get(stmt.from);
    if (!table) throw new QueryError(`no such table "${stmt.from}"`);
    return execute(stmt, table);
  }
}
