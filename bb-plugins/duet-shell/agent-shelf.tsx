import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { AgentSource } from "./agent-target";
import type { rpcContract } from "./server";
import { PORTRAIT_GRID, PORTRAIT_SIZE, isPixelArt, nearestTones, paintCells, quantize, toneRamp } from "./portrait";
import { captionOf } from "./agent-caption";

export const MANUAL = ":manual";

/** `portrait`: the picture's address, null when the agent has none, undefined while still unknown. */
type Agent = { name: string; icon: string; portrait?: string | null; group?: string };

// Kept for the life of the window, so a form opened again shows its portraits at once.
const portraitsBySource = new Map<string, Record<string, string>>();
/** Tone indices of a portrait, `grid` cells a side. */
type Cells = { grid: number; tones: Uint8Array };
// Cells per picture or icon: the tab's hue is applied on top, so a new hue costs nothing.
const cellsBySource = new Map<string, Cells>();
/** How long the shelf waits for the portraits before it settles for the icons. */
const PORTRAIT_WAIT_MS = 2500;

/** The agents this ticket or project offers, as the form knows them. */
export type Offer =
  | { state: "loading" }
  | { state: "ready"; agents: { name: string; icon: string; group?: string }[] }
  | { state: "error"; message: string };

type Props = {
  source: AgentSource;
  /** The tab's hue: portraits and the selection take its tones. */
  color: string | null;
  offer: Offer;
  reloadList: () => void;
  name: string;
  choose: (name: string) => void;
  /** Whether BB's own controls can be used instead of an agent. */
  manual: boolean;
  notice: string;
  /** Why the last send could not start the agent; sending again tries again. */
  error: string;
};

const SAMPLE = PORTRAIT_GRID * 4;

/** Brightness of each pixel of a canvas, row by row. */
function brightness(ctx: CanvasRenderingContext2D, side: number): number[] {
  const { data } = ctx.getImageData(0, 0, side, side);
  const out: number[] = [];
  for (let i = 0; i < data.length; i += 4) out.push((0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) / 255);
  return out;
}

/** Pixel art cell for cell, on white. */
function pixelArt(source: CanvasImageSource): Cells {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = PORTRAIT_SIZE;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, PORTRAIT_SIZE, PORTRAIT_SIZE);
  ctx.drawImage(source, 0, 0);
  return { grid: PORTRAIT_SIZE, tones: nearestTones(brightness(ctx, PORTRAIT_SIZE)) };
}

/** Any other picture: a square sample from its middle, PORTRAIT_GRID cells a side, on white. */
function sample(source: CanvasImageSource, width: number, height: number): Cells {
  // Two steps down keep a large photo from aliasing into noise.
  const big = document.createElement("canvas");
  big.width = big.height = SAMPLE;
  const bctx = big.getContext("2d")!;
  bctx.fillStyle = "#fff";
  bctx.fillRect(0, 0, SAMPLE, SAMPLE);
  const side = Math.min(width, height);
  bctx.imageSmoothingQuality = "high";
  bctx.drawImage(source, (width - side) / 2, (height - side) / 2, side, side, 0, 0, SAMPLE, SAMPLE);
  const small = document.createElement("canvas");
  small.width = small.height = PORTRAIT_GRID;
  const sctx = small.getContext("2d")!;
  sctx.imageSmoothingQuality = "high";
  sctx.drawImage(big, 0, 0, PORTRAIT_GRID, PORTRAIT_GRID);
  return { grid: PORTRAIT_GRID, tones: quantize(brightness(sctx, PORTRAIT_GRID), PORTRAIT_GRID) };
}

