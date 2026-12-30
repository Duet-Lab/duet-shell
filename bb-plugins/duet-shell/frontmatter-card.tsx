import type { MarkdownDocument } from "./frontmatter";

/** The fields of a document above its text. */
export function FrontmatterCard({ frontmatter, invalidFrontmatter }: Pick<MarkdownDocument, "frontmatter" | "invalidFrontmatter">) {
  if (invalidFrontmatter !== undefined) {
    return (
      <div className="mb-6 whitespace-pre-wrap rounded-lg border border-border bg-muted/35 px-3.5 py-2.5 text-xs">{invalidFrontmatter}</div>
    );
  }
  if (frontmatter.length === 0) return null;
  return (
    <dl className="mb-6 flex flex-wrap gap-x-5 gap-y-1.5 rounded-lg border border-border bg-muted/35 px-3.5 py-2.5 text-xs">
      {frontmatter.map(({ key, value }) => (
        <div key={key} className="inline-flex items-baseline gap-1.5">
          <dt className="text-muted-foreground">{key}:</dt>
          <dd className="whitespace-pre-wrap font-medium text-foreground">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
