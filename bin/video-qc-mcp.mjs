#!/usr/bin/env node
import { startMcpServer } from '../src/mcp-server.mjs';
import { runCli } from '../src/cli.mjs';

const args = process.argv.slice(2);

// Default to stdio MCP server when invoked with no args or --mcp (standard MCP server UX)
if (args.length === 0 || args[0] === '--mcp' || args[0] === 'serve') {
  startMcpServer();
} else {
  runCli(args).catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
}
