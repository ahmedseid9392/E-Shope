-- Indexes for the filters and stable sort orders used by catalog and order pages.
create extension if not exists pg_trgm;

create index if not exists products_active_created_idx
  on products (created_at desc, id)
  where is_active = true;

create index if not exists products_active_category_created_idx
  on products (category_id, created_at desc, id)
  where is_active = true;

create index if not exists products_active_price_idx
  on products (price, id)
  where is_active = true;

create index if not exists products_active_stock_idx
  on products (stock)
  where is_active = true and stock > 0;

create index if not exists products_active_sale_created_idx
  on products (created_at desc, id)
  where is_active = true and sale_price is not null;

create index if not exists products_name_trgm_idx
  on products using gin (name gin_trgm_ops)
  where is_active = true;

create index if not exists categories_name_trgm_idx
  on categories using gin (name gin_trgm_ops);

create index if not exists orders_created_idx
  on orders (created_at desc, id);

create index if not exists orders_user_created_idx
  on orders (user_id, created_at desc, id);
