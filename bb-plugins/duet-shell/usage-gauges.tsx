import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import {
  experimental_ProviderIcon as ProviderIcon,
  experimental_useProviders as useProviders,
  useSdk,
} from "@get-bb/plugin-sdk/app";
import { useHostInBbMarkup } from "./sidebar-host";
import {
  TRACKED_PROVIDERS,
  formatAge,
  formatTimeLeft,
  gaugesFor,
  levelOf,
  nextResetAt,
  remainingPercent,
  unavailableReason,
  type Gauge,
  type ProviderUsage,
  type UsageResponse,
  type UsageWindow,
} from "./usage-summary";

const HOST_ATTRIBUTE = "data-duet-usage-gauges";

// bb has no slot for custom content in the sidebar footer: its footer items are
// host-rendered icon buttons. The footer is a row (`ul`) holding the item
// buttons and More in a growing `li`, then the update button. The gauges go
// first in that row, so the item buttons shrink into More when space runs out.
const FOOTER_ROW_SELECTOR = '[data-sidebar="footer"] > ul[data-sidebar="menu"]';

const CACHE_READ_MS = 60_000;
const REFRESH_MS = 5 * 60_000;
const STALE_ON_OPEN_MS = 60_000;
const AFTER_RESET_MS = 5_000;
const MAX_TIMER_MS = 24 * 3_600_000;
const HOVER_OPEN_MS = 150;
const HOVER_CLOSE_MS = 200;

function placeFirstInFooterRow(element: HTMLElement): void {
  const row = document.querySelector(FOOTER_ROW_SELECTOR);
  if (row === null) return;
  if (row.firstElementChild !== element) row.prepend(element);
}

interface UsageState {
  response: UsageResponse | null;
  /** When this window last asked the providers themselves, in ms. */
  refreshedAt: number | null;
  refreshing: boolean;
  failed: boolean;
}

/**
 * Reads `system.usageLimits()`: the cached value every minute, and fresh from
 * the providers every five minutes while the window has focus, right after a
 * window resets, and on demand.
 */
function useUsageLimits() {
  const sdk = useSdk();
  const [state, setState] = useState<UsageState>({
    response: null,
    refreshedAt: null,
    refreshing: false,
    failed: false,
  });
  const inFlight = useRef(false);

  const load = useCallback(
    async (refresh: boolean) => {
      if (refresh) {
        if (inFlight.current) return;
        inFlight.current = true;
        setState((s) => ({ ...s, refreshing: true }));
      }
      try {
        const response = (await sdk.system.usageLimits({ refresh })) as UsageResponse;
        setState((s) => ({
          response,
          refreshedAt: refresh ? Date.now() : s.refreshedAt,
          refreshing: refresh ? false : s.refreshing,
          failed: false,
        }));
      } catch {
        setState((s) => ({
          ...s,
          refreshing: refresh ? false : s.refreshing,
          failed: true,
        }));
      } finally {
        if (refresh) inFlight.current = false;
      }
    },
    [sdk],
  );

  useEffect(() => {
    void load(false).then(() => load(true));
    const cacheTimer = setInterval(() => void load(false), CACHE_READ_MS);
    const refreshTimer = setInterval(() => {
      if (document.visibilityState === "visible" && document.hasFocus()) {
        void load(true);
      }
    }, REFRESH_MS);
    return () => {
      clearInterval(cacheTimer);
      clearInterval(refreshTimer);
    };
  }, [load]);

  const resetAt = nextResetAt(state.response, Date.now());
  useEffect(() => {
    if (resetAt === null) return;
    const delay = resetAt - Date.now() + AFTER_RESET_MS;
    if (delay > MAX_TIMER_MS) return;
    const timer = setTimeout(() => void load(true), Math.max(0, delay));
    return () => clearTimeout(timer);
  }, [resetAt, load]);

  return { ...state, load };
}

function useNow(active: boolean, everyMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [active, everyMs]);
  return now;
}

