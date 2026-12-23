import { describe, it, expect } from "vitest";
import { factories } from "../factories";
import { existsSync, readdirSync } from "fs";
import { TEST_API_URL, createAuthHeader, generateToken, makeRequest, jsonResponse, postPayment } from "../helpers";
import { testPrisma } from "../setup";

describe("Customers Integration Tests", () => {
  describe("POST /api/v1/customers", () => {
    it("should create a new customer", async () => {
      const user = await factories.createAdmin();
      const token = generateToken({ email: user.email, role: "admin" }, user.id);

      const response = await makeRequest(
        "POST",
        "/api/v1/customers",
        token,
        {
          name: "John Doe",
          phone: "0891234567",
          id_card_number: "1234567890123",
          email: "john@test.local",
          address: "123 Main St",
        }
      );

      expect(response.status).toBe(201);
      const data = await jsonResponse<{ data: { id: string; name: string; phone: string } }>(response);
      expect(data.data.name).toBe("John Doe");
      expect(data.data.phone).toBe("0891234567");
    });

    it("should require authentication", async () => {
      const response = await makeRequest("POST", "/api/v1/customers", undefined, {
        name: "John Doe",
        phone: "0891234567",
        id_card_number: "1234567890123",
      });

      expect(response.status).toBe(401);
    });

    it("should reject duplicate id card number", async () => {
      const user = await factories.createAdmin();
      const token = generateToken({ email: user.email, role: "admin" }, user.id);

      const idCard = "1234567890123";

      // Create first customer
      await makeRequest(
        "POST",
        "/api/v1/customers",
        token,
        {
          name: "John Doe",
          phone: "0891234567",
          id_card_number: idCard,
        }
      );

      // Try to create another with same ID card
      const response = await makeRequest(
        "POST",
        "/api/v1/customers",
        token,
        {
          name: "Jane Doe",
          phone: "0891234568",
          id_card_number: idCard,
        }
      );

      expect(response.status).toBe(409);
    });
  });

  describe("POST /api/v1/customers — with type (TDS-66)", () => {
    it("should create a customer with type=finance", async () => {
      const user = await factories.createAdmin();
      const token = generateToken({ email: user.email, role: "admin" }, user.id);

      const response = await makeRequest("POST", "/api/v1/customers", token, {
        name: "Finance Corp",
        phone: "0899999999",
        id_card_number: `${Date.now()}`.slice(-13).padStart(13, "0"),
        type: "finance",
      });

      expect(response.status).toBe(201);
      const data = await jsonResponse<{ data: { type: string } }>(response);
      expect(data.data.type).toBe("finance");
    });

    it("should create a customer with type=individual", async () => {
      const user = await factories.createAdmin();
      const token = generateToken({ email: user.email, role: "admin" }, user.id);

      const response = await makeRequest("POST", "/api/v1/customers", token, {
        name: "Individual Co",
        phone: "0888888888",
        id_card_number: `${Date.now()}`.slice(-13).padStart(13, "0"),
        type: "individual",
      });

      expect(response.status).toBe(201);
      const data = await jsonResponse<{ data: { type: string } }>(response);
      expect(data.data.type).toBe("individual");
    });

    it("should default type to personal when not specified", async () => {
      const user = await factories.createAdmin();
      const token = generateToken({ email: user.email, role: "admin" }, user.id);

      const response = await makeRequest("POST", "/api/v1/customers", token, {
        name: "No Type Customer",
        phone: "0877777777",
        id_card_number: `${Date.now()}`.slice(-13).padStart(13, "0"),
      });

      expect(response.status).toBe(201);
      const data = await jsonResponse<{ data: { type: string } }>(response);
      expect(data.data.type).toBe("personal");
    });
  });

  describe("GET /api/v1/customers", () => {
    it("should filter customers by type=finance (TDS-66)", async () => {
      const user = await factories.createAdmin();
      const token = generateToken({ email: user.email, role: "admin" }, user.id);

      await factories.createCustomer({ type: "finance" });
      await factories.createCustomer({ type: "personal" });

      const response = await makeRequest("GET", "/api/v1/customers?type=finance", token);

      expect(response.status).toBe(200);
      const data = await jsonResponse<{ data: Array<{ type: string }>; total: number }>(response);
      expect(data.data.every((c) => c.type === "finance")).toBe(true);
    });

    it("should filter customers by multiple types (TDS-66)", async () => {
      const user = await factories.createAdmin();
      const token = generateToken({ email: user.email, role: "admin" }, user.id);

      await factories.createCustomer({ type: "personal" });
      await factories.createCustomer({ type: "individual" });
      await factories.createCustomer({ type: "finance" });

      const response = await makeRequest("GET", "/api/v1/customers?type=personal,individual", token);

      expect(response.status).toBe(200);
      const data = await jsonResponse<{ data: Array<{ type: string }> }>(response);
      expect(data.data.every((c) => c.type === "personal" || c.type === "individual")).toBe(true);
    });

    it("should list customers with pagination", async () => {
      const user = await factories.createAdmin();
      const token = generateToken({ email: user.email, role: "admin" }, user.id);

      await factories.createCustomer();
      await factories.createCustomer();

      const response = await makeRequest("GET", "/api/v1/customers?page=1&limit=10", token);

      expect(response.status).toBe(200);
      const data = await jsonResponse<{ data: unknown[]; total: number }>(response);
      expect(data.total).toBeGreaterThanOrEqual(2);
    });

    it("should search customers", async () => {
      const user = await factories.createAdmin();
      const token = generateToken({ email: user.email, role: "admin" }, user.id);

      await factories.createCustomer({ name: "John Doe" });

      const response = await makeRequest("GET", "/api/v1/customers?search=John", token);

      expect(response.status).toBe(200);
    });
  });

  describe("GET /api/v1/customers/:id", () => {
    it("should get customer detail with debt summary", async () => {
      const user = await factories.createAdmin();
      const token = generateToken({ email: user.email, role: "admin" }, user.id);
      const customer = await factories.createCustomer();

      const response = await makeRequest("GET", `/api/v1/customers/${customer.id}`, token);

      expect(response.status).toBe(200);
      const data = await jsonResponse<{
        data: { id: string; total_debt: number; paid_amount: number; overdue_count: number };
      }>(response);
      expect(data.data.id).toBe(customer.id);
      expect(data.data.total_debt).toBeDefined();
      expect(data.data.paid_amount).toBeDefined();
      expect(data.data.overdue_count).toBeDefined();
    });

    it("should calculate debt summary correctly", async () => {
      const user = await factories.createAdmin();
      const token = generateToken({ email: user.email, role: "admin" }, user.id);
      const { customer, contract } = await factories.createContractDeal(token);
      const read = async () => {
        const response = await makeRequest("GET", `/api/v1/customers/${customer.id}`, token);
        expect(response.status).toBe(200);
        return (await jsonResponse<{ data: Record<string, unknown> }>(response)).data;
      };
      expect(await read()).toMatchObject({ total_debt: 25000, totalDebt: 25000, paid_amount: 0, overdue_count: 0 });

      // What is still owed goes down with every payment
      const payment = await postPayment(token, { contract_id: contract.id, amount: 1000.5 });
      const { data } = await jsonResponse<{ data: { id: string } }>(payment);
      await makeRequest("PATCH", `/api/v1/payments/${data.id}/verify`, token, { verified: true });
      expect(await read()).toMatchObject({
        total_debt: 23999.5,
        paid_amount: 1000.5,
        contracts: [{ id: contract.id, contract_number: contract.contractNumber, status: "active", balance: 23999.5 }],
      });

      // Nothing is owed on a cancelled contract
      await testPrisma.contract.update({ where: { id: contract.id }, data: { status: "cancelled" } });
      expect(await read()).toMatchObject({ total_debt: 0, overdue_count: 0, contracts: [{ balance: 0 }] });
    });

    it("should return 404 for non-existent customer", async () => {
      const user = await factories.createAdmin();
      const token = generateToken({ email: user.email, role: "admin" }, user.id);

      const response = await makeRequest("GET", "/api/v1/customers/nonexistent", token);

      expect(response.status).toBe(404);
    });
  });

  describe("PATCH /api/v1/customers/:id", () => {
    it("should update customer details", async () => {
      const user = await factories.createAdmin();
      const token = generateToken({ email: user.email, role: "admin" }, user.id);
      const customer = await factories.createCustomer();

      const response = await makeRequest(
        "PATCH",
        `/api/v1/customers/${customer.id}`,
        token,
        {
          email: "newemail@test.local",
          address: "456 Oak St",
        }
      );

      expect(response.status).toBe(200);
      const data = await jsonResponse<{ data: { email: string; address: string } }>(response);
      expect(data.data.email).toBe("newemail@test.local");
      expect(data.data.address).toBe("456 Oak St");
    });
  });

  describe("PATCH /api/v1/customers/:id — what may change", () => {
    async function staffToken(...permissions: string[]) {
      const role = await factories.createRole(["customers.view", "customers.edit", ...permissions]);
      const staff = await factories.createUser({ roleId: role.id });
      return generateToken({ email: staff.email, role: "staff" }, staff.id);
    }

    it("clears a field sent empty, but not the name or phone", async () => {
      const token = await staffToken();
      const customer = await factories.createCustomer({ address: "1 Test Rd", lineId: "@typed" });
      const cleared = await makeRequest("PATCH", `/api/v1/customers/${customer.id}`, token, {
        email: "",
        address: "",
        line_id: "",
      });
      expect(cleared.status).toBe(200);
      const saved = await testPrisma.customer.findUniqueOrThrow({ where: { id: customer.id } });
      expect(saved).toMatchObject({ email: null, address: null, lineId: null, name: customer.name });

      for (const body of [{ name: " " }, { phone: "" }, { email: "x" }, { name: "a".repeat(300) }]) {
        expect((await makeRequest("PATCH", `/api/v1/customers/${customer.id}`, token, body)).status).toBe(400);
      }
    });

    it("changes the ID card number and type only with the view_pii right", async () => {
      const customer = await factories.createCustomer({ idCardNumber: "1111111111111" });
      const path = `/api/v1/customers/${customer.id}`;
      const plain = await staffToken();
      expect((await makeRequest("PATCH", path, plain, { type: "finance" })).status).toBe(403);
      // The same answer whether the guess is right or wrong
      expect((await makeRequest("PATCH", path, plain, { id_card_number: "1111111111111" })).status).toBe(403);
      expect((await makeRequest("PATCH", path, plain, { id_card_number: "2222222222222" })).status).toBe(403);
      expect((await makeRequest("PATCH", path, plain, { type: customer.type, name: "New" })).status).toBe(200);

      const full = await staffToken("customers.view_pii");
      const changed = await makeRequest("PATCH", path, full, { type: "finance", id_card_number: "2222222222222" });
      expect(changed.status).toBe(200);
      await factories.createCustomer({ idCardNumber: "3333333333333" });
      expect((await makeRequest("PATCH", path, full, { id_card_number: "3333333333333" })).status).toBe(409);
    });

    it("keeps the day consent was first given, and the linked LINE account", async () => {
      const token = await staffToken();
      const customer = await factories.createCustomer({ lineId: "Uabc", isLineLinked: true });
      const path = `/api/v1/customers/${customer.id}`;
      const consentDate = async () =>
        (await testPrisma.customer.findUniqueOrThrow({ where: { id: customer.id } })).consentAcceptedAt;

      await makeRequest("PATCH", path, token, { consent_accepted: true });
      const first = await consentDate();
      expect(first).not.toBeNull();
      await makeRequest("PATCH", path, token, { consent_accepted: true });
      expect(await consentDate()).toEqual(first);

      expect((await makeRequest("PATCH", path, token, { line_id: "" })).status).toBe(409);
    });
  });

  describe("GET /api/v1/customers — search", () => {
    it("finds an ID card number by part of it only with view_pii", async () => {
      const customer = await factories.createCustomer({ idCardNumber: "1234567890123", phone: "02" });
      const search = async (token: string, term: string) => {
        const response = await makeRequest("GET", `/api/v1/customers?search=${encodeURIComponent(term)}`, token);
        return (await jsonResponse<{ data: Array<{ id: string }> }>(response)).data.map((c) => c.id);
      };
      const viewer = await factories.createUser({ role: "viewer" });
      const viewerToken = generateToken({ email: viewer.email, role: "viewer" }, viewer.id);
      expect(await search(viewerToken, "456789")).toEqual([]);
      expect(await search(viewerToken, "123456789012")).toEqual([]);
      expect(await search(viewerToken, "1234567890123")).toEqual([customer.id]);

      const admin = await factories.createAdmin();
      const adminToken = generateToken({ email: admin.email, role: "admin" }, admin.id);
      expect(await search(adminToken, "456789")).toEqual([customer.id]);
    });

    it("finds a phone number however it was typed, and refuses bad paging", async () => {
      const admin = await factories.createAdmin();
      const token = generateToken({ email: admin.email, role: "admin" }, admin.id);
      const dashed = await factories.createCustomer({ phone: "081-555-0001" });
      const plain = await factories.createCustomer({ phone: "0815550001" });
      for (const term of ["0815550001", "081-555-0001", "081 555 0001", "5550001"]) {
        const response = await makeRequest("GET", `/api/v1/customers?search=${encodeURIComponent(term)}`, token);
        const { data } = await jsonResponse<{ data: Array<{ id: string }> }>(response);
        expect(data.map((c) => c.id).sort()).toEqual([dashed.id, plain.id].sort());
      }
      for (const query of ["page=-1", "limit=1000", "type=foo"]) {
        expect((await makeRequest("GET", `/api/v1/customers?${query}`, token)).status).toBe(400);
      }
    });
  });

  describe("LINE linking", () => {
    const LINE_ID = `U${"0123456789abcdef".repeat(2)}`;

    async function linkCode(id: string, body: Record<string, unknown> = {}) {
      const user = await factories.createAdmin();
      const token = generateToken({ email: user.email, role: "admin" }, user.id);
      const response = await makeRequest("POST", `/api/v1/customers/${id}/line-link-code`, token, body);
      expect(response.status).toBe(200);
      return (await jsonResponse<{ data: { code: string; expires_at: string } }>(response)).data;
    }

    const link = (id: string, code: string, lineId = LINE_ID) =>
      makeRequest("POST", `/api/v1/customers/${id}/link-line`, undefined, { lineId, code });

    it("shows the public details only to who has the code", async () => {
      const customer = await factories.createCustomer({ name: "Somchai", lineId: "@typed" });
      expect((await makeRequest("GET", `/api/v1/customers/${customer.id}/link-status`)).status).toBe(403);

      const { code } = await linkCode(customer.id);
      const response = await makeRequest("GET", `/api/v1/customers/${customer.id}/link-status?code=${code}`);
      expect(response.status).toBe(200);
      expect(await jsonResponse(response)).toEqual({ name: "Somchai", isLineLinked: false, linePictureUrl: null });
    });

    it("gives the same code until a new one is asked for", async () => {
      const customer = await factories.createCustomer();
      const first = await linkCode(customer.id);
      expect(await linkCode(customer.id)).toEqual(first);

      const renewed = await linkCode(customer.id, { renew: true });
      expect(renewed.code).not.toBe(first.code);
      expect((await link(customer.id, first.code)).status).toBe(403);

      await testPrisma.customer.update({
        where: { id: customer.id },
        data: { lineLinkCodeExpiresAt: new Date(Date.now() - 1000) },
      });
      expect((await linkCode(customer.id)).code).not.toBe(renewed.code);
    });

    it("links a LINE account once, and to one customer only", async () => {
      const customer = await factories.createCustomer();
      // Typed by staff, not linked: does not count
      await factories.createCustomer({ lineId: LINE_ID });
      const { code } = await linkCode(customer.id);
      expect((await link(customer.id, code, "not-an-id")).status).toBe(400);
      expect((await link(customer.id, code)).status).toBe(200);
      const saved = await testPrisma.customer.findUniqueOrThrow({ where: { id: customer.id } });
      expect(saved).toMatchObject({ isLineLinked: true, lineId: LINE_ID, lineLinkCode: null });
      expect((await link(customer.id, code)).status).toBe(403);

      const other = await factories.createCustomer();
      const second = await link(other.id, (await linkCode(other.id)).code);
      expect(second.status).toBe(409);
      expect((await jsonResponse<{ error: string }>(second)).error).toBe("บัญชี LINE นี้เชื่อมกับลูกค้ารายอื่นแล้ว");
    });
  });

  describe("POST /api/v1/customers/:id/documents", () => {
    // Same machine as the API under test, see stack settings; skipped where the folder is not known
    const dir = process.env.SECURE_UPLOAD_DIR;

    it.skipIf(!dir || !existsSync(dir))("deletes the picture it replaces, and a picture it cannot read", async () => {
      const user = await factories.createAdmin();
      const token = generateToken({ email: user.email, role: "admin" }, user.id);
      const customer = await factories.createCustomer();
      const png = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        "base64"
      );
      const upload = (picture: Buffer, id = customer.id) => {
        const form = new FormData();
        form.append("id_card_image", new Blob([picture], { type: "image/png" }), "card.png");
        return fetch(`${TEST_API_URL}/api/v1/customers/${id}/documents`, {
          method: "POST",
          headers: createAuthHeader(token),
          body: form,
        });
      };
      const before = readdirSync(dir!).length;

      expect((await upload(png)).status).toBe(200);
      expect(readdirSync(dir!).length).toBe(before + 2);
      expect((await upload(png)).status).toBe(200);
      expect(readdirSync(dir!).length).toBe(before + 2);

      const broken = await upload(png.subarray(0, 20));
      expect(broken.status).toBe(400);
      expect((await jsonResponse<{ error: string }>(broken)).error).toMatch(/[ก-๙]/);
      expect((await upload(png, "nobody")).status).toBe(404);
      expect(readdirSync(dir!).length).toBe(before + 2);
    });
  });

  describe("POST /api/v1/customers/:id/unlink-line", () => {
    it("should unlink LINE ID from customer", async () => {
      const user = await factories.createAdmin();
      const token = generateToken({ email: user.email, role: "admin" }, user.id);
      const customer = await factories.createCustomer({ lineId: "U123456789", isLineLinked: true });

      const response = await makeRequest("POST", `/api/v1/customers/${customer.id}/unlink-line`, token);

      expect(response.status).toBe(200);
      const data = await jsonResponse<{ success: boolean; data: { isLineLinked: boolean; lineId: string | null } }>(response);
      expect(data.success).toBe(true);
      expect(data.data.isLineLinked).toBe(false);
      expect(data.data.lineId).toBeNull();
    });
  });
});
