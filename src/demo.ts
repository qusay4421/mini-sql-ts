import { Database } from "./engine.js";

const db = new Database();
db.createTable("employees", [
  { id: 1, name: "Ana", dept: "eng", salary: 120000, manager: null },
  { id: 2, name: "Ben", dept: "eng", salary: 95000, manager: 1 },
  { id: 3, name: "Cara", dept: "sales", salary: 80000, manager: null },
  { id: 4, name: "Dan", dept: "sales", salary: 82000, manager: 3 },
  { id: 5, name: "Eli", dept: "eng", salary: 110000, manager: 1 },
]);

function show(sql: string): void {
  console.log(`\n> ${sql}`);
  console.table(db.query(sql));
}

show("SELECT name, salary FROM employees WHERE dept = 'eng' AND salary > 100000 ORDER BY salary DESC");
show("SELECT dept, COUNT(*) AS headcount, AVG(salary) AS avg_pay FROM employees GROUP BY dept ORDER BY avg_pay DESC");
// NULL manager rows are dropped here: `manager = 1` is unknown when manager is
// NULL, so three-valued logic keeps only rows that are definitely not managed by 1.
show("SELECT name, manager FROM employees WHERE manager != 1");
show("SELECT DISTINCT dept FROM employees ORDER BY dept");
