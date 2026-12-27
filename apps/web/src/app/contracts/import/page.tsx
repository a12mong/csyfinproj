"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { BikeText } from "@/components/Bike";
import DashboardLayout from "@/components/DashboardLayout";
import { Pills } from "@/components/Tabs";
import PermissionGuard from "@/components/PermissionGuard";
import { useAuth } from "@/contexts/AuthContext";
import { ApiError } from "@/lib/api";
import { alertError, confirm, toastSuccess } from "@/lib/swal";
import { formatDate, formatPrice } from "@/lib/format";
import IncompleteContracts from "./IncompleteContracts";
import { MISSING_LABELS, type ImportIssue, type ImportPreview, type ImportResult, type PreviewContract } from "./types";
import { Badge, Button, buttonClass, PageHeader, type Tone } from "@/components/ui";

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000/api/v1";

/** Multipart POST: apiFetch always sends JSON. */
async function uploadFile<T>(path: string, file: File, fields: Record<string, string> = {}): Promise<T> {
  const form = new FormData();
  // Fields go first so the server has them when it reaches the file
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  form.append("file", file);
  const res = await fetch(`${API_BASE_URL}${path}`, { method: "POST", credentials: "include", body: form });
  const body = await res.json().catch(() => ({ error: res.statusText }));
  if (!res.ok) throw new ApiError(body.error || res.statusText, res.status);
  return body as T;
}

type Filter = "all" | PreviewContract["status"];

const STATUS: Record<PreviewContract["status"], { label: string; tone: Tone }> = {
  ready: { label: "พร้อมนำเข้า", tone: "green" },
  error: { label: "ต้องแก้", tone: "red" },
  already_imported: { label: "มีในระบบแล้ว", tone: "gray" },
};

const issueText = (i: ImportIssue) => `แผ่น ${i.sheet} แถว ${i.row}${i.column ? ` ช่อง ${i.column}` : ""}: ${i.message}`;

export default function ContractImportPage() {
  return (
    <PermissionGuard page="contracts">
      <DashboardLayout>
        <ContractImport />
      </DashboardLayout>
    </PermissionGuard>
  );
}