function useProviderRecord(id: string) {
  const { providers } = useProviders();
  return providers.find((provider) => provider.id === id) ?? { id };
}

function Icon({ providerId }: { providerId: string }) {
  const provider = useProviderRecord(providerId);
  return (
    <ProviderIcon
      providerKind="agent"
      provider={provider}
      className="dug-icon"
      aria-hidden="true"
    />
  );
}

const KIND_NAMES: Record<Gauge["kind"], string> = {
  "five-hour": "5h",
  weekly: "week",
};

function describeGauges(response: UsageResponse | null): string {
  return TRACKED_PROVIDERS.map(({ id, label }) => {
    const gauges = gaugesFor(response?.[id]);
    if (gauges === null || gauges.length === 0) return `${label}: no data`;
    const parts = gauges.map(
      (gauge) => `${Math.round(gauge.remaining)}% ${KIND_NAMES[gauge.kind]}`,
    );
    return `${label}: ${parts.join(", ")} left`;
  }).join("; ");
}

function Gauges({ response }: { response: UsageResponse | null }) {
  return (
    <>
      {TRACKED_PROVIDERS.map(({ id }) => {
        const gauges = gaugesFor(response?.[id]);
        return (
          <span key={id} className="dug-provider">
            <Icon providerId={id} />
            <span className="dug-bars">
              {gauges === null || gauges.length === 0 ? (
                <span className="dug-bar" data-empty="" />
              ) : (
                gauges.map((gauge) => (
                  <span key={gauge.kind} className="dug-bar">
                    <i data-level={gauge.level} style={{ height: `${gauge.remaining}%` }} />
                  </span>
                ))
              )}
            </span>
          </span>
        );
      })}
    </>
  );
}

const dateFormat = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  hour: "numeric",
  minute: "2-digit",
});
const timeFormat = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});

function formatReset(resetsAt: string | null, now: number): string {
  if (resetsAt === null) return "";
  const at = Date.parse(resetsAt);
  if (!Number.isFinite(at)) return "";
  const when = at - now < 20 * 3_600_000 ? timeFormat.format(at) : dateFormat.format(at);
  return `${when} · ${formatTimeLeft(at, now)}`;
}

/** An untouched window (nothing used, no reset scheduled) says nothing. */
function isUntouched(window: UsageWindow): boolean {
  return window.usedPercent === 0 && window.resetsAt === null;
}

function ProviderDetails({
  id,
  label,
  usage,
  loading,
  now,
}: {
  id: string;
  label: string;
  usage: ProviderUsage | undefined;
  loading: boolean;
  now: number;
}) {
  const plan = usage?.status === "ok" || usage?.status === "error" ? usage.planLabel : null;
  const windows =
    usage?.status === "ok" ? usage.windows.filter((window) => !isUntouched(window)) : [];
  return (
    <section className="duc-provider">
      <header>
        <span className="duc-name">
          <Icon providerId={id} />
          {label}
        </span>
        {plan ? <span className="duc-plan">{plan}</span> : null}
      </header>
      {windows.length === 0 ? (
        <p className="duc-missing">{loading ? "Loading…" : unavailableReason(usage)}</p>
      ) : (
        windows.map((window) => {
          const remaining = remainingPercent(window.usedPercent);
          return (
            <div key={window.label} className="duc-window">
              <span className="duc-label" title={window.label}>
                {window.label}
              </span>
              <span className="duc-track">
                <i data-level={levelOf(remaining)} style={{ width: `${remaining}%` }} />
              </span>
              <span className="duc-left">{Math.round(remaining)}%</span>
              <span className="duc-reset">{formatReset(window.resetsAt, now)}</span>
            </div>
          );
        })
      )}
    </section>
  );
}

interface CardProps {
  usage: ReturnType<typeof useUsageLimits>;
  anchor: DOMRect;
  onPointerEnter(): void;
  onPointerLeave(): void;
  cardRef: RefObject<HTMLDivElement | null>;
}

