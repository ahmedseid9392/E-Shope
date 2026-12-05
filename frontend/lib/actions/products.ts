"use server";

import { revalidatePath, revalidateTag } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { assertNoDbError, dbErrorMessage } from "@/lib/errors";
import { productSchema, parseListInput } from "@/lib/validations/product";
import { isOnSale } from "@/lib/sale";
import { unstable_cache } from "next/cache";
import { PRODUCT_PAGE_SIZE } from "@/lib/constants";

export type ProductListParams = {
  q?: string;
  category?: string;
  minPrice?: number;
  maxPrice?: number;
  availability?: "in_stock";
  sale?: "only";
  sort?: "newest" | "price_asc" | "price_desc";
  page?: number;
};

export type ProductWithRating<T> = T & { avg_rating: number | null; review_count: number };

/**
 * Merges in { avg_rating, review_count } from the `product_ratings` view for
 * every product in `products`, defaulting to { null, 0 } for products with
 * no reviews yet (they have no row in the view at all). One extra query per
 * listing call, regardless of how many products are in it.
 */
async function attachRatings<T extends { id: string }>(
  products: T[]
): Promise<ProductWithRating<T>[]> {
  if (products.length === 0) return [];

  const supabase = createClient();
  const { data, error } = await supabase
    .from("product_ratings")
    .select("product_id, avg_rating, review_count")
    .in(
      "product_id",
      products.map((p) => p.id)
    );

  if (error) console.error("[attachRatings]", error.message);

  const ratings = new Map(
    (data ?? []).map((r) => [r.product_id, { avg_rating: Number(r.avg_rating), review_count: r.review_count }])
  );

  return products.map((p) => ({
    ...p,
    avg_rating: ratings.get(p.id)?.avg_rating ?? null,
    review_count: ratings.get(p.id)?.review_count ?? 0,
  }));
}

// ── Public reads ─────────────────────────────────────────────────────────────

export async function listProducts(params: ProductListParams = {}) {
  const supabase = createClient();
  const page = Math.max(1, Math.floor(params.page ?? 1));
  let query = supabase.from("products").select("*", { count: "exact" }).eq("is_active", true);

  if (params.q) {
    const { data: matchingCategories } = await supabase
      .from("categories")
      .select("id")
      .ilike("name", `%${params.q}%`);
    const categoryIds = (matchingCategories ?? []).map((category) => category.id);
    const safeTerm = params.q.replace(/[%_,()]/g, "");
    const filters = [`name.ilike.%${safeTerm}%`];
    if (categoryIds.length > 0) {
      filters.push(`category_id.in.(${categoryIds.join(",")})`);
    }
    query = query.or(filters.join(","));
  }
  if (params.category) {
    query = query.eq("category_id", params.category);
  }
  if (params.availability === "in_stock") query = query.gt("stock", 0);
  if (params.sale === "only") {
    const now = new Date().toISOString();
    query = query.not("sale_price", "is", null)
      .or(`sale_starts_at.is.null,sale_starts_at.lte.${now}`)
      .or(`sale_ends_at.is.null,sale_ends_at.gte.${now}`);
  }
  if (params.minPrice !== undefined) {
    query = query.gte("price", params.minPrice);
  }
  if (params.maxPrice !== undefined) {
    query = query.lte("price", params.maxPrice);
  }

  switch (params.sort) {
    case "price_asc":
      query = query.order("price", { ascending: true }).order("id", { ascending: true });
      break;
    case "price_desc":
      query = query.order("price", { ascending: false }).order("id", { ascending: true });
      break;
    default:
      query = query.order("created_at", { ascending: false }).order("id", { ascending: true });
  }

  const from = (page - 1) * PRODUCT_PAGE_SIZE;
  const { data, error, count } = await query.range(from, from + PRODUCT_PAGE_SIZE - 1);
  assertNoDbError(error, "listProducts");
  const products = await attachRatings(data ?? []);
  return { products, total: count ?? 0, page, pageSize: PRODUCT_PAGE_SIZE };
}

export async function getProductBySlug(slug: string) {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("products")
    .select("*")
    .eq("slug", slug)
    .eq("is_active", true)
    .single();

  // PGRST116 = no row found — an expected case, not a real error. Anything
  // else is unexpected, so it's worth logging even though we still just
  // show the caller a 404 either way.
  if (error) {
    if (error.code !== "PGRST116") console.error("[getProductBySlug]", error.message);
    return null;
  }
  const [withRating] = await attachRatings([data]);
  return withRating;
}

