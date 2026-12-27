import { createApp } from './app';

const ctx = createApp();
const server = ctx.app.listen(ctx.config.port, () => {
  console.log(`\n  Twiggy Genie server listening on http://localhost:${ctx.config.port}`);
  console.log(`  MCP endpoint:  http://localhost:${ctx.config.port}/mcp`);
  console.log(`  Web app:       http://localhost:${ctx.config.port}\n`);
});

function shutdown() {
  server.close(() => {
    ctx.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
