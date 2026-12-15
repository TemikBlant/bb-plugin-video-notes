import { spawn } from "node:child_process";
import { mkdtempSync, rmdir } from "node:fs";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { BbPluginApi } from "@get-bb/plugin-sdk";

export default function videoNotes(bb: BbPluginApi) {
  if (process.platform !== "darwin") return;
  bb.http.experimental_websocket("/camera", ({ headers }) => {
    const origin = new URL(bb.server.loopbackBaseUrl);
    const allowed = headers.get("origin") === origin.origin && headers.get("host") === origin.host;
    let camera: Socket | undefined;
    let closed = false;
    let timer: NodeJS.Timeout;
    const pipe = createServer();
    function finish() {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      camera?.destroy();
      if (pipe.listening) pipe.close();
    }

    return {
      async onOpen(client) {
        if (!allowed) return client.close(1008, "local");
        const stop = (reason: string) => {
          if (closed) return;
          finish();
          client.close(4000, reason);
        };
        try {
          const { plugins } = await bb.sdk.plugins.list();
          if (closed) return;
          const root = plugins.find(plugin => plugin.id === bb.pluginId)?.rootDir;
          if (!root) return stop("missing");
          const dir = mkdtempSync("/tmp/bb-video-");
          const path = join(dir, "camera.sock");
          const clean = () => rmdir(dir, error => {
            if (error && error.code !== "ENOENT") bb.log.warn("Не удалось удалить каталог камеры.");
          });
          pipe.once("close", clean);
          pipe.once("error", () => {
            if (!pipe.listening) clean();
            stop("launch");
          });
          pipe.on("connection", peer => {
            if (camera || closed) return peer.destroy();
            camera = peer;
            peer.once("error", () => stop("device"));
            peer.once("close", () => stop("ended"));
            const lines = createInterface({ input: peer });
            lines.on("line", line => {
              if (closed) return;
              if (line.startsWith("error:")) return stop(line.slice(6));
              if (line === "ready") return client.send("ready");
              client.send(Buffer.from(line, "base64"));
            });
          });
          timer = setTimeout(() => stop("timeout"), 150_000);
          pipe.listen(path, () => {
            if (closed) return pipe.close();
            const child = spawn("/usr/bin/open", ["-n", "-W", "-g", join(root, "BBCircles.app"), "--args", path],
              { stdio: "ignore" });
            child.once("error", () => stop("launch"));
            child.once("exit", () => { if (!camera) stop("launch"); });
          });
        } catch {
          stop("launch");
        }
      },
      onMessage(_client, data) {
        if (data === "start" && !closed) camera?.write(Buffer.from([1]));
      },
      onClose: finish,
      onError: finish,
    };
  });
}
