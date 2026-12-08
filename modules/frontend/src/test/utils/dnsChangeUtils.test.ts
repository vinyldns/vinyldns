import { describe, expect, it } from "vitest";
import type { SingleChange } from "../../types/dnsChange";
import {
  buildTxtRecordGroups,
  expandTxtChange,
  txtGroupKey,
  visibleTxtChanges,
} from "../../utils/dnsChangeUtils";

function txt(overrides: Partial<SingleChange> = {}): SingleChange {
  return {
    id: "txt-1",
    changeType: "Add",
    inputName: "txt.example.",
    recordName: "txt",
    zoneId: "zone-1",
    type: "TXT",
    ttl: 300,
    status: "Complete",
    record: { text: "first" },
    ...overrides,
  };
}

describe("expandTxtChange", () => {
  it.each(["\n", "\r\n"])(
    "splits %j-separated values, trims each line, and skips blank lines",
    (newline) => {
      const change = txt({
        record: {
          text: `  "first",  ${newline}${newline} second ${newline}  `,
        },
      });
      const original = structuredClone(change);
      expect(expandTxtChange(change)).toEqual([
        { ...change, record: { text: '"first",' } },
        { ...change, record: { text: "second" } },
      ]);
      expect(change).toEqual(original);
    },
  );

  it.each(["Add", "DeleteRecord", "DeleteRecordSet"] as const)(
    "preserves action, TTL, and input name for %s",
    (changeType) => {
      const change = txt({ changeType, record: { text: "same\nsame" } });
      expect(expandTxtChange(change)).toEqual([
        { ...change, record: { text: "same" } },
        { ...change, record: { text: "same" } },
      ]);
    },
  );

  it.each(["single", "  single \n\n", "", " \n ", '"one","two"', "a\\nb"])(
    "retains legacy single-value/empty handling for %j",
    (text) => {
      const change = txt({ record: { text } });
      expect(expandTxtChange(change)).toEqual([change]);
    },
  );

  it("does not expand SPF, non-TXT records, or records without text", () => {
    for (const change of [
      txt({ type: "SPF", record: { text: "first\nsecond" } }),
      txt({ type: "A", record: { address: "1.2.3.4" } }),
      txt({ record: undefined }),
      txt({ record: {} }),
    ]) {
      expect(expandTxtChange(change)).toEqual([change]);
    }
  });
});

describe("TXT detail grouping", () => {
  it("keeps group values in API order, including duplicates, without mutating changes", () => {
    const changes = [
      txt(),
      txt({ id: "txt-2", record: { text: "second" } }),
      txt({ id: "txt-3" }),
      txt({ id: "empty", record: {} }),
      txt({ id: "spf", type: "SPF" }),
    ];
    const original = structuredClone(changes);
    expect(buildTxtRecordGroups(changes).get(txtGroupKey(changes[0]))).toEqual([
      "first",
      "second",
      "first",
    ]);
    expect(changes).toEqual(original);
  });

  it.each([
    { zoneId: "zone-2" },
    { recordName: "different" },
    { type: "SPF" },
    { changeType: "DeleteRecordSet" as const },
  ])("separates groups by %j", (overrides) => {
    const changes = [txt(), txt({ id: "other", ...overrides })];
    expect(visibleTxtChanges(changes)).toEqual(changes);
    expect(txtGroupKey(changes[0])).not.toBe(txtGroupKey(changes[1]));
  });

  it("only hides adjacent matching TXT rows, as in the original portal", () => {
    const first = txt();
    const second = txt({ id: "second" });
    const separator = txt({ id: "a", type: "A" });
    const last = txt({ id: "last" });
    expect(visibleTxtChanges([first, second, separator, last])).toEqual([
      first,
      separator,
      last,
    ]);
    expect(visibleTxtChanges([first, last])).toEqual([first]);
    expect(visibleTxtChanges([])).toEqual([]);
    expect(buildTxtRecordGroups([]).size).toBe(0);
  });
});
