"use client";

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { apiFetch } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { alertError, confirm, toastSuccess } from "@/lib/swal";
import { Badge, Button, Card, Facts, Field, Input, Notice, type Tone } from "@/components/ui";

/** The values themselves never come back from the API, not even in part */
interface Account {
  source: "shop" | "deploy" | "none" | "unreadable";
  saved_at: string | null;
  has_token: boolean;
  has_secret: boolean;
  deploy_complete: boolean;
  webhook_url: string;
}
type AccountAnswer = { data: Account };

type StepKey = "token" | "secret" | "account" | "webhook";
interface Step {
  key: StepKey;
  state: "ok" | "warning" | "failed" | "skipped";
  text: string;
}

const SOURCES: Record<Account["source"], { tone: Tone; label: string }> = {
  shop: { tone: "green", label: "ค่าของร้าน" },
  deploy: { tone: "blue", label: "ค่าเริ่มต้นของระบบ" },
  none: { tone: "amber", label: "ยังไม่มีค่า" },
  unreadable: { tone: "red", label: "อ่านค่าที่บันทึกไว้ไม่ได้" },
};
const STATES: Record<Step["state"], { tone: Tone; label: string }> = {
  ok: { tone: "green", label: "ผ่าน" },
  warning: { tone: "amber", label: "ควรดู" },
  failed: { tone: "red", label: "ไม่ผ่าน" },
  skipped: { tone: "gray", label: "ยังไม่ได้เช็ค" },
};
const LABELS: Record<StepKey, string> = {
  token: "Channel Access Token",
  secret: "Channel Secret",
  account: "บัญชี LINE OA",
  webhook: "Webhook",
};

/** What the page knows without asking LINE */
const beforeCheck = (has: boolean) => <span className="text-gray-500">{has ? "มีค่าแล้ว ยังไม่ได้เช็ค" : "ยังไม่มีค่า"}</span>;

/**
 * The shop's LINE account: which values are in use, whether LINE accepts them, and
 * for an admin the boxes to change them. `basicId` is the one saved in the
 * settings; the check compares it, so another one makes the last check out of date.
 */
export function AccountCards({ canEdit, basicId }: { canEdit: boolean; basicId: string }) {
  const [account, setAccount] = useState<Account | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    apiFetch<AccountAnswer>("/line-account")
      .then((res) => setAccount(res.data))
      .catch((err) => setError(err instanceof Error ? err.message : "โหลดสถานะการเชื่อมต่อ LINE ไม่สำเร็จ"));
  }, []);

  useEffect(() => setSteps(null), [basicId]);

  async function check() {
    setChecking(true);
    try {
      setSteps((await apiFetch<{ data: { steps: Step[] } }>("/line-account/check", { method: "POST" })).data.steps);
    } catch (err) {
      setSteps(null);
      alertError(err instanceof Error ? err.message : "เช็คการเชื่อมต่อไม่สำเร็จ");
    } finally {
      setChecking(false);
    }
  }

  /** Other values are in use from now on: show them, and what LINE says of them */
  function changed(now: Account) {
    setAccount(now);
    setSteps(null);
    if (now.has_token) void check();
  }

  if (error) return <Notice tone="error" className="mb-6">{error}</Notice>;
  if (!account) return <Card className="mb-6 p-6 text-sm text-gray-400">กำลังโหลด…</Card>;

  const source = SOURCES[account.source];
  const found = (key: StepKey, before: ReactNode) => {
    const step = steps?.find((s) => s.key === key);
    return step ? (
      <span className="inline-flex flex-wrap items-center justify-end gap-2">
        {step.state === "ok" && step.text}
        <Badge tone={STATES[step.state].tone}>{STATES[step.state].label}</Badge>
      </span>
    ) : (
      before
    );
  };
  const notChecked = <span className="text-gray-500">กดเช็คการเชื่อมต่อเพื่อดู</span>;
  // What to do about them takes a sentence, which has no room beside the label on a phone
  const troubles = steps?.filter((s) => s.state === "warning" || s.state === "failed") ?? [];

  return (
    <>
      <Card
        className="mb-6"
        title="การเชื่อมต่อ LINE"
        action={
          <Button onClick={check} disabled={checking || !account.has_token} size="sm" variant="primary">
            {checking ? "กำลังเช็คกับ LINE…" : "เช็คการเชื่อมต่อ"}
          </Button>
        }
      >
        <Facts
          rows={[
            {
              label: "ค่าที่ใช้อยู่",
              value: (
                <span className="inline-flex flex-wrap items-center justify-end gap-2">
                  {account.source === "deploy" && <span className="text-gray-500">ตั้งไว้ในขั้นตอน deploy</span>}
                  {account.saved_at && <span className="text-gray-500">บันทึกเมื่อ {formatDateTime(account.saved_at)}</span>}
                  <Badge tone={source.tone}>{source.label}</Badge>
                </span>
              ),
            },
            { label: LABELS.token, value: found("token", beforeCheck(account.has_token)) },
            { label: LABELS.secret, value: found("secret", beforeCheck(account.has_secret)) },
            { label: LABELS.account, value: found("account", notChecked) },
            { label: LABELS.webhook, value: found("webhook", notChecked) },
          ]}
        />
        <div className="space-y-3 border-t border-gray-100 p-5">
          {troubles.map((step) => (
            <Notice key={step.key} tone={step.state === "failed" ? "error" : "warning"}>
              <b>{LABELS[step.key]}:</b> {step.text}
            </Notice>
          ))}
          {account.source === "unreadable" && (
            <Notice tone="error">
              กุญแจของเซิร์ฟเวอร์ถูกเปลี่ยนหลังจากบันทึกค่าไว้ จึงอ่านค่าเดิมไม่ได้และหยุดรับส่ง LINE ไว้ก่อน
              กรุณาใส่ค่าใหม่ หรือกลับไปใช้ค่าเริ่มต้นของระบบ
            </Notice>
          )}
          {!(account.has_token && account.has_secret) && account.source !== "unreadable" && (
            <Notice tone="warning">ต้องมีทั้ง Channel Access Token และ Channel Secret ก่อน จึงจะรับส่งข้อความ LINE ได้</Notice>
          )}
          <p className="text-xs text-gray-500">การเช็คเป็นการถาม LINE โดยตรง ไม่ส่งข้อความถึงลูกค้า</p>
        </div>
      </Card>

      {canEdit && <CredentialsForm account={account} onChanged={changed} />}

      <Card className="mb-6" title="ตั้งค่าในหน้าของ LINE">
        <div className="space-y-3 p-5">
          <WebhookUrl url={account.webhook_url} />
          <Checklist />
        </div>
      </Card>
    </>
  );
}

