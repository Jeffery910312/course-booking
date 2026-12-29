import { z, empty, str, time, type Route } from "./core.ts";
import { queueAnnouncements } from "./line.ts";

const audienceEnum = z.enum(["ALL", "STUDENTS", "TEACHERS"]);
const levelEnum = z.enum(["INFO", "WARNING", "PROMO"]);
const bodyText = z.string().trim().min(1).max(4000);

const createAnnouncementSchema = z.strictObject({
  title: str,
  body: bodyText,
  audience: audienceEnum.default("ALL"),
  level: levelEnum.default("INFO"),
  pinned: z.boolean().default(false),
  starts_at: time.optional(),
  ends_at: time.nullable().optional(),
  active: z.boolean().default(true),
  broadcast_line: z.boolean().default(false),
});

const patchAnnouncementSchema = z.strictObject({
  title: str.optional(),
  body: bodyText.optional(),
  audience: audienceEnum.optional(),
  level: levelEnum.optional(),
  pinned: z.boolean().optional(),
  starts_at: time.optional(),
  ends_at: time.nullable().optional(),
  active: z.boolean().optional(),
});

export function announcements(route: Route) {
  route("GET", "/announcements", "ANY", empty, async ({ s, u }) => {
    const roles = u.roles as string[];
    const seesAll = roles.some((r) =>
      ["ADMIN", "OPS_ADMIN", "FINANCE_ADMIN", "SYSTEM_ADMIN"].includes(r),
    );
    if (seesAll) {
      return s.rows(
        `select * from announcements
         where active = true
           and starts_at <= now()
           and (ends_at is null or ends_at > now())
         order by pinned desc, created_at desc`,
      );
    }
    const allowed = ["ALL"];
    if (roles.includes("TEACHER")) allowed.push("TEACHERS");
    if (roles.includes("STUDENT")) allowed.push("STUDENTS");
    return s.rows(
      `select * from announcements
       where active = true
         and starts_at <= now()
         and (ends_at is null or ends_at > now())
         and audience = any($1::text[])
       order by pinned desc, created_at desc`,
      allowed,
    );
  });

  route("GET", "/admin/announcements", "ADMIN", empty, async ({ s }) =>
    s.rows(
      `select a.*, u.email as created_by_email
       from announcements a
       left join users u on u.id = a.created_by
       order by a.pinned desc, a.created_at desc`,
    ),
  );

  route(
    "POST",
    "/admin/announcements",
    "ADMIN",
    createAnnouncementSchema,
    async ({ s, u }, b) => {
      const fields: Record<string, unknown> = {
        title: b.title,
        body: b.body,
        audience: b.audience,
        level: b.level,
        pinned: b.pinned,
        ends_at: b.ends_at ?? null,
        active: b.active,
        created_by: u.id,
        broadcast_line: b.broadcast_line,
      };
      if (b.starts_at !== undefined) fields.starts_at = b.starts_at;

      const created = await s.insert("announcements", fields);
      const queued_notifications = b.broadcast_line
        ? await queueAnnouncements(s, created.id)
        : 0;
      const announcement = await s.one(
        "select * from announcements where id=$1",
        created.id,
      );
      const broadcast_deferred =
        b.active && b.broadcast_line && !announcement.broadcast_sent_at;
      return { announcement, queued_notifications, broadcast_deferred };
    },
  );

  route(
    "PATCH",
    "/admin/announcements/:id",
    "ADMIN",
    patchAnnouncementSchema,
    async (c, b) => {
      const old = await c.s.one(
        "select * from announcements where id=$1 for update",
        c.ref,
      );
      c.before = old;
      const updates: [string, unknown][] = [];
      for (const [k, v] of Object.entries(b)) {
        if (v !== undefined) updates.push([k, v]);
      }
      if (updates.length === 0) {
        return c.s.one(
          "update announcements set updated_at=now() where id=$1 returning *",
          c.ref,
        );
      }
      const setClause = updates.map(([k], i) => `${k}=$${i + 2}`).join(", ");
      return c.s.one(
        `update announcements set ${setClause}, updated_at=now() where id=$1 returning *`,
        c.ref,
        ...updates.map(([, v]) => v),
      );
    },
  );

  route("DELETE", "/admin/announcements/:id", "ADMIN", empty, async (c) => {
    const old = await c.s.one(
      "select * from announcements where id=$1 for update",
      c.ref,
    );
    c.before = old;
    await c.s.rows("delete from announcements where id=$1", c.ref);
    return { deleted: true, id: c.ref };
  });
}
