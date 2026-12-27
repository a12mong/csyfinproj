"use client";

import { useEffect, useState, useCallback, FormEvent } from "react";
import { BikeCells, BikeHeads } from "@/components/Bike";
import DashboardLayout from "@/components/DashboardLayout";
import Select from "@/components/Select";
import StatusBadge from "@/components/StatusBadge";
import FormModal from "@/components/FormModal";
import { useAuth } from "@/contexts/AuthContext";
import { ApiError, apiFetch } from "@/lib/api";
import { toastSuccess, alertError } from "@/lib/swal";
import { formatPrice, TH } from "@/lib/format";
import CostField, {
  CostCells,
  CostHeaders,
  EMPTY_COST,
  confirmCost,
  costChanged,
  costError,
  costInput,
  costPayload,
  type CostInput,
} from "@/components/CostField";
import { NavTabs, Pills } from "@/components/Tabs";
import CardList from "@/components/bike-cards/CardList";
import PricesModal from "@/components/bike-cards/PricesModal";
import type { Motorcycle, PaginatedResponse, Addon } from "@csyfinproj/shared";
import { Badge, Button, EmptyRow, filterClass, HeadRow, IconButton, Input, Label, LoadingRows, Notice, PageHeader, Pager, TableCard, Textarea, Th } from "@/components/ui";

type Tab = "motorcycles" | "cards" | "addons" | "services";
const TABS: Array<{ value: Tab; label: string }> = [
  { value: "motorcycles", label: "รถจักรยานยนต์" },
  { value: "cards", label: "Item card รถ" },
  { value: "addons", label: "อะไหล่และอุปกรณ์เสริม" },
  { value: "services", label: "รายการบริการและของแถม" },
];

const MOTO_STATUSES = [
  ...(["in_stock", "reserved", "sold"] as const).map((value) => ({ value: value as string, label: TH.motorcycleStatus[value]! })),
  { value: "", label: "ทั้งหมด" },
];

const ADDON_TYPE_TH: Record<string, string> = {
  part: "อะไหล่",
  accessory: "อุปกรณ์เสริม",
  service: "บริการ",
};

const PAGE_SIZE = 20;

/** Typed text that is a whole number of pieces */
const isStockCount = (text: string) => /^\d+$/.test(text.trim());

function FieldError({ message }: { message?: string }) {
  if (!message) return null;
  return <p className="mt-1 text-xs text-red-600">{message}</p>;
}

function ActiveBadge({ active }: { active: boolean }) {
  return (
    <Badge tone={active ? "green" : "gray"}>{active ? "ใช้งาน" : "ปิดใช้งาน"}</Badge>
  );
}

// ─── Add Motorcycle Form ──────────────────────────────────────────────────────

interface NewMotorcycleForm {
  brand: string;
  model: string;
  year: string;
  chassis_number: string;
  engine_number: string;
  color: string;
  selling_price: string;
}

const INITIAL_FORM: NewMotorcycleForm = {
  brand: "Yamaha",
  model: "",
  year: String(new Date().getFullYear()),
  chassis_number: "",
  engine_number: "",
  color: "",
  selling_price: "",
};

interface AddMotorcycleFormProps {
  onSuccess: () => void;
  onCancel: () => void;
}

