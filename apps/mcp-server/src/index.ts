import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import mysql from "mysql2/promise";
import dotenv from "dotenv";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Try resolving .env path from multiple potential locations for robustness
const possibleEnvPaths = [
  path.resolve(__dirname, "../../../apps/api/.env"),
  path.resolve(__dirname, "../../api/.env"),
  path.resolve(process.cwd(), "apps/api/.env"),
  path.resolve(process.cwd(), "../api/.env"),
  path.resolve(process.cwd(), ".env"),
];

let envLoaded = false;
for (const envPath of possibleEnvPaths) {
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath });
    console.error(`Loaded environment from: ${envPath}`);
    envLoaded = true;
    break;
  }
}

if (!envLoaded) {
  console.error("Warning: Could not find apps/api/.env in standard locations. Relying on existing process environment variables.");
}

// Prefer a dedicated read-only connection string. MCP_DATABASE_URL should point
// at a MySQL user that only has SELECT on the tables it needs (see README).
const databaseUrl = process.env.MCP_DATABASE_URL || process.env.DATABASE_URL;

if (!databaseUrl) {
  console.error("Error: MCP_DATABASE_URL / DATABASE_URL not found in environment or apps/api/.env");
  process.exit(1);
}

if (!process.env.MCP_DATABASE_URL) {
  console.error(
    "Warning: MCP_DATABASE_URL is not set — falling back to the app's DATABASE_URL. " +
      "Set MCP_DATABASE_URL to a SELECT-only MySQL user."
  );
}

/** Per-statement time limit (ms) enforced by MySQL for SELECTs. */
const MAX_EXECUTION_TIME_MS = Number(process.env.MCP_MAX_EXECUTION_TIME_MS) || 10_000;
/** Max rows returned to the client per query. */
const MAX_RESULT_ROWS = 1000;

// Create connection pool
const pool = mysql.createPool({
  uri: databaseUrl,
  connectionLimit: 5,
  multipleStatements: false,
  enableKeepAlive: true,
  keepAliveInitialDelay: 10000,
});

const server = new Server(
  {
    name: "csyfin-db-reader",
    version: "1.0.0",
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

// Register list tools
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: "query_select",
        description: "Run a read-only SELECT query on the csyfinproj MySQL database to retrieve data. Note: Only SELECT queries are permitted.",
        inputSchema: {
          type: "object",
          properties: {
            sql: {
              type: "string",
              description: "The SQL SELECT statement to execute. Must be read-only.",
            },
          },
          required: ["sql"],
        },
      },
    ],
  };
});

/**
 * Columns that must never be returned (credentials / national ID / link codes).
 * Queries naming them are rejected, and result rows are redacted as a second
 * layer (e.g. for SELECT *). The real protection is a DB user without access
 * to these columns — see README.
 */
const SENSITIVE_COLUMN_RE =
  /\b(password_hash|passwordhash|id_card_number|idcardnumber|line_link_code|linelinkcode)\b/i;
const SENSITIVE_COLUMN_NAMES = new Set([
  "password_hash",
  "passwordhash",
  "id_card_number",
  "idcardnumber",
  "line_link_code",
  "linelinkcode",
]);

