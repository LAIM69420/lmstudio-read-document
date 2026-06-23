import { tool, type ToolsProvider } from "@lmstudio/sdk";
import { z } from "zod";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { buildConfigSchematics } from "./configSchematics.js";

const configSchematics = buildConfigSchematics();

// ---------------------------------------------------------------------------
// Supported file extensions and their reading strategy
// ---------------------------------------------------------------------------
const TEXT_EXTENSIONS = new Set([
  ".txt", ".md", ".mdx", ".json", ".csv", ".tsv",
  ".js", ".ts", ".jsx", ".tsx", ".py", ".rs", ".go", ".rb", ".java",
  ".c", ".cpp", ".h", ".hpp", ".cs", ".swift", ".kt", ".scala",
  ".sh", ".bash", ".zsh", ".ps1", ".bat",
  ".yaml", ".yml", ".toml", ".ini", ".cfg", ".conf",
  ".xml", ".html", ".htm", ".css", ".scss", ".less",
  ".sql", ".r", ".m", ".mm", ".pl", ".pm",
  ".tex", ".bib",
]);

async function isPdf(filePath: string): Promise<boolean> {
  try {
    const fd = await fs.open(filePath, "r");
    const buf = Buffer.alloc(5);
    await fd.read(buf, 0, 5, 0);
    await fd.close();
    return buf.toString() === "%PDF-";
  } catch {
    return false;
  }
}

async function readPdfText(filePath: string): Promise<string> {
  // Dynamic import — pdf-parse is heavy; only load when needed
  const pdfParse = (await import("pdf-parse")).default;
  const dataBuffer = await fs.readFile(filePath);
  const data = await pdfParse(dataBuffer);
  return data.text;
}

// ---------------------------------------------------------------------------
// Tools provider
// ---------------------------------------------------------------------------

export const toolsProvider: ToolsProvider = async (ctl) => {
  const config = ctl.getPluginConfig(configSchematics);
  const allowedDirsRaw: string = config.get("allowedDirectories");
  const maxFileSizeKb: number = config.get("maxFileSize");
  const maxFileSizeBytes = maxFileSizeKb * 1024;

  const allowedDirs = allowedDirsRaw
    .split(",")
    .map((s) => path.resolve(s.trim()))
    .filter(Boolean);

  const readTool = tool({
    name: "read_file",
    description: [
      "Read the content of a local file. Supported formats:",
      "PDF (extracts text), CSV, JSON, Markdown, and most code/text files.",
      "Returns the full content or a specified number of lines.",
      "Use this when you need to examine code, data, or documents.",
    ].join(" "),
    parameters: {
      filePath: z.string().describe("Absolute or relative path to the file"),
      maxLines: z
        .number()
        .optional()
        .describe("Maximum lines to return (0 or omit for all)"),
    },
    async implementation({ filePath, maxLines }) {
      // --- Resolve and validate path ---------------------------------------
      const resolved = path.resolve(filePath);
      const effectiveMaxLines = maxLines ?? 0;

      // Security: restrict to allowed directories if configured
      if (allowedDirs.length > 0) {
        const inBounds = allowedDirs.some((dir) => resolved.startsWith(dir + path.sep) || resolved === dir);
        if (!inBounds) {
          return [
            `Access denied: file is outside allowed directories.`,
            `Allowed directories: ${allowedDirs.join(", ")}`,
            `Requested path: ${resolved}`,
          ].join("\n");
        }
      }

      // --- Existence and size -----------------------------------------------
      let stat: fs.Stats;
      try {
        stat = await fs.stat(resolved);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("ENOENT")) {
          return `File not found: ${filePath}`;
        }
        return `Error accessing file: ${msg}`;
      }

      if (stat.size > maxFileSizeBytes) {
        return [
          `File too large (${(stat.size / 1024).toFixed(1)} KB).`,
          `Maximum allowed: ${maxFileSizeKb} KB.`,
          `Try a smaller file or increase maxFileSize in settings.`,
        ].join(" ");
      }

      // --- Read by type -----------------------------------------------------
      try {
        const ext = path.extname(resolved).toLowerCase();

        // PDF
        if ((await isPdf(resolved)) || ext === ".pdf") {
          const text = await readPdfText(resolved);
          return trimLines(text, effectiveMaxLines);
        }

        // Text / code
        const isText =
          TEXT_EXTENSIONS.has(ext) || ext === "" || !ext;
        if (isText) {
          const content = await fs.readFile(resolved, "utf-8");
          return trimLines(content, effectiveMaxLines);
        }

        // Binary fallback
        return [
          `Unrecognized file type (extension: ${ext || "(none)"}).`,
          `Only text/code files and PDFs are supported.`,
          `Supported text extensions: ${[...TEXT_EXTENSIONS].slice(0, 30).join(", ")}...`,
        ].join("\n");
      } catch (err) {
        return `Error reading file: ${err instanceof Error ? err.message : String(err)}`;
      }
    },
  });

  return [readTool];
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function trimLines(text: string, maxLines: number): string {
  if (maxLines <= 0) return text;
  const lines = text.split("\n");
  if (lines.length <= maxLines) return text;
  const kept = lines.slice(0, maxLines);
  kept.push(`\n... (${lines.length - maxLines} more lines omitted)`);
  return kept.join("\n");
}