function ContractImport() {
  const { hasAction } = useAuth();
  const canImport = hasAction("contracts", "import");
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState<"checking" | "importing" | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [importedAt, setImportedAt] = useState(0);

  async function check(chosen: File) {
    setFile(chosen);
    setPreview(null);
    setResult(null);
    setFilter("all");
    setBusy("checking");
    try {
      const res = await uploadFile<{ data: ImportPreview }>("/contract-imports/preview", chosen);
      setPreview(res.data);
    } catch (err) {
      setFile(null);
      alertError(err instanceof Error ? err.message : "ตรวจไฟล์ไม่สำเร็จ");
    } finally {
      setBusy(null);
      // Lets the same file be chosen again after it is corrected
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  async function runImport() {
    if (!file || !preview || busy) return;
    const skipped = preview.error_count > 0 ? ` อีก ${preview.error_count} สัญญาที่ต้องแก้จะยังไม่ถูกนำเข้า` : "";
    const ok = await confirm({
      title: `นำเข้า ${preview.ready_count} สัญญา?`,
      text: `ยอดคงเหลือรวม ${formatPrice(preview.ready_remaining)}${skipped}`,
      confirmText: "นำเข้า",
    });
    if (!ok) return;
    setBusy("importing");
    try {
      const res = await uploadFile<{ data: ImportResult }>("/contract-imports", file, { file_hash: preview.file_hash });
      setResult(res.data);
      setPreview(null);
      setImportedAt(Date.now());
    } catch (err) {
      alertError(err instanceof Error ? err.message : "นำเข้าไม่สำเร็จ");
    } finally {
      setBusy(null);
    }
  }

  async function copyIssues() {
    if (!preview) return;
    const lines = [
      ...preview.file_issues.map(issueText),
      ...preview.contracts
        .filter((c) => c.status === "error")
        .flatMap((c) =>
          c.issues.filter((i) => i.level === "error").map((i) => `${c.account_no || "(ไม่มีเลขที่บัญชี)"} ${c.customer_name}: ${issueText(i)}`)
        ),
    ];
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      toastSuccess("คัดลอกรายการที่ต้องแก้แล้ว");
    } catch {
      alertError("คัดลอกไม่สำเร็จ");
    }
  }

  const shown = preview?.contracts.filter((c) => filter === "all" || c.status === filter) ?? [];

  return (
    <div className="px-8 py-6">
      <PageHeader
        title="นำเข้าสัญญาเดิม"
        note="นำสัญญาที่ผ่อนอยู่แล้วบนกระดาษเข้าระบบ พร้อมรถ ลูกค้า ใบขาย ค่างวด และประวัติการชำระ"
        trail={[{ href: "/contracts", label: "สัญญาเช่าซื้อ" }]}
      />

      {canImport && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
          <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-5">
            <h2 className="text-sm font-semibold text-gray-900">1. ให้ร้านกรอกไฟล์ Excel</h2>
            <p className="text-sm text-gray-500 mt-1 mb-4">กระดาษ 1 ใบ = 1 แถว วิธีกรอกและตัวอย่างอยู่ในไฟล์</p>
            <a
              href={`${API_BASE_URL}/contract-imports/template`}
              className={buttonClass()}
            >
              ดาวน์โหลดแบบกรอก
            </a>
          </div>
          <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-5">
            <h2 className="text-sm font-semibold text-gray-900">2. ตรวจไฟล์ที่กรอกแล้ว</h2>
            <p className="text-sm text-gray-500 mt-1 mb-4">ขั้นนี้ยังไม่บันทึกอะไร จะแสดงผลตรวจให้ดูก่อน</p>
            <input
              ref={inputRef}
              type="file"
              accept=".xlsx"
              className="hidden"
              onChange={(e) => {
                const chosen = e.target.files?.[0];
                if (chosen) check(chosen);
              }}
            />
            <Button onClick={() => inputRef.current?.click()} disabled={busy !== null} variant="primary">
              {busy === "checking" ? "กำลังตรวจ…" : "เลือกไฟล์"}
            </Button>
            {file && <span className="ml-3 text-sm text-gray-500 break-all">{file.name}</span>}
          </div>
        </div>
      )}

      {result && <ResultPanel result={result} />}

      {preview && (
        <div className="bg-white rounded-xl border border-gray-200 shadow-sm mb-6">
          <div className="px-5 py-4 border-b border-gray-100 flex flex-wrap items-center gap-3">
            <Pills
              tabs={[
                { value: "all", label: `ทั้งหมด (${preview.contracts.length})` },
                { value: "ready", label: `${STATUS.ready.label} (${preview.ready_count})` },
                { value: "error", label: `${STATUS.error.label} (${preview.error_count})` },
                { value: "already_imported", label: `${STATUS.already_imported.label} (${preview.already_imported_count})` },
              ]}
              value={filter}
              onChange={setFilter}
            />
            <div className="ml-auto flex items-center gap-2">
              {(preview.error_count > 0 || preview.file_issues.length > 0) && (
                <Button onClick={copyIssues}>คัดลอกรายการที่ต้องแก้</Button>
              )}
              <Button onClick={runImport} disabled={busy !== null || preview.ready_count === 0} variant="primary">
                {busy === "importing" ? "กำลังนำเข้า…" : `นำเข้า ${preview.ready_count} สัญญา`}
              </Button>
            </div>
          </div>

          <p className="px-5 py-3 text-sm text-gray-600 border-b border-gray-100">
            สัญญาที่พร้อมนำเข้า: จ่ายค่างวดแล้วรวม <strong>{formatPrice(preview.ready_paid)}</strong> คงเหลือรวม{" "}
            <strong>{formatPrice(preview.ready_remaining)}</strong> เทียบกับยอดรวมของร้านก่อนกดนำเข้า
            รถที่เข้าใหม่จะมีราคาทุนเป็น 0 เพราะกระดาษไม่ได้บอกไว้
          </p>

          {preview.file_issues.length > 0 && (
            <ul className="px-5 py-3 border-b border-gray-100 bg-red-50 text-sm text-red-700 space-y-1">
              {preview.file_issues.map((i, n) => (
                <li key={n}>{issueText(i)}</li>
              ))}
            </ul>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-100 bg-gray-50 text-gray-500">
                  <th className="text-left px-4 py-3 font-medium">แถว</th>
                  <th className="text-left px-4 py-3 font-medium">เลขที่บัญชี / ผู้เช่าซื้อ</th>
                  <th className="text-left px-4 py-3 font-medium">รถ</th>
                  <th className="text-right px-4 py-3 font-medium">ค่างวด</th>
                  <th className="text-left px-4 py-3 font-medium">งวดแรก / งวดสุดท้าย</th>
                  <th className="text-right px-4 py-3 font-medium">จ่ายแล้ว</th>
                  <th className="text-right px-4 py-3 font-medium">คงเหลือ</th>
                  <th className="text-left px-4 py-3 font-medium">ผลตรวจ</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((c) => (
                  <tr key={c.row} className="border-b border-gray-50 align-top">
                    <td className="px-4 py-3 text-gray-500">{c.row}</td>
                    <td className="px-4 py-3">
                      <p className="font-medium text-gray-900 font-mono whitespace-nowrap">{c.account_no || "—"}</p>
                      <p className="text-gray-600">{c.customer_name || "—"}</p>
                    </td>
                    {c.summary ? (
                      <>
                        {/* In one column: the result at the end of the row has to stay in sight */}
                        <td className="px-4 py-3 text-gray-700">
                          {c.summary.motorcycle ? <BikeText bike={c.summary.motorcycle} className="min-w-[10.5rem]" /> : "—"}
                        </td>
                        <td className="px-4 py-3 text-right text-gray-900 whitespace-nowrap">
                          {formatPrice(c.summary.installment_amount)}
                          <p className="text-xs text-gray-500">{c.summary.num_installments} งวด</p>
                        </td>
                        <td className="px-4 py-3 text-gray-700 whitespace-nowrap">
                          {formatDate(c.summary.first_due_date)}
                          <p className="text-xs text-gray-500">{formatDate(c.summary.last_due_date)}</p>
                        </td>
                        <td className="px-4 py-3 text-right text-gray-700 whitespace-nowrap">
                          {c.summary.paid_installments} งวด
                          <p className="text-xs text-gray-500">{formatPrice(c.summary.paid_amount)}</p>
                        </td>
                        <td className="px-4 py-3 text-right font-medium text-gray-900 whitespace-nowrap">
                          {formatPrice(c.summary.remaining)}
                          {c.summary.overdue_installments > 0 && (
                            <p className="text-xs font-normal text-red-600">เกินกำหนด {c.summary.overdue_installments} งวด</p>
                          )}
                        </td>
                      </>
                    ) : (
                      <td colSpan={5} />
                    )}
                    <td className="px-4 py-3 min-w-[240px] whitespace-normal">
                      <Badge tone={STATUS[c.status].tone}>{STATUS[c.status].label}</Badge>
                      <ul className="mt-1 space-y-1 text-xs">
                        {c.issues.map((i, n) => (
                          <li key={n} className={i.level === "error" ? "text-red-700" : "text-amber-700"}>
                            {issueText(i)}
                          </li>
                        ))}
                        {c.missing.length > 0 && (
                          <li className="text-gray-500">เติมทีหลังได้: {c.missing.map((m) => MISSING_LABELS[m]).join(", ")}</li>
                        )}
                      </ul>
                    </td>
                  </tr>
                ))}
                {shown.length === 0 && (
                  <tr>
                    <td colSpan={8} className="px-5 py-8 text-center text-gray-400">ไม่มีรายการ</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <IncompleteContracts key={importedAt} />
    </div>
  );
}

function ResultPanel({ result }: { result: ImportResult }) {
  const imported = result.results.filter((r) => r.status === "imported");
  const failed = result.results.filter((r) => r.status === "failed");
  return (
    <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-5 mb-6">
      <h2 className="text-sm font-semibold text-gray-900">
        นำเข้าแล้ว {result.imported_count} สัญญา
        {result.error_count + result.failed_count > 0 && ` ยังไม่ได้นำเข้า ${result.error_count + result.failed_count} สัญญา`}
      </h2>
      {result.error_count > 0 && (
        <p className="text-sm text-gray-600 mt-1">
          แก้แถวที่ผิดในไฟล์เดิมแล้วเลือกไฟล์อีกครั้งได้เลย สัญญาที่เข้าแล้วจะถูกข้าม ไม่เข้าซ้ำ
        </p>
      )}
      {failed.length > 0 && (
        <ul className="mt-3 text-sm text-red-700 space-y-1">
          {failed.map((r) => (
            <li key={r.row}>แถว {r.row} {r.account_no}: {r.message}</li>
          ))}
        </ul>
      )}
      {imported.length > 0 && (
        <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm max-h-48 overflow-y-auto">
          {imported.map((r) => (
            <li key={r.row}>
              <Link href={`/contracts/${r.contract_id}`} className="text-primary-600 hover:underline">
                {r.account_no} {r.customer_name}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
