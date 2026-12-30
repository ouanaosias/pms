import { z } from "zod";

export const portfolioStatusSchema = z.enum(["draft", "active", "archived"]);
export const labDraftStatusSchema = z.enum([
  "draft",
  "in_review",
  "approved",
  "rejected",
  "promoted",
]);

export const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  country_code: z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .pipe(z.string().regex(/^[A-Z]{2}$/, "country_code deve ter 2 letras ISO 3166-1"))
    .optional(),
  status: z.string().trim().min(1).optional(),
  search: z.string().trim().min(1).max(120).optional(),
});

export const portfolioListQuerySchema = listQuerySchema.extend({
  status: portfolioStatusSchema.optional(),
});

export const portfoliosPaginationQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(20),
    offset: z.coerce.number().int().min(0).optional(),
    cursor: z.string().trim().min(1).max(512).optional(),
    status: portfolioStatusSchema.optional(),
    search: z.string().trim().min(1).max(120).optional(),
    country_code: z
      .string()
      .trim()
      .transform((v) => v.toUpperCase())
      .pipe(z.string().regex(/^[A-Z]{2}$/, "country_code deve ter 2 letras ISO 3166-1"))
      .optional(),
  })
  .refine((data) => !(data.offset !== undefined && data.cursor !== undefined), {
    message: "Informe apenas 'offset' ou 'cursor', nunca ambos.",
  });

export const labDraftListQuerySchema = listQuerySchema.extend({
  status: labDraftStatusSchema.optional(),
});

export const createPortfolioSchema = z.object({
  code: z.string().trim().min(1).max(32),
  name: z.string().trim().min(1).max(200),
  country_code: z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .pipe(z.string().regex(/^[A-Z]{2}$/))
    .optional(),
  base_currency_code: z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .pipe(z.string().regex(/^[A-Z]{3}$/))
    .default("MZN"),
  default_locale: z.string().trim().min(2).max(16).default("pt-MZ"),
  org_unit_id: z.string().uuid().optional(),
  status: portfolioStatusSchema.default("draft"),
  budget_amount: z.coerce.number().min(0).default(0),
});

export const updatePortfolioSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    status: portfolioStatusSchema.optional(),
    budget_amount: z.coerce.number().min(0).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "Informe pelo menos um campo para atualização.",
  });

export const createLabDraftSchema = z.object({
  portfolio_id: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1).max(200),
  payload: z.record(z.string(), z.unknown()).default({}),
  currency_code: z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .pipe(z.string().regex(/^[A-Z]{3}$/))
    .default("MZN"),
  locale_code: z.string().trim().min(2).max(16).default("pt-MZ"),
});

export function parseQueryParams<T extends z.ZodTypeAny>(
  searchParams: URLSearchParams,
  schema: T,
) {
  const raw: Record<string, string> = {};
  for (const [k, v] of searchParams.entries()) {
    raw[k] = v;
  }
  return schema.safeParse(raw);
}

export function formatZodError(error: z.ZodError) {
  return error.issues.map((issue) => ({
    path: issue.path.join("."),
    message: issue.message,
  }));
}
