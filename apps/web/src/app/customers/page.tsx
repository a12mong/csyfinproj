"use client";

import { useEffect, useState, useCallback, FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import DashboardLayout from "@/components/DashboardLayout";
import FormModal from "@/components/FormModal";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch } from "@/lib/api";
import { toastSuccess, alertError } from "@/lib/swal";
import { TH } from "@/lib/format";
import { confirmIdCard } from "@/lib/idCard";
import type { Customer, PaginatedResponse } from "@csyfinproj/shared";
import { NavTabs } from "@/components/Tabs";
import { Badge, Button, Card, EmptyRow, HeadRow, Input, Label, LoadingRows, Notice, PageHeader, Pager, Textarea, Th } from "@/components/ui";

const PAGE_SIZE = 20;

// กลุ่มประเภทลูกค้า: ทั่วไป (personal/individual) กับสถาบันการเงิน/ไฟแนนซ์ (finance)
type TypeFilter = "all" | "general" | "finance";

const TYPE_FILTERS: Array<{ value: TypeFilter; label: string; apiTypes?: string }> = [
  { value: "all", label: "ทั้งหมด" },
  { value: "general", label: "ลูกค้าทั่วไป", apiTypes: "personal,individual" },
  { value: "finance", label: "ไฟแนนซ์/สถาบันการเงิน", apiTypes: "finance" },
];

// ─── Add Customer Form ────────────────────────────────────────────────────────

interface NewCustomerForm {
  name: string;
  phone: string;
  id_card_number: string;
  email: string;
  line_id: string;
  address: string;
}

const INITIAL_FORM: NewCustomerForm = {
  name: "",
  phone: "",
  id_card_number: "",
  email: "",
  line_id: "",
  address: "",
};

function FieldError({ message }: { message?: string }) {
  if (!message) return null;
  return <p className="mt-1 text-xs text-red-600">{message}</p>;
}

interface AddCustomerFormProps {
  onSuccess: (customer: Customer) => void;
  onCancel: () => void;
}