export async function getRelatedProducts(categoryId: string | null, excludeId: string) {
  if (!categoryId) return [];
  const supabase = createClient();
  const { data, error } = await supabase
    .from("products")
    .select("*")
    .eq("category_id", categoryId)
    .eq("is_active", true)
    .neq("id", excludeId)
    .order("created_at", { ascending: false })
    .limit(4);
  // This is a "you might also like" section, not the main content — log and
  // degrade to an empty list rather than breaking the whole product page.
  if (error) console.error("[getRelatedProducts]", error.message);
  return attachRatings(data ?? []);
}

export async function getNewArrivals(limit = 8) {
  const products = await getCachedNewArrivals(limit);
  return attachRatings(products);
}

type NewArrivalProduct = {
  id: string;
  name: string;
  slug: string;
  price: number;
  sale_price: number | null;
  sale_starts_at: string | null;
  sale_ends_at: string | null;
  stock: number;
  image_urls: string[] | null;
};

const getCachedNewArrivals = unstable_cache(async (limit: number) => {
  const { createAdminClient } = await import("@/lib/supabase/server");
  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from("products")
    .select("id, name, slug, price, sale_price, sale_starts_at, sale_ends_at, stock, image_urls")
    .eq("is_active", true)
    .order("created_at", { ascending: false })
    .order("id", { ascending: true })
    .limit(Math.min(50, Math.max(1, limit)));
  if (error) console.error("[getNewArrivals]", error.message);
  return (data ?? []) as NewArrivalProduct[];
}, ["public-new-arrivals"], { revalidate: 60, tags: ["public-products"] });

export async function getDeals(limit = 8) {
  const supabase = createClient();
  const now = new Date().toISOString();
  // Fetch broad candidates (has a sale_price at all), then apply the full
  // sale-window check in code — combining "starts_at is null OR in the past"
  // AND "ends_at is null OR in the future" as a single Postgres filter gets
  // unreadable fast, and this list is small enough that it doesn't matter.
  const { data, error } = await supabase
    .from("products")
    .select("*")
    .eq("is_active", true)
    .not("sale_price", "is", null)
    .or(`sale_starts_at.is.null,sale_starts_at.lte.${now}`)
    .or(`sale_ends_at.is.null,sale_ends_at.gte.${now}`)
    .order("created_at", { ascending: false })
    .order("id", { ascending: true })
    .limit(Math.min(50, Math.max(1, limit)));

  if (error) console.error("[getDeals]", error.message);
  return attachRatings((data ?? []).filter((p) => isOnSale(p)));
}

export async function getCategories() {
  return getCachedCategories();
}

const getCachedCategories = unstable_cache(async () => {
  const { createAdminClient } = await import("@/lib/supabase/server");
  const supabase = createAdminClient();
  const { data, error } = await supabase.from("categories").select("*").order("name");
  if (error) {
    console.error("[getCategories]", error.message);
    return [];
  }
  return data ?? [];
}, ["public-categories"], { revalidate: 300, tags: ["categories"] });

/**
 * Active products NOT in excludeIds — used to fill a "you might also like" section
 * below search results, so a search always leaves the customer with more to browse
 * instead of a dead end.
 */
export async function getOtherProducts(excludeIds: string[], limit = 8) {
  const supabase = createClient();
  let query = supabase
    .from("products")
    .select("*")
    .eq("is_active", true)
    .order("created_at", { ascending: false })
    .limit(limit);

  if (excludeIds.length > 0) {
    query = query.not("id", "in", `(${excludeIds.join(",")})`);
  }

  const { data, error } = await query;
  if (error) console.error("[getOtherProducts]", error.message);
  return attachRatings(data ?? []);
}

// ── Admin writes ─────────────────────────────────────────────────────────────

async function requireAdmin() {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated.");

  const { data: profile } = await supabase
    .from("profiles")
    .select("is_admin")
    .eq("id", user.id)
    .single();

  if (!profile?.is_admin) throw new Error("Not authorized.");

  return supabase;
}

export type ProductActionState = { error?: string; success?: boolean } | undefined;

