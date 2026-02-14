# Drizzle Docs MCP Server

An MCP (Model Context Protocol) server that provides AI models with searchable access to [Drizzle ORM](https://orm.drizzle.team) documentation. On first run it crawls the official docs site and caches the results locally for fast subsequent startups.

## Tools

### Documentation

| Tool | Description |
|---|---|
| `drizzle_search_docs` | Keyword search across all documentation pages |
| `drizzle_get_page` | Retrieve the full content of a specific docs page |
| `drizzle_list_topics` | List all available documentation topics by category |

### Code Generation

| Tool | Description |
|---|---|
| `drizzle_generate_schema` | Convert SQL `CREATE TABLE` statements into Drizzle ORM TypeScript schema code |
| `drizzle_sql_to_drizzle` | Convert SQL queries (SELECT, INSERT, UPDATE, DELETE) into Drizzle query builder code |

Both code generation tools accept a `dialect` parameter (`"postgresql"`, `"mysql"`, or `"sqlite"`) and produce output with correct imports.

#### `drizzle_generate_schema`

Parses one or more `CREATE TABLE` statements and produces the equivalent `pgTable` / `mysqlTable` / `sqliteTable` definitions with column types, constraints, and imports.

**Parameters:**
- `sql` (string) — SQL `CREATE TABLE` statement(s)
- `dialect` (enum, default `"postgresql"`) — Target database dialect

**Example input:**
```sql
CREATE TABLE users (
  id SERIAL PRIMARY KEY,
  email VARCHAR(255) NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

**Example output (postgresql):**
```ts
import { pgTable, serial, timestamp, varchar } from "drizzle-orm/pg-core";

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  email: varchar("email", { length: 255 }).notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(now()),
});
```

#### `drizzle_sql_to_drizzle`

Translates a SQL query into Drizzle ORM query builder calls, mapping operators to filter functions (`eq`, `gt`, `like`, `and`, `or`, etc.).

**Parameters:**
- `sql` (string) — A SQL query to convert
- `dialect` (enum, default `"postgresql"`) — Target database dialect
- `schema_hint` (string, optional) — Table/column context for more accurate output

**Example input:**
```sql
SELECT u.id, u.name, p.title
FROM users u
INNER JOIN posts p ON p.author_id = u.id
WHERE u.is_active = true
ORDER BY p.created_at DESC
LIMIT 10
```

**Example output:**
```ts
import { desc, eq } from "drizzle-orm";

db.select({ id: u.id, name: u.name, title: p.title })
  .from(users)
  .innerJoin(posts, eq(p.authorId, u.id))
  .where(eq(u.isActive, true))
  .orderBy(desc(p.createdAt))
  .limit(10);
```

## Prerequisites

- Node.js >= 18

## Setup

```bash
npm install
```

## Build

```bash
npm run build
```

This compiles TypeScript from `src/` into `dist/`.

## Run

**Production** (requires a build first):

```bash
npm start
```

**Development** (with hot reload via `tsx`):

```bash
npm run dev
```

The server communicates over stdio using the MCP protocol. On first launch it will crawl the Drizzle docs site and cache the pages to `crawled_docs.json` for faster subsequent starts.

## Using with Claude Code

Add the server to your MCP configuration:

```json
{
  "mcpServers": {
    "drizzle-docs": {
      "command": "node",
      "args": ["/absolute/path/to/drizzle-docs-mcp/dist/index.js"]
    }
  }
}
```

## HTTP Transport Mode

The server can also run in HTTP mode, which is useful for Docker deployments or when you want to connect over the network.

```bash
# Start in HTTP mode on port 3000
node dist/index.js --http

# Use a custom port
PORT=8080 node dist/index.js --http
```

The MCP endpoint will be available at `http://localhost:3000/mcp`.

## Docker

**Build and run:**

```bash
docker build -t drizzle-docs-mcp .
docker run -p 3000:3000 drizzle-docs-mcp
```

**Using Docker Compose:**

```bash
docker compose up
```

The MCP server will be available at `http://localhost:3000/mcp`. Other containers on the same Docker network can connect via `http://drizzle-docs-mcp:3000/mcp`.

## Scripts

| Script | Command | Description |
|---|---|---|
| `build` | `tsc` | Compile TypeScript |
| `start` | `node dist/index.js` | Run the compiled server |
| `dev` | `tsx watch src/index.ts` | Run in development mode with hot reload |
| `clean` | `rm -rf dist` | Remove build artifacts |
