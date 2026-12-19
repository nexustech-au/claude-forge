/** Lets a run reach only the hosts in ALLOW, over HTTPS. Names are looked up here, never in the run. */
import net from "node:net";

const allow = new Set((process.env.ALLOW ?? "").split(",").filter(Boolean));
net.createServer((client) => {
  client.on("error", () => client.destroy());
  client.setTimeout(900_000, () => client.destroy());
  client.once("data", (head) => {
    const m = /^CONNECT ([a-z0-9.-]+):443 HTTP\/1\.[01]\r\n/i.exec(head.toString("latin1"));
    const host = m?.[1]?.toLowerCase();
    if (!host || !allow.has(host)) {
      console.log("refused", JSON.stringify(head.toString("latin1").split("\r\n")[0]?.slice(0, 200)));
      client.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    const upstream = net.connect(443, host, () => {
      client.write("HTTP/1.1 200 OK\r\n\r\n");
      client.pipe(upstream).pipe(client);
    });
    upstream.on("error", () => client.destroy());
    client.on("close", () => upstream.destroy());
    upstream.on("close", () => client.destroy());
  });
}).listen(8888, "0.0.0.0");
process.on("SIGTERM", () => process.exit(0));
