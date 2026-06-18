Built a small in-memory SQL query engine in TypeScript this week. You hand it tables of plain objects and a SQL string, and it tokenizes, parses, and runs the query through a volcano-model operator pipeline (scan, filter, group, project, sort, limit).

The part I spent the most time getting right was NULL handling. SQL's NULL means "unknown," so comparisons against it return unknown rather than true/false, and WHERE only keeps rows that are definitely true. That meant implementing proper three-valued logic for AND/OR/NOT and making aggregates skip NULLs. I leaned on a seeded differential test (600 random queries checked against a plain-JS oracle) to trust the results.

Supports SELECT/WHERE/GROUP BY/aggregates/ORDER BY/LIMIT with full operator precedence. No joins yet.

https://github.com/qusay4421/mini-sql-ts
