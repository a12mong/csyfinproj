"use client";

import Link from "next/link";
import DashboardLayout from "@/components/DashboardLayout";
import PermissionGuard from "@/components/PermissionGuard";
import { useAuth, type PermissionPage } from "@/contexts/AuthContext";
import { PageHeader } from "@/components/ui";

interface Setting {
  href: string;
  title: string;
  note: string;
  /** What pressing it leads to */
  action: string;
  /** Its sign: the shapes, and their colours */
  icon: string[];
  look: string;
  /** Answers only to an admin */
  adminOnly?: boolean;
  /** Opens only to who may view this page too */
  needs?: PermissionPage;
}

const SETTINGS: Setting[] = [
  {
    href: "/settings/users",
    title: "ผู้ใช้งาน",
    note: "เพิ่ม แก้ไข ปิดใช้งาน และรีเซ็ตรหัสผ่านผู้ใช้",
    action: "จัดการผู้ใช้",
    look: "bg-primary-50 text-primary-600 group-hover:bg-primary-100",
    icon: ["M9 6a3 3 0 11-6 0 3 3 0 016 0zM17 6a3 3 0 11-6 0 3 3 0 016 0zM12.93 17c.046-.327.07-.66.07-1a6.97 6.97 0 00-1.5-4.33A5 5 0 0119 16v1h-6.07zM6 11a5 5 0 015 5v1H1v-1a5 5 0 015-5z"],
    adminOnly: true,
  },
  {
    href: "/settings/roles",
    title: "Role และสิทธิ์",
    note: "สร้าง role / sub-role และกำหนดสิทธิ์การใช้งานรายหน้าจอ",
    action: "จัดการสิทธิ์",
    look: "bg-amber-50 text-amber-600 group-hover:bg-amber-100",
    icon: ["M5 9V7a5 5 0 0110 0v2a2 2 0 012 2v5a2 2 0 01-2 2H5a2 2 0 01-2-2v-5a2 2 0 012-2zm8-2v2H7V7a3 3 0 016 0z"],
    adminOnly: true,
  },
  {
    href: "/settings/system",
    title: "ตั้งค่าระบบ",
    note: "ข้อมูลร้านบนใบกำกับภาษีและสัญญา รูปแบบวันที่ และนโยบายเก็บข้อมูล (PDPA)",
    action: "ตั้งค่า",
    look: "bg-slate-100 text-slate-600 group-hover:bg-slate-200",
    icon: ["M11.49 3.17c-.38-1.56-2.6-1.56-2.98 0a1.532 1.532 0 01-2.286.948c-1.372-.836-2.942.734-2.106 2.106.54.886.061 2.042-.947 2.287-1.561.379-1.561 2.6 0 2.978a1.532 1.532 0 01.947 2.287c-.836 1.372.734 2.942 2.106 2.106a1.532 1.532 0 012.287.947c.379 1.561 2.6 1.561 2.978 0a1.533 1.533 0 012.287-.947c1.372.836 2.942-.734 2.106-2.106a1.533 1.533 0 01.947-2.287c1.561-.379 1.561-2.6 0-2.978a1.532 1.532 0 01-.947-2.287c.836-1.372-.734-2.942-2.106-2.106a1.532 1.532 0 01-2.287-.947zM10 13a3 3 0 100-6 3 3 0 000 6z"],
  },
  {
    href: "/settings/late-fees",
    title: "ค่าปรับชำระล่าช้า",
    note: "คิดเป็น % หรือจำนวนคงที่ และวันผ่อนผัน",
    action: "ตั้งค่า",
    look: "bg-rose-50 text-rose-600 group-hover:bg-rose-100",
    icon: ["M10 18a8 8 0 100-16 8 8 0 000 16zm1-12a1 1 0 10-2 0v4a1 1 0 00.293.707l2.828 2.829a1 1 0 101.415-1.415L11 9.586V6z"],
  },
  {
    href: "/settings/invoice-categories",
    title: "หมวดการปรับยอดใบกำกับ",
    note: "ชื่อหมวดที่รายงานใช้แยกยอดใบกำกับภาษีขายที่ปรับภายหลัง",
    action: "ตั้งค่าหมวด",
    look: "bg-teal-50 text-teal-600 group-hover:bg-teal-100",
    icon: ["M17.707 9.293a1 1 0 010 1.414l-7 7a1 1 0 01-1.414 0l-7-7A.997.997 0 012 10V5a3 3 0 013-3h5c.256 0 .512.098.707.293l7 7zM5 6a1 1 0 100-2 1 1 0 000 2z"],
    needs: "finance",
  },
  {
    href: "/settings/audit-logs",
    title: "ประวัติการใช้งาน",
    note: "Audit log ทุกการกระทำในระบบ พร้อมปกปิดข้อมูลส่วนบุคคล",
    action: "ดูประวัติ",
    look: "bg-indigo-50 text-indigo-600 group-hover:bg-indigo-100",
    icon: ["M4 4a2 2 0 012-2h4.586A2 2 0 0112 2.586L15.414 6A2 2 0 0116 7.414V16a2 2 0 01-2 2H6a2 2 0 01-2-2V4zm2 6a1 1 0 011-1h6a1 1 0 110 2H7a1 1 0 01-1-1zm1 3a1 1 0 100 2h6a1 1 0 100-2H7z"],
    adminOnly: true,
  },
  {
    href: "/settings/line",
    title: "ตั้งค่า LINE",
    note: "การเชื่อมต่อ LINE, webhook และการแจ้งเตือน",
    action: "ตั้งค่า LINE",
    look: "bg-green-50 text-green-600 group-hover:bg-green-100",
    icon: [
      "M2 5a2 2 0 012-2h7a2 2 0 012 2v4a2 2 0 01-2 2H9l-3 3v-3H4a2 2 0 01-2-2V5z",
      "M15 7v2a4 4 0 01-4 4H9.828l-1.766 1.767c.28.149.599.233.938.233h2l3 3v-3h2a2 2 0 002-2V9a2 2 0 00-2-2h-1z",
    ],
  },
  {
    href: "/settings/password",
    title: "เปลี่ยนรหัสผ่าน",
    note: "เปลี่ยนรหัสผ่านของบัญชีที่ใช้อยู่",
    action: "เปลี่ยนรหัสผ่าน",
    look: "bg-sky-50 text-sky-600 group-hover:bg-sky-100",
    icon: ["M18 8a6 6 0 01-7.743 5.743L10 14l-1 1-1 1H6v2H2v-4l4.257-4.257A6 6 0 1118 8zm-6-4a1 1 0 100 2 2 2 0 012 2 1 1 0 102 0 4 4 0 00-4-4z"],
  },
];