function WebhookUrl({ url }: { url: string }) {
  return (
    <div className="p-3 bg-gray-50 rounded-lg">
      <p className="text-xs text-gray-500 mb-1">Webhook URL (นำไปวางใน LINE Developers Console → Messaging API)</p>
      <div className="flex items-center gap-2">
        <code className="text-sm text-gray-700 break-all flex-1">{url}</code>
        <Button
          onClick={() => {
            navigator.clipboard.writeText(url).then(() => toastSuccess("คัดลอก Webhook URL แล้ว"));
          }}
          size="sm"
          className="shrink-0"
        >
          คัดลอก
        </Button>
      </div>
      <p className="mt-1.5 text-[11px] text-gray-400">
        หมายเหตุ: LINE ต้องเข้าถึง URL นี้ได้จากอินเทอร์เน็ต (HTTPS) — localhost ใช้ทดสอบกับ LINE จริงไม่ได้
        ต้องใช้โดเมนที่ deploy แล้วหรือ tunnel เช่น ngrok
      </p>
    </div>
  );
}

/** What has to be set on LINE's own pages */
function Checklist() {
  return (
    <div className="rounded-lg border border-gray-200 p-4">
      <p className="text-xs font-semibold text-gray-700 mb-2">Checklist (ทำครั้งเดียว)</p>
      <ul className="text-xs text-gray-600 space-y-1.5 list-disc pl-4">
        <li>
          <b>LINE Developers Console</b> → Messaging API: วาง Webhook URL ด้านบน แล้วเปิด <b>Use webhook = ON</b>
        </li>
        <li>
          Channel ต้องเป็นของ OA เดียวกับ <b>LINE OA Basic ID</b> ที่ตั้งไว้ด้านล่าง (token/secret คนละ OA =
          ข้อความไม่เข้าระบบ)
        </li>
        <li>
          <b>LINE OA Manager</b> (manager.line.biz) → ตั้งค่าการตอบกลับ: ปิด <b>ตอบกลับอัตโนมัติ (Auto-response)</b>{" "}
          เพื่อไม่ให้ตอบซ้อนกับระบบ (เปิดโหมด Chat ควบคู่กับ Webhook ได้ แอดมินยังคุยกับลูกค้าได้ปกติ)
        </li>
        <li>
          แนะนำตั้ง <b>Greeting message</b> ตอน Add Friend เช่น
          &quot;หากมาเชื่อมต่อบัญชี กรุณากดส่งข้อความรหัสที่เตรียมไว้ให้ได้เลยครับ&quot;
        </li>
      </ul>
    </div>
  );
}

