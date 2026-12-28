export function cloudinaryImageUrl(url, { width, quality = 'auto', format = 'auto' } = {}) {
  if (!url || typeof url !== 'string' || !url.includes('res.cloudinary.com')) return url;
  const params = [`f_${format}`, `q_${quality}`];
  if (width) params.push(`w_${width}`);
  const transform = params.join(',');
  const marker = '/image/upload/';
  const markerIndex = url.indexOf(marker);
  if (markerIndex !== -1) {
    const pathAfterUpload = url.slice(markerIndex + marker.length);
    if (pathAfterUpload.startsWith(`${transform}/`)) return url;
    return `${url.slice(0, markerIndex + marker.length)}${transform}/${pathAfterUpload}`;
  }
  return `${url}${url.includes('?') ? '&' : '?'}${transform}`;
}