/** An arrow to the right */
const NEXT =
  "M7.293 14.707a1 1 0 010-1.414L10.586 10 7.293 6.707a1 1 0 011.414-1.414l4 4a1 1 0 010 1.414l-4 4a1 1 0 01-1.414 0z";

function Icon({ paths, className }: { paths: string[]; className: string }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" className={className} viewBox="0 0 20 20" fill="currentColor" aria-hidden>
      {paths.map((d) => (
        <path key={d} fillRule="evenodd" d={d} clipRule="evenodd" />
      ))}
    </svg>
  );
}

export default function SettingsPage() {
  const { user, hasPermission } = useAuth();
  const isAdmin = user?.role === "admin";

  return (
    <PermissionGuard page="settings">
      <DashboardLayout>
        <div className="px-8 py-6">
          <PageHeader title="ตั้งค่า" note="ตั้งค่าระบบ ผู้ใช้ และบัญชีของคุณ" />

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {SETTINGS.filter((s) => (isAdmin || !s.adminOnly) && (!s.needs || hasPermission(s.needs, "canView"))).map((setting) => (
              <Link
                key={setting.href}
                href={setting.href}
                className="group rounded-xl border border-gray-200 bg-white p-6 shadow-sm transition-all hover:border-primary-300 hover:shadow-md"
              >
                <div className={`mb-4 flex h-10 w-10 items-center justify-center rounded-lg transition-colors ${setting.look}`}>
                  <Icon paths={setting.icon} className="h-5 w-5" />
                </div>
                <h2 className="mb-1 text-sm font-semibold text-gray-900">{setting.title}</h2>
                <p className="text-sm text-gray-500">{setting.note}</p>
                <span className="mt-4 inline-flex items-center text-xs font-medium text-primary-600 group-hover:text-primary-700">
                  {setting.action}
                  <Icon paths={[NEXT]} className="ml-1 h-3.5 w-3.5" />
                </span>
              </Link>
            ))}
          </div>
        </div>
      </DashboardLayout>
    </PermissionGuard>
  );
}
