import type { SingleChange } from "../types/dnsChange";

export function expandTxtChange<
  T extends Pick<SingleChange, "type" | "record">,
>(change: T): T[] {
  const text = change.record?.text;
  if (change.type !== "TXT" || typeof text !== "string") return [change];

  const values = text
    .split(/\r?\n/)
    .map((value) => value.trim())
    .filter((value) => value.length > 0);

  // Match the legacy submission flow: normalize only multi-value input.
  if (values.length <= 1) return [change];
  return values.map((value) => ({
    ...change,
    record: { ...change.record, text: value },
  }));
}

export function txtGroupKey(change: SingleChange): string {
  return JSON.stringify([
    change.zoneId,
    change.recordName,
    change.type,
    change.changeType,
  ]);
}

export function buildTxtRecordGroups(
  changes: SingleChange[],
): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const change of changes) {
    const text = change.record?.text;
    if (change.type !== "TXT" || typeof text !== "string" || !text) continue;
    const key = txtGroupKey(change);
    const values = groups.get(key) ?? [];
    values.push(text);
    groups.set(key, values);
  }
  return groups;
}

export function visibleTxtChanges(changes: SingleChange[]): SingleChange[] {
  return changes.filter(
    (change, index) =>
      change.type !== "TXT" ||
      index === 0 ||
      txtGroupKey(changes[index - 1]) !== txtGroupKey(change),
  );
}
