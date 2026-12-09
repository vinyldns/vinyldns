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

import type { RecordSet } from "../types/record";

const CSV_HEADERS = [
  "FQDN",
  "Record ID",
  "Name",
  "Type",
  "TTL",
  "Record Data",
  "Zone",
  "Zone ID",
  "Zone Access Type",
  "Owner Group Name",
  "Created Date",
];

export function formatRecordData(
  record: RecordSet["records"],
  type: string,
): string {
  if (!record?.length) return "";

  return record
    .map((item) => {
      switch (type) {
        case "A":
        case "AAAA":
          return String(item.address ?? "");
        case "CNAME":
          return String(item.cname ?? "");
        case "TXT":
        case "SPF":
          return String(item.text ?? "");
        case "NS":
          return String(item.nsdname ?? "");
        case "PTR":
          return String(item.ptrdname ?? "");
        case "MX":
          return `preference=${item.preference ?? ""}, exchange=${item.exchange ?? ""}`;
        case "SOA":
          return `mname=${item.mname ?? ""}, rname=${item.rname ?? ""}, serial=${item.serial ?? ""}, refresh=${item.refresh ?? ""}, retry=${item.retry ?? ""}, expire=${item.expire ?? ""}, minimum=${item.minimum ?? ""}`;
        case "DS":
          return `keyTag=${item.keytag ?? ""}, algorithm=${item.algorithm ?? ""}, digestType=${item.digesttype ?? ""}, digest=${item.digest ?? ""}`;
        case "SRV":
          return `priority=${item.priority ?? ""}, weight=${item.weight ?? ""}, port=${item.port ?? ""}, target=${item.target ?? ""}`;
        case "NAPTR":
          return `order=${item.order ?? ""}, preference=${item.preference ?? ""}, flags=${item.flags ?? ""}, service=${item.service ?? ""}, regexp=${item.regexp ?? ""}, replacement=${item.replacement ?? ""}`;
        case "SSHFP":
          return `algorithm=${item.algorithm ?? ""}, type=${item.fingerprintType ?? ""}, fingerprint=${item.fingerprint ?? ""}`;
        default:
          return "";
      }
    })
    .join("\n");
}

export function toCsvCell(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

function ownerGroupName(
  record: RecordSet,
  privateZoneOwners: Record<string, string>,
): string {
  if (record.zoneShared) return record.ownerGroupName || "Unowned";
  return (
    privateZoneOwners[record.zoneId] ||
    record.ownerGroupName ||
    "Unowned"
  );
}

export function buildRecordSearchCsv(
  records: RecordSet[],
  privateZoneOwners: Record<string, string> = {},
): string {
  const rows = records.map((record) =>
    [
      record.fqdn,
      record.id,
      record.name,
      record.type,
      record.ttl,
      formatRecordData(record.records, record.type),
      record.zoneName,
      record.zoneId,
      record.zoneShared ? "Shared" : "Private",
      ownerGroupName(record, privateZoneOwners),
      record.created ? new Date(record.created).toISOString() : "",
    ]
      .map(toCsvCell)
      .join(","),
  );

  return `\uFEFF${[CSV_HEADERS.join(","), ...rows].join("\n")}`;
}

export function buildRecordSearchCsvFilename(
  recordName: string,
  recordType: string,
  now = new Date(),
): string {
  const safeRecordName = recordName
    .replace(/\*/g, "")
    .replace(/[^a-zA-Z0-9.-]/g, "_");
  const recordLabel = recordType ? "recordset_search" : "recordsets_search";
  const timestamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");
  const time = [
    String(now.getHours()).padStart(2, "0"),
    String(now.getMinutes()).padStart(2, "0"),
    String(now.getSeconds()).padStart(2, "0"),
  ].join("-");

  return safeRecordName
    ? `${safeRecordName}-${recordLabel}-${timestamp}_${time}.csv`
    : `recordsets_search-${timestamp}_${time}.csv`;
}

