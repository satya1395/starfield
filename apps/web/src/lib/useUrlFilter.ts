import { useEffect, useState } from "react";

/**
 * A search box whose value lives in the URL. Typing updates the box at once and the URL after a
 * short pause; a link that changes the URL updates the box.
 */
export function useUrlFilter(value: string, onCommit: (next: string) => void) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  useEffect(() => {
    if (draft === value) return;
    const t = setTimeout(() => onCommit(draft), 250);
    return () => clearTimeout(t);
  }, [draft, value, onCommit]);
  return [draft, setDraft] as const;
}
