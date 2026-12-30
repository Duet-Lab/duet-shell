// Project trees for the home page, from an ordinary month to the shapes that are easy to get wrong.
// The tests check the rules on them. Drawn, they also show whether the page is good to look at.
//
// One project a line, children indented by two spaces:
//   🚀 Rocket [RKT] *2     its icon, name, ticket code, and that it was opened lately, second to last:
//                          that only decides which enterprises are over the limit
//     🐚 Shell [↳] *1      a desk: it works on the tickets of the project above it
//   💠 Hub (hub)           the project over all enterprises

import { buildTree, type NavigatorWorkspace, type TreeNode } from "./navigator-api.ts";
import type { IntentTab } from "./tabs.ts";

export interface HomeScene { tree: TreeNode[]; tabs: IntentTab[]; /** By line. */ projects: string[]; /** Latest first. */ worked: string[] }

const LINE = /^(?<indent> *)(?:(?<icon>[^\p{L}\p{N}\s]\S*) )?(?<name>.+?)(?: \[(?<code>[A-Z]{3}|↳)\])?(?<hub> \(hub\))?(?<worked> \*(?<order>\d*))?$/u;

export function homeScene(outline: string): HomeScene {
  const workspaces: NavigatorWorkspace[] = [];
  const worked: { name: string; order: number }[] = [];
  const above: string[] = [];
  for (const line of outline.split("\n").filter((text) => text.trim())) {
    const found = LINE.exec(line.trimEnd())?.groups;
    const depth = (found?.indent.length ?? 1) / 2;
    if (!found || !Number.isInteger(depth) || depth > above.length) throw new Error(`Can't read this line: "${line}"`);
    const { name, icon = null, code } = found;
    above.length = depth;
    workspaces.push({
      id: name, name, icon, parent_id: above.at(-1) ?? null, meta: Boolean(found.hub), manifest_error: null,
      description: depth ? null : found.hub ? "The place to come to with anything" : `What ${name} is for, in a few words`,
      ticket_code: code === "↳" ? "inherit" : code ?? null,
    });
    above.push(name);
    if (found.worked) worked.push({ name, order: Number(found.order || Infinity) });
  }
  // Infinity - Infinity isn't a number: without an order the lines keep theirs.
  const names = worked.sort((a, b) => (a.order === b.order ? 0 : a.order - b.order)).map(({ name }) => name);
  const tab: IntentTab = {
    id: "ABC001", projects: names, place: "active", sectionId: "s", name: "", emoji: "", color: null,
    archived: false, paused: null, page: null, open: [], errors: [],
  };
  return { tree: buildTree(workspaces), tabs: [tab], projects: workspaces.map(({ name }) => name), worked: names };
}