function AddMotorcycleForm({ onSuccess, onCancel }: AddMotorcycleFormProps) {
  const { hasAction } = useAuth();
  const canSeeCost = hasAction("inventory", "view_cost_price") && hasAction("inventory", "edit_cost_price");
  const canPrice = hasAction("inventory", "set_selling_price");
  const [form, setForm] = useState<NewMotorcycleForm>(INITIAL_FORM);
  const [cost, setCost] = useState<CostInput>(EMPTY_COST);
  const [errors, setErrors] = useState<Partial<NewMotorcycleForm> & { cost?: string }>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  function set(field: keyof NewMotorcycleForm, value: string) {
    setForm((f) => ({ ...f, [field]: value }));
    setErrors((e) => ({ ...e, [field]: undefined }));
  }

  function validate(): boolean {
    const newErrors: typeof errors = {};
    if (!form.brand.trim()) newErrors.brand = "กรุณากรอกยี่ห้อ";
    if (!form.model.trim()) newErrors.model = "กรุณากรอกรุ่น";
    const year = parseInt(form.year);
    if (!form.year || isNaN(year) || year < 1900 || year > 2100) {
      newErrors.year = "กรุณากรอกปี ค.ศ. ที่ถูกต้อง (เช่น 2024)";
    }
    if (!form.chassis_number.trim())
      newErrors.chassis_number = "กรุณากรอกเลขตัวถัง";
    if (!form.engine_number.trim())
      newErrors.engine_number = "กรุณากรอกเลขเครื่องยนต์";
    if (!form.color.trim()) newErrors.color = "กรุณากรอกสี";
    const badCost = canSeeCost ? costError(cost) : undefined;
    if (badCost) newErrors.cost = badCost;
    if (form.selling_price && !(parseFloat(form.selling_price) > 0)) {
      newErrors.selling_price = "กรุณากรอกราคาขายที่ถูกต้อง";
    }
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!validate()) return;
    if (canSeeCost && !(await confirmCost(cost))) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      await apiFetch<{ data: Motorcycle }>("/motorcycles", {
        method: "POST",
        body: JSON.stringify({
          brand: form.brand.trim(),
          model: form.model.trim(),
          year: parseInt(form.year),
          chassis_number: form.chassis_number.trim(),
          engine_number: form.engine_number.trim(),
          color: form.color.trim(),
          ...(canSeeCost && costPayload(cost)),
          ...(form.selling_price && { selling_price: parseFloat(form.selling_price) }),
        }),
      });
      toastSuccess("เพิ่มรถเรียบร้อยแล้ว");
      onSuccess();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "เพิ่มรถไม่สำเร็จ";
      setSubmitError(msg);
      alertError(msg);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4" noValidate>
      {submitError && (
        <Notice tone="error">{submitError}</Notice>
      )}

      <div className="grid grid-cols-2 gap-4">
        <div>
          <Label>ยี่ห้อ</Label>
          <Input value={form.brand} onChange={(e) => set("brand", e.target.value)} placeholder="Yamaha" />
          <FieldError message={errors.brand} />
        </div>
        <div>
          <Label required>ปี</Label>
          <Input
            type="number"
            value={form.year}
            onChange={(e) => set("year", e.target.value)}
            placeholder="2024"
            min={1900}
            max={2100}
          />
          <FieldError message={errors.year} />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div>
          <Label required>แบบ/รุ่นรถ</Label>
          <Input value={form.model} onChange={(e) => set("model", e.target.value)} placeholder="NMAX 155" />
          <FieldError message={errors.model} />
        </div>
        <div>
          <Label required>สี</Label>
          <Input value={form.color} onChange={(e) => set("color", e.target.value)} placeholder="เช่น ดำ" />
          <FieldError message={errors.color} />
        </div>
      </div>

      <div>
        <Label required>หมายเลขตัวถัง</Label>
        <Input
          value={form.chassis_number}
          onChange={(e) => set("chassis_number", e.target.value)}
          className="font-mono"
          placeholder="SG5EJ-000001"
        />
        <FieldError message={errors.chassis_number} />
      </div>

      <div>
        <Label required>หมายเลขเครื่อง</Label>
        <Input
          value={form.engine_number}
          onChange={(e) => set("engine_number", e.target.value)}
          className="font-mono"
          placeholder="G3C9E-000001"
        />
        <FieldError message={errors.engine_number} />
      </div>

      {canSeeCost && (
        <CostField
          required
          value={cost}
          onChange={(value) => {
            setCost(value);
            setErrors((e) => ({ ...e, cost: undefined }));
          }}
          error={errors.cost}
        />
      )}
      {!canSeeCost && (
        <p className="text-xs text-gray-500">ราคาทุนให้ผู้ที่มีสิทธิ์แก้ราคาทุนกรอกเพิ่มภายหลัง</p>
      )}

      {canPrice ? (
        <div>
          <Label>ราคาขายรวม VAT (บาท)</Label>
          <Input
            type="number"
            value={form.selling_price}
            onChange={(e) => set("selling_price", e.target.value)}
            placeholder="ตั้งทีหลังได้"
            min={1}
            step={0.01}
          />
          <FieldError message={errors.selling_price} />
        </div>
      ) : (
        <p className="text-xs text-gray-500">ราคาขายให้เจ้าของร้านตั้งทีหลัง รถจะขายได้เมื่อมีราคา</p>
      )}

      <div className="flex gap-2 pt-2">
        <Button onClick={onCancel} size="lg">ยกเลิก</Button>
        <Button type="submit" disabled={submitting} variant="primary" size="lg" className="flex-1">
          {submitting ? "กำลังเพิ่ม…" : "เพิ่มรถ"}
        </Button>
      </div>
    </form>
  );
}

// ─── Add/Edit Addon Form ──────────────────────────────────────────────────────

interface AddonFormState {
  type: "part" | "accessory" | "service";
  sku: string;
  name: string;
  description: string;
  price: string;
  stock_qty: string;
}

const INITIAL_ADDON_FORM = (typeLimit?: "part" | "accessory" | "service"): AddonFormState => ({
  type: typeLimit ?? "part",
  sku: "",
  name: "",
  description: "",
  price: "",
  stock_qty: "",
});

interface AddonFormProps {
  addon?: Addon | null;
  typeLimit?: "part" | "accessory" | "service";
  onSuccess: () => void;
  onCancel: () => void;
}

