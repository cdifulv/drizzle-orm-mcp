/**
 * SQL CREATE TABLE → Drizzle ORM schema code generator.
 *
 * Parses CREATE TABLE statements (regex-based) and produces
 * TypeScript code using drizzle-orm column builders.
 */

export type Dialect = "postgresql" | "mysql" | "sqlite";

interface ColumnDef {
  name: string;
  rawType: string;
  typeArg: string | null; // e.g. "255" for varchar(255)
  notNull: boolean;
  primaryKey: boolean;
  unique: boolean;
  defaultValue: string | null;
  autoIncrement: boolean;
  references: { table: string; column: string } | null;
}

interface TableConstraint {
  type: "primary_key" | "foreign_key" | "unique";
  columns: string[];
  refTable?: string;
  refColumns?: string[];
}

interface TableDef {
  name: string;
  columns: ColumnDef[];
  constraints: TableConstraint[];
}

// ── Parsing ──────────────────────────────────────────────────────────

function stripComments(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");
}

function splitStatements(sql: string): string[] {
  const cleaned = stripComments(sql);
  const stmts: string[] = [];
  const re = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[\s\S]*?\);/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(cleaned)) !== null) {
    stmts.push(m[0]);
  }
  return stmts;
}

function parseCreateTable(stmt: string): TableDef | null {
  const headerRe = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"']?(\w+)[`"']?\s*\(/i;
  const headerMatch = headerRe.exec(stmt);
  if (!headerMatch) return null;

  const tableName = headerMatch[1];

  // Extract the body between the outer parens
  const openIdx = stmt.indexOf("(", headerMatch.index + headerMatch[0].length - 1);
  let depth = 0;
  let closeIdx = -1;
  for (let i = openIdx; i < stmt.length; i++) {
    if (stmt[i] === "(") depth++;
    else if (stmt[i] === ")") {
      depth--;
      if (depth === 0) { closeIdx = i; break; }
    }
  }
  if (closeIdx === -1) return null;

  const body = stmt.substring(openIdx + 1, closeIdx);

  // Split body by commas that are not inside parentheses
  const parts: string[] = [];
  let current = "";
  let parenDepth = 0;
  for (const ch of body) {
    if (ch === "(") parenDepth++;
    else if (ch === ")") parenDepth--;
    if (ch === "," && parenDepth === 0) {
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());

  const columns: ColumnDef[] = [];
  const constraints: TableConstraint[] = [];

  for (const part of parts) {
    const tableConstraint = parseTableConstraint(part);
    if (tableConstraint) {
      constraints.push(tableConstraint);
      continue;
    }
    const col = parseColumnDef(part);
    if (col) columns.push(col);
  }

  return { name: tableName, columns, constraints };
}

function parseTableConstraint(part: string): TableConstraint | null {
  const pkRe = /^\s*(?:CONSTRAINT\s+\w+\s+)?PRIMARY\s+KEY\s*\(([^)]+)\)/i;
  const fkRe = /^\s*(?:CONSTRAINT\s+\w+\s+)?FOREIGN\s+KEY\s*\(([^)]+)\)\s*REFERENCES\s+[`"']?(\w+)[`"']?\s*\(([^)]+)\)/i;
  const uqRe = /^\s*(?:CONSTRAINT\s+\w+\s+)?UNIQUE\s*\(([^)]+)\)/i;

  let m: RegExpMatchArray | null;

  if ((m = part.match(pkRe))) {
    return { type: "primary_key", columns: splitNames(m[1]) };
  }
  if ((m = part.match(fkRe))) {
    return {
      type: "foreign_key",
      columns: splitNames(m[1]),
      refTable: m[2],
      refColumns: splitNames(m[3]),
    };
  }
  if ((m = part.match(uqRe))) {
    return { type: "unique", columns: splitNames(m[1]) };
  }
  return null;
}

