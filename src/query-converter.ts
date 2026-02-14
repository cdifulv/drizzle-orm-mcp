/**
 * SQL query → Drizzle ORM query builder code converter.
 *
 * Supports SELECT, INSERT, UPDATE, DELETE with common clauses.
 */

import type { Dialect } from "./schema-generator.js";

// ── Helpers ──────────────────────────────────────────────────────────

function toCamelCase(s: string): string {
  return s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
}

function stripQuotes(s: string): string {
  return s.replace(/[`"']/g, "").trim();
}

function stripComments(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");
}

/** Split a token list respecting parentheses */
function splitTopLevel(s: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  const sepUpper = sep.toUpperCase();
  const upper = s.toUpperCase();

  for (let i = 0; i < s.length; i++) {
    if (s[i] === "(") depth++;
    else if (s[i] === ")") depth--;
    if (depth === 0 && upper.startsWith(sepUpper, i) &&
        (i === 0 || /\s/.test(s[i - 1])) &&
        (i + sepUpper.length >= s.length || /\s/.test(s[i + sepUpper.length]))) {
      parts.push(current.trim());
      current = "";
      i += sepUpper.length - 1;
    } else {
      current += s[i];
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

// ── Operator mapping ─────────────────────────────────────────────────

function parseCondition(expr: string): string {
  expr = expr.trim();

  // AND / OR at top level
  const andParts = splitTopLevel(expr, "AND");
  if (andParts.length > 1) {
    return `and(${andParts.map(parseCondition).join(", ")})`;
  }
  const orParts = splitTopLevel(expr, "OR");
  if (orParts.length > 1) {
    return `or(${orParts.map(parseCondition).join(", ")})`;
  }

  // NOT
  if (/^\s*NOT\s+/i.test(expr)) {
    return `not(${parseCondition(expr.replace(/^\s*NOT\s+/i, ""))})`;
  }

  // IS NULL / IS NOT NULL
  const isNullMatch = expr.match(/^(.+?)\s+IS\s+NOT\s+NULL$/i);
  if (isNullMatch) return `isNotNull(${colRef(isNullMatch[1].trim())})`;
  const isNull2 = expr.match(/^(.+?)\s+IS\s+NULL$/i);
  if (isNull2) return `isNull(${colRef(isNull2[1].trim())})`;

  // IN
  const inMatch = expr.match(/^(.+?)\s+IN\s*\((.+)\)$/i);
  if (inMatch) return `inArray(${colRef(inMatch[1].trim())}, [${inMatch[2].trim()}])`;

  // NOT IN
  const notInMatch = expr.match(/^(.+?)\s+NOT\s+IN\s*\((.+)\)$/i);
  if (notInMatch) return `notInArray(${colRef(notInMatch[1].trim())}, [${notInMatch[2].trim()}])`;

  // BETWEEN
  const betweenMatch = expr.match(/^(.+?)\s+BETWEEN\s+(.+?)\s+AND\s+(.+)$/i);
  if (betweenMatch) return `between(${colRef(betweenMatch[1].trim())}, ${betweenMatch[2].trim()}, ${betweenMatch[3].trim()})`;

  // LIKE / ILIKE / NOT LIKE
  const likeMatch = expr.match(/^(.+?)\s+(NOT\s+)?(?:(I)?LIKE)\s+(.+)$/i);
  if (likeMatch) {
    const fn = likeMatch[2] ? "notLike" : (likeMatch[3] ? "ilike" : "like");
    return `${fn}(${colRef(likeMatch[1].trim())}, ${likeMatch[4].trim()})`;
  }

  // Comparison operators
  const cmpMatch = expr.match(/^(.+?)\s*(!=|<>|<=|>=|<|>|=)\s*(.+)$/);
  if (cmpMatch) {
    const [, left, op, right] = cmpMatch;
    const fnMap: Record<string, string> = {
      "=": "eq", "!=": "ne", "<>": "ne",
      "<": "lt", ">": "gt", "<=": "lte", ">=": "gte",
    };
    return `${fnMap[op] ?? "eq"}(${colRef(left.trim())}, ${valueLiteral(right.trim())})`;
  }

  return `/* ${expr} */`;
}

function colRef(s: string): string {
  s = stripQuotes(s);
  if (s.includes(".")) {
    const [table, col] = s.split(".");
    return `${toCamelCase(stripQuotes(table))}.${toCamelCase(stripQuotes(col))}`;
  }
  return toCamelCase(s);
}

function valueLiteral(s: string): string {
  s = s.trim();
  if (/^\d+$/.test(s)) return s;
  if (/^\d+\.\d+$/.test(s)) return s;
  if (/^'.*'$/.test(s)) return s;
  if (/^true$/i.test(s)) return "true";
  if (/^false$/i.test(s)) return "false";
  if (/^null$/i.test(s)) return "null";
  // Probably a column reference
  return colRef(s);
}

// ── Query identification ─────────────────────────────────────────────

type QueryType = "select" | "insert" | "update" | "delete";

function identifyQuery(sql: string): QueryType | null {
  const trimmed = sql.trim().toUpperCase();
  if (trimmed.startsWith("SELECT") || trimmed.startsWith("WITH")) return "select";
  if (trimmed.startsWith("INSERT")) return "insert";
  if (trimmed.startsWith("UPDATE")) return "update";
  if (trimmed.startsWith("DELETE")) return "delete";
  return null;
}

// ── Clause extraction helpers ────────────────────────────────────────

function extractBetween(sql: string, startKw: string, endKws: string[]): string | null {
  const upper = sql.toUpperCase();
  const startIdx = findKeyword(upper, startKw);
  if (startIdx === -1) return null;

  const afterStart = startIdx + startKw.length;
  let endIdx = sql.length;

  for (const kw of endKws) {
    const idx = findKeyword(upper, kw, afterStart);
    if (idx !== -1 && idx < endIdx) endIdx = idx;
  }

  return sql.substring(afterStart, endIdx).trim();
}

/** Find a keyword at word boundary */
function findKeyword(upper: string, kw: string, from = 0): number {
  const kwUpper = kw.toUpperCase();
  let idx = from;
  while (true) {
    idx = upper.indexOf(kwUpper, idx);
    if (idx === -1) return -1;
    const before = idx === 0 || /[\s,(]/.test(upper[idx - 1]);
    const after = idx + kwUpper.length >= upper.length || /[\s,)]/.test(upper[idx + kwUpper.length]);
    if (before && after) return idx;
    idx += 1;
  }
}

function extractReturning(sql: string): string | null {
  return extractBetween(sql, "RETURNING", []);
}

// ── SELECT converter ─────────────────────────────────────────────────

function convertSelect(sql: string): { code: string; imports: Set<string> } {
  const imports = new Set<string>();
  // Columns
  const colsPart = extractBetween(sql, "SELECT", ["FROM"]) ?? "*";
  const distinct = /^\s*DISTINCT\s+/i.test(colsPart);

  // FROM
  const fromPart = extractBetween(sql, "FROM", ["WHERE", "JOIN", "INNER JOIN", "LEFT JOIN",
    "RIGHT JOIN", "FULL JOIN", "GROUP BY", "HAVING", "ORDER BY", "LIMIT", "OFFSET"]);
  const tableName = fromPart ? stripQuotes(fromPart.split(/\s+/)[0]) : "table";
  const tableVar = toCamelCase(tableName);

  const lines: string[] = [];

  // Select columns
  const cleanCols = distinct ? colsPart.replace(/^\s*DISTINCT\s+/i, "").trim() : colsPart.trim();
  if (cleanCols === "*") {
    lines.push(`db.select()`);
  } else {
    const selectFields = cleanCols.split(",").map((c) => {
      const aliasMatch = c.trim().match(/^(.+?)\s+(?:AS\s+)?(\w+)$/i);
      if (aliasMatch) {
        const expr = colRef(aliasMatch[1].trim());
        return `  ${toCamelCase(stripQuotes(aliasMatch[2]))}: ${expr}`;
      }
      const ref = colRef(c.trim());
      return `  ${ref.split(".").pop()}: ${ref}`;
    });
    lines.push(`db.select({`);
    lines.push(selectFields.join(",\n"));
    lines.push(`})`);
  }

  lines.push(`  .from(${tableVar})`);

  // JOINs
  const joinTypes = [
    { kw: "INNER JOIN", fn: "innerJoin" },
    { kw: "LEFT JOIN", fn: "leftJoin" },
    { kw: "RIGHT JOIN", fn: "rightJoin" },
    { kw: "FULL JOIN", fn: "fullJoin" },
    { kw: "JOIN", fn: "innerJoin" },
  ];
  const upper = sql.toUpperCase();
  for (const { kw, fn } of joinTypes) {
    let searchFrom = 0;
    while (true) {
      // Avoid matching "LEFT JOIN" when searching for "JOIN"
      const idx = findKeyword(upper, kw, searchFrom);
      if (idx === -1) break;
      if (kw === "JOIN") {
        // skip if preceded by LEFT/RIGHT/INNER/FULL
        const before = upper.substring(Math.max(0, idx - 10), idx).trim();
        if (/(?:LEFT|RIGHT|INNER|FULL|CROSS)$/.test(before)) {
          searchFrom = idx + kw.length;
          continue;
        }
      }
      const joinEndKws = ["WHERE", "GROUP BY", "HAVING", "ORDER BY", "LIMIT", "OFFSET",
        "JOIN", "INNER JOIN", "LEFT JOIN", "RIGHT JOIN", "FULL JOIN"];
      const joinClause = extractBetween(sql, kw, joinEndKws);
      if (joinClause) {
        const onMatch = joinClause.match(/^(\S+)(?:\s+(?:AS\s+)?\w+)?\s+ON\s+(.+)$/i);
        if (onMatch) {
          const joinTable = toCamelCase(stripQuotes(onMatch[1]));
          const cond = parseCondition(onMatch[2]);
          collectFilterImports(cond, imports);
          lines.push(`  .${fn}(${joinTable}, ${cond})`);
        }
      }
      searchFrom = idx + kw.length;
    }
  }

  // WHERE
  const wherePart = extractBetween(sql, "WHERE", ["GROUP BY", "HAVING", "ORDER BY", "LIMIT", "OFFSET"]);
  if (wherePart) {
    const cond = parseCondition(wherePart);
    collectFilterImports(cond, imports);
    lines.push(`  .where(${cond})`);
  }

  // GROUP BY
  const groupPart = extractBetween(sql, "GROUP BY", ["HAVING", "ORDER BY", "LIMIT", "OFFSET"]);
  if (groupPart) {
    const cols = groupPart.split(",").map((c) => colRef(c.trim())).join(", ");
    lines.push(`  .groupBy(${cols})`);
  }

  // HAVING
  const havingPart = extractBetween(sql, "HAVING", ["ORDER BY", "LIMIT", "OFFSET"]);
  if (havingPart) {
    const cond = parseCondition(havingPart);
    collectFilterImports(cond, imports);
    lines.push(`  .having(${cond})`);
  }

  // ORDER BY
  const orderPart = extractBetween(sql, "ORDER BY", ["LIMIT", "OFFSET"]);
  if (orderPart) {
    const orderCols = orderPart.split(",").map((c) => {
      const parts = c.trim().split(/\s+/);
      const col = colRef(parts[0]);
      const dir = parts[1]?.toUpperCase() === "DESC" ? "desc" : "asc";
      imports.add(dir);
      return `${dir}(${col})`;
    });
    lines.push(`  .orderBy(${orderCols.join(", ")})`);
  }

  // LIMIT
  const limitPart = extractBetween(sql, "LIMIT", ["OFFSET"]);
  if (limitPart) lines.push(`  .limit(${limitPart.trim()})`);

  // OFFSET
  const offsetPart = extractBetween(sql, "OFFSET", []);
  if (offsetPart) lines.push(`  .offset(${offsetPart.trim()})`);

  return { code: lines.join("\n") + ";", imports };
}

// ── INSERT converter ─────────────────────────────────────────────────

function convertInsert(sql: string): { code: string; imports: Set<string> } {
  const imports = new Set<string>();

  const intoMatch = sql.match(/INSERT\s+INTO\s+[`"']?(\w+)[`"']?\s*/i);
  const tableName = intoMatch ? intoMatch[1] : "table";
  const tableVar = toCamelCase(tableName);

  // Extract column names if present
  const colsMatch = sql.match(/INSERT\s+INTO\s+\S+\s*\(([^)]+)\)\s*VALUES/i);
  const columns = colsMatch
    ? colsMatch[1].split(",").map((c) => toCamelCase(stripQuotes(c.trim())))
    : null;

  // Extract VALUES
  const valuesSection = extractBetween(sql, "VALUES", ["RETURNING", "ON"]);
  const valueRows: string[][] = [];
  if (valuesSection) {
    const rowRe = /\(([^)]+)\)/g;
    let m: RegExpExecArray | null;
    while ((m = rowRe.exec(valuesSection)) !== null) {
      valueRows.push(m[1].split(",").map((v) => v.trim()));
    }
  }

  const lines: string[] = [];
  lines.push(`db.insert(${tableVar})`);

  if (valueRows.length === 1 && columns) {
    const obj = columns.map((c, i) => `    ${c}: ${valueRows[0][i] ?? "null"}`).join(",\n");
    lines.push(`  .values({\n${obj}\n  })`);
  } else if (valueRows.length > 1 && columns) {
    const objs = valueRows.map((row) => {
      const obj = columns.map((c, i) => `    ${c}: ${row[i] ?? "null"}`).join(",\n");
      return `  {\n${obj}\n  }`;
    });
    lines.push(`  .values([\n${objs.join(",\n")}\n  ])`);
  } else if (valueRows.length > 0) {
    lines.push(`  .values(/* provide values object */)`);
  }

  const returning = extractReturning(sql);
  if (returning) lines.push(`  .returning()`);

  return { code: lines.join("\n") + ";", imports };
}

