export function createSseChannel() {
  const sseClients = new Set();

  function sseBroadcast(type, payload) {
    const msg = `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of sseClients) {
      if (res.writableEnded || res.destroyed) {
        sseClients.delete(res);
        continue;
      }
      try {
        res.write(msg);
      } catch {
        sseClients.delete(res);
      }
    }
  }

  function sseHandler(req, res) {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    res.write(`event: hello\ndata: {"ok":true}\n\n`);
    sseClients.add(res);
    req.on("close", () => sseClients.delete(res));
  }

  return { sseBroadcast, sseHandler, sseClients };
}
