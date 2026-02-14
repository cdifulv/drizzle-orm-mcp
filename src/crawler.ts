/**
 * Drizzle ORM documentation fetcher.
 *
 * Fetches MDX source files directly from the drizzle-team/drizzle-orm-docs
 * GitHub repository, strips MDX syntax, and returns clean markdown.
 * Caches results locally as JSON.
 */

import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const REPO = "drizzle-team/drizzle-orm-docs";
const BRANCH = "main";
const DOCS_DIR = "src/content/docs/";
const CACHE_FILE = join(__dirname, "..", "crawled_docs.json");
const CONCURRENCY = 10;

export interface DocPage {
  url: string;
  path: string;
  title: string;
  content: string;
}

interface GitTreeEntry {
  path: string;
  type: string;
}

/**
 * Fetch the list of all .mdx files under src/content/docs/ using the Git Trees API.
 */
async function fetchFileList(): Promise<string[]> {
  const url = `https://api.github.com/repos/${REPO}/git/trees/${BRANCH}?recursive=1`;
  const response = await fetch(url, {
    headers: {
      Accept: "application/vnd.github.v3+json",
      "User-Agent": "DrizzleDocsMCP/1.0",
    },
    signal: AbortSignal.timeout(30000),
  });

  if (!response.ok) {
    throw new Error(`GitHub API error: ${response.status} ${response.statusText}`);
  }

  const data = (await response.json()) as { tree: GitTreeEntry[] };
  return data.tree
    .filter((entry) => entry.type === "blob" && entry.path.startsWith(DOCS_DIR) && entry.path.endsWith(".mdx"))
    .map((entry) => entry.path);
}

/**
 * Fetch raw file content from GitHub.
 */
async function fetchFileContent(filePath: string): Promise<string> {
  const url = `https://raw.githubusercontent.com/${REPO}/${BRANCH}/${filePath}`;
  const response = await fetch(url, {
    headers: { "User-Agent": "DrizzleDocsMCP/1.0" },
    signal: AbortSignal.timeout(30000),
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch ${filePath}: ${response.status}`);
  }

  return response.text();
}

/**
 * Parse YAML frontmatter from MDX content.
 * Returns the extracted title and slug, plus the content without frontmatter.
 */
function parseFrontmatter(raw: string): { title: string; slug: string; body: string } {
  let title = "";
  let slug = "";
  let body = raw;

  const fmMatch = raw.match(/^---\n([\s\S]*?)\n---\n/);
  if (fmMatch) {
    const fmBlock = fmMatch[1];
    body = raw.slice(fmMatch[0].length);

    const titleMatch = fmBlock.match(/^title:\s*["']?(.*?)["']?\s*$/m);
    if (titleMatch) title = titleMatch[1];

    const slugMatch = fmBlock.match(/^slug:\s*["']?(.*?)["']?\s*$/m);
    if (slugMatch) slug = slugMatch[1].replace(/^\/+|\/+$/g, "");
  }

  return { title, slug, body };
}

/**
 * Strip MDX-specific syntax from content, preserving standard markdown.
 * Carefully avoids modifying content inside fenced code blocks.
 */
function stripMdx(content: string): string {
  // Split content into code blocks and non-code blocks
  const parts: { text: string; isCode: boolean }[] = [];
  const codeBlockRegex = /^(```[^\n]*\n[\s\S]*?\n```)/gm;
  let lastIndex = 0;

  for (const match of content.matchAll(codeBlockRegex)) {
    if (match.index > lastIndex) {
      parts.push({ text: content.slice(lastIndex, match.index), isCode: false });
    }
    parts.push({ text: match[0], isCode: true });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < content.length) {
    parts.push({ text: content.slice(lastIndex), isCode: false });
  }

  // Process only non-code parts
  const processed = parts.map((part) => {
    if (part.isCode) return part.text;

    let text = part.text;

    // Remove import lines
    text = text.replace(/^import\s+.+from\s+['"].+['"];?\s*$/gm, "");

    // Remove JSX tags (self-closing and opening/closing), keep inner content
    text = text.replace(/<\/?[A-Z][A-Za-z]*(\s[^>]*)?\/?>/g, "");

    return text;
  });

  let result = processed.join("");

  // Clean up excessive blank lines
  result = result.replace(/\n{3,}/g, "\n\n");

  return result.trim();
}

/**
 * Derive the docs path from a file path.
 * e.g., "src/content/docs/select.mdx" → "select"
 *       "src/content/docs/guides/upsert.mdx" → "guides/upsert"
 */
function deriveSlugFromPath(filePath: string): string {
  return filePath
    .replace(/^src\/content\/docs\//, "")
    .replace(/\.mdx$/, "");
}

/**
 * Extract the first # heading from markdown content.
 */
function extractFirstHeading(content: string): string {
  const match = content.match(/^#\s+(.+)$/m);
  return match ? match[1].trim() : "";
}

/**
 * Process a single MDX file into a DocPage.
 */
function processFile(filePath: string, raw: string): DocPage | null {
  const { title: fmTitle, slug: fmSlug, body } = parseFrontmatter(raw);
  const content = stripMdx(body);

  if (content.length < 30) return null;

  const slug = fmSlug || deriveSlugFromPath(filePath);
  const title = fmTitle || extractFirstHeading(content) || slug;
  const docsPath = `/docs/${slug}`;

  return {
    url: `https://orm.drizzle.team${docsPath}`,
    path: docsPath,
    title,
    content,
  };
}

/**
 * Run async tasks with a concurrency limit.
 */
async function withConcurrency<T>(tasks: (() => Promise<T>)[], limit: number): Promise<T[]> {
  const results: T[] = [];
  let index = 0;

  async function worker() {
    while (index < tasks.length) {
      const i = index++;
      results[i] = await tasks[i]();
    }
  }

  const workers = Array.from({ length: Math.min(limit, tasks.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

export async function crawlDocs(useCache = true): Promise<DocPage[]> {
  if (useCache && existsSync(CACHE_FILE)) {
    console.error(`Loading cached docs from ${CACHE_FILE}`);
    const data = await readFile(CACHE_FILE, "utf-8");
    return JSON.parse(data) as DocPage[];
  }

  console.error("Fetching documentation from GitHub...");

  const filePaths = await fetchFileList();
  console.error(`Found ${filePaths.length} MDX files`);

  const tasks = filePaths.map((fp) => async () => {
    try {
      const raw = await fetchFileContent(fp);
      return { filePath: fp, raw };
    } catch (err) {
      console.error(`Error fetching ${fp}:`, err instanceof Error ? err.message : err);
      return null;
    }
  });

  const fetched = await withConcurrency(tasks, CONCURRENCY);

  const pages: DocPage[] = [];
  for (const result of fetched) {
    if (!result) continue;
    const page = processFile(result.filePath, result.raw);
    if (page) pages.push(page);
  }

  pages.sort((a, b) => a.path.localeCompare(b.path));

  console.error(`Successfully processed ${pages.length} pages`);

  await writeFile(CACHE_FILE, JSON.stringify(pages, null, 2));
  console.error(`Cached docs to ${CACHE_FILE}`);

  return pages;
}
