/*
 * Copyright 2018 Comcast Cable Communications Management, LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { describe, expect, it } from "vitest";
import type { RecordSet } from "../../types/record";
import {
  buildRecordSearchCsv,
  buildRecordSearchCsvFilename,
  formatRecordData,
  toCsvCell,
} from "../../utils/recordSearchCsv";

function record(overrides: Partial<RecordSet> = {}): RecordSet {
  return {
    id: "record-1",
    zoneId: "zone-1",
    zoneName: "example.com.",
    fqdn: "host.example.com.",
    name: "host",
    type: "A",
    status: "Active",
    created: "2026-12-08T08:00:00Z",
    ttl: 300,
    records: [{ address: "192.0.2.1" }],
    zoneShared: true,
    ...overrides,
  };
}

describe("record search CSV helpers", () => {
  it.each([
    ["A", [{ address: "192.0.2.1" }], "192.0.2.1"],
    ["AAAA", [{ address: "2001:db8::1" }], "2001:db8::1"],
    ["CNAME", [{ cname: "target.example." }], "target.example."],
    ["NS", [{ nsdname: "ns1.example." }], "ns1.example."],
    ["PTR", [{ ptrdname: "host.example." }], "host.example."],
    ["TXT", [{ text: 'say "hello"' }], 'say "hello"'],
    ["SPF", [{ text: "v=spf1 ~all" }], "v=spf1 ~all"],
    [
      "MX",
      [{ preference: 10, exchange: "mail.example." }],
      "preference=10, exchange=mail.example.",
    ],
    [
      "SOA",
      [
        {
          mname: "ns1.example.",
          rname: "admin.example.",
          serial: 1,
          refresh: 2,
          retry: 3,
          expire: 4,
          minimum: 5,
        },
      ],
      "mname=ns1.example., rname=admin.example., serial=1, refresh=2, retry=3, expire=4, minimum=5",
    ],
    [
      "DS",
      [
        { keytag: 123, algorithm: 8, digesttype: 2, digest: "abcdef" },
      ],
      "keyTag=123, algorithm=8, digestType=2, digest=abcdef",
    ],
    [
      "SRV",
      [{ priority: 1, weight: 2, port: 443, target: "service.example." }],
      "priority=1, weight=2, port=443, target=service.example.",
    ],
    [
      "NAPTR",
      [
        {
          order: 1,
          preference: 2,
          flags: "U",
          service: "SIP",
          regexp: "x",
          replacement: ".",
        },
      ],
      "order=1, preference=2, flags=U, service=SIP, regexp=x, replacement=.",
    ],
    [
      "SSHFP",
      [{ algorithm: 1, fingerprintType: 2, fingerprint: "abcdef" }],
      "algorithm=1, type=2, fingerprint=abcdef",
    ],
  ])("formats %s record data", (type, values, expected) => {
    expect(
      formatRecordData(values as RecordSet["records"], type),
    ).toBe(expected);
  });

  it("joins multiple record values with newline characters", () => {
    expect(
      formatRecordData(
        [{ text: "first" }, { text: "second" }] as RecordSet["records"],
        "TXT",
      ),
    ).toBe("first\nsecond");
  });

  it("escapes quotes, commas, newlines, and spreadsheet formulas", () => {
    expect(toCsvCell('say "hello", now')).toBe('"say ""hello"", now"');
    expect(toCsvCell("first\nsecond")).toBe('"first\nsecond"');
    expect(toCsvCell("=HYPERLINK(\"x\")")).toBe(
      '"\'=HYPERLINK(""x"")"',
    );
  });

  it("builds the reference schema and resolves private-zone owners", () => {
    const csv = buildRecordSearchCsv(
      [
        record({
          ownerGroupName: "Shared owner",
        }),
        record({
          id: "record-2",
          zoneId: "private-zone",
          zoneName: "private.example.",
          fqdn: "private.private.example.",
          zoneShared: false,
          ownerGroupName: undefined,
        }),
      ],
      { "private-zone": "Private owner" },
    );

    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain(
      "FQDN,Record ID,Name,Type,TTL,Record Data,Zone,Zone ID,Zone Access Type,Owner Group Name,Created Date",
    );
    expect(csv).toContain('"Shared","Shared owner"');
    expect(csv).toContain('"Private","Private owner"');
    expect(csv).toContain('"2026-12-08T08:00:00.000Z"');
  });

  it("uses Unowned when ownership is unavailable", () => {
    const csv = buildRecordSearchCsv([
      record({ zoneShared: false, ownerGroupName: undefined }),
    ]);
    expect(csv).toContain('"Private","Unowned"');
  });

  it("uses the same safe, timestamped filename for typed and untyped searches", () => {
    const now = new Date(2026, 11, 8, 14, 5, 9);
    expect(buildRecordSearchCsvFilename("*.example com", "TXT", now)).toBe(
      ".example_com-recordsets_search-2026-12-08_14-05-09.csv",
    );
    expect(buildRecordSearchCsvFilename("*.example com", "", now)).toBe(
      ".example_com-recordsets_search-2026-12-08_14-05-09.csv",
    );
    expect(buildRecordSearchCsvFilename("", "", now)).toBe(
      "recordsets_search-2026-12-08_14-05-09.csv",
    );
  });
});

