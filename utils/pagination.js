export const PAGE_SIZE = 20;

export function parsePage(value) {
  const raw = Array.isArray(value) ? value[0] : value;
  if (raw === undefined || raw === null) return 1;
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) return 1;
  const page = Number(text);
  return Number.isSafeInteger(page) && page >= 1 ? page : 1;
}

export function buildPagination(total, requestedPage, query = {}, pathname = "", pageSize = PAGE_SIZE) {
  const count = Math.max(0, Number(total) || 0);
  const totalPages = Math.max(1, Math.ceil(count / pageSize));
  const page = Math.min(parsePage(requestedPage), totalPages);
  const href = (n) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query || {})) {
      if (key === "page" || value === undefined || value === null) continue;
      if (Array.isArray(value)) value.forEach((entry) => params.append(key, String(entry)));
      else params.append(key, String(value));
    }
    params.set("page", String(n));
    return `${pathname}?${params.toString()}`;
  };
  return {
    page,
    pageSize,
    total: count,
    totalPages,
    skip: (page - 1) * pageSize,
    hasPrev: page > 1,
    hasNext: page < totalPages,
    prevHref: page > 1 ? href(page - 1) : null,
    nextHref: page < totalPages ? href(page + 1) : null,
  };
}
