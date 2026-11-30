import { useState } from "react";
import { api, mediaUrl } from "../lib/api";
import type { MediaRef } from "../lib/media";
import { openLightbox } from "./Lightbox";
import { ClickToInteract, HtmlEmbed } from "./HtmlEmbed";
import { ExcalidrawFile } from "./Excalidraw";

const FILE_ICON: Record<string, string> = { pdf: "📄", html: "🌐", excalidraw: "✏️", image: "🖼", video: "🎬" };
const nameOf = (src: string) => src.split("/").pop() ?? src;
const openExt = (src: string) => api.openExternal(src).catch(() => {});

/** Large, immersive media inside an answer. Images and videos open full screen. */
export function Media({ r, group }: { r: MediaRef; group?: MediaRef[] }) {
  const [broken, setBroken] = useState(false);
  const url = mediaUrl(r.src);
  const name = nameOf(r.src);
  const gallery = group ?? [r];
  if (broken)
    return (
      <div className="media-missing">
        <span>can't load <b>{name}</b></span>
        <button className="link" onClick={() => openExt(r.src)}>open</button>
      </div>
    );
  switch (r.kind) {
    case "html":
      return <HtmlEmbed src={r.src} />;
    case "excalidraw":
      return <ExcalidrawFile src={r.src} />;
    case "image":
      return (
        <figure className="hero image">
          <img src={url} alt={name} loading="lazy" onClick={() => openLightbox(gallery, gallery.indexOf(r))} onError={() => setBroken(true)} />
          <figcaption>
            <span title={r.src}>{name}</span>
            <span>
              <button className="link" onClick={() => openLightbox(gallery, gallery.indexOf(r))}>full screen</button>
              <button className="link" onClick={() => openExt(r.src)}>open</button>
            </span>
          </figcaption>
        </figure>
      );
    case "video":
      return (
        <figure className="hero video">
          <video src={url} controls preload="metadata" playsInline onError={() => setBroken(true)} />
          <figcaption>
            <span title={r.src}>🎬 {name}</span>
            <span>
              <button className="link" onClick={() => openLightbox(gallery, gallery.indexOf(r))}>full screen</button>
              <button className="link" onClick={() => openExt(r.src)}>open</button>
            </span>
          </figcaption>
        </figure>
      );
    case "audio":
      return (
        <figure className="audio-card">
          <div className="audio-icon">♪</div>
          <div className="audio-main">
            <div className="audio-name" title={r.src}>{name}</div>
            <audio src={url} controls preload="metadata" onError={() => setBroken(true)} />
          </div>
          <button className="link" onClick={() => openExt(r.src)}>open</button>
        </figure>
      );
    case "pdf":
      return (
        <figure className="hero pdf">
          <ClickToInteract live={false}>
            <iframe src={url} title={name} />
          </ClickToInteract>
          <figcaption>
            <span title={r.src}>📄 {name}</span>
            <button className="link" onClick={() => openExt(r.src)}>open</button>
          </figcaption>
        </figure>
      );
  }
}

export function MediaStrip({ refs }: { refs: MediaRef[] }) {
  if (!refs.length) return null;
  return <div className="media-strip">{refs.map((r) => <Media key={r.src} r={r} group={refs} />)}</div>;
}

/** Small preview for media a tool touched: a click opens it full screen. */
function Thumb({ r, group }: { r: MediaRef; group: MediaRef[] }) {
  const [broken, setBroken] = useState(false);
  const url = mediaUrl(r.src);
  const name = nameOf(r.src);
  const open = () => (r.kind === "image" || r.kind === "video" ? openLightbox(group, group.indexOf(r)) : openExt(r.src));
  if (r.kind === "audio")
    return (
      <div className="thumb audio" title={r.src}>
        <span className="thumb-name">♪ {name}</span>
        <audio src={url} controls preload="none" />
      </div>
    );
  return (
    <button className={`thumb ${r.kind}`} title={r.src} onClick={open}>
      {broken || r.kind === "pdf" || r.kind === "html" || r.kind === "excalidraw" ? (
        <span className="thumb-file">{FILE_ICON[r.kind]}</span>
      ) : r.kind === "video" ? (
        <>
          <video src={url} muted preload="metadata" onError={() => setBroken(true)} />
          <span className="play">▶</span>
        </>
      ) : (
        <img src={url} alt={name} loading="lazy" onError={() => setBroken(true)} />
      )}
      <span className="thumb-name">{name}</span>
    </button>
  );
}

export function ThumbStrip({ refs }: { refs: MediaRef[] }) {
  if (!refs.length) return null;
  return <div className="thumbs">{refs.map((r) => <Thumb key={r.src} r={r} group={refs} />)}</div>;
}