function AddonForm({ addon, typeLimit, onSuccess, onCancel }: AddonFormProps) {
  const { hasAction } = useAuth();
  const canSeeCost = hasAction("inventory", "view_cost_price") && hasAction("inventory", "edit_cost_price");
  const [form, setForm] = useState<AddonFormState>(() => {
    if (addon) {
      return {
        type: addon.type,
        sku: addon.sku ?? "",
        name: addon.name,
        description: addon.description ?? "",
        price: String(addon.price),
        stock_qty: String(addon.stockQty),
      };
    }
    return INITIAL_ADDON_FORM(typeLimit);
  });

  const [initialCost] = useState<CostInput>(() =>
    addon && canSeeCost ? costInput(addon.costPrice, addon.costVat) : EMPTY_COST
  );
  const [cost, setCost] = useState<CostInput>(initialCost);
  const [errors, setErrors] = useState<Partial<AddonFormState> & { cost?: string }>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  function set(field: keyof AddonFormState, value: string) {
    setForm((f) => ({ ...f, [field]: value }));
    setErrors((e) => ({ ...e, [field]: undefined }));
  }

  const hasNewCost = canSeeCost && form.type !== "service" && costChanged(cost, initialCost);

  function validate(): boolean {
    const newErrors: typeof errors = {};
    if (!form.name.trim()) newErrors.name = "กรุณากรอกชื่อ";

    const price = parseFloat(form.price);
    if (!form.price || isNaN(price) || price < 0) {
      newErrors.price = "กรุณากรอกราคาขายที่ถูกต้อง";
    }

    if (form.type !== "service") {
      const badCost = hasNewCost ? costError(cost) : undefined;
      if (badCost) newErrors.cost = badCost;

      if (!addon && form.stock_qty && !isStockCount(form.stock_qty)) {
        newErrors.stock_qty = "กรุณากรอกจำนวนเต็มที่ไม่ติดลบ";
      }
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!validate()) return;
    if (hasNewCost && !(await confirmCost(cost))) return;

    const name = form.name.trim();
    const description = form.description.trim() || null;
    const price = parseFloat(form.price);
    // Of an existing item only what was changed: someone else may have changed the
    // rest meanwhile. Null clears a text. A service has no SKU, cost or stock.
    const body: Record<string, unknown> = {
      ...(name !== addon?.name && { name }),
      ...((!addon || description !== (addon.description || null)) && { description }),
      ...((!addon || price !== Number(addon.price)) && { price }),
      ...(form.type !== addon?.type && { type: form.type }),
      ...(form.type !== "service" &&
        form.sku.trim() !== (addon?.sku ?? "") && { sku: form.sku.trim() || null }),
      ...(hasNewCost && costPayload(cost)),
      // Stock of an existing item is changed from the list
      ...(form.type !== "service" && !addon && { stock_qty: Number(form.stock_qty || 0) }),
    };

    if (Object.keys(body).length === 0) {
      toastSuccess("ไม่มีการเปลี่ยนแปลง");
      onCancel();
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    try {
      if (addon) {
        await apiFetch(`/addons/${addon.id}`, {
          method: "PATCH",
          body: JSON.stringify(body),
        });
        toastSuccess("แก้ไขรายการสินค้าเรียบร้อยแล้ว");
      } else {
        await apiFetch("/addons", {
          method: "POST",
          body: JSON.stringify(body),
        });
        toastSuccess("เพิ่มรายการสินค้าเรียบร้อยแล้ว");
      }
      onSuccess();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "บันทึกรายการไม่สำเร็จ";
      setSubmitError(msg);
      alertError(msg);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4" noValidate>
      {submitError && (
        <Notice tone="error">{submitError}</Notice>
      )}

      {!typeLimit && (
        <div>
          <Label>ประเภท</Label>
          <Select aria-label="ประเภท" value={form.type} onChange={(e) => set("type", e.target.value)}>
            <option value="part">อะไหล่</option>
            <option value="accessory">อุปกรณ์เสริม</option>
            <option value="service">รายการบริการ</option>
          </Select>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <Label required>ชื่อ</Label>
          <Input
            value={form.name}
            onChange={(e) => set("name", e.target.value)}
            placeholder={form.type === "service" ? "เช่น พ.ร.บ." : "เช่น หมวกกันน็อก รุ่น X"}
          />
          <FieldError message={errors.name} />
        </div>

        {form.type !== "service" && (
          <div>
            <Label>SKU</Label>
            <Input value={form.sku} onChange={(e) => set("sku", e.target.value)} className="font-mono" placeholder="SKU-12345" />
            <FieldError message={errors.sku} />
          </div>
        )}
      </div>

      <div>
        <Label>รายละเอียด</Label>
        <Textarea
          value={form.description}
          onChange={(e) => set("description", e.target.value)}
          placeholder="กรอกรายละเอียดสินค้า…"
          rows={3}
        />
        <FieldError message={errors.description} />
      </div>

      {canSeeCost && form.type !== "service" && (
        <CostField
          value={cost}
          onChange={(value) => {
            setCost(value);
            setErrors((e) => ({ ...e, cost: undefined }));
          }}
          error={errors.cost}
          note={
            addon && addon.costVat == null && !hasNewCost
              ? "รายการนี้ยังไม่เคยบันทึกยอด VAT ใส่ยอด VAT หรือติ๊กรวม VAT ถ้าต้องการบันทึก"
              : undefined
          }
        />
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <Label required>ราคาขายรวม VAT (บาท)</Label>
          <Input
            type="number"
            value={form.price}
            onChange={(e) => set("price", e.target.value)}
            placeholder="650"
            min={0}
            step={0.01}
          />
          <FieldError message={errors.price} />
        </div>

        {form.type !== "service" && (
          <div>
            <Label>จำนวนสต็อก</Label>
            <Input
              type="number"
              value={form.stock_qty}
              disabled={!!addon} // Don't allow changing stock qty via text edit in Edit mode; use adjustments
              onChange={(e) => set("stock_qty", e.target.value)}
              placeholder="10"
              min={0}
              step={1}
            />
            <FieldError message={errors.stock_qty} />
          </div>
        )}
      </div>

      <div className="flex gap-2 pt-2">
        <Button onClick={onCancel} size="lg">ยกเลิก</Button>
        <Button type="submit" disabled={submitting} variant="primary" size="lg" className="flex-1">
          {submitting ? "กำลังบันทึก…" : addon ? "บันทึกการแก้ไข" : "เพิ่มรายการ"}
        </Button>
      </div>
    </form>
  );
}

// ─── Inventory Page ───────────────────────────────────────────────────────────

export default function InventoryPage() {
  const { hasPermission, hasAction } = useAuth();
  const canEdit = hasPermission("inventory", "canEdit");
  const canSeeCost = hasAction("inventory", "view_cost_price");
  const canPrice = hasAction("inventory", "set_selling_price");
  const canEditCards = hasAction("inventory", "edit_card");
  const [activeTab, setActiveTab] = useState<Tab>("motorcycles");
  const [addingCard, setAddingCard] = useState(false);
  /** Bikes in stock that wait for a selling price */
  const [unpriced, setUnpriced] = useState(0);
  const [showPrices, setShowPrices] = useState(false);

  // Motorcycles State
  const [motorcycles, setMotorcycles] = useState<Motorcycle[]>([]);
  const [totalMotorcycles, setTotalMotorcycles] = useState(0);
  const [motoPage, setMotoPage] = useState(1);
  const [motoSearch, setMotoSearch] = useState("");
  const [motoStatusFilter, setMotoStatusFilter] = useState("in_stock");
  const [motoSortBy, setMotoSortBy] = useState("createdAt");
  const [motoSortOrder, setMotoSortOrder] = useState("desc");
  const [motoLoading, setMotoLoading] = useState(true);
  const [motoError, setMotoError] = useState<string | null>(null);
  const [showAddMotoModal, setShowAddMotoModal] = useState(false);

  // Addons & Services State
  const [addons, setAddons] = useState<Addon[]>([]);
  const [addonsLoading, setAddonsLoading] = useState(false);
  const [addonsSearch, setAddonsSearch] = useState("");
  const [addonsError, setAddonsError] = useState<string | null>(null);
  const [showAddAddonModal, setShowAddAddonModal] = useState(false);
  const [editingAddon, setEditingAddon] = useState<Addon | null>(null);
  /** Item being changed; its save buttons wait for the answer */
  const [savingId, setSavingId] = useState<string | null>(null);
  /** Counted stock being typed, with the figure that was on screen when it started */
  const [stockEdit, setStockEdit] = useState<{ id: string; expected: number; value: string } | null>(null);

  // Fetch Motorcycles
  const fetchMotorcycles = useCallback(
    async (currentPage: number, searchTerm: string, status: string, sortBy: string, sortOrder: string) => {
      setMotoLoading(true);
      setMotoError(null);
      try {
        const params = new URLSearchParams({
          page: String(currentPage),
          limit: String(PAGE_SIZE),
        });
        if (searchTerm) params.set("search", searchTerm);
        if (status) params.set("status", status);
        if (sortBy) params.set("sort_by", sortBy);
        if (sortOrder) params.set("sort_order", sortOrder);

        const res = await apiFetch<PaginatedResponse<Motorcycle>>(
          `/motorcycles?${params}`
        );
        setMotorcycles(res.data);
        setTotalMotorcycles(res.total);
      } catch (err) {
        setMotoError(
          err instanceof Error ? err.message : "โหลดข้อมูลรถไม่สำเร็จ"
        );
      } finally {
        setMotoLoading(false);
      }
    },
    []
  );

  // Fetch Addons
  const fetchAddons = useCallback(async (searchQuery?: string) => {
    setAddonsLoading(true);
    setAddonsError(null);
    try {
      const params = new URLSearchParams();
      if (searchQuery) params.set("search", searchQuery);
      
      const res = await apiFetch<{ data: Addon[] }>(`/addons?${params}`);
      setAddons(res.data);
    } catch (err) {
      setAddonsError(
        err instanceof Error ? err.message : "โหลดข้อมูลสินค้าไม่สำเร็จ"
      );
    } finally {
      setAddonsLoading(false);
    }
  }, []);

  // Sync Motorcycles
  useEffect(() => {
    if (activeTab === "motorcycles") {
      fetchMotorcycles(motoPage, motoSearch, motoStatusFilter, motoSortBy, motoSortOrder);
    }
  }, [motoPage, motoSearch, motoStatusFilter, motoSortBy, motoSortOrder, activeTab, fetchMotorcycles]);

  const countUnpriced = useCallback(() => {
    apiFetch<PaginatedResponse<Motorcycle>>("/motorcycles?unpriced=true&limit=1")
      .then((res) => setUnpriced(res.total))
      .catch(() => undefined); // the list itself says what is wrong
  }, []);
  useEffect(countUnpriced, [countUnpriced]);

  // Links to this page: ?tab=cards, ?prices=1
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    if (query.get("tab") === "cards") setActiveTab("cards");
    if (query.has("prices")) setShowPrices(true);
  }, []);

  // Sync Addons
  useEffect(() => {
    if (activeTab === "addons" || activeTab === "services") {
      fetchAddons(addonsSearch);
    }
  }, [addonsSearch, activeTab, fetchAddons]);

  function changeTab(tab: typeof activeTab) {
    // Parts and services share the search box: text typed for one would hide the other
    if (tab !== activeTab) setAddonsSearch("");
    setActiveTab(tab);
  }

  // Handlers for Motorcycles
  function handleMotoSearch(value: string) {
    setMotoSearch(value);
    setMotoPage(1);
  }

  function handleMotoStatusFilter(value: string) {
    setMotoStatusFilter(value);
    setMotoPage(1);
  }

  function handleAddMotoSuccess() {
    setShowAddMotoModal(false);
    refreshMotorcycles();
  }

  function refreshMotorcycles() {
    fetchMotorcycles(motoPage, motoSearch, motoStatusFilter, motoSortBy, motoSortOrder);
    countUnpriced();
  }

  // Handlers for Addons
  /** Save one change from the list. True when it was stored. */
  async function patchAddon(
    addon: Addon,
    body: Record<string, unknown>,
    done: (saved: Addon) => string
  ): Promise<boolean> {
    setSavingId(addon.id);
    try {
      const res = await apiFetch<{ data: Addon }>(`/addons/${addon.id}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      });
      // Answers to quick clicks can arrive in another order: keep the newest
      setAddons((list) =>
        list.map((a) => (a.id === addon.id && a.updatedAt <= res.data.updatedAt ? res.data : a))
      );
      toastSuccess(done(res.data));
      return true;
    } catch (err) {
      alertError(err instanceof Error ? err.message : "บันทึกไม่สำเร็จ");
      // Someone else changed it: show what it is now
      if (err instanceof ApiError && err.status === 409) fetchAddons(addonsSearch);
      return false;
    } finally {
      setSavingId(null);
    }
  }

  const stockChangeText = (addon: Addon, from: number, to: number) => `สต็อก "${addon.name}" จาก ${from} เป็น ${to}`;

  function handleQuickStockAdjust(addon: Addon, change: number) {
    // From the answer: with quick clicks the number on screen is already an old one
    patchAddon(addon, { stock_delta: change }, (saved) =>
      stockChangeText(addon, saved.stockQty - change, saved.stockQty)
    );
  }

  async function handleSetStock(addon: Addon) {
    if (!stockEdit) return;
    if (!isStockCount(stockEdit.value)) {
      alertError("กรุณากรอกจำนวนเต็มที่ไม่ติดลบ");
      return;
    }
    const { expected } = stockEdit;
    const counted = Number(stockEdit.value);
    if (counted !== expected) {
      await patchAddon(addon, { stock_qty: counted, expected_stock_qty: expected }, () =>
        stockChangeText(addon, expected, counted)
      );
    }
    setStockEdit(null);
  }

  function handleToggleActive(addon: Addon) {
    patchAddon(
      addon,
      { active: !addon.active },
      () => `${addon.active ? "ปิด" : "เปิด"}ใช้งาน "${addon.name}" แล้ว`
    );
  }

  function handleAddonSuccess() {
    setShowAddAddonModal(false);
    setEditingAddon(null);
    fetchAddons(addonsSearch);
  }

  const addonButtons = (addon: Addon) => (
    <>
      <Button
        onClick={() => handleToggleActive(addon)}
        disabled={savingId === addon.id}
        variant="quietLink"
        size="sm"
        className="mr-3"
      >
        {addon.active ? "ปิดใช้งาน" : "เปิดใช้งาน"}
      </Button>
      <Button
        onClick={() => {
          setEditingAddon(addon);
          setShowAddAddonModal(true);
        }}
        variant="link"
        size="sm"
      >
        แก้ไข
      </Button>
    </>
  );

  const motoColumns = canSeeCost ? 9 : 6;
  const partColumns = canSeeCost ? 11 : 8;

  // Filter addons based on active tab
  const filteredParts = addons.filter(
    (a) => a.type === "part" || a.type === "accessory"
  );
  const filteredServices = addons.filter((a) => a.type === "service");

  return (
    <DashboardLayout>
      <div className="px-8 py-6">
        {/* Header */}
        <div className="mb-6 flex items-center justify-between gap-4">
          <PageHeader
            title="คลังสินค้า"
            note={
              {
                motorcycles: `รถ${TH.motorcycleStatus[motoStatusFilter] ?? "ทั้งหมด"} ${totalMotorcycles} คัน`,
                cards: "ข้อมูลหลักของรถแต่ละแบบ (SKU) ใช้เติมยี่ห้อและรุ่นตอนรับรถ",
                addons: `อะไหล่/อุปกรณ์เสริม ${filteredParts.length} รายการ`,
                services: `รายการบริการ ${filteredServices.length} รายการ`,
              }[activeTab]
            }
            className="mb-0"
          />

          {activeTab === "cards" && canEditCards && (
            <Button onClick={() => setAddingCard(true)} variant="primary" className="shrink-0 whitespace-nowrap">
              <span>+</span> เพิ่ม item card
            </Button>
          )}
          {canEdit && activeTab !== "cards" && (
            <div>
              {activeTab === "motorcycles" ? (
                <Button onClick={() => setShowAddMotoModal(true)} variant="primary" className="shrink-0 whitespace-nowrap">
                  <span>+</span> เพิ่มรถ
                </Button>
              ) : activeTab === "addons" ? (
                <Button
                  onClick={() => {
                    setEditingAddon(null);
                    setShowAddAddonModal(true);
                  }}
                  variant="primary"
                  className="shrink-0 whitespace-nowrap"
                >
                  <span>+</span> เพิ่มอะไหล่/อุปกรณ์เสริม
                </Button>
              ) : (
                <Button
                  onClick={() => {
                    setEditingAddon(null);
                    setShowAddAddonModal(true);
                  }}
                  variant="primary"
                  className="shrink-0 whitespace-nowrap"
                >
                  <span>+</span> เพิ่มรายการบริการ
                </Button>
              )}
            </div>
          )}
        </div>

        <NavTabs tabs={TABS} value={activeTab} onChange={changeTab} className="mb-6" />

        {/* ─── TAB 1: Motorcycles ────────────────────────────────────────────── */}
        {activeTab === "cards" && <CardList adding={addingCard} onAddingDone={() => setAddingCard(false)} />}

        {activeTab === "motorcycles" && (
          <>
            {unpriced > 0 && (
              <Notice tone="warning" className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <p>
                  <span className="font-semibold">รถ {unpriced} คันยังไม่ตั้งราคาขาย</span> ขายไม่ได้จนกว่าจะมีราคา
                </p>
                {canPrice && (
                  <Button onClick={() => setShowPrices(true)} variant="primary">ตั้งราคาขาย</Button>
                )}
              </Notice>
            )}
            {/* Filters & Controls */}
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 mb-6">
              <Pills tabs={MOTO_STATUSES} value={motoStatusFilter} onChange={handleMotoStatusFilter} />

              {/* Search & Sort */}
              <div className="flex flex-1 flex-col sm:flex-row gap-3 lg:justify-end w-full lg:w-auto">
                <Input
                  placeholder="ค้นหายี่ห้อ รุ่น สี เลขตัวถัง เลขเครื่อง…"
                  value={motoSearch}
                  onChange={(e) => handleMotoSearch(e.target.value)}
                  className="flex-1 max-w-md"
                />

                <Select
                  aria-label="เรียงตาม"
                  value={`${motoSortBy}:${motoSortOrder}`}
                  onChange={(e) => {
                    const [by, order] = e.target.value.split(":");
                    setMotoSortBy(by);
                    setMotoSortOrder(order);
                    setMotoPage(1);
                  }}
                  className={filterClass}
                >
                  <option value="createdAt:desc">รับเข้าล่าสุด</option>
                  <option value="createdAt:asc">รับเข้าเก่าสุด (ตามวันที่รับ)</option>
                  <option value="model:asc">ชื่อรุ่น (ก-ฮ)</option>
                  <option value="sellingPrice:asc">ราคา: ต่ำไปสูง</option>
                  <option value="sellingPrice:desc">ราคา: สูงไปต่ำ</option>
                </Select>
              </div>
            </div>

            {motoError && (
              <Notice tone="error" className="mb-4">{motoError}</Notice>
            )}

            {/* Table */}
            <div className="bg-white rounded-xl border border-gray-200 overflow-hidden shadow-sm">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <HeadRow>
                      <BikeHeads className="text-left px-5 py-3 font-medium text-gray-500" />
                      {canSeeCost && <CostHeaders />}
                      <Th align="right" className="whitespace-nowrap">ราคาขายรวม VAT</Th>
                      <Th>สถานะ</Th>
                    </HeadRow>
                  </thead>
                  <tbody>
                    {motoLoading ? (
                      Array.from({ length: 8 }).map((_, i) => (
                        <tr key={i} className="border-b border-gray-50">
                          <td colSpan={motoColumns} className="px-5 py-3">
                            <div className="h-4 bg-gray-100 rounded animate-pulse" />
                          </td>
                        </tr>
                      ))
                    ) : motorcycles.length === 0 ? (
                      <EmptyRow columns={motoColumns}>ไม่พบข้อมูลรถ{" "}
                          {canEdit && (
                            <Button onClick={() => setShowAddMotoModal(true)} variant="link">เพิ่มรถใหม่?</Button>
                          )}</EmptyRow>
                    ) : (
                      motorcycles.map((moto) => (
                        <tr
                          key={moto.id}
                          className="border-b border-gray-50 hover:bg-gray-50 transition-colors"
                        >
                          <BikeCells
                            bike={moto}
                            href={`/inventory/${moto.id}`}
                            note={`ปี ${moto.year}`}
                            className="text-left px-5 py-3"
                          />
                          {canSeeCost && <CostCells costPrice={moto.costPrice} costVat={moto.costVat} />}
                          <td className="px-5 py-3 text-right text-gray-900 font-medium">
                            {moto.sellingPrice === null ? (
                              <span className="font-normal text-amber-700">ยังไม่ตั้งราคา</span>
                            ) : (
                              formatPrice(moto.sellingPrice)
                            )}
                          </td>
                          <td className="px-5 py-3">
                            <StatusBadge status={moto.status} />
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              {/* Pagination */}
              <Pager inCard unit="คัน" page={motoPage} pageSize={PAGE_SIZE} total={totalMotorcycles} disabled={motoLoading} onChange={setMotoPage} />
            </div>
          </>
        )}

        {/* ─── TAB 2: Parts & Accessories ────────────────────────────────────── */}
        {activeTab === "addons" && (
          <>
            {/* Search */}
            <div className="flex gap-3 mb-6">
              <Input
                placeholder="ค้นหา SKU ชื่อ รายละเอียด…"
                value={addonsSearch}
                onChange={(e) => setAddonsSearch(e.target.value)}
                className="flex-1"
              />
            </div>

            {addonsError && (
              <Notice tone="error" className="mb-4">{addonsError}</Notice>
            )}

            {/* Table */}
            <TableCard>
              <thead>
                <HeadRow>
                  <Th>SKU</Th>
                  <Th>ชื่อ</Th>
                  <Th>ประเภท</Th>
                  <Th>รายละเอียด</Th>
                  {canSeeCost && <CostHeaders />}
                  <Th align="right" className="whitespace-nowrap">ราคาขายรวม VAT</Th>
                  <Th align="center" style={{ width: "180px" }}>จำนวนสต็อก</Th>
                  <Th align="center">สถานะ</Th>
                  <Th />
                </HeadRow>
              </thead>
              <tbody>
                {addonsLoading ? (
                  <LoadingRows columns={partColumns} rows={8} />
                ) : filteredParts.length === 0 ? (
                  <EmptyRow columns={partColumns}>ไม่พบอะไหล่หรืออุปกรณ์เสริม{" "}
                      {canEdit && (
                        <Button
                          onClick={() => {
                            setEditingAddon(null);
                            setShowAddAddonModal(true);
                          }}
                          variant="link"
                        >
                          เพิ่มรายการใหม่?
                        </Button>
                      )}</EmptyRow>
                ) : (
                  filteredParts.map((addon) => (
                    <tr
                      key={addon.id}
                      className="border-b border-gray-50 hover:bg-gray-50 transition-colors"
                    >
                      <td className="px-5 py-3 text-gray-500 font-mono text-xs">
                        {addon.sku || "-"}
                      </td>
                      <td className="px-5 py-3 font-medium text-gray-900">
                        {addon.name}
                      </td>
                      <td className="px-5 py-3 text-gray-600">
                        {ADDON_TYPE_TH[addon.type] ?? addon.type}
                      </td>
                      <td className="px-5 py-3 text-gray-500 max-w-xs truncate">
                        {addon.description || "-"}
                      </td>
                      {canSeeCost && <CostCells costPrice={addon.costPrice} costVat={addon.costVat} />}
                      <td className="px-5 py-3 text-right text-gray-900 font-medium">
                        {formatPrice(addon.price)}
                      </td>
                      <td className="px-5 py-3 text-center">
                        {!canEdit ? (
                          <span className="font-semibold text-gray-900 text-xs">{addon.stockQty}</span>
                        ) : stockEdit?.id === addon.id ? (
                          <div className="flex items-center justify-center gap-1.5">
                            <input
                              type="number"
                              min={0}
                              step={1}
                              autoFocus
                              aria-label={`จำนวนสต็อกใหม่ของ ${addon.name}`}
                              value={stockEdit.value}
                              onFocus={(e) => e.target.select()}
                              onChange={(e) => setStockEdit({ ...stockEdit, value: e.target.value })}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") handleSetStock(addon);
                                if (e.key === "Escape") setStockEdit(null);
                              }}
                              className="w-20 rounded-md border border-gray-300 px-2 py-1 text-xs text-right"
                            />
                            <Button
                              onClick={() => handleSetStock(addon)}
                              disabled={savingId === addon.id}
                              variant="link"
                              size="sm"
                            >
                              บันทึก
                            </Button>
                            <Button onClick={() => setStockEdit(null)} variant="quietLink" size="sm">ยกเลิก</Button>
                          </div>
                        ) : (
                          <div className="flex items-center justify-center gap-1.5">
                            <IconButton label="ลดสต็อก 1 หน่วย" onClick={() => handleQuickStockAdjust(addon, -1)} disabled={addon.stockQty <= 0}>
                              -
                            </IconButton>
                            <button
                              onClick={() =>
                                setStockEdit({
                                  id: addon.id,
                                  expected: addon.stockQty,
                                  value: String(addon.stockQty),
                                })
                              }
                              className="px-2 py-0.5 min-w-[32px] text-center font-semibold rounded-md bg-gray-100 hover:bg-gray-200 text-gray-900 text-xs"
                              title="คลิกเพื่อกำหนดจำนวนสต็อกเอง"
                            >
                              {addon.stockQty}
                            </button>
                            <IconButton label="เพิ่มสต็อก 1 หน่วย" onClick={() => handleQuickStockAdjust(addon, 1)}>
                              +
                            </IconButton>
                          </div>
                        )}
                      </td>
                      <td className="px-5 py-3 text-center">
                        <ActiveBadge active={addon.active} />
                      </td>
                      <td className="px-5 py-3 text-right whitespace-nowrap">{canEdit && addonButtons(addon)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </TableCard>
          </>
        )}

        {/* ─── TAB 3: Service Items ─────────────────────────────────────────── */}
        {activeTab === "services" && (
          <>
            {/* Search */}
            <div className="flex gap-3 mb-6">
              <Input
                placeholder="ค้นหาชื่อ รายละเอียด…"
                value={addonsSearch}
                onChange={(e) => setAddonsSearch(e.target.value)}
                className="flex-1"
              />
            </div>

            {addonsError && (
              <Notice tone="error" className="mb-4">{addonsError}</Notice>
            )}

            {/* Table */}
            <TableCard>
              <thead>
                <HeadRow>
                  <Th>ชื่อ</Th>
                  <Th>รายละเอียด</Th>
                  <Th align="right" className="whitespace-nowrap">ราคาขายรวม VAT</Th>
                  <Th align="center">สถานะ</Th>
                  <Th />
                </HeadRow>
              </thead>
              <tbody>
                {addonsLoading ? (
                  <LoadingRows columns={5} rows={8} />
                ) : filteredServices.length === 0 ? (
                  <EmptyRow columns={5}>ไม่พบรายการบริการ{" "}
                      {canEdit && (
                        <Button
                          onClick={() => {
                            setEditingAddon(null);
                            setShowAddAddonModal(true);
                          }}
                          variant="link"
                        >
                          เพิ่มรายการใหม่?
                        </Button>
                      )}</EmptyRow>
                ) : (
                  filteredServices.map((addon) => (
                    <tr
                      key={addon.id}
                      className="border-b border-gray-50 hover:bg-gray-50 transition-colors"
                    >
                      <td className="px-5 py-3 font-medium text-gray-900">
                        {addon.name}
                      </td>
                      <td className="px-5 py-3 text-gray-500 max-w-md truncate">
                        {addon.description || "-"}
                      </td>
                      <td className="px-5 py-3 text-right text-gray-900 font-medium">
                        {formatPrice(addon.price)}
                      </td>
                      <td className="px-5 py-3 text-center">
                        <ActiveBadge active={addon.active} />
                      </td>
                      <td className="px-5 py-3 text-right whitespace-nowrap">{canEdit && addonButtons(addon)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </TableCard>
          </>
        )}
      </div>

      {showPrices && canPrice && (
        <PricesModal
          onClose={() => setShowPrices(false)}
          onSaved={() => {
            setShowPrices(false);
            refreshMotorcycles();
          }}
        />
      )}

      {/* Add Motorcycle Modal */}
      <FormModal
        open={showAddMotoModal}
        onClose={() => setShowAddMotoModal(false)}
        title="เพิ่มรถ"
        maxWidth="max-w-xl"
      >
        <AddMotorcycleForm
          onSuccess={handleAddMotoSuccess}
          onCancel={() => setShowAddMotoModal(false)}
        />
      </FormModal>

      {/* Add/Edit Addon Modal */}
      <FormModal
        open={showAddAddonModal}
        onClose={() => {
          setShowAddAddonModal(false);
          setEditingAddon(null);
        }}
        title={editingAddon ? "แก้ไขรายการสินค้า" : activeTab === "addons" ? "เพิ่มอะไหล่/อุปกรณ์เสริม" : "เพิ่มรายการบริการ"}
        maxWidth="max-w-xl"
      >
        <AddonForm
          addon={editingAddon}
          typeLimit={editingAddon ? undefined : activeTab === "addons" ? undefined : "service"}
          onSuccess={handleAddonSuccess}
          onCancel={() => {
            setShowAddAddonModal(false);
            setEditingAddon(null);
          }}
        />
      </FormModal>
    </DashboardLayout>
  );
}