/** An agent without a picture still gets a portrait: its icon, or its initial, through the same steps. */
function iconSource(agent: Agent): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SAMPLE;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, SAMPLE, SAMPLE);
  const glyph = agent.icon || [...agent.name][0]?.toUpperCase() || "?";
  ctx.font = `${Math.round(SAMPLE * 0.62)}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",system-ui,sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#333";
  ctx.fillText(glyph, SAMPLE / 2, SAMPLE * 0.54);
  return canvas;
}

/**
 * Until the shelf knows whether the agent has a picture, the circle stays empty:
 * showing the icon first and swapping it for the photo would make the shelf blink.
 */
function Portrait({ agent, color }: { agent: Agent; color: string | null }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState(false);
  useLayoutEffect(() => {
    let live = true;
    const paint = ({ grid, tones }: Cells) => {
      const ctx = canvas.current?.getContext("2d");
      if (!live || !ctx) return;
      ctx.canvas.width = ctx.canvas.height = grid;
      ctx.putImageData(new ImageData(paintCells(tones, toneRamp(color)), grid, grid), 0, 0);
      setDrawn(true);
    };
    const iconKey = `icon:${agent.icon || agent.name}`;
    const drawIcon = () => {
      if (!cellsBySource.has(iconKey)) cellsBySource.set(iconKey, sample(iconSource(agent), SAMPLE, SAMPLE));
      paint(cellsBySource.get(iconKey)!);
    };
    if (agent.portrait === undefined) {
      setDrawn(false);
    } else if (agent.portrait === null) {
      drawIcon();
    } else if (cellsBySource.has(agent.portrait)) {
      paint(cellsBySource.get(agent.portrait)!);
    } else {
      const address = agent.portrait;
      const image = new Image();
      image.onload = () => {
        const { naturalWidth: width, naturalHeight: height } = image;
        cellsBySource.set(address, isPixelArt(width, height) ? pixelArt(image) : sample(image, width, height));
        paint(cellsBySource.get(address)!);
      };
      image.onerror = () => { if (live) drawIcon(); };
      image.src = `/api/v1/plugins/duet-shell/http/asset?${new URLSearchParams({ address })}`;
    }
    return () => { live = false; };
  }, [agent.name, agent.icon, agent.portrait, color]);
  return <canvas ref={canvas} className="das-portrait" data-drawn={drawn ? "" : undefined} aria-hidden="true" />;
}

function Check() {
  return (
    <svg className="das-check" width="17" height="17" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="7.5" fill="currentColor" stroke="white" strokeWidth="1.25" />
      <path d="M4.7 8.1 7 10.4l4.4-4.75" stroke="white" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

const css = `
[data-duet-shelf] { margin: 22px 2px 0; }
[data-duet-shelf] .das-head { display: flex; align-items: center; justify-content: space-between; margin: 0 2px 10px; }
[data-duet-shelf] .das-title { font-size: 13px; font-weight: 600; color: var(--muted-foreground); margin: 0; }
[data-duet-shelf] .das-group + .das-group { margin-top: 14px; }
[data-duet-shelf] .das-group-label { font-size: 11.5px; font-weight: 550; color: var(--muted-foreground); margin: 0 2px 6px; }
[data-duet-shelf] .das-grid { display: grid; grid-template-columns: repeat(auto-fill, 98px); gap: 8px; align-items: start; }
[data-duet-shelf] button { appearance: none; border: 0; margin: 0; font: inherit; color: inherit; cursor: pointer; }
[data-duet-shelf] .das-tile {
  display: flex; flex-direction: column; align-items: center; min-width: 0; padding: 8px 4px 0; border-radius: 12px;
  background: transparent;
}
[data-duet-shelf] .das-tile:hover { background: color-mix(in srgb, var(--foreground) 4%, transparent); }
[data-duet-shelf] .das-tile[aria-checked=true] {
  background: color-mix(in srgb, var(--das-accent) 9%, var(--background));
  box-shadow: inset 0 0 0 1.75px var(--das-accent);
}
[data-duet-shelf] .das-face {
  position: relative; width: ${PORTRAIT_SIZE}px; height: ${PORTRAIT_SIZE}px;
  border-radius: 50%; background: var(--das-ground);
}
[data-duet-shelf] .das-portrait {
  display: block; width: 100%; height: 100%; image-rendering: pixelated; border-radius: 50%;
  opacity: 0; transition: opacity .18s ease-out;
}
[data-duet-shelf] .das-portrait[data-drawn] { opacity: 1; }
[data-duet-shelf] .das-caption {
  display: flex; align-items: flex-start; justify-content: center; width: 100%; min-height: 26px; padding: 5px 1px 7px;
  font-size: 11.5px; font-weight: 550; letter-spacing: -.015em;
}
[data-duet-shelf] .das-name { text-align: center; line-height: 1.25; overflow-wrap: anywhere; }
[data-duet-shelf] .das-check { position: absolute; right: -3px; bottom: -2px; color: var(--das-accent); }
[data-duet-shelf] .das-tile[aria-checked=false] .das-check { display: none; }
[data-duet-shelf] .das-tile:focus-visible, [data-duet-shelf] .das-manual:focus-visible { outline: 2px solid var(--das-accent); outline-offset: 2px; }
[data-duet-shelf] .das-manual {
  background: none; padding: 3px 7px; border-radius: 7px; font-size: 12px; color: var(--muted-foreground);
}
[data-duet-shelf] .das-manual:hover { background: var(--muted); color: var(--foreground); }
[data-duet-shelf] .das-manual[aria-pressed=true] { color: var(--das-accent); font-weight: 600; }
[data-duet-shelf] .das-status { font-size: 12px; color: var(--muted-foreground); margin: 10px 2px 0; }
[data-duet-shelf] .das-alert { font-size: 13px; padding: 8px 2px 0; color: var(--destructive-text, #dc2626); white-space: pre-wrap; }
`;

export function AgentShelf({ source, color, offer, reloadList, name, choose, manual, notice, error }: Props) {
  const ofTicket = "tab" in source;
  const place = ofTicket ? source.tab : source.project;
  const sourceKey = `${ofTicket ? "tab" : "project"} ${place}`;
  const rpc = useRpc<typeof rpcContract>();
  // Pictures come after the list, so an agent can be chosen at once. Until they come, the circles
  // stay empty; when they are late or fail, the icons take their place.
  const [portraits, setPortraits] = useState<Record<string, string> | null>(() => portraitsBySource.get(sourceKey) ?? null);
  useEffect(() => {
    if (offer.state !== "ready") return;
    let live = true;
    setPortraits(portraitsBySource.get(sourceKey) ?? null);
    const late = setTimeout(() => { if (live) setPortraits(known => known ?? {}); }, PORTRAIT_WAIT_MS);
    rpc.call("agentPortraits", ofTicket ? { tab: place } : { project: place }).then(
      found => { portraitsBySource.set(sourceKey, found); if (live) setPortraits(found); },
      () => { if (live) setPortraits(known => known ?? {}); },
    );
    return () => { live = false; clearTimeout(late); };
  }, [rpc, sourceKey, offer]);
  const tiles: Agent[] = offer.state === "ready"
    ? offer.agents.map(agent => ({
      ...agent,
      portrait: portraits === null ? undefined : Object.hasOwn(portraits, agent.name) ? portraits[agent.name] : null,
    })) : [];
  const focusable = tiles.some(a => a.name === name) ? name : tiles[0]?.name;
  // Agents come grouped by the project that offers them, nearest first. One group needs no label.
  const groups: { label: string; agents: Agent[] }[] = [];
  for (const agent of tiles) {
    const label = agent.group ?? "";
    if (groups.at(-1)?.label === label) groups.at(-1)!.agents.push(agent);
    else groups.push({ label, agents: [agent] });
  }
  const ramp = toneRamp(color);
  const accent = ramp[4];

  // Arrows only move the focus. Choosing an agent deploys it, so it waits for Enter or Space.
  function move(event: KeyboardEvent<HTMLDivElement>) {
    const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
    if (!step) return;
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(".das-tile"));
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    event.preventDefault();
    buttons[(at + step + buttons.length) % buttons.length].focus();
  }

  return (
    <div data-duet-shelf="" style={{ "--das-accent": `rgb(${accent.join(" ")})`, "--das-ground": `rgb(${ramp[0].join(" ")})` } as CSSProperties}>
      <style>{css}</style>
      <div className="das-head">
        <h3 className="das-title">Agent</h3>
        {manual && <button type="button" className="das-manual" aria-pressed={name === MANUAL}
          title="Choose the project and environment with BB's own controls"
          onClick={() => choose(MANUAL)}>BB controls</button>}
      </div>
      <div role="radiogroup" aria-label="Agent" onKeyDown={move}>
        {groups.map(group => (
          <div key={group.label} className="das-group" role="group" aria-label={group.label || undefined}>
            {groups.length > 1 && group.label && <p className="das-group-label">{group.label}</p>}
            <div className="das-grid">
              {group.agents.map(agent => (
                <button key={agent.name} type="button" className="das-tile" role="radio"
                  aria-checked={agent.name === name} tabIndex={agent.name === focusable ? 0 : -1}
                  title={agent.name} onClick={() => choose(agent.name)}>
                  <span className="das-face"><Portrait agent={agent} color={color} /><Check /></span>
                  <span className="das-caption"><span className="das-name">{captionOf(agent.name)}</span></span>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
      {offer.state === "loading" && <p role="status" className="das-status">Loading agents…</p>}
      {offer.state === "ready" && !tiles.length && (
        <p className="das-status">{ofTicket ? "This ticket" : place} offers no agents. A project offers them in <code>agents</code> of its <code>context.json</code>{manual ? "; meanwhile, use BB controls" : ""}.</p>
      )}
      {offer.state === "error" && <>
        <p role="alert" className="das-alert">{offer.message}</p>
        <p className="das-status"><button type="button" className="das-manual" onClick={reloadList}>Retry</button></p>
      </>}
      {notice && <p role="status" className="das-status">{notice}</p>}
      {error && <p role="alert" className="das-alert">{error}</p>}
    </div>
  );
}
