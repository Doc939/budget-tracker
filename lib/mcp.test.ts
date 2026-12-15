import test from 'node:test';
import assert from 'node:assert/strict';
import { validRedirect } from './mcp/redirect';
import { allToolDefs } from './mcp/all-tools';

test('AI connection only returns to safe addresses', () => {
  for (const ok of ['https://chatgpt.com/connector/oauth/x', 'http://localhost:3334/callback', 'http://127.0.0.1/cb', 'cursor://anysphere.cursor-mcp/oauth/callback']) assert.equal(validRedirect(ok), true, ok);
  for (const bad of ['javascript:alert(1)', 'javascript://x/%0aalert(1)', 'JaVaScRiPt://x', 'data:text/html,x', 'http://example.com/cb', 'https://user:pw@example.com/', 'https://example.com/#x', 'file:///etc', 'x', '']) assert.equal(validRedirect(bad), false, bad);
});
test('every writing AI tool offers a preview', () => {
  const names = allToolDefs.map(t => t.name); assert.equal(new Set(names).size, names.length);
  for (const t of allToolDefs) { const schema = t.inputSchema as { required?: readonly string[] }; assert.equal(!!schema.required?.includes('confirm'), !t.annotations.readOnlyHint, t.name); }
});
