import { STATUSES, type ProjectStatus } from "@/lib/statuses";

interface StatusTextProps {
  status: ProjectStatus;
  /** Size and weight from the caller; the colour is always the text's own. */
  className?: string;
  /** The element drawn: a `span` unless a board draws the status as a paragraph. */
  as?: "span" | "p";
}

/**
 * A project's status, as the boards draw it: the word from the fixed set in
 * `lib/statuses.ts` and nothing else. No dot, and no colour per status.
 */
export default function StatusText({
  status,
  className,
  as: Tag = "span",
}: StatusTextProps) {
  return (
    <Tag data-status={status} className={className}>
      {STATUSES[status].label}
    </Tag>
  );
}
