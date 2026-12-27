// Installments, and what "owed" and "overdue" mean on every screen. Reads only.

export { installmentsRouter } from "./installments.router.js";
export {
  isOpen,
  isOverdueInstallment,
  LIVE_INSTALLMENT,
  LIVE_SALE_STATUSES,
  OPEN_INSTALLMENT,
  overdueInstallment,
  remainingOf,
  sumRemaining,
} from "./figures.js";
