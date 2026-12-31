import { empty, fail, z, type Route } from "./core.ts";

const hexColor = z
  .string()
  .trim()
  .regex(/^#[0-9A-Fa-f]{6}$/)
  .transform((v) => v.toUpperCase())
  .nullable();

const studioFields = z.strictObject({
  studio_name: z.string().trim().min(1).max(60),
  studio_subtitle: z.string().trim().max(120),
  logo_style: z.enum(["BRAND", "LOTUS", "SPARK", "STUDIO", "MONOGRAM"]),
  logo_text: z.string().trim().max(8),
  theme_preset: z.enum([
    "FOREST",
    "TERRACOTTA",
    "OCEAN",
    "PLUM",
    "SLATE",
    "ESPRESSO",
    "CUSTOM",
  ]),
  custom_primary_hex: hexColor,
  custom_accent_hex: hexColor,
  default_color_mode: z.enum(["AUTO", "LIGHT", "DARK"]),
  border_radius_style: z.enum(["ROUNDED", "BALANCED", "SHARP"]),
  contact_phone: z.string().trim().max(60),
  contact_address: z.string().trim().max(200),
  business_hours: z.string().trim().max(200),
  announcement_banner: z.string().trim().max(240),
  booking_cancel_hours_default: z.int().min(0).max(720),
});
const columns = studioFields.keyof().options;
const patchSettings = studioFields
  .partial()
  .refine((b) => Object.keys(b).length > 0);
const template = z.strictObject({
  title: z.string().trim().min(1).max(120),
  content: z.string().trim().min(10).max(20000),
});

export function settings(route: Route) {
  route("GET", "/public/settings", "PUBLIC", empty, ({ s }) =>
    s.one(
      `select ${columns.join(",")},updated_at from studio_settings where id=1`,
    ),
  );
  route("GET", "/admin/settings", "ADMIN", empty, ({ s }) =>
    s.one("select * from studio_settings where id=1"),
  );
  route(
    "PATCH",
    "/admin/settings",
    "ADMIN",
    patchSettings,
    async (c, patch) => {
      const previous = await c.s.one(
        "select * from studio_settings where id=1 for update",
      );
      c.before = previous;
      const next = { ...previous, ...patch };
      if (next.theme_preset === "CUSTOM" && !next.custom_primary_hex)
        fail("INVALID", 400, "CUSTOM_THEME_COLOR_REQUIRED");

      // SQL identifiers come only from the schema. Explicit null clears a color.
      const keys = columns.filter((key) => patch[key] !== undefined);
      const setters = keys.map((key, i) => `${key}=$${i + 2}`);
      return c.s.one(
        `update studio_settings set ${setters.join(",")},updated_at=clock_timestamp(),updated_by=$1
       where id=1 returning *`,
        c.u.id,
        ...keys.map((key) => patch[key]),
      );
    },
  );

  route("GET", "/admin/waiver-templates", "ADMIN", empty, ({ s }) =>
    s.rows(`select w.*,
      (select count(*)::int from student_waivers sw where sw.template_id=w.id) signed_count
      from waiver_templates w order by w.version desc`),
  );
  route(
    "POST",
    "/admin/waiver-templates",
    "ADMIN",
    template,
    async ({ s }, b) => {
      // Serialize publishers before taking the version snapshot. Ordinary reads
      // remain available, and FOR SHARE signers wait for the new active version.
      await s.rows("lock table waiver_templates in exclusive mode");
      const rows = await s.rows(
        "select id,version from waiver_templates order by version desc for update",
      );
      const version = (rows[0]?.version ?? 0) + 1;
      await s.rows("update waiver_templates set active=false where active");
      const created = await s.insert("waiver_templates", {
        version,
        title: b.title,
        content: b.content,
        active: true,
      });
      return { ...created, signed_count: 0 };
    },
  );
}
