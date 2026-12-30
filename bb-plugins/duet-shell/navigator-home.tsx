import { Fragment, useMemo } from "react";
import { homePage, type HomeCard, type HomeRun, type HomeTile, type NavigatorWorkspace, type TreeNode } from "./navigator-api.ts";
import type { IntentTab } from "./tabs.ts";

type Choose = (name: string) => void;

const press = "rounded-lg outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring";

function Desks({ nodes, choose, className }: { nodes: readonly TreeNode[]; choose: Choose; className: string }) {
  if (!nodes.length) return null;
  return (
    <ul className={className}>
      {nodes.map(({ workspace }) => (
        <li key={workspace.id} className="min-w-0">
          <button {...buttonOf(workspace, choose)}
            className={`flex max-w-full items-start gap-1.5 px-1.5 py-1 text-left text-sm text-muted-foreground hover:text-foreground ${press}`}>
            {workspace.icon ? <span aria-hidden="true">{workspace.icon}</span> : null}<span className="min-w-0 break-words"><Name name={workspace.name} /></span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** A business: always this large, with its desks as lines under it. */
function Tile({ tile: { node: { workspace }, desks }, choose, className }: { tile: HomeTile; choose: Choose; className?: string }) {
  return (
    <div className={className}>
      <button {...buttonOf(workspace, choose)} className={`flex w-full flex-col items-center gap-1 px-1 py-3 text-center text-sm font-medium ${press}`}>
        <span aria-hidden="true" className="text-4xl leading-tight">{workspace.icon}</span>
        <span className="max-w-full break-words"><Name name={workspace.name} /></span>
      </button>
      <Desks nodes={desks} choose={choose} className="mx-auto w-fit max-w-full" />
    </div>
  );
}

/**
 * The businesses of an enterprise in rows. One with desks is wider: their names need the room. A
 * group is never split between rows while it fits in one, and has a border of its own: where it
 * ends is seen, not worked out. What fits into a gap above goes there.
 */
function Runs({ runs, choose }: { runs: readonly HomeRun[]; choose: Choose }) {
  const width = (tiles: readonly HomeTile[]) => {
    const wide = tiles.filter(({ desks }) => desks.length).length;
    return `(${2 * (tiles.length - wide)} + ${wide} * var(--wide))`;
  };
  const span = (tiles: readonly HomeTile[]) => ({ gridColumn: `span min(var(--columns), ${width(tiles)})` });
  const all = width(runs.flatMap(({ tiles }) => tiles));
  // As many columns as a row has or as there is content for. One too many is squeezed into the row.
  const columns = { "--columns": `min(${all}, var(--row) + max(0, var(--row) + 2 - ${all}))`, gridTemplateColumns: "repeat(var(--columns), minmax(0, 1fr))" };
  const cell = (tile: HomeTile) => (
    <li key={tile.node.workspace.id} className="relative min-w-0 px-1" style={span([tile])}><Tile tile={tile} choose={choose} /></li>
  );
  // The name of a group lies in the gap over its row, so icons in a row are on one level with a group or without.
  const grouped = runs.some(({ path }) => path.length);
  return (
    <div className={`@container border-t border-border p-2.5 ${grouped ? "pt-5" : ""}`}>
      <ul className={`grid grid-flow-row-dense items-start ${grouped ? "gap-y-5" : ""} [--row:4] [--wide:2] @min-[21rem]:[--row:6] @min-[21rem]:[--wide:3] @min-[28rem]:[--row:8] @min-[35rem]:[--row:10]`}
        style={columns}>
        {runs.map(({ path, tiles }) => (path.length ? (
          <li key={path.map(({ workspace }) => workspace.name).join("/")} className="relative grid grid-cols-subgrid items-start pb-1"
            style={span(tiles)}>
            <span aria-hidden="true" className="absolute inset-x-1 -top-1 bottom-0 rounded-xl border border-border" />
            <Path path={path} />
            <ul className="contents">{tiles.map(cell)}</ul>
          </li>
        ) : tiles.map(cell)))}
      </ul>
    </div>
  );
}

/**
 * Who holds a group, on its border. Only a name: a holder that was opened has a tile to press.
 * Short of room, the outer names give way first, down to their icons.
 */
const Path = ({ path }: { path: readonly TreeNode[] }) => (
  <span className="absolute -top-4 left-3 z-10 flex h-6 items-center gap-2 bg-background px-1.5 text-xs text-muted-foreground" style={{ maxWidth: "calc(100% - 1.5rem)" }}>
    {path.map(({ workspace }, index) => (
      <Fragment key={workspace.id}>
        {index ? <span aria-hidden="true">/</span> : null}
        <span title={workspace.name} data-workspace={workspace.name} className="flex min-w-0 items-center gap-1" style={{ flexShrink: index === path.length - 1 ? 1 : 1000 }}>
          {workspace.icon ? <span aria-hidden="true" className="shrink-0">{workspace.icon}</span> : null}
          <span className="truncate">{workspace.name}</span>
        </span>
      </Fragment>
    ))}
  </span>
);

/**
 * An enterprise around its businesses. When it was opened itself, its heading is as large as a tile
 * and can be pressed like one.
 */
function Frame({ card: { node: { workspace }, opened, desks, runs }, choose, heading }: { card: HomeCard; choose: Choose; heading?: string }) {
  const name = <span className="block break-words font-semibold">{heading ?? <Name name={workspace.name} />}</span>;
  return (
    <>
      {opened || heading !== undefined ? (
        <button {...buttonOf(workspace, choose)} className="flex w-full items-center gap-3 px-4 py-3 text-left text-sm outline-none hover:bg-muted focus-visible:bg-muted">
          {workspace.icon ? <span aria-hidden="true" className="text-4xl leading-none">{workspace.icon}</span> : null}
          <span className="min-w-0">{name}{workspace.description ? <span className="block text-muted-foreground">{workspace.description}</span> : null}</span>
        </button>
      ) : (
        <div data-workspace={workspace.name} title={workspace.description ?? undefined} className="flex items-center gap-2 px-4 py-2 text-sm">
          {workspace.icon ? <span aria-hidden="true">{workspace.icon}</span> : null}{name}
        </div>
      )}
      <Desks nodes={desks} choose={choose} className="flex flex-wrap gap-1 border-t border-border px-2 py-1.5" />
      {runs.length ? <Runs runs={runs} choose={choose} /> : null}
    </>
  );
}

/** A folder name breaks between its words, `Two_Words` or `TwoWords`, not in the middle of one. */
const Name = ({ name }: { name: string }) => name.split(/(?<=_)|(?<=\p{Ll})(?=\p{Lu})/u).map((word, index) => <Fragment key={index}>{index ? <wbr /> : null}{word}</Fragment>);

const buttonOf = ({ name, description }: NavigatorWorkspace, choose: Choose) =>
  ({ type: "button", "data-workspace": name, title: description ?? undefined, onClick: () => choose(name) }) as const;

/** An enterprise. When only it and its desks were opened, it is itself the business to show. */
function Card({ card, choose }: { card: HomeCard; choose: Choose }) {
  const wide = card.runs.reduce((count, { tiles }) => count + tiles.length, 0) > 1;
  return (
    <li className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-border" style={wide ? { gridColumn: "1 / -1" } : undefined}>
      {card.runs.length ? <Frame card={card} choose={choose} /> : <Tile tile={card} choose={choose} className="my-auto p-2.5" />}
    </li>
  );
}

/** The page of a tab where nothing is chosen yet: where to start, and where the person worked lately. */
export function NavigatorHome({ tree, tabs, choose }: { tree: readonly TreeNode[]; tabs: readonly IntentTab[]; choose: Choose }) {
  const { meta, cards } = useMemo(() => homePage(tabs, tree, Date.now()), [tabs, tree]);
  return (
    <div className="h-full overflow-y-auto" style={{ padding: "0 20px" }}>
      <div className="space-y-6" style={{ maxWidth: 780, margin: "28px auto 32px" }} data-duet-home="">
        {meta ? (
          <div className="overflow-hidden rounded-xl border border-border">
            <Frame card={meta} choose={choose} heading={`Not sure where to start? Start with ${meta.node.workspace.name}.`} />
          </div>
        ) : null}
        {cards.length ? (
          <section aria-label="Recents" className="space-y-2.5">
            <h2 className="text-xs font-semibold text-muted-foreground">Recents</h2>
            {/* A card with several businesses takes a whole row. Cards after it fill the gap a row before it may have. */}
            <ul className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 13rem), 1fr))", gridAutoFlow: "dense" }}>
              {cards.map((card) => <Card key={card.node.workspace.id} card={card} choose={choose} />)}
            </ul>
          </section>
        ) : null}
        <p className="text-center text-sm text-muted-foreground">
          {meta || cards.length ? "Or choose" : "Choose"} a project or a desk in the catalog on the left.
        </p>
      </div>
    </div>
  );
}
