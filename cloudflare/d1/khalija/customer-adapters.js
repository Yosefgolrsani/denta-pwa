// KHALIJA ONLY: translate isolated D1 public API rows into the customer-page view model.
// No network access, database access, or legacy Supabase compatibility is provided here.
const text = value => typeof value === "string" ? value : "";
const optionalNumber = value => {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

export function adaptCategory(row) {
  if (!row || typeof row !== "object" || !text(row.id) || !text(row.slug) || !text(row.title_fa)) return null;
  return {
    id: text(row.id),
    slug: text(row.slug),
    name_fa: text(row.title_fa),
    kind: text(row.kind),
    parent_id: text(row.parent_id) || null
  };
}

export function adaptServiceSearchItem(row) {
  if (!row || typeof row !== "object" ||
      !text(row.availability_id) || !text(row.business_id) ||
      !text(row.service_id) || !text(row.starts_at) || !text(row.ends_at)) return null;
  const price = optionalNumber(row.price_toman);
  const remaining = optionalNumber(row.capacity_remaining);
  return {
    id: text(row.availability_id),
    starts_at: text(row.starts_at),
    ends_at: text(row.ends_at),
    capacity_remaining: remaining,
    price_amount: price,
    price_unit: "تومان",
    note: "",
    business: {
      id: text(row.business_id),
      name: text(row.business_title),
      province: text(row.province),
      city: text(row.city),
      neighborhood: "",
      location_lat: optionalNumber(row.latitude),
      location_lng: optionalNumber(row.longitude),
      category: {
        slug: text(row.category),
        name_fa: text(row.category_title)
      }
    },
    service: {
      id: text(row.service_id),
      title: text(row.service_title),
      duration_minutes: optionalNumber(row.duration_minutes),
      price_amount: price,
      price_unit: "تومان"
    }
  };
}

export function adaptLodgingSearchItem(row) {
  if (!row || typeof row !== "object" ||
      !text(row.unit_id) || !text(row.business_id)) return null;
  return {
    unit_id: text(row.unit_id),
    business_id: text(row.business_id),
    business_name: text(row.business_title),
    unit_title: text(row.unit_title),
    unit_type: text(row.unit_type),
    capacity_guests: optionalNumber(row.capacity_guests),
    nightly_rate: optionalNumber(row.price_per_night_toman),
    province: text(row.province),
    city: text(row.city),
    neighborhood: "",
    address: text(row.address),
    location_lat: optionalNumber(row.latitude),
    location_lng: optionalNumber(row.longitude),
    inventory_remaining: optionalNumber(row.units_remaining),
    // The D1 public search contract currently has no description field.
    description: ""
  };
}

export function adaptItems(items, adapter) {
  if (!Array.isArray(items) || typeof adapter !== "function") return [];
  return items.map(adapter).filter(Boolean);
}