/** Functions that can stall the server or read server files. */
const DANGEROUS_FUNCTION_RE =
  /\b(sleep|benchmark|load_file|get_lock|release_lock|release_all_locks)\s*\(/i;

/**
 * Checks if a SQL statement is safe and read-only.
 * Only allows SELECT, SHOW, DESCRIBE, EXPLAIN, WITH.
 * Strictly blocks modifying statements and administrative functions.
 *
 * This is a first filter only: queries are additionally executed inside a
 * READ ONLY transaction that is always rolled back.
 */
export function isSafeSelectQuery(sql: string): boolean {
  if (typeof sql !== "string") return false;

  // MySQL executes the body of "/*! ... */" (and "/*!50000 ... */") comments,
  // and "/*+ ... */" carries optimizer hints — never strip these, reject them.
  if (/\/\*\s*[!+]/.test(sql)) return false;

  // Checks that must hold even for text inside comments or strings
  // (over-blocking is preferred to letting something through).
  if (SENSITIVE_COLUMN_RE.test(sql)) return false;
  if (DANGEROUS_FUNCTION_RE.test(sql)) return false;

  // Remove comments (inline --, # and block /* */ comments)
  const cleanSql = sql
    .replace(/--.*$/gm, "")
    .replace(/#.*$/gm, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .trim();

  if (!cleanSql) return false;

  // Split by semicolon to analyze individual statements
  const statements = cleanSql
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  if (statements.length === 0) return false;

  // Each statement must start with SELECT, SHOW, DESCRIBE, DESC, EXPLAIN, WITH
  const allowedStartRegex = /^(select|show|describe|desc|explain|with)\b/i;

  // Standalone keywords that modify database structure/data or escape queries
  const restrictedKeywords = /\b(insert|update|delete|drop|alter|truncate|create|replace|grant|revoke|rename|call|execute|prepare|set|lock|unlock|into\s+outfile|into\s+dumpfile|load\s+data|handler)\b/i;

  // Keywords are also checked on the raw text, so nothing can hide inside a
  // comment that the stripping above mis-parsed (e.g. "/*" inside a string).
  if (restrictedKeywords.test(sql)) return false;

  for (const stmt of statements) {
    if (!allowedStartRegex.test(stmt)) {
      return false;
    }
    if (restrictedKeywords.test(stmt)) {
      return false;
    }
  }

  return true;
}

/** Drop sensitive columns from result rows (defence in depth for SELECT *). */
function redactRows(rows: unknown): unknown {
  if (!Array.isArray(rows)) return rows;
  return rows.map((row) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) return row;
    const clean: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(row as Record<string, unknown>)) {
      if (SENSITIVE_COLUMN_NAMES.has(key.toLowerCase())) continue;
      clean[key] = value;
    }
    return clean;
  });
}

/**
 * Run one query on a single connection inside a READ ONLY transaction with a
 * MySQL-enforced time limit; the transaction is always rolled back.
 */
export async function runReadOnlyQuery(sql: string): Promise<unknown> {
  const conn = await pool.getConnection();
  let healthy = false;
  try {
    await conn.query(`SET SESSION max_execution_time = ${Math.floor(MAX_EXECUTION_TIME_MS)}`);
    await conn.query("START TRANSACTION READ ONLY");
    try {
      const [rows] = await conn.query({ sql, timeout: MAX_EXECUTION_TIME_MS + 5_000 });
      return rows;
    } finally {
      await conn.query("ROLLBACK");
      healthy = true;
    }
  } finally {
    // If ROLLBACK did not complete the connection may still hold an open
    // transaction (or have timed out client-side): never return it to the pool.
    if (healthy) {
      conn.release();
    } else {
      conn.destroy();
    }
  }
}

// Register tool execution handler
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  if (name !== "query_select") {
    throw new Error(`Tool not found: ${name}`);
  }

  const sql = String(args?.sql || "").trim();

  if (!isSafeSelectQuery(sql)) {
    return {
      content: [
        {
          type: "text",
          text: "Error: Only read-only queries (SELECT, SHOW, DESCRIBE, EXPLAIN, WITH) are allowed. Modifying operations are strictly blocked.",
        },
      ],
      isError: true,
    };
  }

  try {
    const rows = redactRows(await runReadOnlyQuery(sql));
    let note = "";
    let output = rows;
    if (Array.isArray(rows) && rows.length > MAX_RESULT_ROWS) {
      output = rows.slice(0, MAX_RESULT_ROWS);
      note = `\n\n(Truncated: showing first ${MAX_RESULT_ROWS} of ${rows.length} rows. Add a LIMIT.)`;
    }
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(output, null, 2) + note,
        },
      ],
    };
  } catch (error: any) {
    return {
      content: [
        {
          type: "text",
          text: `Database Error: ${error.message}`,
        },
      ],
      isError: true,
    };
  }
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("CSY Fin DB Reader MCP Server running on stdio");
}

// Only start the server when run directly, not when imported for testing
if (process.argv[1] && (process.argv[1].endsWith("index.ts") || process.argv[1].endsWith("index.js"))) {
  main().catch((err) => {
    console.error("Fatal error starting server:", err);
    process.exit(1);
  });
}
