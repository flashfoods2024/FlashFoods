export function cloudinaryImageUrl(url, { width, quality = 'auto', format = 'auto' } = {}) {
  if (!url || typeof url !== 'string' || !url.includes('res.cloudinary.com')) return url;
  const params = [`f_${format}`, `q_${quality}`];
  if (width) params.push(`w_${width}`);
  return `${url}${url.includes('?') ? '&' : '?'}${params.join(',')}`;
}
