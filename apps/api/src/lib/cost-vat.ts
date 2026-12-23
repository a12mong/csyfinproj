/**
 * Prisma data for a change of cost price (before VAT) and its VAT. A new cost
 * without a VAT figure clears the old one, which belonged to the old cost.
 */
export function costUpdate(input: { cost_price?: number; cost_vat?: number | null }) {
  return {
    ...(input.cost_price !== undefined && { costPrice: input.cost_price }),
    ...((input.cost_price !== undefined || input.cost_vat !== undefined) && {
      costVat: input.cost_vat ?? null,
    }),
  };
}
