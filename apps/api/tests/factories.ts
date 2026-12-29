import bcrypt from "bcryptjs";
import { testPrisma as prisma } from "./setup";
import { makeRequest, todayIso } from "./helpers";
import type { User, Customer, Motorcycle, Addon, Sale, Contract, PermissionPage, Role } from "@prisma/client";

let counter = 0;
/** Different on every call, also within one millisecond */
const unique = () => `${Date.now()}${String(++counter % 1000).padStart(3, "0")}`;

export const factories = {
  async createUser(data?: Partial<User>): Promise<User> {
    const passwordHash = await bcrypt.hash("Test1234!", 12);
    return prisma.user.create({
      data: {
        email: `user-${unique()}@test.local`,
        passwordHash,
        name: "Test User",
        role: "staff",
        ...data,
      },
    });
  },

  async createAdmin(data?: Partial<User>): Promise<User> {
    const passwordHash = await bcrypt.hash("Admin1234!", 12);
    return prisma.user.create({
      data: {
        email: `admin-${unique()}@test.local`,
        passwordHash,
        name: "Test Admin",
        role: "admin",
        ...data,
      },
    });
  },

  async createCustomer(data?: Partial<Customer>): Promise<Customer> {
    return prisma.customer.create({
      data: {
        name: "John Doe",
        phone: "0891234567",
        idCardNumber: unique().slice(-13),
        email: `customer-${unique()}@test.local`,
        ...data,
      },
    });
  },

  /** The photo of the delivery note that a note needs before it can be submitted. Nothing is read from it. */
  /** `elsewhere`: bikes that were read from the photo and left off the list */
  async photographNote(deliveryNoteId: string, elsewhere?: Array<Record<string, string | boolean | string[]>>): Promise<void> {
    await prisma.receivingFile.create({ data: { deliveryNoteId, fileName: "none.jpg", mimeType: "image/jpeg", elsewhere } });
  },

  async createMotorcycle(data?: Partial<Motorcycle>): Promise<Motorcycle> {
    return prisma.motorcycle.create({
      data: {
        brand: "Yamaha",
        model: "YZF-R15",
        year: 2023,
        chassisNumber: `CHASSIS-${unique()}`,
        engineNumber: `ENGINE-${unique()}`,
        color: "Blue",
        costPrice: 20000,
        sellingPrice: 25000,
        status: "in_stock",
        ...data,
      },
    });
  },

  async createAddon(data?: Partial<Addon>): Promise<Addon> {
    return prisma.addon.create({
      data: {
        name: "Insurance",
        description: "Comprehensive insurance coverage",
        price: 5000,
        active: true,
        ...data,
      },
    });
  },

  async createSale(
    customerId: string,
    motorcycleId: string,
    soldByUserId: string,
    data?: Partial<Sale>
  ): Promise<Sale> {
    return prisma.sale.create({
      data: {
        customerId,
        motorcycleId,
        soldByUserId,
        saleDate: new Date(),
        totalPrice: 25000,
        downPayment: 5000,
        financeAmount: 20000,
        numInstallments: 12,
        interestRate: 5.5,
        paymentMethod: "installment",
        ...data,
      },
    });
  },

  /** A role with exactly these rights, e.g. ["payments.view"]. Give it to a user with createUser({ roleId }). */
  async createRole(permissions: string[] = [], name = `Role ${unique()}`): Promise<Role> {
    return prisma.role.create({
      data: {
        name,
        permissions: {
          create: permissions.map((key) => {
            const [page, action] = key.split(".") as [PermissionPage, string];
            return { page, action, allow: true };
          }),
        },
      },
    });
  },

  /**
   * An installment sale and its contract, made through the API as the screens do.
   * Defaults: 25,000 baht, nothing down, 10 flat installments without interest or late fee.
   */
  async createContractDeal(
    token: string,
    options: {
      customer?: Customer;
      motorcycle?: Motorcycle;
      sale?: Record<string, unknown>;
      contract?: Record<string, unknown>;
    } = {}
  ): Promise<{ customer: Customer; motorcycle: Motorcycle; sale: Sale; contract: Contract }> {
    const customer = options.customer ?? (await this.createCustomer());
    const motorcycle = options.motorcycle ?? (await this.createMotorcycle());
    const post = async (path: string, body: unknown) => {
      const res = await makeRequest("POST", `/api/v1${path}`, token, body);
      const json = (await res.json()) as { data: { id: string } };
      if (res.status !== 201) throw new Error(`POST ${path} ${res.status}: ${JSON.stringify(json)}`);
      return json.data.id;
    };

    const saleId = await post("/sales", {
      invoice_customer_id: customer.id,
      buyer_customer_id: customer.id,
      motorcycle_id: motorcycle.id,
      total_price: 25000,
      down_payment: 0,
      payment_method: "installment",
      ...options.sale,
    });
    const contractId = await post("/contracts", {
      customer_id: customer.id,
      interest_method: "flat_monthly",
      interest_rate: 0,
      installment_rounding: 0,
      num_installments: 10,
      start_date: todayIso(),
      sale_ids: [saleId],
      late_fee: null,
      ...options.contract,
    });
    return {
      customer,
      motorcycle,
      sale: await prisma.sale.findUniqueOrThrow({ where: { id: saleId } }),
      contract: await prisma.contract.findUniqueOrThrow({ where: { id: contractId } }),
    };
  },
};
