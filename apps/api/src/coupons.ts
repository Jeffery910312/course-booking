import { calculateCouponDiscount,type OrderPreviewDTO } from "@booking/shared";
import {z,id,empty,time,str,money,ensure,type Ctx,type Route} from "./core.ts";

const code=z.string().trim().regex(/^[a-zA-Z0-9_-]{3,32}$/).toUpperCase();
const whole=money.pipe(z.string().refine(v=>BigInt(v)%100n===0n));
const limit=z.int().min(1).max(2147483647);
const editable={
 name:str,
 max_redemptions:limit.nullable(),
 per_student_limit:limit,
 starts_at:time.nullable(),
 ends_at:time.nullable(),
 active:z.boolean(),
};
const create=z.strictObject({
 ...editable,code,
 discount_type:z.enum(["FIXED_AMOUNT","PERCENT_OFF"]),
 discount_minor:whole.default("0"),
 discount_bps:z.int().min(0).max(9900).default(0),
 min_order_minor:whole.default("0"),
 max_discount_minor:whole.refine(v=>v!=="0").nullable().default(null),
 card_plan_id:id.nullable().default(null),
 max_redemptions:editable.max_redemptions.default(null),
 per_student_limit:limit.default(1),
 starts_at:editable.starts_at.default(null),
 ends_at:editable.ends_at.default(null),
 active:z.boolean().default(true),
}).refine(b=>b.discount_type==="FIXED_AMOUNT"
 ? b.discount_minor!=="0" && b.discount_bps===0 && b.max_discount_minor===null
 : b.discount_minor==="0" && b.discount_bps>0);
const patch=z.strictObject(editable).partial().refine(b=>Object.keys(b).length>0);
export const orderInput=z.strictObject({plan_id:id,coupon_code:code.optional()});

export async function quote({s,u}:Ctx,b:z.infer<typeof orderInput>,redeem:boolean){
 const plan=await s.one("select * from card_plans where id=$1 and active"+(redeem?" for share":""),b.plan_id);
 const pricing:OrderPreviewDTO={plan_id:plan.id,subtotal_minor:plan.price_minor,discount_minor:"0",total_minor:plan.price_minor,coupon:null};
 if(b.coupon_code){
  const c=await s.maybe("select * from coupons where code=$1"+(redeem?" for update":""),b.coupon_code);
  ensure(c?.active,"COUPON_INACTIVE");
  // Fresh statement after waiting for the row lock sees committed redemptions.
  const state=await s.one(`select (starts_at is null or starts_at<=statement_timestamp())
    and (ends_at is null or ends_at>statement_timestamp()) live,
    (select count(*) from coupon_redemptions where coupon_id=coupons.id and student_id=$2)<per_student_limit allowed
    from coupons where id=$1`,c.id,u.student_id);
  ensure(state.live,"COUPON_TIME");
  ensure(c.card_plan_id===null||c.card_plan_id===plan.id,"COUPON_PLAN");
  ensure(BigInt(plan.price_minor)>=BigInt(c.min_order_minor),"COUPON_MINIMUM");
  ensure(c.max_redemptions===null||c.redeemed_count<c.max_redemptions,"COUPON_EXHAUSTED");
  ensure(state.allowed,"COUPON_STUDENT_LIMIT");
  const {discountMinor,totalMinor}=calculateCouponDiscount(BigInt(plan.price_minor),c);
  pricing.discount_minor=discountMinor.toString();
  pricing.total_minor=totalMinor.toString();
  const {id,code,name,discount_type,discount_minor,discount_bps,max_discount_minor}=c;
  pricing.coupon={id,code,name,discount_type,discount_minor,discount_bps,max_discount_minor};
 }
 return {plan,pricing};
}
async function edit(c:Ctx,b:z.infer<typeof patch>){
 c.before=await c.s.one("select * from coupons where id=$1 for update",c.ref);
 const fields=Object.entries(b);
 return c.s.one("update coupons set "+fields.map(([k],i)=>k+"=$"+(i+2)).join(",")+" where id=$1 returning *",c.ref,...fields.map(([,v])=>v));
}
export function coupons(route:Route){
 route("GET","/admin/coupons","ADMIN",empty,({s})=>s.rows("select * from coupons order by created_at desc"));
 route("POST","/admin/coupons","FINANCE",create,({s},b)=>s.insert("coupons",b));
 route("PATCH","/admin/coupons/:id","FINANCE",patch,edit);
 route("DELETE","/admin/coupons/:id","FINANCE",empty,c=>edit(c,{active:false}));
 route("POST","/orders/preview","STUDENT",orderInput,async(c,b)=>(await quote(c,b,false)).pricing);
}
