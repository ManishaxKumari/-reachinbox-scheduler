// Joins class names and drops falsy ones: cx("a", isOn && "b", undefined) -> "a b".
// A three-line helper instead of a dependency (clsx) for the one thing we need.
export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}
