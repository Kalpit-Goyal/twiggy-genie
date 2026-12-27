import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../src/app';

const ctx = createApp({ databasePath: ':memory:', simulatorStepMs: 40, streamDelayMs: 0, seedDemo: true });
const http = ctx.app.listen(0);
const address = http.address();
const port = typeof address === 'object' && address ? address.port : 0;
const base = `http://127.0.0.1:${port}`;

async function main() {
  const tokenRes = await fetch(`${base}/api/eval/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 }),
  });
  const { token } = (await tokenRes.json()) as { token: string };
  console.log('token', Boolean(token));

  const unauth = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  console.log('unauth status', unauth.status, unauth.headers.get('www-authenticate'));

  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: 'smoke-client', version: '1.0.0' });
  await client.connect(transport);
  const tools = await client.listTools();
  console.log('tools', tools.tools.map((t) => `${t.name}${t.outputSchema ? ':out' : ':NO_OUT'}`).join(', '));
  const search = await client.callTool({
    name: 'search_restaurants',
    arguments: { min_spice_level: 3, max_price: 300, max_eta_minutes: 30, sort_by: 'rating' },
  });
  const structured = search.structuredContent as any;
  console.log('search ok', structured?.ok, 'first', structured?.restaurants?.[0]?.name, structured?.restaurants?.[0]?.top_dishes?.[0]?.name);
  const dishId = structured.restaurants[0].top_dishes[0].id;
  const added = await client.callTool({ name: 'add_to_cart', arguments: { dish_id: dishId, replace_cart: true } });
  console.log('add', (added.structuredContent as any)?.item_count);
  const bad = await client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0002', replace_cart: true } });
  console.log('diet trap', bad.isError, JSON.stringify(bad.structuredContent));
  const preview = await client.callTool({ name: 'preview_order', arguments: {} });
  console.log('preview', JSON.stringify(preview.structuredContent).slice(0, 200));
  const confId = (preview.structuredContent as any).confirmation_id;
  const noConf = await client.callTool({ name: 'place_order', arguments: { confirmation_id: 'fake' } });
  console.log('fake conf', noConf.isError, JSON.stringify(noConf.structuredContent));
  const placed = await client.callTool({ name: 'place_order', arguments: { confirmation_id: confId } });
  console.log('placed', placed.isError, (placed.structuredContent as any)?.status, (placed.structuredContent as any)?.order_id);
  const orderId = (placed.structuredContent as any).order_id;
  await new Promise((r) => setTimeout(r, 60));
  const tracked = await client.callTool({ name: 'track_order', arguments: { order_id: orderId } });
  console.log('tracked', (tracked.structuredContent as any)?.status);
  const menu = await client.callTool({ name: 'get_menu', arguments: { restaurant_id: 'R001' } });
  console.log('menu dishes', (menu.structuredContent as any)?.total_dishes, 'D0001?', (menu.structuredContent as any)?.dishes?.some((d: any) => d.id === 'D0001'));
  await client.close();
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => {
    http.close();
    ctx.close();
  });