export const homeFixtures: readonly { title: string; about: string; outline: string }[] = [
  {
    title: "An ordinary month",
    about: "Businesses with and without desks. Commons was worked on only by itself, Household is a business with a desk, and the hub has a desk too.",
    outline: `
💠 Hub [HUB] (hub)
  📰 News [↳] *
🧬 Workshop
  🚀 Rocket [RKT] *2
    🐚 Shell [↳] *1
    🌳 Orchard [↳] *
    🧩 Puzzle [↳] *
  🎮 Arcade [ARC] *
    🗼 Towers [↳] *
  ⛏️ Quarry [QRY] *
🍀 Commons [COM] *3
📈 Market
  👑 Crown [CRW] *
🏡 Household [HOM]
  🏢 Flat [↳] *
🎨 Studio
  ✍️ Novel [NOV] *
`,
  },
  {
    title: "Enterprises that are businesses",
    about: "An enterprise can keep tickets itself. Alone or with desks only, it is the tile. With businesses inside, it frames them, and its own desks go under its heading.",
    outline: `
🏡 Household [HOM] *1
  🏢 Flat [↳] *
  🛠️ Repairs [↳] *
🍀 Commons [COM] *
🧬 Workshop [WRK] *
  🗂️ Office [↳] *
  🧾 Books [↳] *
  🚀 Rocket [RKT] *
    🐚 Shell [↳] *
  🎮 Arcade [ARC] *
🏫 Academy [ACD] *
  🎒 School [SCH] *
`,
  },
  {
    title: "A business inside a business",
    about: "Rocket has a desk and a business with its own tickets: the desk stays small, the business stays large. Sketches has no tickets, but nobody made it a desk, so it is a business too.",
    outline: `
🧬 Workshop
  🚀 Rocket [RKT] *1
    🐚 Shell [↳] *
    🌱 Sprout [SPR] *
      🔬 Bench [↳] *
    📟 Sketches *
  ⛏️ Quarry [QRY] *
  🗣️ Languages *
📈 Market
  👑 Crown [CRW] *
    🤖 Robot [ROB] *
`,
  },
  {
    title: "A group becomes a business",
    about: "The same Lab twice. At first it only holds businesses and gives the group its name. Once it was worked in itself, it has a tile of its own next to the group.",
    outline: `
🧬 Before
  🚀 Rocket [RKT] *
  ☕ Lab
    ⛏️ Quarry [QRY] *
    🔊 Reader [RDR] *
🧪 After
  🛰️ Satellite [SAT] *
  ☕ Lab again [LAB] *
    🌙 Moon [MON] *
    🎩 Hat [HAT] *
`,
  },
  {
    title: "Groups of businesses",
    about: "Lab only groups. Concepts holds a group in a group, and the border of that one names both. Bureau groups and keeps tickets of its own. One business of a group needs no group.",
    outline: `
💠 Hub [HUB] (hub)
🧬 Workshop
  🚀 Rocket [RKT] *1
    🐚 Shell [↳] *
  ☕ Lab
    ⛏️ Quarry [QRY] *2
    🔊 Reader [RDR] *
    🌙 Moon [MON] *
    🎩 Hat [HAT] *
  🌀 Concepts
    💎 Core [COR] *
    🧇 Design
      🖼️ Frames [FRM] *
      📐 Methods [MET] *
🍀 Commons
  🌊 Harbor
    🤝 Alliance *
    📊 Outline *
  📚 School
    🧠 Mind *
    🔄 Circles *
📈 Market
  🧭 Bureau [BUR] *
    👑 Crown [CRW] *
    🐆 Lynx [LNX] *
🏂 Family
  🐳 Leisure
    🌾 Valley [VAL] *
    🐉 Haven [HAV]
  💰 Budget *
`,
  },
  {
    title: "Seven levels deep",
    about: "Long chains fold to what was worked in. The first has work only at its end, the second in two places, the third all along. None of them has a fork in it but the second, so only that one has a group.",
    outline: `
🧬 One end
  🌀 A2
    🌀 A3
      🌀 A4
        🌀 A5
          🌀 A6
            🧪 Deep one *1
🍀 Two ends
  🌀 B2
    🌀 B3
      🧭 Fork
        🌀 B5
          🌀 B6
            🧪 Deep two *2
        🧪 Shallow *
📈 All along *
  🔴 Second *
    🟠 Third *
      🟡 Fourth *
        🟢 Fifth *
          🔵 Sixth *
            🟣 Seventh *3
`,
  },
  {
    title: "The busiest month",
    about: "Nine enterprises were worked in, seven are shown. Rows of five, six, seven and nine tiles, and a business with nine desks.",
    outline: `
💠 Hub [HUB] (hub)
  📰 News [↳] *
  🗃️ Archive [↳] *
  🧹 Upkeep [↳] *
🧬 Workshop
  🚀 Rocket [RKT] *
    🐚 Shell [↳] *
    🌳 Orchard [↳] *
    🧩 Puzzle [↳] *
    🏎️ Car [↳] *
    📟 Console [↳] *
    🤖 Cockpit [↳] *
    🌱 Sprout [↳] *
    🔭 Telescope [↳] *
    🎯 Target [↳] *
  🎮 Arcade [ARC] *
  ⛏️ Quarry [QRY] *
  🔊 Reader [RDR] *
  🌙 Moon [MON] *
🍀 Commons
  🌊 Harbor *
  📚 School *
  🤝 Alliance *
  📊 Outline *
  🎪 Fair *
  🧭 Course *
📈 Market
  👑 Crown *
  🐆 Lynx *
  💡 Lessons *
  👋 Bridge *
  🥇 Gold *
  🛢️ Oil *
  🌽 Corn *
🏂 Family
  🐳 Leisure
    🌾 Valley *
    🐉 Haven *
    🏔️ Parks *
    🎲 Dice *
    ⛺ Camp *
    🎣 Lake *
    🚲 Rides *
    🎬 Films *
    🎻 Music *
🏡 Household
  🏢 Flat *
🎨 Studio
  ✍️ Novel *
🏫 Academy *
🚢 Eighth *
🛰️ Ninth *
`,
  },
  {
    title: "Long names and no icons",
    about: "A name breaks after an underscore first, and inside a word only when nothing else helps.",
    outline: `
Enterprise_With_A_Name_That_Never_Seems_To_End
  Business_Whose_Name_Is_Rather_Long [BIZ] *
    Desk_Of_Systematic_Methodologies_2026 [↳] *
    Donaudampfschifffahrtsgesellschaftskapitän [↳] *
  Two [TWO] *
  Three [THR] *
  Four [FOU] *
Donaudampfschifffahrtsgesellschaftskapitänsmütze *
Short
  Business_Whose_Name_Is_Long_As_Well *
`,
  },
  { title: "One enterprise, no hub", about: "A single narrow card.", outline: "🧬 Workshop\n  🚀 Rocket [RKT] *\n    🐚 Shell [↳] *" },
  { title: "The first day", about: "Nobody has worked anywhere yet.", outline: "💠 Hub [HUB] (hub)\n🧬 Workshop\n  🚀 Rocket [RKT]" },
];

const story = (lab: string, reader: string, pets: string) => `
🧬 Workshop
  🚀 Rocket [RKT] *
    🐚 Shell [↳] *
  ☕ Lab${lab}
    ⛏️ Quarry [QRY] *
    🔊 Reader${reader}
    🐾 Pets${pets}
`;
/** One tree as time goes by. A small change of it should be a small change of the page. */
export const homeStory: readonly { title: string; outline: string }[] = [
  { title: "Lab only holds businesses", outline: story("", " *", "") },
  { title: "Lab gets a ticket code", outline: story(" [LAB]", " *", "") },
  { title: "Work begins in Lab itself", outline: story(" [LAB] *", " *", "") },
  { title: "And in one more business", outline: story(" [LAB] *", " *", " *") },
  { title: "A month without Lab and Reader", outline: story(" [LAB]", "", " *") },
  { title: "Only Quarry is left", outline: story(" [LAB]", "", "") },
];
