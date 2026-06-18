export type Value = number | string | boolean | null;

export type Expr =
  | { kind: "literal"; value: Value }
  | { kind: "column"; name: string }
  | { kind: "star" }
  | { kind: "unary"; op: "NOT" | "-"; operand: Expr }
  | { kind: "binary"; op: BinaryOp; left: Expr; right: Expr }
  | { kind: "aggregate"; func: AggFunc; arg: Expr | { kind: "star" } };

export type BinaryOp =
  | "+" | "-" | "*" | "/" | "%"
  | "=" | "!=" | "<" | "<=" | ">" | ">="
  | "AND" | "OR";

export type AggFunc = "COUNT" | "SUM" | "AVG" | "MIN" | "MAX";

export const AGG_FUNCS = new Set<string>(["COUNT", "SUM", "AVG", "MIN", "MAX"]);

export interface SelectItem {
  expr: Expr;
  alias: string; // resolved output column name (explicit AS, or derived)
}

export interface OrderKey {
  expr: Expr;
  desc: boolean;
}

export interface SelectStatement {
  columns: SelectItem[];
  distinct: boolean;
  from: string;
  where?: Expr;
  groupBy: Expr[];
  orderBy: OrderKey[];
  limit?: number;
  offset?: number;
}