function UsageCard({ usage, anchor, onPointerEnter, onPointerLeave, cardRef }: CardProps) {
  const now = useNow(true, 30_000);
  return (
    <div
      ref={cardRef}
      data-duet-usage-card=""
      role="dialog"
      aria-label="Provider usage"
      style={{ left: Math.max(8, anchor.left), bottom: window.innerHeight - anchor.top + 6 }}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      {TRACKED_PROVIDERS.map(({ id, label }) => (
        <ProviderDetails
          key={id}
          id={id}
          label={label}
          usage={usage.response?.[id]}
          loading={usage.response === null && !usage.failed}
          now={now}
        />
      ))}
      <footer>
        <span>
          {usage.failed
            ? "Could not load usage"
            : usage.refreshedAt === null
              ? "Not refreshed yet"
              : `Updated ${formatAge(usage.refreshedAt, now)}`}
        </span>
        <button
          type="button"
          disabled={usage.refreshing}
          onClick={() => void usage.load(true)}
        >
          {usage.refreshing ? "Refreshing…" : "Refresh"}
        </button>
      </footer>
    </div>
  );
}

function UsageGauges() {
  const usage = useUsageLimits();
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const openTimer = useRef<number | null>(null);
  const closeTimer = useRef<number | null>(null);

  const clearTimers = () => {
    if (openTimer.current !== null) clearTimeout(openTimer.current);
    if (closeTimer.current !== null) clearTimeout(closeTimer.current);
    openTimer.current = closeTimer.current = null;
  };

  const show = useCallback(() => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    setAnchor(rect);
    setOpen(true);
  }, []);

  const close = useCallback(() => {
    clearTimers();
    setOpen(false);
    setPinned(false);
  }, []);

  const handleEnter = () => {
    clearTimers();
    if (!open) openTimer.current = window.setTimeout(show, HOVER_OPEN_MS);
  };
  const handleLeave = () => {
    clearTimers();
    if (!pinned) closeTimer.current = window.setTimeout(close, HOVER_CLOSE_MS);
  };
  const handleClick = () => {
    clearTimers();
    if (pinned) {
      close();
    } else {
      setPinned(true);
      show();
    }
  };

  // Opening the card refreshes data that is more than a minute old.
  const { refreshedAt, load } = usage;
  useEffect(() => {
    if (!open) return;
    if (refreshedAt === null || Date.now() - refreshedAt > STALE_ON_OPEN_MS) void load(true);
    // Only on opening; a refresh while open must not trigger another.
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (buttonRef.current?.contains(target) || cardRef.current?.contains(target)) return;
      close();
    };
    const onResize = () => show();
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("resize", onResize);
    };
  }, [open, close, show]);

  useEffect(() => clearTimers, []);

  return (
    <>
      <style>{CSS}</style>
      <button
        ref={buttonRef}
        type="button"
        className="dug-button"
        aria-label={`Provider usage. ${describeGauges(usage.response)}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        onPointerEnter={handleEnter}
        onPointerLeave={handleLeave}
        onClick={handleClick}
      >
        <Gauges response={usage.response} />
      </button>
      {open && anchor
        ? createPortal(
            <UsageCard
              usage={usage}
              anchor={anchor}
              cardRef={cardRef}
              onPointerEnter={handleEnter}
              onPointerLeave={handleLeave}
            />,
            document.body,
          )
        : null}
    </>
  );
}

export function UsageGaugesOverlay() {
  const host = useHostInBbMarkup("li", HOST_ATTRIBUTE, placeFirstInFooterRow);
  return host === null ? null : createPortal(<UsageGauges />, host);
}

const CSS = `
[${HOST_ATTRIBUTE}] {
  flex: 0 0 auto;
  min-width: 0;
  list-style: none;
}
[${HOST_ATTRIBUTE}] .dug-button {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 28px;
  padding: 0 6px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--sidebar-foreground, var(--foreground));
  cursor: pointer;
}
[${HOST_ATTRIBUTE}] .dug-button:hover,
[${HOST_ATTRIBUTE}] .dug-button[aria-expanded="true"] {
  background: var(--sidebar-accent, var(--accent));
}
[${HOST_ATTRIBUTE}] .dug-button:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: -2px;
}
[${HOST_ATTRIBUTE}] .dug-provider {
  display: flex;
  align-items: center;
  gap: 4px;
}
.dug-icon {
  width: 14px;
  height: 14px;
  flex: 0 0 auto;
}
[${HOST_ATTRIBUTE}] .dug-bars {
  display: flex;
  align-items: flex-end;
  gap: 2px;
  height: 14px;
}
[${HOST_ATTRIBUTE}] .dug-bar {
  position: relative;
  width: 4px;
  height: 14px;
  overflow: hidden;
  border-radius: 2px;
  background: color-mix(in oklab, var(--foreground) 14%, transparent);
}
[${HOST_ATTRIBUTE}] .dug-bar[data-empty] {
  background: transparent;
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--foreground) 22%, transparent);
}
[${HOST_ATTRIBUTE}] .dug-bar i {
  position: absolute;
  inset: auto 0 0 0;
  border-radius: 2px;
}
[${HOST_ATTRIBUTE}] i[data-level="ok"],
[data-duet-usage-card] i[data-level="ok"] { background: var(--muted-foreground); }
[${HOST_ATTRIBUTE}] i[data-level="low"],
[data-duet-usage-card] i[data-level="low"] { background: var(--warning); }
[${HOST_ATTRIBUTE}] i[data-level="critical"],
[data-duet-usage-card] i[data-level="critical"] { background: var(--destructive); }

