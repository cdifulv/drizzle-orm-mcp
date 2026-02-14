#!/usr/bin/env node
/**
 * Drizzle ORM Documentation MCP Server.
 *
 * Provides search and retrieval of Drizzle ORM documentation
 * via three tools: drizzle_search_docs, drizzle_get_page, and drizzle_list_topics.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { z } from "zod";
import { crawlDocs, type DocPage } from "./crawler.js";
import { searchDocs } from "./search.js";
import { generateSchema } from "./schema-generator.js";
import { convertQuery } from "./query-converter.js";

let pages: DocPage[] = [];

function createServer() {
  const server = new McpServer({
    name: "drizzle-docs-mcp-server",
    version: "1.0.0",
  });

  // Tool 1: Search documentation
  server.registerTool(
    "drizzle_search_docs",
    {
      title: "Search Drizzle Docs",
      description: `Search Drizzle ORM documentation using keyword search.

Finds the most relevant documentation sections matching your query.
Use this when you need information about Drizzle ORM features, syntax, or APIs.

Args:
  - query (string): Search query (e.g., "how to do joins", "insert with returning")
  - limit (number): Maximum number of results to return (default 5, max 20)

Returns:
  Matching documentation sections with content, page title, URL, and relevance score.`,
      inputSchema: {
        query: z
          .string()
          .min(1, "Query must not be empty")
          .describe("Search query for Drizzle ORM documentation"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(20)
          .default(5)
          .describe("Maximum number of results to return"),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ query, limit }) => {
      const results = searchDocs(pages, query, limit);

      if (results.length === 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: "No results found for your query. Try rephrasing or use drizzle_list_topics to browse available documentation.",
            },
          ],
        };
      }

      const outputParts = [`# Search Results for: ${query}\n`];

      for (let i = 0; i < results.length; i++) {
        const { page, score, snippet } = results[i];
        outputParts.push(
          `## Result ${i + 1} (score: ${score.toFixed(1)})\n` +
            `**Page:** ${page.title}\n` +
            `**URL:** ${page.url}\n\n` +
            `${snippet}\n\n---\n`
        );
      }

      return {
        content: [{ type: "text" as const, text: outputParts.join("\n") }],
      };
    }
  );

  // Tool 2: Get a specific page
  server.registerTool(
    "drizzle_get_page",
    {
      title: "Get Drizzle Doc Page",
      description: `Retrieve the full content of a specific Drizzle ORM documentation page.

Use this when you need the complete documentation for a specific topic.

Args:
  - path (string): The documentation page path (e.g., "/docs/select", "select", "joins").
                    You can use the full path or just the topic name.

Returns:
  The complete page content in markdown format.`,
      inputSchema: {
        path: z
          .string()
          .min(1, "Path must not be empty")
          .describe('Documentation page path (e.g., "/docs/select", "select")'),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ path }) => {
      // Normalize the path
      let normalized = path.trim().replace(/^\/+|\/+$/g, "");
      if (!normalized.startsWith("docs/")) {
        normalized = `docs/${normalized}`;
      }
      normalized = `/${normalized}`;

      // Exact match
      for (const page of pages) {
        if (page.path === normalized || page.path.replace(/\/$/, "") === normalized) {
          return {
            content: [
              {
                type: "text" as const,
                text: `# ${page.title}\n\n**URL:** ${page.url}\n\n${page.content}`,
              },
            ],
          };
        }
      }

      // Partial match
      const searchTerm = normalized.split("/").pop() ?? "";
      const matches = pages.filter((p) => p.path.includes(searchTerm));

      if (matches.length === 1) {
        const page = matches[0];
        return {
          content: [
            {
              type: "text" as const,
              text: `# ${page.title}\n\n**URL:** ${page.url}\n\n${page.content}`,
            },
          ],
        };
      }

      if (matches.length > 1) {
        const list = matches.map((p) => `- **${p.title}** — \`${p.path}\``).join("\n");
        return {
          content: [
            {
              type: "text" as const,
              text: `Multiple pages match '${path}':\n\n${list}\n\nPlease specify the full path.`,
            },
          ],
        };
      }

      return {
        content: [
          {
            type: "text" as const,
            text: `Page not found: ${path}\n\nUse drizzle_list_topics to see all available documentation pages.`,
          },
        ],
      };
    }
  );

  // Tool 3: List all topics
  server.registerTool(
    "drizzle_list_topics",
    {
      title: "List Drizzle Doc Topics",
      description: `List all available Drizzle ORM documentation topics and pages.

Returns a list of all indexed documentation pages with their titles and URLs.
Use this to discover what documentation is available before searching or fetching specific pages.

Returns:
  A formatted list of all available documentation topics grouped by category.`,
      inputSchema: {},
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      if (pages.length === 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: "No documentation pages loaded. The server may need to recrawl.",
            },
          ],
        };
      }

      const outputParts = ["# Drizzle ORM Documentation Topics\n"];
      outputParts.push(`Total pages: ${pages.length}\n`);

      // Group by path prefix
      const groups = new Map<string, DocPage[]>();
      const sorted = [...pages].sort((a, b) => a.path.localeCompare(b.path));

      for (const page of sorted) {
        const parts = page.path.replace(/^\//, "").split("/");
        const group = parts.length >= 3 ? parts[1] : "general";
        if (!groups.has(group)) groups.set(group, []);
        groups.get(group)!.push(page);
      }

      const sortedGroups = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));

      for (const [groupName, groupPages] of sortedGroups) {
        const title = groupName.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
        outputParts.push(`\n## ${title}\n`);
        for (const page of groupPages) {
          outputParts.push(`- **${page.title}** — \`${page.path}\``);
        }
      }

      outputParts.push(
        "\n\nUse `drizzle_get_page(path)` to read a specific page, " +
          "or `drizzle_search_docs(query)` to search across all documentation."
      );

      return {
        content: [{ type: "text" as const, text: outputParts.join("\n") }],
      };
    }
  );

  // Tool 4: Generate Drizzle schema from SQL CREATE TABLE
  server.registerTool(
    "drizzle_generate_schema",
    {
      title: "Generate Drizzle Schema",
      description: `Convert SQL CREATE TABLE statements into Drizzle ORM TypeScript schema code.

Parses one or more CREATE TABLE statements and produces the equivalent Drizzle ORM
table definitions with correct imports, column types, and constraints.

Args:
  - sql (string): One or more SQL CREATE TABLE statements
  - dialect (enum): Target database dialect — "postgresql", "mysql", or "sqlite" (default "postgresql")

Returns:
  TypeScript code using drizzle-orm column builders with proper imports.`,
      inputSchema: {
        sql: z
          .string()
          .min(1, "SQL must not be empty")
          .describe("SQL CREATE TABLE statement(s)"),
        dialect: z
          .enum(["postgresql", "mysql", "sqlite"])
          .default("postgresql")
          .describe('Database dialect (default "postgresql")'),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ sql, dialect }) => {
      const code = generateSchema(sql, dialect);
      return {
        content: [{ type: "text" as const, text: code }],
      };
    }
  );

  // Tool 5: Convert SQL queries to Drizzle query builder code
  server.registerTool(
    "drizzle_sql_to_drizzle",
    {
      title: "SQL to Drizzle Query",
      description: `Convert a SQL query (SELECT, INSERT, UPDATE, DELETE) into Drizzle ORM query builder code.

Translates SQL syntax into the equivalent Drizzle ORM API calls, including
filters (eq, gt, like, etc.), joins, ordering, grouping, and more.

Args:
  - sql (string): A SQL query to convert
  - dialect (enum): Target database dialect — "postgresql", "mysql", or "sqlite" (default "postgresql")
  - schema_hint (string, optional): Table/column context to help produce more accurate code

Returns:
  TypeScript code using the Drizzle query builder API with noted imports.`,
      inputSchema: {
        sql: z
          .string()
          .min(1, "SQL must not be empty")
          .describe("SQL query to convert to Drizzle ORM code"),
        dialect: z
          .enum(["postgresql", "mysql", "sqlite"])
          .default("postgresql")
          .describe('Database dialect (default "postgresql")'),
        schema_hint: z
          .string()
          .optional()
          .describe("Optional table/column context for more accurate output"),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ sql, dialect, schema_hint }) => {
      const code = convertQuery(sql, dialect, schema_hint);
      return {
        content: [{ type: "text" as const, text: code }],
      };
    }
  );

  return server;
}

// Main
async function main(): Promise<void> {
  console.error("Starting Drizzle Docs MCP Server...");

  // Load or crawl docs
  pages = await crawlDocs(true);
  console.error(`Loaded ${pages.length} documentation pages`);

  const useHttp = process.argv.includes("--http") || !!process.env.PORT;

  if (useHttp) {
    const port = parseInt(process.env.PORT || "3000", 10);
    const host = "0.0.0.0";

    const app = createMcpExpressApp({ host });

    app.all("/mcp", async (req, res) => {
      const server = createServer();
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    });

    app.listen(port, host, () => {
      console.error(`Drizzle Docs MCP Server listening on http://${host}:${port}/mcp`);
    });
  } else {
    const server = createServer();
    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error("Drizzle Docs MCP Server running via stdio");
  }
}

main().catch((error) => {
  console.error("Server error:", error);
  process.exit(1);
});
