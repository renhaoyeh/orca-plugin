// Stable CommonJS compatibility entry point and Custom MCP launcher.
const { start, tools } = require('./dist/server.cjs');
module.exports = { start, tools };
if (require.main === module) start().catch(error => {
  process.stderr.write(`Adobe XD MCP failed to start: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