function splitNames(s: string): string[] {
  return s.split(",").map((n) => n.trim().replace(/[`"']/g, ""));
}

function parseColumnDef(part: string): ColumnDef | null {
  // column_name TYPE(args) ...constraints...
  const colRe = /^\s*[`"']?(\w+)[`"']?\s+(\w+)(?:\(([^)]*)\))?([\s\S]*)$/i;
  const m = part.match(colRe);
  if (!m) return null;

  const name = m[1];
  const rawType = m[2].toUpperCase();
  const typeArg = m[3] ?? null;
  const rest = m[4] ?? "";
  const notNull = /NOT\s+NULL/i.test(rest);
  const primaryKey = /PRIMARY\s+KEY/i.test(rest);
  const unique = /UNIQUE/i.test(rest);
  const autoIncrement =
    /AUTO_INCREMENT/i.test(rest) ||
    /AUTOINCREMENT/i.test(rest) ||
    rawType === "SERIAL" ||
    rawType === "BIGSERIAL" ||
    rawType === "SMALLSERIAL";

  let defaultValue: string | null = null;
  const defMatch = rest.match(/DEFAULT\s+('(?:[^'\\]|\\.)*'|\S+)/i);
  if (defMatch) defaultValue = defMatch[1];

  let references: { table: string; column: string } | null = null;
  const refMatch = rest.match(/REFERENCES\s+[`"']?(\w+)[`"']?\s*\([`"']?(\w+)[`"']?\)/i);
  if (refMatch) references = { table: refMatch[1], column: refMatch[2] };

  return { name, rawType, typeArg, notNull, primaryKey, unique, defaultValue, autoIncrement, references };
}

// ── Type mapping ─────────────────────────────────────────────────────

type ColBuilder = { fn: string; args?: string };

const PG_TYPE_MAP: Record<string, (typeArg: string | null) => ColBuilder> = {
  INTEGER:    () => ({ fn: "integer" }),
  INT:        () => ({ fn: "integer" }),
  INT4:       () => ({ fn: "integer" }),
  SMALLINT:   () => ({ fn: "smallint" }),
  BIGINT:     () => ({ fn: "bigint" }),
  SERIAL:     () => ({ fn: "serial" }),
  BIGSERIAL:  () => ({ fn: "bigserial" }),
  SMALLSERIAL:() => ({ fn: "smallserial" }),
  TEXT:       () => ({ fn: "text" }),
  VARCHAR:    (a) => a ? { fn: "varchar", args: `{ length: ${a} }` } : { fn: "varchar" },
  CHAR:       (a) => a ? { fn: "char", args: `{ length: ${a} }` } : { fn: "char" },
  CHARACTER:  (a) => a ? { fn: "char", args: `{ length: ${a} }` } : { fn: "char" },
  BOOLEAN:    () => ({ fn: "boolean" }),
  BOOL:       () => ({ fn: "boolean" }),
  TIMESTAMP:  () => ({ fn: "timestamp" }),
  TIMESTAMPTZ:() => ({ fn: "timestamp", args: "{ withTimezone: true }" }),
  DATE:       () => ({ fn: "date" }),
  TIME:       () => ({ fn: "time" }),
  JSONB:      () => ({ fn: "jsonb" }),
  JSON:       () => ({ fn: "json" }),
  UUID:       () => ({ fn: "uuid" }),
  NUMERIC:    (a) => a ? { fn: "numeric", args: `{ precision: ${a.split(",")[0].trim()}${a.includes(",") ? `, scale: ${a.split(",")[1].trim()}` : ""} }` } : { fn: "numeric" },
  DECIMAL:    (a) => a ? { fn: "numeric", args: `{ precision: ${a.split(",")[0].trim()}${a.includes(",") ? `, scale: ${a.split(",")[1].trim()}` : ""} }` } : { fn: "numeric" },
  REAL:       () => ({ fn: "real" }),
  FLOAT4:     () => ({ fn: "real" }),
  DOUBLE:     () => ({ fn: "doublePrecision" }),
  "DOUBLE PRECISION": () => ({ fn: "doublePrecision" }),
  FLOAT8:     () => ({ fn: "doublePrecision" }),
  INET:       () => ({ fn: "inet" }),
  CIDR:       () => ({ fn: "cidr" }),
  MACADDR:    () => ({ fn: "macaddr" }),
};

const MYSQL_TYPE_MAP: Record<string, (typeArg: string | null) => ColBuilder> = {
  INT:        () => ({ fn: "int" }),
  INTEGER:    () => ({ fn: "int" }),
  TINYINT:    () => ({ fn: "tinyint" }),
  SMALLINT:   () => ({ fn: "smallint" }),
  MEDIUMINT:  () => ({ fn: "mediumint" }),
  BIGINT:     () => ({ fn: "bigint" }),
  SERIAL:     () => ({ fn: "serial" }),
  VARCHAR:    (a) => ({ fn: "varchar", args: `{ length: ${a ?? 255} }` }),
  CHAR:       (a) => a ? { fn: "char", args: `{ length: ${a} }` } : { fn: "char" },
  TEXT:       () => ({ fn: "text" }),
  TINYTEXT:   () => ({ fn: "tinytext" }),
  MEDIUMTEXT: () => ({ fn: "mediumtext" }),
  LONGTEXT:   () => ({ fn: "longtext" }),
  BOOLEAN:    () => ({ fn: "boolean" }),
  BOOL:       () => ({ fn: "boolean" }),
  DATETIME:   () => ({ fn: "datetime" }),
  TIMESTAMP:  () => ({ fn: "timestamp" }),
  TIMESTAMPTZ:() => ({ fn: "timestamp" }),
  DATE:       () => ({ fn: "date" }),
  TIME:       () => ({ fn: "time" }),
  JSON:       () => ({ fn: "json" }),
  DECIMAL:    (a) => a ? { fn: "decimal", args: `{ precision: ${a.split(",")[0].trim()}${a.includes(",") ? `, scale: ${a.split(",")[1].trim()}` : ""} }` } : { fn: "decimal" },
  NUMERIC:    (a) => a ? { fn: "decimal", args: `{ precision: ${a.split(",")[0].trim()}${a.includes(",") ? `, scale: ${a.split(",")[1].trim()}` : ""} }` } : { fn: "decimal" },
  FLOAT:      () => ({ fn: "float" }),
  DOUBLE:     () => ({ fn: "double" }),
  REAL:       () => ({ fn: "double" }),
  ENUM:       (a) => ({ fn: "mysqlEnum", args: a ? `[${a.split(",").map((v) => v.trim()).join(", ")}]` : "[]" }),
};

const SQLITE_TYPE_MAP: Record<string, (typeArg: string | null) => ColBuilder> = {
  INTEGER:  () => ({ fn: "integer" }),
  INT:      () => ({ fn: "integer" }),
  SMALLINT: () => ({ fn: "integer" }),
  BIGINT:   () => ({ fn: "integer" }),
  TINYINT:  () => ({ fn: "integer" }),
  SERIAL:   () => ({ fn: "integer" }),
  TEXT:     () => ({ fn: "text" }),
  VARCHAR:  () => ({ fn: "text" }),
  CHAR:     () => ({ fn: "text" }),
  REAL:     () => ({ fn: "real" }),
  FLOAT:    () => ({ fn: "real" }),
  DOUBLE:   () => ({ fn: "real" }),
  BLOB:     () => ({ fn: "blob" }),
  NUMERIC:  () => ({ fn: "numeric" }),
  DECIMAL:  () => ({ fn: "numeric" }),
  BOOLEAN:  () => ({ fn: "integer" }),
  BOOL:     () => ({ fn: "integer" }),
  TIMESTAMP:() => ({ fn: "integer" }),
  TIMESTAMPTZ:() => ({ fn: "integer" }),
  DATE:     () => ({ fn: "text" }),
  DATETIME: () => ({ fn: "integer" }),
};

function typeMap(dialect: Dialect): Record<string, (a: string | null) => ColBuilder> {
  if (dialect === "mysql") return MYSQL_TYPE_MAP;
  if (dialect === "sqlite") return SQLITE_TYPE_MAP;
  return PG_TYPE_MAP;
}

function dialectPackage(dialect: Dialect): string {
  if (dialect === "mysql") return "drizzle-orm/mysql-core";
  if (dialect === "sqlite") return "drizzle-orm/sqlite-core";
  return "drizzle-orm/pg-core";
}

function tableConstructor(dialect: Dialect): string {
  if (dialect === "mysql") return "mysqlTable";
  if (dialect === "sqlite") return "sqliteTable";
  return "pgTable";
}

// ── Code generation ──────────────────────────────────────────────────

function toCamelCase(s: string): string {
  return s.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
}

function resolveColBuilder(col: ColumnDef, dialect: Dialect): ColBuilder {
  const map = typeMap(dialect);
  const mapper = map[col.rawType];
  if (mapper) return mapper(col.typeArg);
  // fallback: use the raw type lowered as-is
  return { fn: col.rawType.toLowerCase(), args: col.typeArg ?? undefined };
}

function generateTableCode(table: TableDef, dialect: Dialect): { code: string; imports: Set<string> } {
  const imports = new Set<string>();
  const tblFn = tableConstructor(dialect);
  imports.add(tblFn);

  const varName = toCamelCase(table.name);
  const lines: string[] = [];
  lines.push(`export const ${varName} = ${tblFn}("${table.name}", {`);

  for (const col of table.columns) {
    const builder = resolveColBuilder(col, dialect);
    imports.add(builder.fn);

    // Special handling for mysqlEnum: column name is first arg
    let call: string;
    if (builder.fn === "mysqlEnum") {
      call = `${builder.fn}("${col.name}", ${builder.args ?? "[]"})`;
    } else {
      call = builder.args
        ? `${builder.fn}("${col.name}", ${builder.args})`
        : `${builder.fn}("${col.name}")`;
    }

    const chains: string[] = [];
    if (col.primaryKey) chains.push(".primaryKey()");
    if (col.notNull) chains.push(".notNull()");
    if (col.unique) chains.push(".unique()");
    if (col.defaultValue !== null) chains.push(`.default(${col.defaultValue})`);
    if (col.references) {
      const refVar = toCamelCase(col.references.table);
      chains.push(`.references(() => ${refVar}.${toCamelCase(col.references.column)})`);
    }

    lines.push(`  ${toCamelCase(col.name)}: ${call}${chains.join("")},`);
  }

  // Table-level constraints → callback
  const compositeParts: string[] = [];
  for (const c of table.constraints) {
    if (c.type === "primary_key") {
      imports.add("primaryKey");
      const cols = c.columns.map((n) => `table.${toCamelCase(n)}`).join(", ");
      compositeParts.push(`  primaryKey({ columns: [${cols}] })`);
    }
    if (c.type === "unique") {
      imports.add("unique");
      const cols = c.columns.map((n) => `table.${toCamelCase(n)}`).join(", ");
      compositeParts.push(`  unique().on(${cols})`);
    }
    if (c.type === "foreign_key") {
      imports.add("foreignKey");
      const cols = c.columns.map((n) => `table.${toCamelCase(n)}`).join(", ");
      const refVar = toCamelCase(c.refTable!);
      const refCols = c.refColumns!.map((n) => `${refVar}.${toCamelCase(n)}`).join(", ");
      compositeParts.push(`  foreignKey({ columns: [${cols}], foreignColumns: [${refCols}] })`);
    }
  }

  if (compositeParts.length > 0) {
    lines.push(`}, (table) => [`);
    lines.push(compositeParts.join(",\n"));
    lines.push(`]`);
  }

  lines.push(`);`);
  return { code: lines.join("\n"), imports };
}

// ── Public API ───────────────────────────────────────────────────────

export function generateSchema(sql: string, dialect: Dialect = "postgresql"): string {
  const stmts = splitStatements(sql);
  if (stmts.length === 0) {
    return "// No CREATE TABLE statements found in the provided SQL.";
  }

  const allImports = new Set<string>();
  const tableBlocks: string[] = [];

  for (const stmt of stmts) {
    const table = parseCreateTable(stmt);
    if (!table) continue;
    const { code, imports } = generateTableCode(table, dialect);
    for (const imp of imports) allImports.add(imp);
    tableBlocks.push(code);
  }

  if (tableBlocks.length === 0) {
    return "// Could not parse any CREATE TABLE statements.";
  }

  const pkg = dialectPackage(dialect);
  const importLine = `import { ${[...allImports].sort().join(", ")} } from "${pkg}";`;

  return [importLine, "", ...tableBlocks].join("\n");
}
