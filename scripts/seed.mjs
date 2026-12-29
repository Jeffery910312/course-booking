import { fileURLToPath } from "node:url";

export async function seed() {
  if (
    process.env.NODE_ENV === "production" ||
    !(
      process.env.EMBEDDED_LOCAL === "1" ||
      process.env.ISOLATED_TEST === "1" ||
      process.env.ALLOW_DEMO_SEED === "yes"
    )
  )
    throw Error("Demo seed disabled on external DB");
  const { tx, hash, renew } = await import("../apps/api/src/core.ts");
  const pw = process.env.DEMO_PASSWORD || "Local-demo-2026!";
  await renew();
  const people = [
    ["admin", "ADMIN", "管理員"],
    ["teacher", "TEACHER", "陳老師"],
    ["teacher2", "TEACHER", "李老師"],
    ["student", "STUDENT", "林小明"],
  ];
  await tx(async (s) => {
    await s.rows("select pg_advisory_xact_lock(12001)");
    if (await s.maybe("select from users where status='ACTIVE' limit 1"))
      return;
    const org = await s.insert("organizations", { name: "示範教室" });
    const branch = await s.insert("branches", {
      organization_id: org.id,
      name: "本館",
    });
    const roomA = await s.insert("rooms", {
      branch_id: branch.id,
      name: "大教室 A",
      capacity: 12,
    });
    const roomB = await s.insert("rooms", {
      branch_id: branch.id,
      name: "小教室 B",
      capacity: 8,
    });
    const roomPrivate = await s.insert("rooms", {
      branch_id: branch.id,
      name: "一對一私教房",
      capacity: 1,
    });
    const seededRooms = [roomA.id, roomB.id, roomPrivate.id];
    let teacher;
    for (const [login, role, name] of people) {
      const user = await s.insert("users", {
        email: login + "@demo.test",
        password_hash: await hash(pw),
      });
      await s.rows(
        "insert into user_roles(user_id,role_id) select $1,id from roles where code=$2",
        user.id,
        role,
      );
      if (role === "TEACHER") {
        const t = await s.insert("teachers", { user_id: user.id, name });
        teacher ??= t.id;
        await s.insert("teacher_pay_rules", {
          teacher_id: t.id,
          rule_type: "PER_SESSION",
          rate_minor: "80000",
        });
      }
      if (role === "STUDENT")
        await s.insert("students", { user_id: user.id, name });
    }
    for (const [i, name] of ["基礎團課", "進階團課", "一對一"].entries()) {
      const course = await s.insert("courses", {
        name,
        category: i === 2 ? "私人" : "團體",
        type: i === 2 ? "ONE_ON_ONE" : "GROUP",
        capacity: i === 2 ? 1 : i === 1 ? 8 : 10,
        duration_minutes: 60,
        points_cost: ["100", "200", "300"][i],
      });
      await s.rows(
        "insert into class_sessions(course_id,room_id,scheduled_teacher_id,actual_teacher_id,capacity,starts_at,ends_at) values($1,$2,$3,$3,$4,current_date+$5::int+time '10:00',current_date+$5::int+time '11:00')",
        course.id,
        seededRooms[i],
        teacher,
        course.capacity,
        i + 3,
      );
    }
    await s.insert("card_plans", {
      name: "通用 20 點",
      price_minor: "800000",
      grant_points: "2000",
      activation_mode: "ON_PURCHASE",
      valid_days: 180,
    });
  });
}
if (process.argv[1] === fileURLToPath(import.meta.url))
  await (await import("./dev-pg.mjs")).run("seed", seed);
