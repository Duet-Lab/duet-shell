import { useId, useRef, useState } from "react";
import { TabMenu } from "./tab-menu";
import { RESTING_TAB_TINT } from "./tab-bar-css";
import { paintFor, type Appearance, type Mood } from "./wardrobe";

function Hanger() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9.35 6.2A2.68 2.68 0 1 1 13.3 8.55Q12 9.18 12 10.4V11" />
      <path d="M12 11C10.2 11 9.6 11.8 7.8 13L2.3 16.65C1.1 17.5 1.65 19.2 3.1 19.2H20.9C22.35 19.2 22.9 17.5 21.7 16.65L16.2 13C14.4 11.8 13.8 11 12 11Z" />
    </svg>
  );
}

// The same three tickets in both previews. Only their mood changes.
function Sample({ mood }: { mood: Mood }) {
  const id = useId();
  const mid = paintFor("purple", mood).tab;
  return (
    <svg className="wd-scene" viewBox="0 0 120 61" aria-hidden="true">
      <defs>
        <radialGradient id={id} cx="50%" cy="0%" r="65%">
          <stop stopColor={mid} stopOpacity=".5" />
          <stop offset="1" stopColor={mid} stopOpacity="0" />
        </radialGradient>
      </defs>
      <path fill="#f0f0f2" d="M0 0h120v61H0z" />
      <rect x="6" y="6.5" width="31" height="11" rx="3.8" fill={paintFor("yellow", mood).tab} opacity={RESTING_TAB_TINT} />
      <rect x="83" y="6.5" width="31" height="11" rx="3.8" fill={paintFor("blue", mood).tab} opacity={RESTING_TAB_TINT} />
      <rect x="40" y="4" width="40" height="21" rx={mood === "joy" ? 7 : 4} fill={mid} />
      <path d="M36 20q4 0 4-4h40q0 4 4 4v3H36Z" fill={mid} />
      <path fill="#e7e5ef" d="M0 20h120v41H0z" />
      <path fill={`url(#${id})`} d="M0 20h120v41H0z" />
      <path fill={mid} d="M39 20h42v2H39z" />
      <path d="M3 61V30q0-6 6-6h21q6 0 6 6v31M39 61V30q0-6 6-6h66q6 0 6 6v31" fill="#fff" fillOpacity=".46" />
      <path d="M3 35h33v26H3z" fill="#f1f1f7" /><path d="M39 35h78v26H39Z" fill="#fff" />
      <path d="M9 30h9M46 30h19" stroke="#343141" strokeWidth="2" opacity=".45" strokeLinecap="round" />
      <rect x="6" y="40" width="27" height="6" rx="3" fill={mid} opacity=".15" />
      <path d="M10 43h15m-15 7h12m-12 6h16M51 49h39m-39 5h50" stroke="#353648" opacity=".31" strokeLinecap="round" strokeWidth="1.7" />
      <rect x="81" y="39" width="29" height="6" rx="3" fill="#ececf0" />
    </svg>
  );
}

export function Wardrobe({ appearance, change }: {
  appearance: Appearance;
  change: (next: Appearance) => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="dit-wardrobe" ref={button} onClick={() => setOpen(!open)}
        title="Wardrobe" aria-label="Wardrobe" aria-haspopup="dialog" aria-expanded={open}>
        <Hanger />
      </button>
      {open && button.current && (
        <TabMenu anchor={button.current} label="Wardrobe" align="end" dialog close={() => setOpen(false)}>
          <div id="dit-dressing">
            <h2 className="wd-title">Wardrobe</h2>
            <div className="wd-options" role="radiogroup" aria-label="Mood">
              {(["ink", "joy"] as const).map(mood => (
                <button key={mood} className="wd-profile" type="button" role="radio"
                  aria-checked={appearance.mood === mood} tabIndex={appearance.mood === mood ? 0 : -1}
                  onClick={() => change({ ...appearance, mood })}
                  onKeyDown={event => {
                    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
                    event.preventDefault();
                    const target = event.currentTarget.parentElement!.querySelector<HTMLButtonElement>('[aria-checked="false"]');
                    target?.focus();
                    target?.click();
                  }}>
                  <Sample mood={mood} />
                  <span className="wd-caption">{mood === "ink" ? "Ink" : "Joy"}
                    <svg className="wd-check" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                      <circle cx="8" cy="8" r="7.5" fill="currentColor" />
                      <path d="M4.7 8.1 7 10.4l4.4-4.75" stroke="white" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </span>
                </button>
              ))}
            </div>
            <div className="wd-rule" />
            <button type="button" className="wd-toggle" role="switch" aria-checked={appearance.numbers}
              onClick={() => change({ ...appearance, numbers: !appearance.numbers })}>
              Ticket numbers<span className="wd-switch" aria-hidden="true" />
            </button>
          </div>
        </TabMenu>
      )}
    </>
  );
}
