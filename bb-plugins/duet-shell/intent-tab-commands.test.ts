import { deepStrictEqual, equal } from "node:assert/strict";
import test from "node:test";
import { intentTabCommands, newThreadCommand, watchIntentModifier, type IntentModifier } from "./intent-tab-commands.ts";

test("desktop defaults use Command on macOS and Alt on Windows and Linux", () => {
  for (const platform of ["mac", "windows", "linux"] as const) {
    const commands = intentTabCommands(() => undefined, platform);
    commands.forEach(({ defaultShortcut }, i) => {
      deepStrictEqual(defaultShortcut, {
        key: String(i + 1),
        meta: platform === "mac",
        alt: platform !== "mac",
      });
    });
  }
  equal(intentTabCommands(() => undefined)[0].defaultShortcut, undefined);
});

test("New thread is a BB command that opens the page through the surface that invoked it", () => {
  const opened: string[] = [];
  const command = newThreadCommand<string>((navigate) => opened.push(navigate));
  deepStrictEqual(command.defaultShortcut, { key: "n", mod: true });
  command.run({ navigate: "focused surface" });
  deepStrictEqual(opened, ["focused surface"]);
});

for (const modifier of ["Meta", "Alt"] as const) {
  test(`${modifier} hints appear immediately and clear on release and blur`, () => {
    const target = new EventTarget();
    const updates: (IntentModifier | null)[] = [];
    const stop = watchIntentModifier(target, (held) => updates.push(held));
    const key = (type: string, key: string) => target.dispatchEvent(
      Object.assign(new Event(type, { cancelable: true }), {
        key,
        metaKey: modifier === "Meta" && type === "keydown",
        altKey: modifier === "Alt" && type === "keydown",
        getModifierState: () => false,
      }),
    );
    equal(key("keydown", modifier), true);
    deepStrictEqual(updates, [modifier]);
    equal(key("keydown", "1"), true);
    key("keyup", modifier);
    key("keydown", modifier);
    target.dispatchEvent(new Event("blur"));
    stop();
    key("keydown", modifier);
    target.dispatchEvent(new Event("blur"));
    deepStrictEqual(updates, [modifier, null, modifier, null]);
  });
}

test("AltGr and Ctrl+Alt do not show Alt hints or consume input", () => {
  const target = new EventTarget();
  const stop = watchIntentModifier(target, (held) => equal(held, null));
  for (const [key, ctrlKey, altGraph] of [
    ["AltGraph", false, true], ["Alt", true, false], ["Alt", false, true],
  ] as const) {
    const event = Object.assign(new Event("keydown", { cancelable: true }), {
      key, ctrlKey, altKey: true, getModifierState: (name: string) => name === "AltGraph" && altGraph,
    });
    equal(target.dispatchEvent(event), true);
  }
  stop();
});

test("numbered commands follow the displayed order, not the initial order", () => {
  const clicks: number[] = [];
  const tabs = Array.from({ length: 10 }, (_, index) => ({
    click() { clicks.push(index); },
  }));
  const commands = intentTabCommands((index) => tabs[index]);
  equal(commands.length, 9);
  equal(commands[0].id, "select-intent-1");
  equal(commands[8].id, "select-intent-9");
  commands[0].run();
  commands[8].run();
  tabs.reverse();
  commands[0].run();
  deepStrictEqual(clicks, [0, 8, 9]);
});

test("a missing tab never redirects the command to another tab", () => {
  let clicks = 0;
  const tabs = [{ click() { clicks++; } }];
  const [first, second] = intentTabCommands((index) => tabs[index]);
  equal(first.isAvailable(), true);
  equal(second.isAvailable(), false);
  second.run();
  tabs.pop();
  first.run();
  equal(first.isAvailable(), false);
  equal(clicks, 0);
});
