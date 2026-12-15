import { useEffect, useRef, useState } from "react";
import {
  definePluginApp, UrlLink, useComposer, useSdk,
  type ExperimentalMessageMetadataProps,
} from "@get-bb/plugin-sdk/app";
import { Icon } from "./components/ui/icon";
import { capture, limitSeconds, macDesktop, type Clip } from "./recording";
import "./circles.css";

const title = "Записать кружочек";
const popup = "record-circle";

function CameraButton() {
  const composer = useComposer();
  return <button type="button" className="vn-camera" title={title} aria-label={title}
    disabled={composer.isSubmitting} onClick={() => composer.experimental_openPopup(popup)}>
    <Icon name="video-notes/camera" aria-hidden />
  </button>;
}

function time(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}

function Player({ file }: { file: Blob }) {
  const player = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const video = player.current!;
    const url = URL.createObjectURL(file);
    video.src = url;
    return () => {
      video.pause();
      video.removeAttribute("src");
      URL.revokeObjectURL(url);
    };
  }, [file]);
  return <button type="button" className="vn-player" disabled={failed}
    aria-label={playing ? "Пауза" : "Смотреть кружочек"} onClick={() => {
      const video = player.current!;
      if (video.paused) void video.play().catch(() => setFailed(true));
      else video.pause();
    }}>
    <video ref={player} playsInline preload="auto" onPlay={() => setPlaying(true)}
      onPause={() => setPlaying(false)} onError={() => setFailed(true)} />
    {failed ? <span>Не удалось открыть видео</span> :
      <span className={playing ? "vn-pause" : ""}><Icon name={playing ? "Pause" : "Play"} aria-hidden /></span>}
  </button>;
}

function Recorder() {
  const composer = useComposer();
  const sdk = useSdk();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [take, setTake] = useState(0);
  const [stop, setStop] = useState<(() => void) | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [clip, setClip] = useState<Clip>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [noText, setNoText] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const initialKey = useRef(composer.key);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setError("");
    setNoText(false);
    setSeconds(0);
    setStop(null);
    capture(canvas.current!, signal, finish => setStop(() => finish), setSeconds)
      .then(result => {
        if (signal.aborted) return;
        setSeconds(Math.min(limitSeconds, Math.ceil(result.seconds)));
        setClip(result);
      })
      .catch(cause => {
        if (signal.aborted) return;
        setStop(null);
        setError(cause.name === "NotAllowedError"
          ? macDesktop ? "Разрешите bb доступ к микрофону в настройках macOS." :
            "Разрешите bb доступ к камере и микрофону в настройках устройства или браузера."
          : cause.name === "NotFoundError" ? "Не найдены камера или микрофон."
          : cause.name === "NotReadableError" ? "Не удалось включить камеру или микрофон. Проверьте, свободны ли они."
          : cause.message || "Не удалось записать видео.");
      });
    return () => {
      controller.abort();
      pending.current?.abort();
    };
  }, [take]);

  useEffect(() => {
    if (initialKey.current !== composer.key) composer.experimental_closePopup();
  }, [composer, composer.key]);

  function close() {
    pending.current?.abort();
    composer.experimental_closePopup();
  }

  async function deliver(send: boolean, skipSpeech = false) {
    if (!clip || pending.current || initialKey.current !== composer.key) return;
    const controller = new AbortController();
    const { signal } = controller;
    pending.current = controller;
    setError("");
    const scope = composer.scope;
    try {
      let text = "";
      if (!skipSpeech) {
        setBusy("Расшифровываю речь…");
        try {
          const result = await sdk.system.transcribeVoice({ file: clip.audio, signal });
          text = result.text.trim();
          if (!text) throw new Error();
        } catch {
          if (signal.aborted) return;
          setNoText(true);
          setError("Не удалось распознать речь. Повторите попытку или добавьте видео в черновик и подпишите сами.");
          return;
        }
      }
      signal.throwIfAborted();
      setBusy("Прикрепляю видео…");
      const projectId = scope.kind === "new-thread" ? scope.projectId :
        (await sdk.threads.get({ threadId: scope.threadId, signal })).projectId;
      if (!projectId) throw new Error("Сначала выберите проект.");
      signal.throwIfAborted();
      const attachment = await sdk.projects.attachments.upload({ projectId, clientFile: clip.video });
      signal.throwIfAborted();
      if (initialKey.current !== composer.key || composer.isSubmitting ||
          (composer.scope.kind === "new-thread" && composer.scope.projectId !== projectId)) {
        throw new Error("Черновик изменился. Попробуйте ещё раз.");
      }
      const submit = send && composer.isEmpty;
      composer.replace(current => ({
        ...current,
        text: submit ? text : [current.text, text].filter(Boolean).join("\n\n"),
        attachments: [...current.attachments, attachment],
      }));
      if (submit) {
        // В bb 0.50 обработчик Enter видит новый текст только после обновления редактора.
        await new Promise(resolve => requestAnimationFrame(resolve));
        signal.throwIfAborted();
        const draft = composer.draft;
        if (composer.key === initialKey.current && draft.text === text && !draft.mentions.length &&
            draft.attachments.length === 1 && draft.attachments[0].path === attachment.path) {
          // При отказе bb сохраняет черновик и показывает свою ошибку.
          await composer.submit().catch(() => undefined);
        }
      }
      if (!signal.aborted) {
        composer.experimental_closePopup();
        composer.focus();
      }
    } catch (cause) {
      if (!signal.aborted) setError(cause instanceof Error ? cause.message : "Не удалось прикрепить видео.");
    } finally {
      pending.current = null;
      if (!signal.aborted) setBusy("");
    }
  }

  const recording = stop && !clip;
  return <div className="vn-box">
    <div className="vn-head">
      <strong>{clip ? "Кружочек" : error ? "Ошибка записи" : stop ? "Идёт запись" : "Подключаю камеру…"}</strong>
      <button type="button" className="vn-camera" aria-label="Закрыть" onClick={close}><Icon name="X" aria-hidden /></button>
    </div>
    {(!error || clip) && <div className="vn-ring"
      style={recording ? { background: `conic-gradient(var(--vn-red) ${Math.min(100, seconds / limitSeconds * 100)}%, var(--border) 0)` } : undefined}>
      {clip ? <Player file={clip.video} /> : <canvas ref={canvas} width={480} height={480} />}
      <span className="vn-clock">{recording && <i />}{time(seconds)}{!clip && " / " + time(limitSeconds)}</span>
    </div>}
    {error && <div className="vn-error" role="alert">{error}</div>}
    {error && !clip && !macDesktop && /^https?:$/.test(location.protocol) &&
      <UrlLink className="vn-external" href={location.origin + location.pathname} target="_blank">
        Открыть bb в браузере
      </UrlLink>}
    {busy ? <div role="status">{busy}</div> : <div className="vn-tools">
      {recording && <button type="button" className="vn-main" onClick={stop}><i />Остановить</button>}
      {(clip || error) && <button type="button" title={clip ? "Перезаписать" : "Повторить"}
        aria-label={clip ? "Перезаписать" : "Повторить"} onClick={() => {
          setClip(undefined);
          setError("");
          setTake(take + 1);
        }}><Icon name="RotateCcw" aria-hidden />{!clip && "Повторить"}</button>}
      {clip && <>
        <button type="button" onClick={() => void deliver(false, noText)}>
          {noText ? "Без текста в черновик" : "В черновик"}
        </button>
        {(composer.isEmpty || noText) && <button type="button" className="vn-main"
          disabled={composer.isSubmitting} onClick={() => void deliver(!noText && composer.isEmpty)}>
          {noText ? "Повторить" : "Отправить"}
        </button>}
      </>}
    </div>}
    {clip && !busy && !noText && <small>Речь расшифрует голосовая служба bb.</small>}
  </div>;
}

