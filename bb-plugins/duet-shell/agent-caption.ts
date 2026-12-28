/** `MinecraftGameMaster` reads as "Minecraft Game Master", so a shelf caption can wrap between words. */
export function captionOf(name: string): string {
  return name
    .replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, "$1 $2")
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2");
}