// ── UPDATE converter ─────────────────────────────────────────────────

function convertUpdate(sql: string): { code: string; imports: Set<string> } {
  const imports = new Set<string>();

  const tableMatch = sql.match(/UPDATE\s+[`"']?(\w+)[`"']?\s+SET/i);
  const tableName = tableMatch ? tableMatch[1] : "table";
  const tableVar = toCamelCase(tableName);

  const setPart = extractBetween(sql, "SET", ["WHERE", "RETURNING"]);
  const wherePart = extractBetween(sql, "WHERE", ["RETURNING"]);
  const returning = extractReturning(sql);

  const lines: string[] = [];
  lines.push(`db.update(${tableVar})`);

  if (setPart) {
    const assignments = setPart.split(",").map((a) => {
      const [col, ...rest] = a.split("=");
      return `    ${toCamelCase(stripQuotes(col.trim()))}: ${rest.join("=").trim()}`;
    });
    lines.push(`  .set({\n${assignments.join(",\n")}\n  })`);
  }

  if (wherePart) {
    const cond = parseCondition(wherePart);
    collectFilterImports(cond, imports);
    lines.push(`  .where(${cond})`);
  }

  if (returning) lines.push(`  .returning()`);

  return { code: lines.join("\n") + ";", imports };
}

// ── DELETE converter ─────────────────────────────────────────────────

function convertDelete(sql: string): { code: string; imports: Set<string> } {
  const imports = new Set<string>();

  const tableMatch = sql.match(/DELETE\s+FROM\s+[`"']?(\w+)[`"']?\s*/i);
  const tableName = tableMatch ? tableMatch[1] : "table";
  const tableVar = toCamelCase(tableName);

  const wherePart = extractBetween(sql, "WHERE", ["RETURNING"]);
  const returning = extractReturning(sql);

  const lines: string[] = [];
  lines.push(`db.delete(${tableVar})`);

  if (wherePart) {
    const cond = parseCondition(wherePart);
    collectFilterImports(cond, imports);
    lines.push(`  .where(${cond})`);
  }

  if (returning) lines.push(`  .returning()`);

  return { code: lines.join("\n") + ";", imports };
}

// ── Import collection ────────────────────────────────────────────────

const FILTER_FNS = new Set([
  "eq", "ne", "gt", "gte", "lt", "lte", "like", "notLike", "ilike",
  "isNull", "isNotNull", "inArray", "notInArray", "between",
  "and", "or", "not", "asc", "desc",
]);

function collectFilterImports(code: string, imports: Set<string>): void {
  for (const fn of FILTER_FNS) {
    // Match function name followed by (
    const re = new RegExp(`\\b${fn}\\s*\\(`, "g");
    if (re.test(code)) imports.add(fn);
  }
}

// ── Public API ───────────────────────────────────────────────────────

export function convertQuery(
  sql: string,
  dialect: Dialect = "postgresql",
  schemaHint?: string,
): string {
  const cleaned = stripComments(sql).trim().replace(/;\s*$/, "");
  const queryType = identifyQuery(cleaned);

  if (!queryType) {
    return "// Could not identify query type. Supported: SELECT, INSERT, UPDATE, DELETE.";
  }

  let result: { code: string; imports: Set<string> };

  switch (queryType) {
    case "select":
      result = convertSelect(cleaned);
      break;
    case "insert":
      result = convertInsert(cleaned);
      break;
    case "update":
      result = convertUpdate(cleaned);
      break;
    case "delete":
      result = convertDelete(cleaned);
      break;
  }

  const drizzleImports = [...result.imports].filter((i) => FILTER_FNS.has(i)).sort();
  const importLines: string[] = [];
  if (drizzleImports.length > 0) {
    importLines.push(`import { ${drizzleImports.join(", ")} } from "drizzle-orm";`);
  }

  const output = [...importLines];
  output.push(`// Dialect: ${dialect}`);
  if (schemaHint) {
    output.push(`// Schema context: ${schemaHint}`);
  }
  output.push("");
  output.push(result.code);

  return output.join("\n");
}
