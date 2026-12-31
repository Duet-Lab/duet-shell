import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { experimental_Icon as Icon, useRpc } from "@get-bb/plugin-sdk/app";
import { basketGroups, type BasketBusiness, type BasketGroup } from "./basket-groups";
import { buildTree, type TreeNode } from "./navigator-api";
import type { rpcContract } from "./server";
import { hint, problem, type BarActions } from "./tab-bar";
import { TabMenu, TabMenuItem } from "./tab-menu";
import type { IntentTab } from "./tabs";
import { paintFor } from "./wardrobe";
import { pausedAgo } from "./window-tabs";

const BasketIcon = () => (
  <svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.7"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2.5 7h13l-1.4 7.2a1.5 1.5 0 0 1-1.5 1.3H5.4a1.5 1.5 0 0 1-1.5-1.3L2.5 7z" />
    <path d="M6 7l3-4.5L12 7" />
  </svg>
);

/** The project tree, asked for ahead of the first opening and again at each one. The last answer stays if a new one fails. */
function useProjectTree(open: boolean) {
  const rpc = useRpc<typeof rpcContract>();
  const [tree, setTree] = useState<TreeNode[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    rpc.call("navigatorWorkspaces").then(
      ({ workspaces }) => { if (live) { setTree(buildTree(workspaces)); setError(""); } },
      (cause: unknown) => { if (live) setError(cause instanceof Error ? cause.message : String(cause)); },
    );
    return () => { live = false; };
  }, [rpc, open]);
  return { tree, error };
}

type Line = (tab: IntentTab) => ReactNode;

function Business({ business: { project, isRoot, tabs }, line }: { business: BasketBusiness; line: Line }) {
  return (
    <div role="group" aria-label={project.name} className="dit-business" data-root={isRoot ? "" : undefined}>
      <span className="dit-rail" title={project.name} aria-hidden="true">
        {isRoot ? null : <><span className="dit-business-icon">{project.icon}</span>{tabs.length > 1 ? <span className="dit-thread" /> : null}</>}
      </span>
      <div className="dit-lines">{tabs.map(line)}</div>
    </div>
  );
}

/** An enterprise: a rule with its name in it, then its businesses. */
function Enterprise({ group: { root, columns, half, loose }, line }: { group: BasketGroup; line: Line }) {
  if (!root) return <div className="dit-loose">{loose.map(line)}</div>;
  return (
    <div role="group" aria-label={root.name} data-half={half ? "" : undefined}>
      <div className="dit-enterprise" aria-hidden="true">
        <span className="dit-enterprise-icon">{root.icon}</span><span className="dit-enterprise-name">{root.name}</span>
      </div>
      <div className="dit-columns">
        {columns.map((businesses, index) => (
          <div key={index}>{businesses.map((business) => <Business key={business.project.name} business={business} line={line} />)}</div>
        ))}
      </div>
    </div>
  );
}

/** The containing group also holds the Wardrobe. */
export function Basket({ tabs, actions, notice }: { tabs: readonly IntentTab[]; actions: BarActions; notice?: ReactNode }) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [archive, setArchive] = useState(false);
  const { tree, error } = useProjectTree(open);
  const away = tabs.filter(({ place }) => place === "basket");
  const paused = away.filter(({ archived }) => !archived);
  const closed = away.filter(({ archived }) => archived);
  const groups = useMemo(() => basketGroups(tabs.filter(({ place, archived }) => place === "basket" && !archived), tree), [tabs, tree]);
  const now = Date.now();
  const bringBack = (tab: IntentTab) => { setOpen(false); actions.bringBack(tab); };
  const line: Line = (tab) => (
    <TabMenuItem key={tab.id} title={hint(tab, ...(tab.paused ? [`Put away ${pausedAgo(tab.paused, now)}`] : []))} onSelect={() => bringBack(tab)}>
      {/* The color of its tab. Ink is too dark to tell one from another in a dot. */}
      <span className="dit-dot" aria-hidden="true" style={{ "--dit-tab-color": paintFor(tab.color, "joy").tab } as CSSProperties} />
      <span className="dit-name">{tab.name}</span>{problem(tab)}
    </TabMenuItem>
  );
  // What was finished lately is looked up by time.
  const closedLine: Line = (tab) => (
    <TabMenuItem key={tab.id} title={hint(tab)} onSelect={() => bringBack(tab)}>
      <span className="dit-emoji" aria-hidden="true">{tab.emoji}</span>
      <span className="dit-name">{tab.name}</span>{problem(tab)}
      <span className="dit-ago">{pausedAgo(tab.paused, now)}</span>
      <Icon name="Play" className="size-3.5" aria-label="Bring back" />
    </TabMenuItem>
  );
  return (
    <>
      {notice}
      <button ref={button} type="button" className="dit-basket" aria-haspopup="menu" aria-expanded={open}
        aria-label={`Basket, ${paused.length} paused`} onClick={() => { setArchive(false); setOpen(!open); }}>
        <BasketIcon />
        <span className="dit-basket-name">Basket</span>
        <span className="dit-count" data-empty={paused.length ? undefined : ""}>{paused.length}</span>
      </button>
      {open && button.current && (
        <TabMenu key={String(archive)} anchor={button.current} align="end" label={archive ? "Archive" : "Basket"} close={() => setOpen(false)}>
          <div className="dit-menu-list" data-basket={archive || !paused.length ? undefined : ""}>
            {archive ? closed.map(closedLine)
              : groups.map((group) => <Enterprise key={group.root?.name ?? ""} group={group} line={line} />)}
            {(archive ? closed : paused).length === 0 && (
              <p className="dit-empty">{archive ? "No tabs of closed tickets." : "Nothing is paused."}</p>)}
            {!archive && error && paused.length > 0 && !tree.length && (
              <p className="dit-empty">Can&apos;t group by project. {error}</p>)}
          </div>
          <div className="dit-menu-foot">
            <TabMenuItem onSelect={() => setArchive(!archive)}>
              {archive ? "Back to the Basket" : (
                <><Icon name="Archive" className="dit-foot-icon" aria-hidden="true" />{`Archive (${closed.length})`}</>
              )}
            </TabMenuItem>
          </div>
        </TabMenu>
      )}
    </>
  );
}
