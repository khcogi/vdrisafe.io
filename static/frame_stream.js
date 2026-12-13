// Fetch-based SSE supports the same bearer authentication as the JSON API.
export async function readFrames(url, { signal, onEvent }) {
  const token = localStorage.getItem('hsgd.token') || '';
  const response = await fetch(url, { signal, credentials: 'same-origin',
    headers: token ? { Authorization: 'Bearer ' + token } : {} });
  if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer = (buffer + decoder.decode(value, { stream: !done })).replace(/\r\n/g, '\n');
      let cut;
      while ((cut = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, cut); buffer = buffer.slice(cut + 2);
        const event = block.split('\n').find((x) => x.startsWith('event:'))?.slice(6).trim();
        const data = block.split('\n').filter((x) => x.startsWith('data:')).map((x) => x.slice(5).trimStart()).join('\n');
        if (event && data) onEvent(event, JSON.parse(data));
      }
      if (done) break;
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}
