export const wardrobeCss = `
/* The Wardrobe lives beside the Basket, not in the active tab row. */
[data-duet-intent-tabs-bar] .dit-end:has(.dit-wardrobe) {
  gap: 5px;
}
[data-duet-intent-tabs-bar] .dit-wardrobe {
  appearance: none;
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 32px;
  height: 30px;
  padding: 0;
  color: #316fd3;
  background: var(--dit-active, #fff);
  border: 0;
  border-radius: 10px;
  cursor: pointer;
  -webkit-app-region: no-drag;
  app-region: no-drag;
}
[data-duet-intent-tabs-bar] .dit-wardrobe:hover {
  background: #e2e8f5;
  color: #235ab6;
}
[data-duet-intent-tabs-bar] .dit-wardrobe[aria-expanded=true] {
  color: white;
  background: #316fd3;
}
[data-duet-intent-tabs-bar] .dit-wardrobe:focus-visible,#dit-dressing button:focus-visible {
  outline: 2px solid #235fc0;
  outline-offset: 2px;
}

[data-duet-menu][role="dialog"]:has(#dit-dressing) {
  border:none;
  padding:0;
  border-radius:17px;
  background:transparent;
  box-shadow:none;
}
#dit-dressing {
  --ward-ink:#222431;
  --ward-blue:#276bd5;
  width:min(294px,calc(100vw - 16px));
  max-height:calc(100dvh - 49px);
  overflow:auto;
  padding:15px 14px 9px;
  background:white;
  color:var(--ward-ink);
  border-radius:17px;
  box-shadow:0 0 0 1px #171b2914,0 2px 6px #1517250e,0 14px 38px -4px #2124322e;
  font:13px/1.35 var(--font-sans,system-ui,sans-serif);
  letter-spacing:-.01em;
  user-select:none;
}
#dit-dressing * {
  box-sizing: border-box;
}
#dit-dressing button {
  font: inherit;
  letter-spacing: inherit;
  cursor: pointer;
  appearance: none;
  border: 0;
  color: inherit;
  display: flex;
  align-items: center;
  background: none;
  margin: 0;
}
#dit-dressing svg {
  display: block;
  flex: none;
}
#dit-dressing .wd-title {
  font: inherit;
  font-size: 15px;
  font-weight: 650;
  letter-spacing: -.025em;
  color: inherit;
  line-height: 20px;
  margin: 0 3px 12px;
}
#dit-dressing .wd-options {
  display: grid;
  grid-template-columns: repeat(2,minmax(0,1fr));
  gap: 10px;
}
#dit-dressing .wd-profile {
  flex-direction: column;
  min-width: 0;
  padding: 4px 4px 0;
  border-radius: 12px;
  box-shadow: inset 0 0 0 1px #24243220;
}
#dit-dressing .wd-profile:hover {
  background: #f6f6f9;
  box-shadow: inset 0 0 0 1px #24243245;
}
#dit-dressing .wd-profile[aria-checked=true] {
  background: #eff5ff;
  color: #174fa8;
  box-shadow: inset 0 0 0 1.75px var(--ward-blue);
}
#dit-dressing .wd-scene {
  width: 100%;
  border-radius: 8px;
  height: auto;
  background: #f0f0f2;
  box-shadow: inset 0 0 0 1px #1213300a;
}
#dit-dressing .wd-caption {
  width: 100%;
  padding: 0 6px;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 13px;
  font-weight: 550;
}
#dit-dressing .wd-profile[aria-checked=false] .wd-check {
  visibility: hidden;
}
#dit-dressing .wd-check {
  color: var(--ward-blue);
}
#dit-dressing .wd-rule {
  height: 1px;
  background: #e8e8ed;
  margin: 14px 1px 5px;
}
#dit-dressing .wd-toggle {
  padding: 6px 4px;
  gap: 12px;
  border-radius: 9px;
  justify-content: space-between;
  width: 100%;
  min-height: 36px;
  text-align: left;
  font-weight: 480;
}
#dit-dressing .wd-toggle:hover {
  background: #f5f6f8;
}
#dit-dressing .wd-switch {
  position: relative;
  display: block;
  flex: none;
  width: 34px;
  height: 20px;
  border-radius: 16px;
  background: #898d98;
}
#dit-dressing .wd-switch:after {
  content: "";
  width: 16px;
  height: 16px;
  border-radius: 50%;
  position: absolute;
  left: 2px;
  top: 2px;
  background: #fff;
  box-shadow: 0 1px 3px #2528363d;
}
#dit-dressing [aria-checked=true] .wd-switch {
  background: var(--ward-blue);
}
#dit-dressing [aria-checked=true] .wd-switch:after {
  left: 16px;
}
`;
