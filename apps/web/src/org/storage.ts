const key = 'tactus:lastOrgSlug';

export function lastOrgSlug() {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function rememberOrg(slug: string | null) {
  try {
    if (slug === null) localStorage.removeItem(key);
    else localStorage.setItem(key, slug);
  } catch {
    // A blocked or full store just means showing the picker again.
  }
}