[data-duet-usage-card] {
  position: fixed;
  z-index: 60;
  width: 400px;
  max-width: calc(100vw - 16px);
  box-sizing: border-box;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--popover);
  color: var(--popover-foreground);
  box-shadow: var(--shadow-lg);
  font: 400 12.5px/1.35 var(--font-sans, system-ui, sans-serif);
}
[data-duet-usage-card] * { box-sizing: border-box; }
[data-duet-usage-card] .duc-provider + .duc-provider { margin-top: 10px; }
[data-duet-usage-card] header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 4px;
}
[data-duet-usage-card] .duc-name {
  display: flex;
  align-items: center;
  gap: 6px;
  font-weight: 600;
}
[data-duet-usage-card] .duc-plan,
[data-duet-usage-card] .duc-missing,
[data-duet-usage-card] .duc-label,
[data-duet-usage-card] .duc-reset,
[data-duet-usage-card] footer {
  color: var(--muted-foreground);
}
[data-duet-usage-card] .duc-missing { margin: 2px 0 0; }
[data-duet-usage-card] .duc-window {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 56px 34px 140px;
  gap: 8px;
  align-items: center;
  padding: 2px 0;
}
[data-duet-usage-card] .duc-label {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
[data-duet-usage-card] .duc-track {
  height: 5px;
  overflow: hidden;
  border-radius: 3px;
  background: color-mix(in oklab, var(--foreground) 12%, transparent);
}
[data-duet-usage-card] .duc-track i {
  display: block;
  height: 100%;
}
[data-duet-usage-card] .duc-left {
  text-align: right;
  font-family: var(--font-mono, ui-monospace, monospace);
}
[data-duet-usage-card] .duc-reset {
  white-space: nowrap;
  text-align: right;
}
[data-duet-usage-card] footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-top: 10px;
  padding-top: 9px;
  border-top: 1px solid var(--border);
}
[data-duet-usage-card] footer button {
  padding: 3px 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--secondary);
  color: var(--secondary-foreground);
  font: inherit;
  cursor: pointer;
}
[data-duet-usage-card] footer button:disabled {
  opacity: 0.6;
  cursor: default;
}
`;
