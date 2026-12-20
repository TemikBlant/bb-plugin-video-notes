import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright-core";

let browser, bundle;

before(async () => {
  bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
        import plugin from "./app.tsx";
        window.start = async (composer = {}, text = "Покажи документ") => {
          const app = await loadPluginApp(plugin);
          const customization = app.composerCustomizations[0];
          const popup = customization.experimental_popups[0];
          customization.plusMenu[0].run({composer: {
            experimental_openPopup(id) { if (id !== popup.id) throw new Error(id); }
          }});
          const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
          window.tracks = [];
          navigator.mediaDevices.getUserMedia = async options => {
            const stream = await get(options);
            tracks.push(...stream.getTracks());
            return stream;
          };
          const message = { threadId: "t", id: "t:user-seed:1", role: "user", initiator: "user" };
          const otherFiles = composer.attachments ?? [];
          const sdk = {
            system: { transcribeVoice: async ({file}) => {
              window.sound = file;
              return { text };
            } },
            threads: {
              get: async () => ({ projectId: "p" }),
              conversationOutline: async () => ({ items: [{ ...message, attachmentSummary: { fileCount: 1 + otherFiles.length } }] }),
              message: async () => ({ message: { ...message, attachments: {
                localFileDetails: [saved, ...otherFiles], localFiles: 1 + otherFiles.length, localImages: 0, webImages: 0,
              } }, after: [] }),
            },
            projects: { attachments: {
              upload: async ({clientFile, projectId}) => {
                window.movie = clientFile;
                window.saved = { name: movie.name, path: "circle.webm", type: "localFile", sourceProjectId: projectId, sizeBytes: movie.size };
                return saved;
              },
              read: async () => ({bytes: new Uint8Array(await movie.arrayBuffer())}),
            } },
          };
          window.slot = renderSlot(popup, {}, { sdk, composer: {scope: {kind:"thread", threadId:"t"}, ...composer} });
          window.showSent = () => {
            slot.lifecycle.unmount();
            const row = document.createElement("section");
            row.dataset.timelineRowId = message.id;
            row.innerHTML = '<div data-message-column><div><div>Steer</div><div>' +
              '<div><p></p><button><video></video></button></div>' +
              '<div><span data-message-action-metadata>14:43</span><button style="opacity:0">Действия</button></div>' +
              '</div></div></div>';
            row.querySelector("p").textContent = text;
            row.querySelector("button").ariaLabel = saved.name;
            for (const file of otherFiles) {
              const button = document.createElement("button");
              button.textContent = file.name;
              row.querySelector("button").after(button);
            }
            document.body.append(row);
            window.slot = renderSlot(app.messageMetadata[0], {message}, {sdk});
            row.prepend(slot.container);
          };
        };
      `,
    },
    define: { "process.env.NODE_ENV": '"development"' },
    bundle: true, write: false, outfile: "test.js",
  });
  browser = await chromium.launch({
    channel: "chrome", chromiumSandbox: true,
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
  });
});

after(async () => { await browser?.close(); });

async function record(t, options = {}) {
  const page = await browser.newPage({ viewport: { width: 340, height: 600 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(5000);
  await page.route("**/*", route => route.fulfill({ contentType: "text/html",
    body: '<style>body{font:13px system-ui;--foreground:#16181b;--background:white;--border:#dadce1;--muted-foreground:#696b74}</style><body></body>' }));
  await page.goto("http://127.0.0.1/");
  if (options.desktop) {
    await page.evaluate(denied => {
      window.bbDesktop = {};
      Object.defineProperty(navigator, "platform", { value: "MacIntel" });
      window.WebSocket = class {
        constructor(url) {
          window.cameraPath = url.pathname;
          setTimeout(() => this.onmessage({ data: "ready" }), 0);
        }
        send(command) {
          if (command !== "start") throw new Error(command);
          if (denied) return this.onclose({ reason: "permission" });
          const image = document.createElement("canvas");
          image.width = image.height = 480;
          const ctx = image.getContext("2d");
          let frames = 0;
          this.timer = setInterval(() => {
            ctx.fillStyle = frames++ < 3 ? "#010101" : "#ff5577";
            ctx.fillRect(0, 0, 480, 480);
            image.toBlob(data => this.onmessage({ data }), "image/jpeg");
          }, 50);
        }
        close() { clearInterval(this.timer); window.disconnected = true; }
      };
    }, options.denied);
  }
  for (const file of bundle.outputFiles) {
    if (file.path.endsWith(".js")) await page.addScriptTag({ content: file.text });
    else await page.addStyleTag({ content: file.text });
  }
  await page.evaluate(({ composer, text, denied, desktop }) => {
    if (denied && !desktop) navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("", "NotAllowedError"));
    return window.start(composer, text);
  }, options);
  if (options.denied) return page;
  await page.getByText("Остановить").waitFor();
  await page.waitForFunction(() => document.querySelector(".vn-clock")?.textContent.startsWith("0:01"));
  return page;
}

test("Запись с камеры, просмотр, отправка и повторное воспроизведение в треде", async t => {
  const page = await record(t);
  await page.getByText("Остановить").click();
  await page.getByLabel("Смотреть кружочек").click();
  await page.waitForFunction(() => document.querySelector("video")?.currentTime > 0);
  const info = await page.evaluate(() => {
    const video = document.querySelector("video");
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    ctx.drawImage(video, 0, 0, 100, 100);
    return {
      corner: Math.max(...ctx.getImageData(1,1,1,1).data.slice(0,3)),
      center: Math.max(...ctx.getImageData(50,50,1,1).data.slice(0,3)),
      size: [video.videoWidth, video.videoHeight],
      tracks: tracks.map(track => track.readyState),
      calls: slot.inspection.sdkCalls.length,
      audio: video.captureStream().getAudioTracks().length,
    };
  });
  assert.ok(info.corner < 10 && info.center > 10);
  assert.deepEqual(info.size, [480, 480]);
  assert.deepEqual(info.tracks, ["ended", "ended"]);
  assert.equal(info.calls, 0);
  assert.equal(info.audio, 1);
  await page.getByText("Отправить").click();
  await page.waitForFunction(() => slot.inspection.composer.submits.length === 1);
  assert.deepEqual(await page.evaluate(() => [movie.type, sound.type, sound.size > 0]), ["video/webm", "audio/webm", true]);
  await page.evaluate(() => showSent());
  const native = page.locator("[data-message-column]");
  await native.locator("video").waitFor({state: "hidden"});
  assert.equal(await native.innerText(), "Действия");
  assert.equal(await native.getByText("Действия").evaluate(b => getComputedStyle(b).opacity), "1");
  await page.getByLabel("Смотреть кружочек").click();
  await page.waitForFunction(() => document.querySelector(".vn-player video")?.currentTime > 0);
  await page.locator(".vn-player video").dispatchEvent("error");
  await native.locator("video").waitFor();
  await native.getByText("Покажи документ").waitFor();
  await native.getByText("Steer").waitFor();
  assert.equal(await native.getByText("Действия").evaluate(b => getComputedStyle(b).opacity), "0");
});

test("Новый тред сохраняет текст и вложения черновика", async t => {
  const existing = { type: "localFile", name: "order.xml", path: "order.xml" };
  const page = await record(t, { composer: {
    scope: {kind: "new-thread", projectId: "new"}, text: "Уже написано", attachments: [existing],
  } });
  await page.getByText("Остановить").click();
  await page.getByText("В черновик").click();
  await page.waitForFunction(() => slot.inspection.composer.attachmentCount === 2);
  const result = await page.evaluate(() => slot.inspection.composer.draft);
  assert.equal(result.text, "Уже написано\n\nПокажи документ");
  assert.deepEqual(result.attachments[0], existing);
  assert.equal(result.attachments[1].sourceProjectId, "new");
  await page.evaluate(() => showSent());
  const native = page.locator("[data-message-column]");
  await native.locator("video").waitFor({state: "hidden"});
  await native.getByText("Покажи документ").waitFor();
  await native.getByRole("button", {name: "order.xml"}).waitFor();
  await page.evaluate(() => slot.lifecycle.unmount());
  await native.locator("video").waitFor();
});

test("После пустой расшифровки можно добавить видео без текста", async t => {
  const page = await record(t, { text: "" });
  await page.getByText("Остановить").click();
  await page.getByText("Отправить").click();
  await page.getByText("Без текста в черновик").click();
  await page.waitForFunction(() => slot.inspection.composer.attachmentCount === 1);
  assert.equal(await page.evaluate(() => slot.inspection.composer.submits.length), 0);
});

test("Перезапись и отмена освобождают обе дорожки без отправки", async t => {
  const page = await record(t);
  await page.getByText("Остановить").click();
  await page.getByLabel("Перезаписать").click();
  await page.getByText("Остановить").waitFor();
  await page.evaluate(() => slot.lifecycle.unmount());
  await page.waitForFunction(() => tracks.length === 4 && tracks.every(t => t.readyState === "ended"));
  assert.equal(await page.evaluate(() => slot.inspection.sdkCalls.length), 0);
});

test("Если камеру заблокировали, можно открыть bb в браузере", async t => {
  const page = await record(t, {denied: true});
  await page.getByText(/Разрешите bb доступ/).waitFor();
  assert.equal(await page.getByRole("link", {name: "Открыть bb в браузере"}).getAttribute("href"), "http://127.0.0.1/");
  assert.equal(await page.evaluate(() => slot.inspection.sdkCalls.length), 0);
});

test("В IDE на Mac плагин берёт звук у bb, а кадры у приложения камеры", async t => {
  const page = await record(t, { desktop: true });
  assert.equal(await page.evaluate(() => cameraPath), "/api/v1/plugins/video-circles/http/camera");
  assert.deepEqual(await page.evaluate(() => tracks.map(track => track.kind)), ["audio"]);
  await page.getByText("Остановить").click();
  await page.waitForFunction(() => window.disconnected && document.querySelector("video")?.readyState >= 2);
  const preview = await page.evaluate(() => {
    const video = document.querySelector("video");
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.drawImage(video, 0, 0, 100, 100);
    return [ctx.getImageData(50,50,1,1).data[0], ctx.getImageData(1,1,1,1).data[0]];
  });
  assert.ok(preview[0] > 230 && preview[1] < 10, "В начале видео должен быть кадр камеры");
  await page.getByLabel("Смотреть кружочек").click();
  await page.waitForFunction(() => document.querySelector("video")?.currentTime > 0);
  assert.equal(await page.evaluate(() => document.querySelector("video").captureStream().getAudioTracks().length), 1);
});

test("При отказе macOS плагин отпускает микрофон и показывает, кому дать доступ", async t => {
  const page = await record(t, { desktop: true, denied: true });
  await page.getByRole("alert").filter({hasText: "Кружочки bb"}).waitFor();
  assert.equal(await page.evaluate(() => tracks[0].readyState), "ended");
  assert.equal(await page.getByRole("link").count(), 0);
});

test("Правки во время расшифровки остаются в черновике", async t => {
  const page = await record(t);
  await page.getByText("Остановить").click();
  await page.getByText("Отправить").waitFor();
  await page.evaluate(() => {
    const button = [...document.querySelectorAll("button")].find(b => b.textContent === "Отправить");
    button.click();
    return slot.behavior.setComposerText("Уточнение");
  });
  await page.waitForFunction(() => slot.inspection.composer.attachmentCount === 1);
  assert.equal(await page.evaluate(() => slot.inspection.composer.text), "Уточнение\n\nПокажи документ");
  assert.equal(await page.evaluate(() => slot.inspection.composer.submits.length), 0);
});
