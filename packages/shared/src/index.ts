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
export interface CouponTerms {
  discount_type:"FIXED_AMOUNT"|"PERCENT_OFF";
  discount_minor:bigint|string;
  discount_bps:number;
  max_discount_minor?:bigint|string|null;
}
export function calculateCouponDiscount(subtotalMinor:bigint,coupon:CouponTerms) {
 const fixed=BigInt(coupon.discount_minor),bps=BigInt(coupon.discount_bps);
 const cap=coupon.max_discount_minor==null?null:BigInt(coupon.max_discount_minor);
 if(subtotalMinor<TWD||subtotalMinor%TWD!==0n) throw new RangeError("INVALID_SUBTOTAL");
 let discountMinor:bigint;
 if(coupon.discount_type==="FIXED_AMOUNT" && bps===0n && cap===null) {
   discountMinor=fixed;
 }else if(coupon.discount_type==="PERCENT_OFF" && fixed===0n && bps>=1n && bps<=9900n){
   const raw=subtotalMinor*bps/10000n;
   discountMinor=raw/TWD*TWD;
   if(cap!==null){
     if(cap<=0n||cap%TWD!==0n)throw new RangeError("INVALID_CAP");
     if(cap<discountMinor)discountMinor=cap;
   }
 }else throw new RangeError("INVALID_COUPON");
 const totalMinor=subtotalMinor-discountMinor;
 if(discountMinor<=0n||totalMinor<TWD||totalMinor%TWD!==0n)throw new RangeError("INVALID_DISCOUNT");
 return {discountMinor,totalMinor};
}
export interface CouponSnapshot extends CouponTerms {
 id:string; code:string; name:string; discount_minor:string; max_discount_minor:string|null;
}
export interface OrderPreviewDTO {
 plan_id:string; subtotal_minor:string; discount_minor:string; total_minor:string;
 coupon: CouponSnapshot|null;
}
export interface OrderDTO {
  id: string;
  subtotal_minor:string;
  discount_minor:string;
  coupon_id:string|null;
  coupon_code:string|null;
  coupon_snapshot:CouponSnapshot|null;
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
