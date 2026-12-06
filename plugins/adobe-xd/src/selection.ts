export function selectRange(
  ordered: readonly string[], selected: ReadonlySet<string>, anchor: string | undefined,
  target: string, extend: boolean, checked: boolean,
): Set<string> {
  const from = anchor === undefined ? -1 : ordered.indexOf(anchor);
  const to = ordered.indexOf(target);
  const range = extend && from >= 0 && to >= 0
    ? ordered.slice(Math.min(from, to), Math.max(from, to) + 1) : [target];
  const next = new Set(selected);
  for (const id of range) {
    if (checked) next.add(id);
    else next.delete(id);
  }
  return next;
}