function AddCustomerForm({ onSuccess, onCancel }: AddCustomerFormProps) {
  const [form, setForm] = useState<NewCustomerForm>(INITIAL_FORM);
  const [errors, setErrors] = useState<Partial<NewCustomerForm>>({});
  const [consent, setConsent] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  function set(field: keyof NewCustomerForm, value: string) {
    setForm((f) => ({ ...f, [field]: value }));
    setErrors((e) => ({ ...e, [field]: undefined }));
  }

  function validate(): boolean {
    const newErrors: Partial<NewCustomerForm> = {};
    if (!form.name.trim()) newErrors.name = "กรุณากรอกชื่อ";
    if (!form.phone.trim()) newErrors.phone = "กรุณากรอกเบอร์โทรศัพท์";
    if (!form.id_card_number.trim()) {
      newErrors.id_card_number = "กรุณากรอกเลขบัตรประชาชน";
    } else if (form.id_card_number.replace(/\D/g, "").length !== 13) {
      newErrors.id_card_number = "เลขบัตรประชาชนต้องมี 13 หลัก";
    }
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!validate()) return;
    if (!(await confirmIdCard(form.id_card_number))) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const body: Record<string, string | boolean> = {
        name: form.name.trim(),
        phone: form.phone.trim(),
        id_card_number: form.id_card_number.replace(/\D/g, ""),
        consent_accepted: consent,
      };
      if (form.email.trim()) body.email = form.email.trim();
      if (form.line_id.trim()) body.line_id = form.line_id.trim();
      if (form.address.trim()) body.address = form.address.trim();

      const res = await apiFetch<{ data: Customer }>("/customers", {
        method: "POST",
        body: JSON.stringify(body),
      });
      toastSuccess("เพิ่มลูกค้าสำเร็จ");
      onSuccess(res.data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "ไม่สามารถเพิ่มลูกค้าได้";
      setSubmitError(msg);
      alertError(msg);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4" noValidate>
      <label className="flex items-start gap-2 text-xs text-gray-600 bg-gray-50 border border-gray-200 rounded-lg p-3">
        <input
          type="checkbox"
          checked={consent}
          onChange={(e) => setConsent(e.target.checked)}
          className="mt-0.5 rounded border-gray-300"
        />
        <span>
          ลูกค้ายินยอมให้เก็บและใช้ข้อมูลส่วนบุคคลเพื่อการซื้อขาย สัญญาเช่าซื้อ
          และการแจ้งเตือนการชำระเงิน ตาม{" "}
          <a href="/privacy-policy" target="_blank" className="text-primary-600 underline">
            นโยบายความเป็นส่วนตัว
          </a>{" "}
          (PDPA)
        </span>
      </label>

      {submitError && (
        <Notice tone="error">{submitError}</Notice>
      )}

      <div>
        <Label required>ชื่อ-นามสกุล</Label>
        <Input value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="สมชาย ใจดี" />
        <FieldError message={errors.name} />
      </div>

      <div>
        <Label required>เบอร์โทรศัพท์</Label>
        <Input type="tel" value={form.phone} onChange={(e) => set("phone", e.target.value)} placeholder="081-234-5678" />
        <FieldError message={errors.phone} />
      </div>

      <div>
        <Label required>เลขบัตรประชาชน</Label>
        <Input
          value={form.id_card_number}
          onChange={(e) => set("id_card_number", e.target.value)}
          className="font-mono"
          placeholder="1234567890123"
          maxLength={17}
        />
        <FieldError message={errors.id_card_number} />
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div>
          <Label>อีเมล</Label>
          <Input
            type="email"
            value={form.email}
            onChange={(e) => set("email", e.target.value)}
            placeholder="somchai@example.com"
          />
        </div>
        <div>
          <Label>LINE ID</Label>
          <Input value={form.line_id} onChange={(e) => set("line_id", e.target.value)} placeholder="@somchai" />
          <p className="mt-1 text-xs text-gray-400">
            จดไว้ดูเท่านั้น ข้อความจะส่งได้หลังลูกค้าเชื่อมบัญชี LINE
          </p>
        </div>
      </div>

      <div>
        <Label>ที่อยู่</Label>
        <Textarea
          rows={2}
          value={form.address}
          onChange={(e) => set("address", e.target.value)}
          className="resize-none"
          placeholder="123 หมู่ 4 ตำบล…"
        />
      </div>

      <div className="flex gap-3 pt-2">
        <Button onClick={onCancel} size="lg">ยกเลิก</Button>
        <Button type="submit" disabled={submitting} variant="primary" size="lg" className="flex-1">
          {submitting ? "กำลังเพิ่ม…" : "เพิ่มลูกค้า"}
        </Button>
      </div>
    </form>
  );
}

// ─── Customers Page ───────────────────────────────────────────────────────────

