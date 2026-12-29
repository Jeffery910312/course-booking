export const POINT = 100n,
  TWD = 100n;
export function units(input: string): bigint {
  if (typeof input !== "string" || !/^(-?)(\d+)(\.\d{1,2})?$/.test(input))
    throw new RangeError("Invalid decimal");
  const [whole, frac = ""] = input.replace("-", "").split(".");
  return (
    BigInt(whole + frac.padEnd(2, "0")) * (input.startsWith("-") ? -1n : 1n)
  );
}
export function formatUnits(n: bigint) {
  const x = n < 0n ? -n : n;
  return (
    (n < 0n ? "-" : "") +
    (x / 100n).toString() +
    "." +
    (x % 100n).toString().padStart(2, "0")
  );
}
export function allocate(
  remainingValue: bigint,
  points: bigint,
  remainingPoints: bigint,
) {
  if (remainingValue < 0n || points <= 0n || points > remainingPoints)
    throw new RangeError("Invalid allocation");
  return (remainingValue * points) / remainingPoints;
}
export function twqr(bank: string, account: string, amount: bigint) {
  if (
    !/^\d{3}$/.test(bank) ||
    !/^\d{1,16}$/.test(account) ||
    /^0+$/.test(account) ||
    amount <= 0n ||
    amount > 999999999999n ||
    amount % 100n
  )
    throw new RangeError("Invalid TWQR account or non-integer TWD");
  return (
    "TWQRP://個人轉帳/158/02/V1?D1=" +
    amount +
    "&D6=" +
    account.padStart(16, "0") +
    "&D5=" +
    bank +
    "&D10=901"
  );
}
export type IntegerString = string;
export type Role = "ADMIN" | "TEACHER" | "STUDENT";
export interface Principal {
  id: string;
  email: string;
  roles: Role[];
  student_id: string | null;
  teacher_id: string | null;
}
export interface SessionDTO {
  user: Principal;
  csrfToken: string;
}
export interface AllocationDTO {
  card_id: string;
  points: IntegerString;
  amount_minor: IntegerString;
  remaining_points: IntegerString;
  expires_at: string;
}
export interface PreviewDTO {
  session_id: string;
  points_charged: string;
  allocations: AllocationDTO[];
  free_cancel_until: string;
}
export interface OrderDTO {
  id: string;
  total_minor: string;
  status: string;
  twqr: string | null;
}
export type MatchStatus = "GREEN_EXACT" | "YELLOW_AMBIGUOUS" | "RED_UNMATCHED";
export interface BankMatch {
  id: string;
  classification: MatchStatus;
  candidate_ids: string[];
}
export const errors = [
  "INVALID",
  "NOT_FOUND",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "CSRF",
  "REAUTH",
  "IDEMPOTENCY_REQUIRED",
  "IDEMPOTENCY_CONFLICT",
  "CONFLICT",
  "FULL",
  "INSUFFICIENT_POINTS",
  "PERIOD_CLOSED",
  "FENCED",
  "INTERNAL",
  "RATE_LIMIT",
] as const;
export type ErrorCode = (typeof errors)[number];
export interface ApiError {
  error: ErrorCode;
  message: string;
}
