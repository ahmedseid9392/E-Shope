import { listProducts, getCategories, getOtherProducts } from "@/lib/actions/products";
import { PRODUCT_PAGE_SIZE } from "@/lib/constants";
import { logSearch, getRecentSearches } from "@/lib/actions/search";
import { getWishlistIds } from "@/lib/actions/wishlist";
import { ProductCard } from "@/components/product-card";
import { ProductFilters } from "@/components/product-filters";
import Link from "next/link";

type ProductSearchParams = {
  q?: string;
  category?: string;
  sort?: string;
  minPrice?: string;
  maxPrice?: string;
  availability?: string;
  sale?: string;
  page?: string;
};

export default async function ProductsPage({
  searchParams,
}: {
  searchParams: ProductSearchParams;
}) {
  const { q, category, sort, availability, sale } = searchParams;
  const minPrice = searchParams.minPrice ? Number(searchParams.minPrice) : undefined;
  const maxPrice = searchParams.maxPrice ? Number(searchParams.maxPrice) : undefined;

  if (q && (!searchParams.page || Number(searchParams.page) <= 1)) {
    await logSearch(q);
  }

  const [listing, categories, recentSearches, likedIds] = await Promise.all([
    listProducts({
      q,
      category,
      sort: sort as "newest" | "price_asc" | "price_desc" | undefined,
      minPrice: Number.isFinite(minPrice) ? minPrice : undefined,
      maxPrice: Number.isFinite(maxPrice) ? maxPrice : undefined,
      availability: availability === "in_stock" ? "in_stock" : undefined,
      sale: sale === "only" ? "only" : undefined,
      page: Number(searchParams.page) || 1,
    }),
    getCategories(),
    getRecentSearches(),
    getWishlistIds(),
  ]);
  const { products, total, page } = listing;
  const liked = new Set(likedIds);

  // When there's an active text search, always leave the customer with more to
  // browse — whether or not the search matched anything.
  const otherProducts = q && (!searchParams.page || Number(searchParams.page) <= 1)
    ? await getOtherProducts(products.map((p) => p.id), 8)
    : [];

  return (
    <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-10">
      <h1 className="font-display text-2xl font-bold text-ink">Products</h1>

      <ProductFilters categories={categories} recentSearches={recentSearches} />

      {q ? (
        <>
          <h2 className="mt-8 text-sm font-medium text-muted">
            {total > 0
              ? `${total} result${total === 1 ? "" : "s"} for "${q}"`
              : `No results for "${q}"`}
          </h2>

          {products.length > 0 && (
            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4">
              {products.map((product) => (
                <ProductCard key={product.id} product={product} liked={liked.has(product.id)} />
              ))}
            </div>
          )}

          {total > PRODUCT_PAGE_SIZE && <ProductPagination page={page} total={total} searchParams={searchParams} />}

          {otherProducts.length > 0 && (
            <section className="mt-12">
              <h2 className="font-display text-lg font-bold text-ink">
                {products.length > 0 ? "You might also like" : "Other products"}
              </h2>
              <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4">
                {otherProducts.map((product) => (
                  <ProductCard key={product.id} product={product} liked={liked.has(product.id)} />
                ))}
              </div>
            </section>
          )}
        </>
      ) : products.length === 0 ? (
        <p className="mt-10 text-muted">No products found.</p>
      ) : (
        <div className="mt-8 grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4">
          {products.map((product) => (
            <ProductCard key={product.id} product={product} liked={liked.has(product.id)} />
          ))}
        </div>
      )}
      {!q && total > PRODUCT_PAGE_SIZE && <ProductPagination page={page} total={total} searchParams={searchParams} />}
    </main>
  );
}

function ProductPagination({ page, total, searchParams }: {
  page: number;
  total: number;
  searchParams: ProductSearchParams;
}) {
  const pages = Math.ceil(total / PRODUCT_PAGE_SIZE);
  function href(nextPage: number) {
    const params = new URLSearchParams();
    Object.entries(searchParams).forEach(([key, value]) => {
      if (value && key !== "page") params.set(key, value);
    });
    if (nextPage > 1) params.set("page", String(nextPage));
    const query = params.toString();
    return query ? `/products?${query}` : "/products";
  }
  return (
    <nav aria-label="Product pages" className="mt-8 flex items-center justify-center gap-4 text-sm">
      {page > 1 ? <Link className="rounded border border-line px-4 py-2" href={href(page - 1)}>Previous</Link> : <span className="px-4 py-2 text-muted">Previous</span>}
      <span className="text-muted">Page {page} of {pages}</span>
      {page < pages ? <Link className="rounded border border-line px-4 py-2" href={href(page + 1)}>Next</Link> : <span className="px-4 py-2 text-muted">Next</span>}
    </nav>
  );
}