export default function CustomersPage() {
  const router = useRouter();
  const { hasPermission, hasAction } = useAuth();
  const canEdit = hasPermission("customers", "canEdit");
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showAddModal, setShowAddModal] = useState(false);

  const fetchCustomers = useCallback(
    async (currentPage: number, searchTerm: string, filter: TypeFilter) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({
          page: String(currentPage),
          limit: String(PAGE_SIZE),
        });
        if (searchTerm) params.set("search", searchTerm);
        const apiTypes = TYPE_FILTERS.find((f) => f.value === filter)?.apiTypes;
        if (apiTypes) params.set("type", apiTypes);

        const res = await apiFetch<PaginatedResponse<Customer>>(
          `/customers?${params}`
        );
        setCustomers(res.data);
        setTotal(res.total);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "ไม่สามารถโหลดข้อมูลลูกค้าได้"
        );
      } finally {
        setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    fetchCustomers(page, search, typeFilter);
  }, [page, search, typeFilter, fetchCustomers]);

  function handleSearch(value: string) {
    setSearch(value);
    setPage(1);
  }

  function handleTypeFilter(value: TypeFilter) {
    setTypeFilter(value);
    setPage(1);
  }

  function handleAddSuccess(customer: Customer) {
    setShowAddModal(false);
    router.push(`/customers/${customer.id}`);
  }

  return (
    <DashboardLayout>
      <div className="px-8 py-6">
        {/* Header */}
        <PageHeader title="ลูกค้า" note={`ทั้งหมด ${total} ราย`}>
          {canEdit && (
            <Button onClick={() => setShowAddModal(true)} variant="primary">
              <span>+</span> เพิ่มลูกค้า
            </Button>
          )}
        </PageHeader>

        {/* Navigation Tabs (สไตล์เดียวกับหน้า /inventory) */}
        <NavTabs tabs={TYPE_FILTERS} value={typeFilter} onChange={handleTypeFilter} className="mb-6" />

        {/* Search */}
        <div className="mb-6">
          <Input
            placeholder={`ค้นหาด้วยชื่อ เบอร์โทร หรือเลขบัตรประชาชน${
              hasAction("customers", "view_pii") ? "" : " (ครบ 13 หลัก)"
            }…`}
            value={search}
            onChange={(e) => handleSearch(e.target.value)}
            className="max-w-md"
          />
        </div>

        {error && (
          <Notice tone="error" className="mb-4">{error}</Notice>
        )}

        {/* Table */}
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <HeadRow>
                  <Th>ชื่อ</Th>
                  <Th>ประเภท</Th>
                  <Th>เบอร์โทร</Th>
                  <Th>เลขบัตรประชาชน</Th>
                  <Th>อีเมล</Th>
                  <Th />
                </HeadRow>
              </thead>
              <tbody>
                {loading ? (
                  <LoadingRows columns={6} rows={8} />
                ) : customers.length === 0 ? (
                  <EmptyRow columns={6}>ไม่พบลูกค้า{" "}
                      {canEdit && (
                        <Button onClick={() => setShowAddModal(true)} variant="link">เพิ่มลูกค้าใหม่?</Button>
                      )}</EmptyRow>
                ) : (
                  customers.map((customer) => (
                    <tr
                      key={customer.id}
                      className="border-b border-gray-50 hover:bg-gray-50 transition-colors"
                    >
                      <td className="px-5 py-3 font-medium">
                        <Link href={`/customers/${customer.id}`} className="text-primary-600 hover:underline">
                          {customer.name}
                        </Link>
                      </td>
                      <td className="px-5 py-3">
                        <Badge tone={customer.type === "finance" ? "indigo" : "gray"}>
                          {TH.customerType[customer.type ?? "personal"] ?? "บุคคลทั่วไป"}
                        </Badge>
                      </td>
                      <td className="px-5 py-3 text-gray-600">
                        {customer.phone}
                      </td>
                      <td className="px-5 py-3 text-gray-500 font-mono text-xs">
                        {customer.idCardNumber}
                      </td>
                      <td className="px-5 py-3 text-gray-500">
                        {customer.email ?? "—"}
                      </td>
                      <td className="px-5 py-3 text-right">
                        <Link
                          href={`/customers/${customer.id}`}
                          className="text-primary-600 hover:text-primary-700 text-xs font-medium"
                        >
                          ดูรายละเอียด
                        </Link>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          <Pager inCard page={page} pageSize={PAGE_SIZE} total={total} disabled={loading} onChange={setPage} />
        </Card>
      </div>

      {/* Add Customer Modal */}
      <FormModal
        open={showAddModal}
        onClose={() => setShowAddModal(false)}
        title="เพิ่มลูกค้า"
      >
        <AddCustomerForm
          onSuccess={handleAddSuccess}
          onCancel={() => setShowAddModal(false)}
        />
      </FormModal>
    </DashboardLayout>
  );
}
