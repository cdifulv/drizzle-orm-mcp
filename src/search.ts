/**
 * Simple text-based search utility for documentation pages.
 * Scores results by term frequency and heading matches.
 */

import type { DocPage } from "./crawler.js";

export interface SearchResult {
  page: DocPage;
  score: number;
  snippet: string;
}

/**
 * Search across doc pages using case-insensitive keyword matching.
 * Scores by term frequency, with bonuses for title/heading matches.
 */
export function searchDocs(pages: DocPage[], query: string, limit: number): SearchResult[] {
  const terms = query
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 1);

  if (terms.length === 0) return [];

  const results: SearchResult[] = [];

  for (const page of pages) {
    const contentLower = page.content.toLowerCase();
    const titleLower = page.title.toLowerCase();

    let score = 0;
    let matched = false;

    for (const term of terms) {
      // Count occurrences in content
      const contentMatches = countOccurrences(contentLower, term);
      if (contentMatches > 0) {
        matched = true;
        score += contentMatches;
      }

      // Bonus for title matches
      if (titleLower.includes(term)) {
        matched = true;
        score += 10;
      }

      // Bonus for heading matches (lines starting with #)
      const lines = contentLower.split("\n");
      for (const line of lines) {
        if (line.startsWith("#") && line.includes(term)) {
          score += 5;
        }
      }
    }

    // Bonus if all terms are present
    if (terms.every((t) => contentLower.includes(t) || titleLower.includes(t))) {
      score *= 1.5;
    }

    if (matched) {
      const snippet = extractSnippet(page.content, terms);
      results.push({ page, score, snippet });
    }
  }

  results.sort((a, b) => b.score - a.score);
  return results.slice(0, limit);
}

function countOccurrences(text: string, term: string): number {
  let count = 0;
  let pos = 0;
  while ((pos = text.indexOf(term, pos)) !== -1) {
    count++;
    pos += term.length;
  }
  return count;
}

function extractSnippet(content: string, terms: string[]): string {
  const lines = content.split("\n");
  // Find the best line containing a search term
  let bestIdx = -1;
  let bestScore = 0;

  for (let i = 0; i < lines.length; i++) {
    const lineLower = lines[i].toLowerCase();
    let lineScore = 0;
    for (const term of terms) {
      if (lineLower.includes(term)) {
        lineScore += 1;
        // Prefer heading lines
        if (lineLower.startsWith("#")) lineScore += 2;
      }
    }
    if (lineScore > bestScore) {
      bestScore = lineScore;
      bestIdx = i;
    }
  }

  if (bestIdx === -1) {
    return lines.slice(0, 3).join("\n").slice(0, 300);
  }

  // Return surrounding context
  const start = Math.max(0, bestIdx - 1);
  const end = Math.min(lines.length, bestIdx + 4);
  return lines.slice(start, end).join("\n").slice(0, 500);
}
