export const limitSeconds = 60;
export type Clip = { video: File; audio: File; seconds: number };

function prepare(stream: MediaStream, kind: "audio" | "video") {
  const formats = kind === "video"
    ? ["video/webm;codecs=vp8,opus", "video/webm", "video/mp4"]
    : ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
  const mimeType = formats.find(format => MediaRecorder.isTypeSupported(format));
  if (!mimeType) throw new Error("Браузер не поддерживает запись в WebM или MP4.");
  const recorder = new MediaRecorder(stream, {
    mimeType, audioBitsPerSecond: 64000,
    ...(kind === "video" && { videoBitsPerSecond: 1200000 }),
  });
  const chunks: Blob[] = [];
  const start = () => new Promise<File>((resolve, reject) => {
    recorder.ondataavailable = event => {
      if (event.data.size) chunks.push(event.data);
    };
    recorder.onerror = () => reject(new Error("Запись прервалась. Попробуйте ещё раз."));
    recorder.onstop = () => {
      if (!chunks.length) return reject(new Error("Запись пустая. Запишите ещё раз."));
      const mediaType = mimeType.split(";")[0];
      const extension = mediaType.endsWith("mp4") ? "mp4" : "webm";
      resolve(new File(chunks, `bb-circle-${Date.now()}.${extension}`, { type: mediaType }));
    };
    recorder.start();
  });
  return { recorder, start };
}

export const macDesktop = "bbDesktop" in window && navigator.platform.startsWith("Mac");

function openMacCamera(context: CanvasRenderingContext2D, signal: AbortSignal, onEnd: () => void) {
  const messages: Record<string, string> = {
    permission: "В настройках macOS откройте «Конфиденциальность и безопасность» → «Камера» и разрешите доступ для «Кружочки bb».",
    device: "Не удалось получить видео. Проверьте подключение камеры.",
    timeout: "Не дождались ответа от камеры. Попробуйте ещё раз.",
  };
  return new Promise<void>((resolve, reject) => {
    const url = new URL("/api/v1/plugins/video-circles/http/camera", location.origin);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(url);
    signal.addEventListener("abort", () => socket.close(), { once: true });
    let decoding = false;
    let firstFrameAt: number | undefined;
    let started = false;
    socket.onmessage = async ({ data }) => {
      if (signal.aborted) return;
      if (data === "ready") {
        socket.send("start");
        return;
      }
      if (decoding || !(data instanceof Blob)) return;
      decoding = true;
      try {
        const frame = await createImageBitmap(data);
        if (!signal.aborted) context.drawImage(frame, 0, 0, context.canvas.width, context.canvas.height);
        frame.close();
        if (!started) {
          // При включении камера Mac может сначала выдать несколько чёрных кадров.
          firstFrameAt ??= performance.now();
          const center = context.canvas.width / 2;
          const pixels = context.getImageData(center - 16, center - 16, 32, 32).data;
          const black = pixels.every((value, index) => index % 4 === 3 || value < 10);
          if (black && performance.now() - firstFrameAt < 500) return;
          started = true;
          resolve();
        }
      } catch {
        socket.close();
      } finally {
        decoding = false;
      }
    };
    socket.onclose = ({ reason }) => {
      reject(new Error(messages[reason] ?? "Камера «Кружочки bb» не запустилась. Проверьте установку плагина на этом Mac."));
      if (!signal.aborted) onEnd();
    };
  });
}

export async function capture(
  canvas: HTMLCanvasElement,
  signal: AbortSignal,
  onStart: (stop: () => void) => void,
  onTime: (seconds: number) => void,
): Promise<Clip> {
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder || !canvas.captureStream) {
    throw new Error("Для записи откройте bb в браузере с поддержкой камеры по HTTPS или на localhost.");
  }
  const camera = await navigator.mediaDevices.getUserMedia({
    video: macDesktop ? false : { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 24 } },
    audio: { echoCancellation: true, noiseSuppression: true },
  });
  const source = document.createElement("video");
  source.muted = true;
  source.playsInline = true;
  let output: MediaStream | undefined;
  let animation = 0;
  let timeout = 0;
  let timer = 0;
  const events = new AbortController();
  function release() {
    events.abort();
    clearTimeout(timeout);
    clearInterval(timer);
    cancelAnimationFrame(animation);
    source.srcObject = null;
    camera.getTracks().forEach(track => track.stop());
    output?.getTracks().forEach(track => track.stop());
  }
  try {
    signal.throwIfAborted();
    signal.addEventListener("abort", release, { once: true });
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("Не удалось открыть видео.");
    const size = canvas.width;
    const half = size / 2;
    context.beginPath();
    context.arc(half, half, half, 0, 2 * Math.PI);
    context.clip();
    let endRecording: (() => void) | undefined;
    if (macDesktop) {
      await openMacCamera(context, events.signal, () => endRecording?.());
    } else {
      source.srcObject = camera;
      await source.play();
      const draw = () => {
        const { videoWidth: w, videoHeight: h } = source;
        const side = Math.min(w, h);
        if (side) context.drawImage(source, (w - side) / 2, (h - side) / 2, side, side, 0, 0, size, size);
        animation = requestAnimationFrame(draw);
      };
      if (!signal.aborted) draw();
    }
    signal.throwIfAborted();
    output = canvas.captureStream(24);
    const microphone = new MediaStream(camera.getAudioTracks());
    for (const track of microphone.getAudioTracks()) output.addTrack(track);
    const video = prepare(output, "video");
    const audio = prepare(microphone, "audio");
    const files = Promise.all([video.start(), audio.start()]);
    const start = performance.now();
    let seconds = 0;
    function stop() {
      if (seconds) return;
      seconds = (performance.now() - start) / 1000;
      if (video.recorder.state === "recording") video.recorder.stop();
      if (audio.recorder.state === "recording") audio.recorder.stop();
    }
    for (const track of camera.getTracks()) track.addEventListener("ended", stop, { signal: events.signal });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) stop();
    }, { signal: events.signal });
    timer = window.setInterval(() => onTime((performance.now() - start) / 1000), 100);
    timeout = window.setTimeout(stop, limitSeconds * 1000);
    endRecording = stop;
    onStart(stop);
    const [movie, sound] = await files;
    signal.throwIfAborted();
    return { video: movie, audio: sound, seconds };
  } finally {
    signal.removeEventListener("abort", release);
    release();
  }
}