type Sdk = ReturnType<typeof useSdk>;
const outlines = new Map<string, ReturnType<Sdk["threads"]["conversationOutline"]>>();

function MessageCircles({ message }: ExperimentalMessageMetadataProps) {
  const sdk = useSdk();
  const [clips, setClips] = useState<Blob[]>([]);
  const { threadId, id, role } = message;
  useEffect(() => {
    setClips([]);
    // В bb 0.50 слот передаёт только id сообщения. Номер для threads.message есть в id строки user-seed.
    const seed = /:user-seed:(\d+)(?:-(\d+))?$/.exec(id);
    if (role !== "user" || !seed) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function read(seq: number, after: number) {
      let outline = outlines.get(threadId);
      if (!outline) {
        outline = sdk.threads.conversationOutline({ threadId, role: "user" })
          .finally(() => outlines.delete(threadId));
        outlines.set(threadId, outline);
      }
      const item = (await outline).items.find(row => row.id === id);
      if (signal.aborted || !item?.attachmentSummary?.fileCount) return;
      const result = await sdk.threads.message({ threadId, seq, after, signal });
      const row = [result.message, ...result.after].find(entry => entry.id === id);
      const files = row?.attachments?.localFileDetails.filter(file =>
        /^bb-circle-\d+\.(webm|mp4)$/.test(file.name) && (file.sizeBytes ?? 0) <= 35 * 1024 * 1024);
      if (!files?.length) return;
      const { projectId } = await sdk.threads.get({ threadId, signal });
      for (const { path, name } of files) {
        const { bytes } = await sdk.projects.attachments.read({ projectId, path, signal });
        if (signal.aborted) return;
        const file = new Blob([new Uint8Array(bytes)], { type: name.endsWith(".mp4") ? "video/mp4" : "video/webm" });
        setClips(prev => [...prev, file]);
      }
    }
    void read(Number(seed[1]), Math.min(20, Number(seed[2] ?? 0))).catch(() => {
      // Стандартное вложение bb остаётся доступным, даже если просмотр не загрузился.
    });
    return () => controller.abort();
  }, [sdk, threadId, id, role]);
  return clips.length ? <div className="vn-messages">{clips.map((file, i) => <Player key={i} file={file} />)}</div> : null;
}

export default definePluginApp(app => {
  app.composer.customize({
    id: "circles",
    scopes: ["thread", "new-thread"],
    actions: [{ id: "camera", component: CameraButton }],
    plusMenu: [{
      id: popup, label: title,
      run: ({ composer }) => { composer.experimental_openPopup(popup); },
    }],
    experimental_popups: [{ id: popup, label: title, component: Recorder }],
  });
  app.slots.experimental_messageMetadata({ id: "circles", component: MessageCircles });
});
