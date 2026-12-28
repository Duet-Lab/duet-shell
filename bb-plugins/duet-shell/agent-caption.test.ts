import { equal } from "node:assert/strict";
import { test } from "node:test";
import { captionOf } from "./agent-caption.ts";

test("captionOf splits PascalCase into words and leaves other names alone", () => {
  equal(captionOf("MinecraftGameMaster"), "Minecraft Game Master");
  equal(captionOf("ChiefEngineer"), "Chief Engineer");
  equal(captionOf("HTTPServerBot"), "HTTP Server Bot");
  equal(captionOf("Элон"), "Элон");
  equal(captionOf("Genesis"), "Genesis");
});
