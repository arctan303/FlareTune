// Test-only entry. Keep measurement local to each request. Never emit SQL,
// input values, tokens or D1 result data beyond the normal response.
import app from '../../server/src/flaretune.js';
export { YouTubeMediaRuntime } from '../../server/src/flaretune.js';

function meter(native, stats) {
  const record = result => {
    stats.q++;
    stats.read += result.meta.rows_read;
    stats.written += result.meta.rows_written;
    return result;
  };
  const wrap = statement => ({
    statement,
    bind(...args) { return wrap(statement.bind(...args)); },
    async all() { stats.calls++; return record(await statement.all()); },
    async run() { stats.calls++; return record(await statement.run()); },
    async first(column) {
      const row = (await this.all()).results[0];
      return row ? column === undefined ? row : row[column] : null;
    },
  });
  return {
    prepare: sql => wrap(native.prepare(sql)),
    async batch(statements) {
      stats.calls++;
      return (await native.batch(statements.map(s => s.statement))).map(record);
    },
  };
}

export default {
  async fetch(request, env, ctx) {
    const stats = { q: 0, calls: 0, read: 0, written: 0 };
    const response = await app.fetch(request, { ...env, DB: meter(env.DB, stats) }, ctx);
    const headers = new Headers(response.headers);
    headers.set('X-Test-D1', JSON.stringify(stats));
    return new Response(response.body, { status: response.status, headers });
  },
};