function CredentialsForm({ account, onChanged }: { account: Account; onChanged: (now: Account) => void }) {
  const [token, setToken] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const isSaved = account.source === "shop" || account.source === "unreadable";
  const keeps = account.has_token && account.has_secret;

  async function send(how: RequestInit, done: string) {
    setBusy(true);
    try {
      const res = await apiFetch<AccountAnswer>("/line-account", how);
      setToken("");
      setSecret("");
      toastSuccess(done);
      onChanged(res.data);
    } catch (err) {
      alertError(err instanceof Error ? err.message : "บันทึกไม่สำเร็จ");
    } finally {
      setBusy(false);
    }
  }

  function save(e: FormEvent) {
    e.preventDefault();
    void send(
      { method: "PUT", body: JSON.stringify({ channel_access_token: token, channel_secret: secret }) },
      "บันทึกค่า LINE ของร้านแล้ว"
    );
  }

  async function reset() {
    const sure = await confirm({
      title: "กลับไปใช้ค่าเริ่มต้นของระบบ?",
      text: account.deploy_complete
        ? "ค่า LINE ของร้านที่บันทึกไว้จะถูกลบ แล้วระบบใช้ค่าที่ตั้งไว้ในขั้นตอน deploy"
        : "ค่า LINE ของร้านที่บันทึกไว้จะถูกลบ แต่ขั้นตอน deploy ยังไม่ได้ตั้งค่าไว้ครบ ระบบจะรับส่ง LINE ไม่ได้จนกว่าจะใส่ค่าใหม่",
      confirmText: "ใช้ค่าเริ่มต้น",
      icon: "warning",
    });
    if (sure) await send({ method: "DELETE" }, "กลับไปใช้ค่าเริ่มต้นของระบบแล้ว");
  }

  // Dots while typing. "new-password": the browser must not fill in the password of the sign-in
  const hidden = { type: "password", autoComplete: "new-password", spellCheck: false, "data-1p-ignore": true, "data-lpignore": "true" } as const;

  return (
    <Card className="mb-6" title="เปลี่ยนค่า LINE ของร้าน">
      <form onSubmit={save} className="p-5">
        <p className="text-xs text-gray-500">
          คัดลอกจาก LINE Developers Console ระบบเช็คกับ LINE ก่อนบันทึก และเก็บแบบเข้ารหัส บันทึกแล้วจะไม่แสดงค่าอีก
          {keeps && " เปลี่ยนค่าเดียวได้ ช่องที่เว้นว่างไว้จะใช้ค่าเดิม"}
        </p>
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Channel Access Token" hint="แท็บ Messaging API → Channel access token (long-lived)">
            <Input
              {...hidden}
              name="line-channel-access-token"
              maxLength={1000}
              required={!keeps}
              placeholder={keeps ? "เว้นว่าง = ใช้ค่าเดิม" : undefined}
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
          </Field>
          <Field label="Channel Secret" hint="แท็บ Basic settings → Channel secret (32 ตัว)">
            <Input
              {...hidden}
              name="line-channel-secret"
              maxLength={100}
              required={!keeps}
              placeholder={keeps ? "เว้นว่าง = ใช้ค่าเดิม" : undefined}
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
            />
          </Field>
        </div>
        <Notice tone="plain" className="mt-4 text-xs">
          ถ้าเปลี่ยนไปใช้ LINE OA คนละบัญชี ให้วาง Webhook URL ด้านล่างในบัญชีใหม่ และแก้ LINE OA Basic ID ให้ตรงกันด้วย
          ลูกค้าที่เชื่อม LINE ไว้กับบัญชีเดิมอาจต้องเชื่อมใหม่
        </Notice>
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          {isSaved && (
            <Button onClick={reset} disabled={busy} variant="dangerPlain">
              กลับไปใช้ค่าเริ่มต้น
            </Button>
          )}
          <Button type="submit" disabled={busy || !(token.trim() || secret.trim())} variant="primary">
            {busy ? "กำลังเช็คกับ LINE…" : "เช็คและบันทึก"}
          </Button>
        </div>
      </form>
    </Card>
  );
}