export async function createProduct(
  _prevState: ProductActionState,
  formData: FormData
): Promise<ProductActionState> {
  const supabase = await requireAdmin();

  const parsed = productSchema.safeParse({
    name: formData.get("name"),
    slug: formData.get("slug"),
    description: formData.get("description"),
    price: formData.get("price"),
    sale_price: formData.get("sale_price") || undefined,
    sale_starts_at: formData.get("sale_starts_at") || undefined,
    sale_ends_at: formData.get("sale_ends_at") || undefined,
    stock: formData.get("stock"),
    category_id: formData.get("category_id") || undefined,
    image_url: formData.get("image_url") || undefined,
    colors: formData.get("colors") || undefined,
    sizes: formData.get("sizes") || undefined,
    is_active: formData.get("is_active") === "on",
  });

  if (!parsed.success) {
    return { error: parsed.error.errors[0]?.message ?? "Invalid input." };
  }

  const { image_url, colors, sizes, ...rest } = parsed.data;

  const { error } = await supabase.from("products").insert({
    ...rest,
    sale_price: rest.sale_price || null,
    sale_starts_at: rest.sale_starts_at || null,
    sale_ends_at: rest.sale_ends_at || null,
    category_id: rest.category_id || null,
    image_urls: image_url ? [image_url] : [],
    colors: parseListInput(colors),
    sizes: parseListInput(sizes),
  });

  if (error) {
    return {
      error: dbErrorMessage(error, "createProduct", {
        "23505": "A product with that slug already exists — try a different one.",
      }),
    };
  }

  revalidatePath("/admin/products");
  revalidatePath("/products");
  revalidateTag("public-products");
  redirect("/admin/products");
}

/** Admin-only lookup by id — unlike getProductBySlug, this ignores is_active
 *  so an admin can still open and re-enable a deactivated product. */
export async function getProductByIdForAdmin(id: string) {
  const supabase = await requireAdmin();
  const { data, error } = await supabase.from("products").select("*").eq("id", id).single();
  if (error) {
    if (error.code !== "PGRST116") console.error("[getProductByIdForAdmin]", error.message);
    return null;
  }
  return data;
}

export async function updateProduct(
  id: string,
  _prevState: ProductActionState,
  formData: FormData
): Promise<ProductActionState> {
  const supabase = await requireAdmin();

  const parsed = productSchema.safeParse({
    name: formData.get("name"),
    slug: formData.get("slug"),
    description: formData.get("description"),
    price: formData.get("price"),
    sale_price: formData.get("sale_price") || undefined,
    sale_starts_at: formData.get("sale_starts_at") || undefined,
    sale_ends_at: formData.get("sale_ends_at") || undefined,
    stock: formData.get("stock"),
    category_id: formData.get("category_id") || undefined,
    image_url: formData.get("image_url") || undefined,
    colors: formData.get("colors") || undefined,
    sizes: formData.get("sizes") || undefined,
    is_active: formData.get("is_active") === "on",
  });

  if (!parsed.success) {
    return { error: parsed.error.errors[0]?.message ?? "Invalid input." };
  }

  const { image_url, colors, sizes, ...rest } = parsed.data;

  const { error } = await supabase
    .from("products")
    .update({
      ...rest,
      sale_price: rest.sale_price || null,
      sale_starts_at: rest.sale_starts_at || null,
      sale_ends_at: rest.sale_ends_at || null,
      category_id: rest.category_id || null,
      colors: parseListInput(colors),
      sizes: parseListInput(sizes),
      ...(image_url ? { image_urls: [image_url] } : {}),
    })
    .eq("id", id);

  if (error) {
    return {
      error: dbErrorMessage(error, "updateProduct", {
        "23505": "A product with that slug already exists — try a different one.",
      }),
    };
  }

  revalidatePath("/admin/products");
  revalidatePath("/products");
  revalidatePath(`/products/${parsed.data.slug}`);
  revalidateTag("public-products");
  return { success: true };
}

export async function deleteProduct(id: string) {
  const supabase = await requireAdmin();
  // Soft delete — keep order history intact (order_items references product_id).
  const { error } = await supabase.from("products").update({ is_active: false }).eq("id", id);
  assertNoDbError(error, "deleteProduct");

  revalidatePath("/admin/products");
  revalidatePath("/products");
  revalidateTag("public-products");
}
