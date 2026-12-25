// A stand-in mail server for tests: accepts every message on this computer and keeps it. Nothing is sent on.
import { createServer, type AddressInfo, type Socket } from "node:net";

export async function startFakeSmtp() {
  const inbox: { to: string; data: string }[] = [];
  const open = new Set<Socket>();
  const server = createServer((socket) => {
    open.add(socket);
    socket.on("close", () => open.delete(socket)).on("error", () => {});
    let buffer = "";
    let to = "";
    let data: string[] | null = null;
    const say = (line: string) => socket.write(`${line}\r\n`);
    say("220 fake ready");
    socket.on("data", (chunk) => {
      buffer += chunk;
      for (let end = buffer.indexOf("\r\n"); end >= 0; end = buffer.indexOf("\r\n")) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (data) {
          if (line !== ".") data.push(line);
          else {
            inbox.push({ to, data: data.join("\n") });
            data = null;
            say("250 kept");
          }
          continue;
        }
        const verb = line.slice(0, 4).toUpperCase();
        if (verb === "RCPT") to = /<([^>]*)>/.exec(line)?.[1] ?? "";
        if (verb === "DATA") {
          data = [];
          say("354 go on");
        } else if (verb === "QUIT") {
          say("221 bye");
          socket.end();
        } else say("250 ok");
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as AddressInfo).port,
    inbox,
    /** The newest code mailed to this address. */
    codeFor(address: string) {
      const mail = inbox.filter((m) => m.to === address).at(-1);
      return mail && /(\d{6}) is your FixFlow code/.exec(mail.data)?.[1];
    },
    async stop() {
      open.forEach((s) => s.destroy());
      await new Promise((r) => server.close(r));
    },
  };
}
