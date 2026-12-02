import { describe, expect, it, vi } from "vitest";
import {
  hasDuePayment,
  isValidCustomerPhone,
  resolveOrCreateCustomer,
  settleOrderCommand,
} from "../src/orchestration/settle-order";

describe("DUE payment customer phone requirement", () => {
  it("validates real 10+ digit phone numbers and rejects missing or synthetic phones", () => {
    expect(isValidCustomerPhone("")).toBe(false);
    expect(isValidCustomerPhone(null)).toBe(false);
    expect(isValidCustomerPhone("cust-1710000000000")).toBe(false);
    expect(isValidCustomerPhone("12345")).toBe(false);
    expect(isValidCustomerPhone("9876543210")).toBe(true);
    expect(isValidCustomerPhone("+91 98765 43210")).toBe(true);
  });

  it("detects DUE in either standalone paymentMethod or positive split payment row", () => {
    expect(hasDuePayment("CASH")).toBe(false);
    expect(hasDuePayment("DUE")).toBe(true);
    expect(
      hasDuePayment("SPLIT", [
        { method: "CASH", amountMinor: 10000 },
        { method: "DUE", amountMinor: 5800 },
      ])
    ).toBe(true);
    expect(
      hasDuePayment("PART", [
        { method: "CASH", amountMinor: 15800 },
        { method: "DUE", amountMinor: 0 },
      ])
    ).toBe(false);
  });

  it("resolves or creates customer with phone and updates Guest name when provided", async () => {
    const createMock = vi.fn().mockResolvedValue({
      id: "cust-new-1",
      phone: "9876543210",
      name: "Ravi",
    });
    const fakePrisma: any = {
      outlet: { findUnique: vi.fn().mockResolvedValue({ organizationId: "org-1" }) },
      customer: {
        findUnique: vi.fn(),
        findFirst: vi.fn().mockResolvedValue(null),
        create: createMock,
        update: vi.fn(),
      },
    };

    const res = await resolveOrCreateCustomer(fakePrisma, "outlet-1", {
      customerPhone: "9876543210",
      customerName: "Ravi",
    });

    expect(res).toEqual({ customerId: "cust-new-1", phone: "9876543210", name: "Ravi" });
    expect(createMock).toHaveBeenCalledWith({
      data: {
        organization_id: "org-1",
        outletId: "outlet-1",
        phone: "9876543210",
        name: "Ravi",
      },
      select: { id: true, phone: true, name: true },
    });
  });

  it("rejects DUE partial payment in settleOrderCommand before mutating order when phone is missing", async () => {
    const orderUpdate = vi.fn();
    const fakePrisma: any = {
      order: {
        findUnique: vi.fn().mockResolvedValue({
          id: "ord-1",
          outletId: "outlet-1",
          status: "SERVED",
          orderType: "DINE_IN",
          customerId: null,
          grandTotal: 15800n,
          taxTotal: 750n,
          orderItems: [],
        }),
        update: orderUpdate,
      },
      invoice: { findFirst: vi.fn().mockResolvedValue(null) },
      userRole: { findMany: vi.fn().mockResolvedValue([]) },
      outlet: { findUnique: vi.fn().mockResolvedValue({ organizationId: "org-1" }) },
      customer: { findUnique: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    };

    await expect(
      settleOrderCommand(fakePrisma, {
        outletId: "outlet-1",
        orderId: "ord-1",
        userId: "user-1",
        paymentMethod: "SPLIT",
        payments: [
          { method: "CASH", amountMinor: 10000 },
          { method: "DUE", amountMinor: 5800 },
        ],
      })
    ).rejects.toThrow(/phone number/i);

    expect(orderUpdate).not.toHaveBeenCalled();
  });
});
